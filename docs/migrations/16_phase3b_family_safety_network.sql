-- ============================================================================
-- WSG-01 PHASE 3B: UNIFIED FAMILY SAFETY NETWORK, CAREGIVER PERMISSIONS &
-- SYNCHRONIZED EMERGENCY ACKNOWLEDGEMENT
-- Forward-compatible migration building cleanly on Migrations 01-15.
--
-- Features:
--   1. Safely migrates bound legacy accepted trusted_contacts (non-null
--      contact_user_id) into unified device_caregivers without duplicates.
--   2. Adds responder tracking columns on emergency_events and creates
--      emergency_acknowledgements audit trail table with strict RLS.
--   3. Adds backend RPCs:
--      - get_device_family_overview(p_device_id TEXT)
--      - acknowledge_emergency_synchronized(p_event_id UUID, p_action TEXT, p_actor_name TEXT)
--      - deactivate_user_push_token(p_push_token TEXT)
--      - get_my_shared_devices()
-- ============================================================================

-- 0. Ensure device_health optional telemetry columns exist across both fresh & upgraded installs
ALTER TABLE IF EXISTS public.device_health
    ADD COLUMN IF NOT EXISTS radar_status TEXT DEFAULT 'OK',
    ADD COLUMN IF NOT EXISTS wifi_status TEXT DEFAULT 'OFFLINE',
    ADD COLUMN IF NOT EXISTS ble_status TEXT DEFAULT 'IDLE';

-- 1. Unify bound legacy trusted_contacts cleanly into device_caregivers
INSERT INTO public.device_caregivers (
    device_id,
    owner_user_id,
    caregiver_user_id,
    caregiver_email,
    display_name,
    relationship,
    role,
    can_view_telemetry,
    can_acknowledge,
    status,
    created_at,
    updated_at
)
SELECT
    tc.device_id,
    d.owner_user_id,
    tc.contact_user_id,
    lower(trim(tc.contact_email)),
    tc.contact_name,
    'Family / Caregiver',
    'responder',
    true,
    true,
    'active',
    COALESCE(tc.created_at, now()),
    COALESCE(tc.updated_at, now())
FROM public.trusted_contacts tc
JOIN public.devices d ON d.id = tc.device_id
WHERE tc.status = 'accepted'
  AND tc.contact_user_id IS NOT NULL
  AND d.owner_user_id IS NOT NULL
  AND tc.owner_user_id = d.owner_user_id
  AND tc.contact_user_id <> d.owner_user_id
ON CONFLICT (device_id, caregiver_user_id) DO NOTHING;

-- Prevent owners from being added as caregivers on their own device or duplicate active links
ALTER TABLE public.device_caregivers
    DROP CONSTRAINT IF EXISTS device_caregivers_not_self_check,
    ADD CONSTRAINT device_caregivers_not_self_check CHECK (owner_user_id <> caregiver_user_id);

-- 2. Synchronized Responder Tracking on emergency_events + emergency_acknowledgements table
ALTER TABLE public.emergency_events
    ADD COLUMN IF NOT EXISTS responding_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS responding_actor_name TEXT,
    ADD COLUMN IF NOT EXISTS responding_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.emergency_acknowledgements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emergency_event_id UUID NOT NULL REFERENCES public.emergency_events(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    actor_name TEXT,
    actor_email TEXT,
    actor_role TEXT NOT NULL DEFAULT 'caregiver' CHECK (actor_role IN ('owner', 'caregiver', 'system')),
    action TEXT NOT NULL CHECK (action IN ('acknowledged', 'responding', 'resolved', 'cancelled')),
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergency_acks_event_created
    ON public.emergency_acknowledgements(emergency_event_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_emergency_acks_device
    ON public.emergency_acknowledgements(device_id, created_at DESC);

ALTER TABLE public.emergency_acknowledgements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authorized users can view emergency_acknowledgements" ON public.emergency_acknowledgements;
CREATE POLICY "Authorized users can view emergency_acknowledgements"
    ON public.emergency_acknowledgements FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.emergency_events ee
            JOIN public.devices d ON d.id = ee.device_id
            WHERE ee.id = emergency_acknowledgements.emergency_event_id
              AND (
                  d.owner_user_id = auth.uid()
                  OR (COALESCE(ee.is_test, false) = false AND public.is_device_caregiver(d.id))
              )
        )
    );

DROP POLICY IF EXISTS "Authorized users can append acknowledgements" ON public.emergency_acknowledgements;
CREATE POLICY "Authorized users can append acknowledgements"
    ON public.emergency_acknowledgements FOR INSERT TO authenticated
    WITH CHECK (
        actor_user_id = auth.uid()
        AND EXISTS (
            SELECT 1 FROM public.emergency_events ee
            JOIN public.devices d ON d.id = ee.device_id
            WHERE ee.id = emergency_acknowledgements.emergency_event_id
              AND ee.device_id = emergency_acknowledgements.device_id
              AND (
                  (d.owner_user_id = auth.uid() AND action IN ('acknowledged', 'responding', 'resolved', 'cancelled'))
                  OR (
                      COALESCE(ee.is_test, false) = false
                      AND action IN ('acknowledged', 'responding')
                      AND EXISTS (
                          SELECT 1 FROM public.device_caregivers dc
                          WHERE dc.device_id = d.id
                            AND dc.owner_user_id = d.owner_user_id
                            AND dc.caregiver_user_id = auth.uid()
                            AND dc.status = 'active'
                            AND dc.can_acknowledge = true
                      )
                  )
              )
        )
    );

DROP POLICY IF EXISTS "Service role full access on emergency_acknowledgements" ON public.emergency_acknowledgements;
CREATE POLICY "Service role full access on emergency_acknowledgements"
    ON public.emergency_acknowledgements FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.emergency_acknowledgements FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.emergency_acknowledgements TO authenticated;

-- 3. Owner Family Overview RPC (active caregivers + notification readiness, zero credential exposure)
CREATE OR REPLACE FUNCTION public.get_device_family_overview(p_device_id TEXT)
RETURNS TABLE (
    caregiver_id UUID,
    device_id TEXT,
    caregiver_user_id UUID,
    caregiver_email TEXT,
    display_name TEXT,
    relationship TEXT,
    role TEXT,
    can_view_telemetry BOOLEAN,
    can_acknowledge BOOLEAN,
    status TEXT,
    has_active_push_token BOOLEAN,
    active_push_devices_count INTEGER,
    push_platforms TEXT[],
    last_push_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_id TEXT := trim(COALESCE(p_device_id, ''));
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.devices d
        WHERE d.id = v_clean_id AND d.owner_user_id = v_uid
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Only verified device owners can view device caregivers';
    END IF;

    RETURN QUERY
    SELECT
        dc.id AS caregiver_id,
        dc.device_id,
        dc.caregiver_user_id,
        dc.caregiver_email,
        dc.display_name,
        dc.relationship,
        dc.role,
        dc.can_view_telemetry,
        dc.can_acknowledge,
        dc.status,
        (COUNT(DISTINCT nd.id) FILTER (WHERE nd.is_active = true) > 0
         OR COUNT(DISTINCT dpt.id) FILTER (WHERE dpt.active = true) > 0) AS has_active_push_token,
        GREATEST(
            COUNT(DISTINCT nd.id) FILTER (WHERE nd.is_active = true),
            COUNT(DISTINCT dpt.id) FILTER (WHERE dpt.active = true)
        )::integer AS active_push_devices_count,
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT nd.platform) FILTER (WHERE nd.is_active = true), NULL) AS push_platforms,
        MAX(nd.last_seen_at) FILTER (WHERE nd.is_active = true) AS last_push_seen_at,
        dc.created_at
    FROM public.device_caregivers dc
    LEFT JOIN public.notification_devices nd
        ON nd.user_id = dc.caregiver_user_id
       AND nd.is_active = true
    LEFT JOIN public.device_push_tokens dpt
        ON dpt.device_id = dc.device_id
       AND dpt.user_id::text = dc.caregiver_user_id::text
       AND dpt.active = true
    WHERE dc.device_id = v_clean_id
      AND dc.owner_user_id = v_uid
      AND dc.status = 'active'
    GROUP BY dc.id
    ORDER BY dc.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_device_family_overview(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_device_family_overview(TEXT) TO authenticated, service_role;

-- 4. Synchronized Emergency Acknowledgement & Responding RPC (atomic & role-checked)
CREATE OR REPLACE FUNCTION public.acknowledge_emergency_synchronized(
    p_event_id UUID,
    p_action TEXT DEFAULT 'responding',
    p_actor_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_ev public.emergency_events%ROWTYPE;
    v_dev public.devices%ROWTYPE;
    v_is_owner BOOLEAN := false;
    v_can_ack BOOLEAN := false;
    v_role TEXT := 'caregiver';
    v_raw_action TEXT := lower(trim(COALESCE(p_action, 'responding')));
    v_clean_action TEXT;
    v_actor_email TEXT := NULLIF(trim(COALESCE(auth.jwt() ->> 'email', '')), '');
    v_effective_name TEXT;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF v_raw_action NOT IN ('acknowledged', 'responding') THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregiver synchronized acknowledgement only permits acknowledged or responding';
    END IF;
    v_clean_action := v_raw_action;

    SELECT * INTO v_ev FROM public.emergency_events WHERE id = p_event_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Emergency event not found';
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = v_ev.device_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Associated device not found';
    END IF;

    v_is_owner := (v_dev.owner_user_id = v_uid);
    IF NOT v_is_owner THEN
        IF COALESCE(v_ev.is_test, false) = true AND COALESCE(v_ev.metadata->>'caregiver_test_mode', 'false') <> 'true' THEN
            RAISE EXCEPTION 'FORBIDDEN: Test emergencies are isolated from caregivers';
        END IF;

        SELECT EXISTS (
            SELECT 1 FROM public.device_caregivers dc
            WHERE dc.device_id = v_dev.id
              AND dc.owner_user_id = v_dev.owner_user_id
              AND dc.caregiver_user_id = v_uid
              AND dc.status = 'active'
              AND dc.can_acknowledge = true
        ) INTO v_can_ack;

        IF NOT v_can_ack THEN
            RAISE EXCEPTION 'FORBIDDEN: Only device owners or responder-role caregivers can acknowledge emergencies';
        END IF;
        v_role := 'caregiver';
    ELSE
        v_role := 'owner';
    END IF;

    IF lower(v_ev.status) IN ('resolved', 'cancelled') THEN
        RETURN jsonb_build_object(
            'success', false,
            'already_closed', true,
            'status', v_ev.status
        );
    END IF;

    v_effective_name := COALESCE(
        NULLIF(trim(COALESCE(p_actor_name, '')), ''),
        (SELECT NULLIF(trim(dc.display_name), '') FROM public.device_caregivers dc
         WHERE dc.device_id = v_dev.id AND dc.caregiver_user_id = v_uid AND dc.status = 'active' LIMIT 1),
        split_part(COALESCE(v_actor_email, 'Responder'), '@', 1)
    );

    UPDATE public.emergency_events
    SET status = CASE WHEN lower(status) IN ('active', 'detected', 'escalating') THEN 'acknowledged' ELSE status END,
        acknowledged_at = COALESCE(acknowledged_at, v_now),
        acknowledged_by = COALESCE(acknowledged_by, v_uid),
        responding_user_id = v_uid,
        responding_actor_name = v_effective_name,
        responding_at = v_now,
        updated_at = v_now
    WHERE id = v_ev.id;

    UPDATE public.emergencies
    SET status = CASE WHEN upper(status) IN ('ACTIVE', 'DETECTED', 'ESCALATING') THEN 'ACKNOWLEDGED' ELSE status END,
        acknowledged_at = COALESCE(acknowledged_at, v_now),
        acknowledged_by = COALESCE(acknowledged_by, v_uid)
    WHERE emergency_event_uuid = v_ev.id;

    INSERT INTO public.emergency_acknowledgements (
        emergency_event_id, device_id, actor_user_id, actor_name, actor_email, actor_role, action, created_at
    ) VALUES (
        v_ev.id, v_dev.id, v_uid, v_effective_name, v_actor_email, v_role, v_clean_action, v_now
    );

    RETURN jsonb_build_object(
        'success', true,
        'event_id', v_ev.id,
        'status', 'acknowledged',
        'responding_user_id', v_uid,
        'responding_actor_name', v_effective_name,
        'responding_at', v_now,
        'physical_alarm_silenced', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_emergency_synchronized(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_emergency_synchronized(UUID, TEXT, TEXT) TO authenticated, service_role;

-- 5. Device-Scoped Push Token Deactivation on Logout / Account Switch
CREATE OR REPLACE FUNCTION public.deactivate_user_push_token(p_push_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_token TEXT := trim(COALESCE(p_push_token, ''));
    v_nd_count INTEGER := 0;
    v_dpt_count INTEGER := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('deactivated', false, 'reason', 'not_authenticated');
    END IF;
    IF v_clean_token = '' THEN
        RETURN jsonb_build_object('deactivated', false, 'reason', 'missing_token');
    END IF;

    -- Deactivate ONLY this installation's token for the calling user (never affects other phones!)
    UPDATE public.notification_devices
    SET is_active = false,
        updated_at = now()
    WHERE user_id = v_uid
      AND push_token = v_clean_token
      AND is_active = true;
    GET DIAGNOSTICS v_nd_count = ROW_COUNT;

    UPDATE public.device_push_tokens
    SET active = false,
        updated_at = now()
    WHERE user_id::text = v_uid::text
      AND push_token = v_clean_token
      AND active = true;
    GET DIAGNOSTICS v_dpt_count = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'deactivated', (v_nd_count > 0 OR v_dpt_count > 0),
        'deactivated_notification_devices', v_nd_count,
        'deactivated_device_push_tokens', v_dpt_count,
        'notification_devices_updated', v_nd_count,
        'device_push_tokens_updated', v_dpt_count
    );
END;
$$;

REVOKE ALL ON FUNCTION public.deactivate_user_push_token(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deactivate_user_push_token(TEXT) TO authenticated, service_role;

-- 6. Unified Caregiver Shared Devices Read RPC (strictly scoped to caller's verified memberships)
DROP FUNCTION IF EXISTS public.get_my_shared_devices();
CREATE OR REPLACE FUNCTION public.get_my_shared_devices()
RETURNS TABLE (
    device_id TEXT,
    owner_user_id UUID,
    device_name TEXT,
    room TEXT,
    firmware_version TEXT,
    last_seen TIMESTAMPTZ,
    role TEXT,
    caregiver_role TEXT,
    can_view_telemetry BOOLEAN,
    can_acknowledge BOOLEAN,
    relationship TEXT,
    health_last_seen_at TIMESTAMPTZ,
    wifi_status TEXT,
    ble_status TEXT,
    radar_status TEXT,
    battery_pct INTEGER,
    monitoring_status TEXT,
    has_active_emergency BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    RETURN QUERY
    SELECT DISTINCT ON (d.id)
        d.id AS device_id,
        d.owner_user_id,
        COALESCE(d.device_name, d.name, d.id) AS device_name,
        COALESCE(d.room, 'Shared Washroom') AS room,
        d.firmware_version,
        d.last_seen,
        dc.role AS role,
        dc.role AS caregiver_role,
        dc.can_view_telemetry,
        dc.can_acknowledge,
        dc.relationship,
        dh.last_seen_at AS health_last_seen_at,
        dh.wifi_status,
        dh.ble_status,
        dh.radar_status,
        dh.battery_pct,
        CASE
            WHEN COALESCE(dh.last_seen_at, d.last_seen) IS NOT NULL
             AND COALESCE(dh.last_seen_at, d.last_seen) >= now() - interval '90 seconds'
            THEN 'active'
            ELSE 'offline'
        END AS monitoring_status,
        EXISTS (
            SELECT 1 FROM public.emergency_events ee
            WHERE ee.device_id = d.id
              AND COALESCE(ee.is_test, false) = false
              AND lower(ee.status) IN ('active', 'detected', 'escalating', 'acknowledged', 'responding')
        ) AS has_active_emergency
    FROM public.device_caregivers dc
    JOIN public.devices d ON d.id = dc.device_id
    LEFT JOIN public.device_health dh ON dh.device_id = d.id
    WHERE dc.caregiver_user_id = v_uid
      AND dc.owner_user_id = d.owner_user_id
      AND dc.status = 'active'
      AND d.owner_user_id IS DISTINCT FROM v_uid
    ORDER BY d.id, dc.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_shared_devices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_shared_devices() TO authenticated, service_role;
