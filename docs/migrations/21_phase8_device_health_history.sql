-- ============================================================================
-- Migration 21: Phase 8 Authenticated Device Health History & Retention
-- ============================================================================
-- Adds `public.device_health_history` with strict RLS, write-throttled
-- owner-only persistence RPC `record_device_health_history(...)`, and
-- caregiver-safe sanitized reader `get_device_health_history(...)`.
-- Never exposes secrets, Wi-Fi passwords, pairing tokens, or auth credentials.
-- ============================================================================

-- 1. Device Health History Table
CREATE TABLE IF NOT EXISTS public.device_health_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    recorded_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    event_kind TEXT NOT NULL CHECK (
        event_kind IN ('health_state_change', 'fault_opened', 'fault_recovered', 'diagnostic_run')
    ),
    fault_code TEXT,
    previous_health_state TEXT,
    health_state TEXT NOT NULL CHECK (
        health_state IN (
            'OPERATIONAL',
            'LIMITED_FUNCTIONALITY',
            'ATTENTION_REQUIRED',
            'CRITICAL_FAULT',
            'OFFLINE',
            'UNKNOWN'
        )
    ),
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
    diagnostic_source TEXT NOT NULL CHECK (
        diagnostic_source IN (
            'ble_heartbeat',
            'ble_diagnostic',
            'cloud_snapshot',
            'mobile_app',
            'hardware_self_test'
        )
    ),
    summary TEXT NOT NULL,
    metrics_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    freshness_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    fault_occurred_at TIMESTAMPTZ,
    fault_recovered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_device_health_history_device_created
    ON public.device_health_history(device_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_device_health_history_fault_lookup
    ON public.device_health_history(device_id, fault_code, fault_recovered_at);

-- 2. Strict RLS & Privilege Isolation
ALTER TABLE public.device_health_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.device_health_history FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.device_health_history TO authenticated;

DROP POLICY IF EXISTS "Authorized owners and caregivers can view device_health_history" ON public.device_health_history;
CREATE POLICY "Authorized owners and caregivers can view device_health_history"
    ON public.device_health_history FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM public.devices d
            WHERE d.id = device_health_history.device_id
              AND (
                  d.owner_user_id = auth.uid()
                  OR EXISTS (
                      SELECT 1
                      FROM public.device_caregivers dc
                      WHERE dc.device_id = d.id
                        AND dc.owner_user_id = d.owner_user_id
                        AND dc.caregiver_user_id = auth.uid()
                        AND dc.status = 'active'
                        AND dc.can_view_telemetry = true
                  )
              )
        )
    );

DROP POLICY IF EXISTS "Service role full access on device_health_history" ON public.device_health_history;
CREATE POLICY "Service role full access on device_health_history"
    ON public.device_health_history FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 3. Owner-Only Throttled Health History Recorder with Retention Enforcement (max 200 rows/device)
CREATE OR REPLACE FUNCTION public.record_device_health_history(
    p_device_id TEXT,
    p_event_kind TEXT,
    p_health_state TEXT,
    p_severity TEXT,
    p_diagnostic_source TEXT,
    p_summary TEXT,
    p_fault_code TEXT DEFAULT NULL,
    p_previous_health_state TEXT DEFAULT NULL,
    p_metrics_snapshot JSONB DEFAULT '{}'::jsonb,
    p_freshness_at TIMESTAMPTZ DEFAULT now(),
    p_fault_occurred_at TIMESTAMPTZ DEFAULT NULL,
    p_fault_recovered_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_device TEXT := trim(COALESCE(p_device_id, ''));
    v_owner_id UUID;
    v_kind TEXT := lower(trim(COALESCE(p_event_kind, 'health_state_change')));
    v_state TEXT := upper(trim(COALESCE(p_health_state, 'UNKNOWN')));
    v_prev_state TEXT := NULLIF(upper(trim(COALESCE(p_previous_health_state, ''))), '');
    v_sev TEXT := lower(trim(COALESCE(p_severity, 'info')));
    v_source TEXT := lower(trim(COALESCE(p_diagnostic_source, 'mobile_app')));
    v_fault_code TEXT := NULLIF(upper(trim(COALESCE(p_fault_code, ''))), '');
    v_now TIMESTAMPTZ := now();
    v_recent_id UUID;
    v_new_id UUID;
    v_sanitized_snapshot JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Authentication required to record device health history'
            USING ERRCODE = '42501';
    END IF;

    IF v_clean_device = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: p_device_id is required';
    END IF;

    SELECT owner_user_id INTO v_owner_id
    FROM public.devices
    WHERE id = v_clean_device
    FOR SHARE;

    IF NOT FOUND OR v_owner_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'FORBIDDEN: Only the verified device owner may record device health transitions'
            USING ERRCODE = '42501';
    END IF;

    IF v_kind NOT IN ('health_state_change', 'fault_opened', 'fault_recovered', 'diagnostic_run') THEN
        v_kind := 'health_state_change';
    END IF;

    IF v_state NOT IN ('OPERATIONAL', 'LIMITED_FUNCTIONALITY', 'ATTENTION_REQUIRED', 'CRITICAL_FAULT', 'OFFLINE', 'UNKNOWN') THEN
        v_state := 'UNKNOWN';
    END IF;

    IF v_sev NOT IN ('info', 'warning', 'critical') THEN
        v_sev := 'info';
    END IF;

    IF v_source NOT IN ('ble_heartbeat', 'ble_diagnostic', 'cloud_snapshot', 'mobile_app', 'hardware_self_test') THEN
        v_source := 'mobile_app';
    END IF;

    -- Scrub any disallowed secret/credential keys defensively from JSONB snapshot
    v_sanitized_snapshot := COALESCE(p_metrics_snapshot, '{}'::jsonb)
        - 'token' - 'device_token' - 'password' - 'wifi_password' - 'push_token' - 'jwt' - 'access_token';

    -- Throttle redundant identical state/fault writes within 5 seconds unless explicit recovery
    IF p_fault_recovered_at IS NULL AND v_kind <> 'diagnostic_run' THEN
        SELECT id INTO v_recent_id
        FROM public.device_health_history
        WHERE device_id = v_clean_device
          AND event_kind = v_kind
          AND health_state = v_state
          AND COALESCE(fault_code, '') = COALESCE(v_fault_code, '')
          AND created_at >= v_now - interval '5 seconds'
        LIMIT 1;

        IF v_recent_id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', true,
                'throttled', true,
                'id', v_recent_id
            );
        END IF;
    END IF;

    -- Close prior open fault timestamp if recording recovery
    IF v_kind = 'fault_recovered' AND v_fault_code IS NOT NULL THEN
        UPDATE public.device_health_history
        SET fault_recovered_at = COALESCE(p_fault_recovered_at, v_now)
        WHERE id = (
            SELECT id FROM public.device_health_history
            WHERE device_id = v_clean_device
              AND fault_code = v_fault_code
              AND event_kind = 'fault_opened'
              AND fault_recovered_at IS NULL
            ORDER BY created_at DESC
            LIMIT 1
        );
    END IF;

    INSERT INTO public.device_health_history (
        device_id, owner_user_id, recorded_by_user_id, event_kind, fault_code,
        previous_health_state, health_state, severity, diagnostic_source, summary,
        metrics_snapshot, freshness_at, fault_occurred_at, fault_recovered_at, created_at
    ) VALUES (
        v_clean_device,
        v_owner_id,
        v_uid,
        v_kind,
        v_fault_code,
        v_prev_state,
        v_state,
        v_sev,
        v_source,
        left(COALESCE(NULLIF(trim(p_summary), ''), v_state), 300),
        v_sanitized_snapshot,
        COALESCE(p_freshness_at, v_now),
        CASE WHEN v_kind = 'fault_opened' THEN COALESCE(p_fault_occurred_at, v_now) ELSE p_fault_occurred_at END,
        CASE WHEN v_kind = 'fault_recovered' THEN COALESCE(p_fault_recovered_at, v_now) ELSE p_fault_recovered_at END,
        v_now
    )
    RETURNING id INTO v_new_id;

    -- Enforce bounded retention (retain latest 200 entries per device)
    DELETE FROM public.device_health_history
    WHERE device_id = v_clean_device
      AND id NOT IN (
          SELECT id
          FROM public.device_health_history
          WHERE device_id = v_clean_device
          ORDER BY created_at DESC, id DESC
          LIMIT 200
      );

    RETURN jsonb_build_object(
        'success', true,
        'throttled', false,
        'id', v_new_id,
        'created_at', v_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_device_health_history(
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_device_health_history(
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ
) TO authenticated, service_role;

-- 4. Authorized Owner & Active-Caregiver Health History Reader
CREATE OR REPLACE FUNCTION public.get_device_health_history(
    p_device_id TEXT,
    p_limit INTEGER DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_device TEXT := trim(COALESCE(p_device_id, ''));
    v_dev public.devices%ROWTYPE;
    v_is_owner BOOLEAN := false;
    v_can_view BOOLEAN := false;
    v_safe_limit INTEGER := GREATEST(1, LEAST(200, COALESCE(p_limit, 50)));
    v_rows JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: Authentication required'
            USING ERRCODE = '42501';
    END IF;

    IF v_clean_device = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: p_device_id is required';
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = v_clean_device;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORBIDDEN: Device not found or access denied'
            USING ERRCODE = '42501';
    END IF;

    v_is_owner := (v_dev.owner_user_id = v_uid);
    IF NOT v_is_owner THEN
        SELECT dc.can_view_telemetry INTO v_can_view
        FROM public.device_caregivers dc
        WHERE dc.device_id = v_dev.id
          AND dc.owner_user_id = v_dev.owner_user_id
          AND dc.caregiver_user_id = v_uid
          AND dc.status = 'active'
        LIMIT 1;

        IF NOT FOUND OR COALESCE(v_can_view, false) = false THEN
            RAISE EXCEPTION 'FORBIDDEN: Not authorized to view device health history'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', h.id,
                'device_id', h.device_id,
                'event_kind', h.event_kind,
                'fault_code', h.fault_code,
                'previous_health_state', h.previous_health_state,
                'health_state', h.health_state,
                'severity', h.severity,
                'diagnostic_source', h.diagnostic_source,
                'summary', h.summary,
                'metrics_snapshot', h.metrics_snapshot,
                'freshness_at', h.freshness_at,
                'fault_occurred_at', h.fault_occurred_at,
                'fault_recovered_at', h.fault_recovered_at,
                'created_at', h.created_at
            )
            ORDER BY h.created_at DESC
        ),
        '[]'::jsonb
    ) INTO v_rows
    FROM (
        SELECT *
        FROM public.device_health_history
        WHERE device_id = v_clean_device
        ORDER BY created_at DESC, id DESC
        LIMIT v_safe_limit
    ) h;

    RETURN jsonb_build_object(
        'device_id', v_clean_device,
        'user_role', CASE WHEN v_is_owner THEN 'owner' ELSE 'caregiver' END,
        'can_record', v_is_owner,
        'entries', v_rows,
        'checked_at', now()
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_device_health_history(TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_device_health_history(TEXT, INTEGER) TO authenticated, service_role;
