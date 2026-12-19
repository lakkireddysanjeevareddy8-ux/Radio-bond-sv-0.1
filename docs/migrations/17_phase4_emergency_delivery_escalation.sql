-- ============================================================================
-- WSG-01 PHASE 4: SERVER-AUTHORITATIVE EMERGENCY STATE MACHINE, DURABLE
-- NOTIFICATION OUTBOX, PROVIDER RECEIPTS & SERVER-SIDE ESCALATION ENGINE
-- Forward-compatible migration building cleanly on Migrations 01-16.
-- ============================================================================

-- 1. Extend emergency_events with server-authoritative lifecycle state
-- Update guard function first so any existing-row lifecycle backfill runs safely
CREATE OR REPLACE FUNCTION public.guard_emergency_events_caregiver_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT := COALESCE(NULLIF(current_setting('role', true), ''), 'none');
    v_is_service_role BOOLEAN := (v_role = 'service_role');
    v_is_superuser_session BOOLEAN := (v_role IN ('none', 'postgres', 'supabase_admin') AND v_uid IS NULL);
    v_is_owner BOOLEAN := (v_uid IS NOT NULL AND v_uid = OLD.owner_user_id);
BEGIN
    -- SECURITY DEFINER triggers always have current_user = function owner (postgres),
    -- so we MUST inspect current_setting('role', true) and auth.uid() rather than current_user.
    IF v_is_service_role OR v_is_superuser_session THEN
        RETURN NEW;
    END IF;

    -- Non-owners must NEVER alter ownership or source identity fields (even if lifecycle GUC is set)
    IF NOT v_is_owner AND (
        NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
        OR NEW.device_id IS DISTINCT FROM OLD.device_id
        OR NEW.is_test IS DISTINCT FROM OLD.is_test
        OR NEW.source IS DISTINCT FROM OLD.source
        OR NEW.external_event_id IS DISTINCT FROM OLD.external_event_id
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers cannot alter emergency ownership or metadata fields'
            USING ERRCODE = '42501';
    END IF;

    IF v_is_owner THEN
        RETURN NEW;
    END IF;

    IF OLD.is_test = true OR OLD.source = 'test' THEN
        RAISE EXCEPTION 'FORBIDDEN: Test events are isolated from caregiver updates'
            USING ERRCODE = '42501';
    END IF;

    -- Scoped bypass strictly for internal RPCs (e.g. acknowledge_emergency_synchronized)
    IF COALESCE(current_setting('wsg.allow_lifecycle_transition', true), '') = 'on' THEN
        IF NEW.status NOT IN ('acknowledged', 'responding')
           OR COALESCE(NEW.lifecycle_state, '') NOT IN ('ACKNOWLEDGED', 'RESPONDING') THEN
            RAISE EXCEPTION 'FORBIDDEN: Caregivers may only acknowledge or respond to real emergencies'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.status IS DISTINCT FROM 'acknowledged' THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers may only acknowledge real emergencies'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.lifecycle_state IS DISTINCT FROM OLD.lifecycle_state
       AND NEW.lifecycle_state NOT IN ('ACKNOWLEDGED', 'RESPONDING') THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers cannot set arbitrary lifecycle states'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

-- Harden caregiver emergency_events UPDATE RLS policy in depth so RLS WITH CHECK also prevents ownership tampering
DROP POLICY IF EXISTS "Active enabled caregivers can acknowledge real owner emergencies" ON public.emergency_events;
CREATE POLICY "Active enabled caregivers can acknowledge real owner emergencies"
    ON public.emergency_events FOR UPDATE TO authenticated
    USING (
        COALESCE(is_test, false) = false
        AND source <> 'test'
        AND EXISTS (
            SELECT 1
            FROM public.trusted_contact_users tcu
            JOIN public.emergency_contacts ec ON ec.id = tcu.contact_id
            WHERE ec.owner_user_id = emergency_events.owner_user_id
              AND tcu.contact_user_id = auth.uid()
              AND tcu.status = 'active'
              AND ec.is_enabled = true
        )
    )
    WITH CHECK (
        status = 'acknowledged'
        AND COALESCE(is_test, false) = false
        AND source <> 'test'
        AND EXISTS (
            SELECT 1
            FROM public.trusted_contact_users tcu
            JOIN public.emergency_contacts ec ON ec.id = tcu.contact_id
            WHERE ec.owner_user_id = emergency_events.owner_user_id
              AND tcu.contact_user_id = auth.uid()
              AND tcu.status = 'active'
              AND ec.is_enabled = true
        )
        AND (
            device_id IS NULL
            OR EXISTS (
                SELECT 1 FROM public.devices d
                WHERE d.id = emergency_events.device_id
                  AND d.owner_user_id = emergency_events.owner_user_id
            )
        )
    );

ALTER TABLE public.emergency_events
    ADD COLUMN IF NOT EXISTS lifecycle_state TEXT NOT NULL DEFAULT 'PERSISTED';

ALTER TABLE public.emergency_events
    DROP CONSTRAINT IF EXISTS emergency_events_lifecycle_state_check,
    ADD CONSTRAINT emergency_events_lifecycle_state_check CHECK (
        lifecycle_state IN (
            'DETECTED',
            'PERSISTED',
            'NOTIFICATION_QUEUED',
            'DISPATCHING',
            'AWAITING_ACKNOWLEDGEMENT',
            'ACKNOWLEDGED',
            'RESPONDING',
            'ESCALATING',
            'RESOLVED',
            'CANCELLED'
        )
    );

-- Backfill lifecycle_state cleanly from existing status values
DO $$
BEGIN
    PERFORM set_config('wsg.allow_lifecycle_transition', 'on', true);
    UPDATE public.emergency_events
    SET lifecycle_state = CASE lower(COALESCE(status, 'active'))
        WHEN 'detected' THEN 'DETECTED'
        WHEN 'escalating' THEN 'ESCALATING'
        WHEN 'acknowledged' THEN 'ACKNOWLEDGED'
        WHEN 'responding' THEN 'RESPONDING'
        WHEN 'resolved' THEN 'RESOLVED'
        WHEN 'cancelled' THEN 'CANCELLED'
        ELSE 'AWAITING_ACKNOWLEDGEMENT'
    END
    WHERE lifecycle_state = 'PERSISTED';
    PERFORM set_config('wsg.allow_lifecycle_transition', 'off', true);
END $$;

-- Also ensure status constraint allows 'responding' cleanly alongside existing values
DO $$
DECLARE
    v_ev_con RECORD;
BEGIN
    FOR v_ev_con IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.emergency_events'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%''detected''%'
          AND pg_get_constraintdef(c.oid) NOT LIKE '%lifecycle_state%'
    LOOP
        EXECUTE format('ALTER TABLE public.emergency_events DROP CONSTRAINT %I', v_ev_con.conname);
    END LOOP;
END $$;

ALTER TABLE public.emergency_events
    DROP CONSTRAINT IF EXISTS emergency_events_status_v4_check,
    ADD CONSTRAINT emergency_events_status_v4_check CHECK (
        status IN (
            'detected',
            'active',
            'acknowledged',
            'responding',
            'escalating',
            'resolved',
            'cancelled',
            'failed'
        )
    );

-- 2. Emergency Lifecycle Audit Table (append-only state transition log)
CREATE TABLE IF NOT EXISTS public.emergency_lifecycle_audit (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emergency_event_id UUID NOT NULL REFERENCES public.emergency_events(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    from_state TEXT,
    to_state TEXT NOT NULL CHECK (
        to_state IN (
            'DETECTED',
            'PERSISTED',
            'NOTIFICATION_QUEUED',
            'DISPATCHING',
            'AWAITING_ACKNOWLEDGEMENT',
            'ACKNOWLEDGED',
            'RESPONDING',
            'ESCALATING',
            'RESOLVED',
            'CANCELLED'
        )
    ),
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    actor_role TEXT NOT NULL DEFAULT 'system' CHECK (actor_role IN ('device', 'owner', 'caregiver', 'system', 'worker')),
    reason TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergency_lifecycle_audit_event
    ON public.emergency_lifecycle_audit(emergency_event_id, created_at ASC);

ALTER TABLE public.emergency_lifecycle_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authorized users can read emergency_lifecycle_audit" ON public.emergency_lifecycle_audit;
CREATE POLICY "Authorized users can read emergency_lifecycle_audit"
    ON public.emergency_lifecycle_audit FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.emergency_events ee
            JOIN public.devices d ON d.id = ee.device_id
            WHERE ee.id = emergency_lifecycle_audit.emergency_event_id
              AND (
                  d.owner_user_id = auth.uid()
                  OR (COALESCE(ee.is_test, false) = false AND public.is_device_caregiver(d.id))
              )
        )
    );

DROP POLICY IF EXISTS "Service role full access on emergency_lifecycle_audit" ON public.emergency_lifecycle_audit;
CREATE POLICY "Service role full access on emergency_lifecycle_audit"
    ON public.emergency_lifecycle_audit FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.emergency_lifecycle_audit FROM PUBLIC, anon;
GRANT SELECT ON public.emergency_lifecycle_audit TO authenticated;

-- 3. Valid Lifecycle State Transition Enforcer (with scoped trigger guard for system/worker transitions)
CREATE OR REPLACE FUNCTION public.transition_emergency_lifecycle(
    p_event_id UUID,
    p_to_state TEXT,
    p_actor_user_id UUID DEFAULT NULL,
    p_actor_role TEXT DEFAULT 'system',
    p_reason TEXT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_ev public.emergency_events%ROWTYPE;
    v_from TEXT;
    v_target TEXT := upper(trim(COALESCE(p_to_state, '')));
    v_now TIMESTAMPTZ := now();
    v_valid BOOLEAN := false;
    v_mapped_status TEXT;
BEGIN
    IF v_target = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: p_to_state is required';
    END IF;

    SELECT * INTO v_ev FROM public.emergency_events WHERE id = p_event_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'EVENT_NOT_FOUND');
    END IF;

    v_from := upper(COALESCE(v_ev.lifecycle_state, 'PERSISTED'));

    -- Terminal states cannot be reopened or transitioned to another active/dispatch state
    IF v_from IN ('RESOLVED', 'CANCELLED') THEN
        IF v_from = v_target THEN
            RETURN jsonb_build_object(
                'success', true,
                'idempotent', true,
                'from_state', v_from,
                'to_state', v_target
            );
        END IF;
        RETURN jsonb_build_object(
            'success', false,
            'error', 'INVALID_STATE_TRANSITION',
            'message', format('Cannot transition terminal state %s to %s', v_from, v_target),
            'from_state', v_from,
            'to_state', v_target
        );
    END IF;

    IF v_from = v_target THEN
        v_valid := true;
    ELSIF v_from = 'DETECTED' AND v_target IN ('PERSISTED', 'NOTIFICATION_QUEUED', 'DISPATCHING', 'AWAITING_ACKNOWLEDGEMENT', 'ACKNOWLEDGED', 'RESPONDING', 'CANCELLED', 'RESOLVED') THEN
        v_valid := true;
    ELSIF v_from = 'PERSISTED' AND v_target IN ('NOTIFICATION_QUEUED', 'DISPATCHING', 'AWAITING_ACKNOWLEDGEMENT', 'ACKNOWLEDGED', 'RESPONDING', 'ESCALATING', 'CANCELLED', 'RESOLVED') THEN
        v_valid := true;
    ELSIF v_from = 'NOTIFICATION_QUEUED' AND v_target IN ('DISPATCHING', 'AWAITING_ACKNOWLEDGEMENT', 'ACKNOWLEDGED', 'RESPONDING', 'ESCALATING', 'CANCELLED', 'RESOLVED') THEN
        v_valid := true;
    ELSIF v_from = 'DISPATCHING' AND v_target IN ('AWAITING_ACKNOWLEDGEMENT', 'ACKNOWLEDGED', 'RESPONDING', 'ESCALATING', 'CANCELLED', 'RESOLVED') THEN
        v_valid := true;
    ELSIF v_from = 'AWAITING_ACKNOWLEDGEMENT' AND v_target IN ('ACKNOWLEDGED', 'RESPONDING', 'ESCALATING', 'CANCELLED', 'RESOLVED') THEN
        v_valid := true;
    ELSIF v_from = 'ESCALATING' AND v_target IN ('ACKNOWLEDGED', 'RESPONDING', 'CANCELLED', 'RESOLVED') THEN
        v_valid := true;
    ELSIF v_from = 'ACKNOWLEDGED' AND v_target IN ('RESPONDING', 'ESCALATING', 'RESOLVED', 'CANCELLED') THEN
        v_valid := true;
    ELSIF v_from = 'RESPONDING' AND v_target IN ('ESCALATING', 'RESOLVED', 'CANCELLED') THEN
        v_valid := true;
    END IF;

    IF NOT v_valid THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'INVALID_STATE_TRANSITION',
            'message', format('Invalid transition from %s to %s', v_from, v_target),
            'from_state', v_from,
            'to_state', v_target
        );
    END IF;

    v_mapped_status := CASE v_target
        WHEN 'DETECTED' THEN 'detected'
        WHEN 'ESCALATING' THEN 'escalating'
        WHEN 'ACKNOWLEDGED' THEN 'acknowledged'
        WHEN 'RESPONDING' THEN 'responding'
        WHEN 'RESOLVED' THEN 'resolved'
        WHEN 'CANCELLED' THEN 'cancelled'
        ELSE 'active'
    END;

    PERFORM set_config('wsg.allow_lifecycle_transition', 'on', true);
    UPDATE public.emergency_events
    SET lifecycle_state = v_target,
        status = v_mapped_status,
        resolved_at = CASE WHEN v_target = 'RESOLVED' THEN COALESCE(resolved_at, v_now) ELSE resolved_at END,
        acknowledged_at = CASE WHEN v_target IN ('ACKNOWLEDGED', 'RESPONDING') THEN COALESCE(acknowledged_at, v_now) ELSE acknowledged_at END,
        updated_at = v_now
    WHERE id = v_ev.id;
    PERFORM set_config('wsg.allow_lifecycle_transition', 'off', true);

    INSERT INTO public.emergency_lifecycle_audit (
        emergency_event_id, device_id, from_state, to_state, actor_user_id, actor_role, reason, metadata, created_at
    ) VALUES (
        v_ev.id,
        v_ev.device_id,
        v_from,
        v_target,
        p_actor_user_id,
        CASE WHEN p_actor_role IN ('device', 'owner', 'caregiver', 'system', 'worker') THEN p_actor_role ELSE 'system' END,
        p_reason,
        COALESCE(p_metadata, '{}'::jsonb),
        v_now
    );

    RETURN jsonb_build_object(
        'success', true,
        'idempotent', (v_from = v_target),
        'from_state', v_from,
        'to_state', v_target,
        'status', v_mapped_status,
        'updated_at', v_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.transition_emergency_lifecycle(UUID, TEXT, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_emergency_lifecycle(UUID, TEXT, UUID, TEXT, TEXT, JSONB) TO service_role;

-- 4. Extend Durable emergency_notification_outbox + emergency_notifications + Delivery Attempts
ALTER TABLE public.emergency_notification_outbox
    ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'expo_push',
    ADD COLUMN IF NOT EXISTS escalation_step INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS lease_owner TEXT,
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 6,
    ADD COLUMN IF NOT EXISTS failure_classification TEXT,
    ADD COLUMN IF NOT EXISTS provider_ticket_id TEXT,
    ADD COLUMN IF NOT EXISTS provider_receipt_status TEXT,
    ADD COLUMN IF NOT EXISTS receipt_checked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS dead_letter_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '6 hours');

DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.emergency_notification_outbox'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%dead_letter%'
    LOOP
        EXECUTE format('ALTER TABLE public.emergency_notification_outbox DROP CONSTRAINT %I', v_con.conname);
    END LOOP;
END $$;

ALTER TABLE public.emergency_notification_outbox
    DROP CONSTRAINT IF EXISTS emergency_notification_outbox_channel_check,
    ADD CONSTRAINT emergency_notification_outbox_channel_check CHECK (
        channel IN ('expo_push', 'android_native', 'email_fallback', 'sms', 'voice_call')
    ),
    DROP CONSTRAINT IF EXISTS emergency_notification_outbox_status_v4_check,
    ADD CONSTRAINT emergency_notification_outbox_status_v4_check CHECK (
        status IN (
            'queued',
            'pending',
            'dispatching',
            'processing',
            'provider_accepted',
            'provider_rejected',
            'delivery_receipt_ok',
            'retrying',
            'sent',
            'failed',
            'dead_letter',
            'cancelled',
            'expired'
        )
    ),
    DROP CONSTRAINT IF EXISTS emergency_notification_outbox_failure_class_check,
    ADD CONSTRAINT emergency_notification_outbox_failure_class_check CHECK (
        failure_classification IS NULL OR failure_classification IN (
            'transient',
            'permanent',
            'invalid_token',
            'unauthorized',
            'timeout',
            'expired'
        )
    );

CREATE INDEX IF NOT EXISTS idx_emergency_outbox_claimable
    ON public.emergency_notification_outbox(status, next_attempt_at ASC)
    WHERE status IN ('queued', 'pending', 'retrying', 'failed', 'provider_accepted');

CREATE INDEX IF NOT EXISTS idx_emergency_outbox_lease_recovery
    ON public.emergency_notification_outbox(status, lease_expires_at)
    WHERE status IN ('processing', 'dispatching');

-- Update emergency_notifications status CHECK cleanly to distinguish transport/receipt/human ACK
DO $$
DECLARE
    v_ncon RECORD;
BEGIN
    FOR v_ncon IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.emergency_notifications'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%status%delivered%'
    LOOP
        EXECUTE format('ALTER TABLE public.emergency_notifications DROP CONSTRAINT %I', v_ncon.conname);
    END LOOP;
END $$;

ALTER TABLE public.emergency_notifications
    DROP CONSTRAINT IF EXISTS emergency_notifications_status_v4_check,
    ADD CONSTRAINT emergency_notifications_status_v4_check CHECK (
        status IN (
            'queued',
            'pending',
            'sent',
            'provider_accepted',
            'provider_rejected',
            'delivery_receipt_ok',
            'delivered',
            'device_acknowledged',
            'human_acknowledged',
            'opened',
            'retrying',
            'failed'
        )
    ),
    DROP CONSTRAINT IF EXISTS emergency_notifications_type_v4_check;

DO $$
DECLARE
    v_tcon RECORD;
BEGIN
    FOR v_tcon IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.emergency_notifications'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%notification_type%'
    LOOP
        EXECUTE format('ALTER TABLE public.emergency_notifications DROP CONSTRAINT %I', v_tcon.conname);
    END LOOP;
END $$;

ALTER TABLE public.emergency_notifications
    ADD CONSTRAINT emergency_notifications_type_v4_check CHECK (
        notification_type IN ('push', 'expo_push', 'android_native', 'email_fallback', 'sms', 'voice_call')
    );

-- Append-only notification attempt log (for audit, receipts & failure diagnostics)
CREATE TABLE IF NOT EXISTS public.emergency_delivery_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    outbox_id UUID REFERENCES public.emergency_notification_outbox(id) ON DELETE CASCADE,
    emergency_event_id UUID NOT NULL REFERENCES public.emergency_events(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    recipient_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    channel TEXT NOT NULL DEFAULT 'expo_push' CHECK (channel IN ('expo_push', 'android_native', 'email_fallback', 'sms', 'voice_call')),
    attempt_no INTEGER NOT NULL DEFAULT 1,
    delivery_status TEXT NOT NULL CHECK (
        delivery_status IN (
            'queued',
            'dispatching',
            'provider_accepted',
            'provider_rejected',
            'delivery_receipt_ok',
            'device_acknowledged',
            'human_acknowledged',
            'retrying',
            'failed',
            'dead_letter',
            'cancelled',
            'expired'
        )
    ),
    failure_classification TEXT CHECK (
        failure_classification IS NULL OR failure_classification IN (
            'transient',
            'permanent',
            'invalid_token',
            'unauthorized',
            'timeout',
            'expired'
        )
    ),
    provider_ticket_id TEXT,
    provider_receipt_id TEXT,
    error_code TEXT,
    error_message TEXT,
    latency_ms INTEGER,
    attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergency_delivery_attempts_event
    ON public.emergency_delivery_attempts(emergency_event_id, attempted_at DESC);

ALTER TABLE public.emergency_delivery_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authorized users can view emergency_delivery_attempts" ON public.emergency_delivery_attempts;
CREATE POLICY "Authorized users can view emergency_delivery_attempts"
    ON public.emergency_delivery_attempts FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.emergency_events ee
            JOIN public.devices d ON d.id = ee.device_id
            WHERE ee.id = emergency_delivery_attempts.emergency_event_id
              AND (
                  d.owner_user_id = auth.uid()
                  OR (COALESCE(ee.is_test, false) = false AND public.is_device_caregiver(d.id))
              )
        )
    );

DROP POLICY IF EXISTS "Service role full access on emergency_delivery_attempts" ON public.emergency_delivery_attempts;
CREATE POLICY "Service role full access on emergency_delivery_attempts"
    ON public.emergency_delivery_attempts FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.emergency_delivery_attempts FROM PUBLIC, anon;
GRANT SELECT ON public.emergency_delivery_attempts TO authenticated;

-- 5. Durable Server-Side Escalation Schedule Table
CREATE TABLE IF NOT EXISTS public.emergency_escalations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emergency_event_id UUID UNIQUE NOT NULL REFERENCES public.emergency_events(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (
        status IN (
            'scheduled',
            'escalating',
            'completed',
            'halted_acknowledged',
            'halted_resolved',
            'cancelled',
            'disabled',
            'isolated_test'
        )
    ),
    delay_seconds INTEGER NOT NULL DEFAULT 30 CHECK (delay_seconds >= 10 AND delay_seconds <= 300),
    strategy TEXT NOT NULL DEFAULT 'all' CHECK (strategy IN ('all', 'priority')),
    current_step INTEGER NOT NULL DEFAULT 0,
    max_steps INTEGER NOT NULL DEFAULT 3,
    next_escalation_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    last_escalated_at TIMESTAMPTZ,
    halt_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emergency_escalations_due
    ON public.emergency_escalations(status, next_escalation_at ASC)
    WHERE status IN ('scheduled', 'escalating');

ALTER TABLE public.emergency_escalations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authorized users can view emergency_escalations" ON public.emergency_escalations;
CREATE POLICY "Authorized users can view emergency_escalations"
    ON public.emergency_escalations FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.emergency_events ee
            JOIN public.devices d ON d.id = ee.device_id
            WHERE ee.id = emergency_escalations.emergency_event_id
              AND (
                  d.owner_user_id = auth.uid()
                  OR (COALESCE(ee.is_test, false) = false AND public.is_device_caregiver(d.id))
              )
        )
    );

DROP POLICY IF EXISTS "Service role full access on emergency_escalations" ON public.emergency_escalations;
CREATE POLICY "Service role full access on emergency_escalations"
    ON public.emergency_escalations FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.emergency_escalations FROM PUBLIC, anon;
GRANT SELECT ON public.emergency_escalations TO authenticated;

-- 6. Upgrade ingest_emergency_atomic for Phase 4 (lifecycle audit + durable escalation + strict revocation exclusion)
CREATE OR REPLACE FUNCTION public.ingest_emergency_atomic(
    p_event_uuid UUID,
    p_device_id TEXT,
    p_owner_user_id UUID,
    p_external_event_id TEXT,
    p_event_type TEXT,
    p_severity TEXT,
    p_source TEXT,
    p_trigger TEXT,
    p_is_test BOOLEAN,
    p_detected_at TIMESTAMPTZ,
    p_server_received_at TIMESTAMPTZ,
    p_hardware_timestamp_raw TEXT,
    p_hardware_uptime_sec BIGINT,
    p_location_lat DOUBLE PRECISION,
    p_location_lng DOUBLE PRECISION,
    p_location_shared BOOLEAN,
    p_metadata JSONB,
    p_push_title TEXT,
    p_push_body TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_existing public.emergency_events%ROWTYPE;
    v_effective_ext_id TEXT := trim(COALESCE(p_external_event_id, ''));
    v_now_ms BIGINT := floor(extract(epoch FROM p_server_received_at) * 1000);
    v_is_reboot_collision BOOLEAN := false;
    v_notify_owner BOOLEAN := true;
    v_auto_esc BOOLEAN := true;
    v_esc_delay INTEGER := 30;
    v_esc_strategy TEXT := 'all';
    v_outbox_jobs JSONB := '[]'::jsonb;
    v_initial_lifecycle TEXT := 'PERSISTED';
    v_esc_status TEXT;
    v_rec RECORD;
BEGIN
    IF v_effective_ext_id = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: external_event_id is required';
    END IF;

    PERFORM 1 FROM public.devices WHERE id = p_device_id FOR SHARE;

    SELECT * INTO v_existing
    FROM public.emergency_events
    WHERE device_id = p_device_id
      AND external_event_id = v_effective_ext_id
    FOR UPDATE;

    IF FOUND THEN
        IF lower(v_existing.status) IN ('resolved', 'cancelled')
           AND p_hardware_uptime_sec IS NOT NULL
           AND v_existing.hardware_uptime_sec IS NOT NULL
           AND p_hardware_uptime_sec < v_existing.hardware_uptime_sec
           AND extract(epoch FROM (p_server_received_at - COALESCE(v_existing.server_received_at, v_existing.detected_at))) > 60 THEN
            v_is_reboot_collision := true;
            v_effective_ext_id := left(v_effective_ext_id, 96) || '#reboot-' || v_now_ms::text;
        ELSE
            RETURN jsonb_build_object(
                'duplicate', true,
                'event_uuid', v_existing.id,
                'external_event_id', v_existing.external_event_id,
                'detected_at', v_existing.detected_at,
                'lifecycle_state', v_existing.lifecycle_state,
                'outbox_jobs', '[]'::jsonb
            );
        END IF;
    END IF;

    INSERT INTO public.emergency_events (
        id, owner_user_id, device_id, external_event_id, event_type, severity,
        status, lifecycle_state, detected_at, server_received_at, hardware_timestamp_raw,
        hardware_uptime_sec, source, trigger, is_test, location_lat, location_lng,
        location_shared, metadata, created_at, updated_at
    ) VALUES (
        p_event_uuid, p_owner_user_id, p_device_id, v_effective_ext_id, p_event_type, p_severity,
        'active', 'PERSISTED', p_detected_at, p_server_received_at, p_hardware_timestamp_raw,
        p_hardware_uptime_sec, p_source, p_trigger, COALESCE(p_is_test, false), p_location_lat, p_location_lng,
        COALESCE(p_location_shared, false),
        COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('reboot_disambiguated', v_is_reboot_collision),
        p_server_received_at, p_server_received_at
    );

    INSERT INTO public.emergencies (
        device_id, owner_user_id, external_event_id, emergency_event_uuid,
        trigger, status, is_test, resolved, event_time, hardware_uptime_sec, created_at
    ) VALUES (
        p_device_id, p_owner_user_id, v_effective_ext_id, p_event_uuid,
        p_trigger, 'ACTIVE', COALESCE(p_is_test, false), false, p_detected_at, p_hardware_uptime_sec, p_server_received_at
    )
    ON CONFLICT (device_id, external_event_id) WHERE (device_id IS NOT NULL AND external_event_id IS NOT NULL)
    DO NOTHING;

    SELECT
        COALESCE(es.notify_owner, true),
        COALESCE(es.automatic_escalation_enabled, true),
        GREATEST(10, LEAST(300, COALESCE(es.escalation_delay_seconds, 30))),
        CASE WHEN es.escalation_strategy = 'priority' THEN 'priority' ELSE 'all' END
    INTO v_notify_owner, v_auto_esc, v_esc_delay, v_esc_strategy
    FROM public.emergency_settings es
    WHERE es.user_id = p_owner_user_id;

    IF NOT FOUND THEN
        v_notify_owner := true;
        v_auto_esc := true;
        v_esc_delay := 30;
        v_esc_strategy := 'all';
    END IF;

    -- Enqueue durable push outbox jobs for currently authorized recipients (excluding revoked caregivers!)
    FOR v_rec IN
        WITH revoked_cg AS (
            SELECT dc.caregiver_user_id AS uid
            FROM public.device_caregivers dc
            WHERE dc.device_id = p_device_id
              AND dc.owner_user_id = p_owner_user_id
              AND dc.status <> 'active'
        ),
        authorized_users AS (
            SELECT p_owner_user_id AS uid WHERE COALESCE(v_notify_owner, true) = true
            UNION
            SELECT dc.caregiver_user_id AS uid
            FROM public.device_caregivers dc
            WHERE COALESCE(p_is_test, false) = false
              AND dc.device_id = p_device_id
              AND dc.owner_user_id = p_owner_user_id
              AND dc.status = 'active'
            UNION
            SELECT tcu.contact_user_id AS uid
            FROM public.emergency_contacts ec
            JOIN public.trusted_contact_users tcu ON tcu.contact_id = ec.id
            WHERE COALESCE(p_is_test, false) = false
              AND ec.owner_user_id = p_owner_user_id
              AND ec.is_enabled = true
              AND tcu.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM revoked_cg rc WHERE rc.uid = tcu.contact_user_id)
            UNION
            SELECT tc.contact_user_id AS uid
            FROM public.trusted_contacts tc
            WHERE COALESCE(p_is_test, false) = false
              AND tc.device_id = p_device_id
              AND tc.owner_user_id = p_owner_user_id
              AND tc.status = 'accepted'
              AND tc.contact_user_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM revoked_cg rc WHERE rc.uid = tc.contact_user_id)
        ),
        tokens AS (
            SELECT DISTINCT ON (nd.push_token)
                nd.user_id,
                nd.push_token
            FROM public.notification_devices nd
            JOIN authorized_users au ON au.uid = nd.user_id
            WHERE nd.is_active = true
              AND (nd.push_token LIKE 'ExponentPushToken[%' OR nd.push_token LIKE 'ExpoPushToken[%')
            UNION
            SELECT DISTINCT ON (dpt.push_token)
                dpt.user_id::uuid AS user_id,
                dpt.push_token
            FROM public.device_push_tokens dpt
            JOIN authorized_users au ON au.uid::text = dpt.user_id::text
            WHERE dpt.device_id = p_device_id
              AND dpt.active = true
              AND (dpt.push_token LIKE 'ExponentPushToken[%' OR dpt.push_token LIKE 'ExpoPushToken[%')
        ),
        inserted_outbox AS (
            INSERT INTO public.emergency_notification_outbox (
                emergency_event_id, device_id, recipient_user_id, push_token, channel,
                escalation_step, payload, status, attempts, next_attempt_at, expires_at
            )
            SELECT
                p_event_uuid,
                p_device_id,
                t.user_id,
                t.push_token,
                'expo_push',
                0,
                jsonb_build_object(
                    'title', p_push_title,
                    'body', p_push_body,
                    'eventId', p_event_uuid,
                    'externalEventId', v_effective_ext_id,
                    'deviceId', p_device_id,
                    'trigger', p_trigger,
                    'isTest', COALESCE(p_is_test, false)
                ),
                'queued',
                0,
                p_server_received_at,
                p_server_received_at + interval '6 hours'
            FROM tokens t
            ON CONFLICT (emergency_event_id, recipient_user_id, push_token) DO NOTHING
            RETURNING id, recipient_user_id, push_token
        )
        SELECT * FROM inserted_outbox
    LOOP
        v_outbox_jobs := v_outbox_jobs || jsonb_build_object(
            'outbox_id', v_rec.id,
            'user_id', v_rec.recipient_user_id,
            'push_token', v_rec.push_token
        );
    END LOOP;

    IF jsonb_array_length(v_outbox_jobs) > 0 THEN
        v_initial_lifecycle := 'NOTIFICATION_QUEUED';
        PERFORM set_config('wsg.allow_lifecycle_transition', 'on', true);
        UPDATE public.emergency_events
        SET lifecycle_state = 'NOTIFICATION_QUEUED', updated_at = p_server_received_at
        WHERE id = p_event_uuid;
        PERFORM set_config('wsg.allow_lifecycle_transition', 'off', true);
    END IF;

    -- Record DETECTED -> PERSISTED (-> NOTIFICATION_QUEUED) audit trail
    INSERT INTO public.emergency_lifecycle_audit (
        emergency_event_id, device_id, from_state, to_state, actor_role, reason, created_at
    ) VALUES (
        p_event_uuid, p_device_id, 'DETECTED', 'PERSISTED', 'device', 'Device event authenticated and persisted atomically', p_detected_at
    );

    IF v_initial_lifecycle = 'NOTIFICATION_QUEUED' THEN
        INSERT INTO public.emergency_lifecycle_audit (
            emergency_event_id, device_id, from_state, to_state, actor_role, reason, created_at
        ) VALUES (
            p_event_uuid, p_device_id, 'PERSISTED', 'NOTIFICATION_QUEUED', 'system', 'Queued durable recipient notification jobs', p_server_received_at
        );
    END IF;

    -- Schedule durable server-side escalation independently of mobile JS timers
    v_esc_status := CASE
        WHEN COALESCE(p_is_test, false) = true THEN 'isolated_test'
        WHEN v_auto_esc = false THEN 'disabled'
        ELSE 'scheduled'
    END;

    INSERT INTO public.emergency_escalations (
        emergency_event_id, device_id, owner_user_id, status, delay_seconds, strategy,
        current_step, next_escalation_at, created_at, updated_at
    ) VALUES (
        p_event_uuid,
        p_device_id,
        p_owner_user_id,
        v_esc_status,
        v_esc_delay,
        v_esc_strategy,
        0,
        p_server_received_at + make_interval(secs => v_esc_delay),
        p_server_received_at,
        p_server_received_at
    )
    ON CONFLICT (emergency_event_id) DO NOTHING;

    RETURN jsonb_build_object(
        'duplicate', false,
        'reboot_disambiguated', v_is_reboot_collision,
        'event_uuid', p_event_uuid,
        'external_event_id', v_effective_ext_id,
        'detected_at', p_detected_at,
        'lifecycle_state', v_initial_lifecycle,
        'escalation_status', v_esc_status,
        'next_escalation_at', p_server_received_at + make_interval(secs => v_esc_delay),
        'outbox_jobs', v_outbox_jobs
    );
END;
$$;

-- 7. Crash-Recoverable Outbox Claim RPC (checks current authorization + recovers stale leases!)
CREATE OR REPLACE FUNCTION public.claim_emergency_outbox_jobs(
    p_worker_id TEXT,
    p_limit INTEGER DEFAULT 25,
    p_lease_seconds INTEGER DEFAULT 45,
    p_now TIMESTAMPTZ DEFAULT now()
)
RETURNS TABLE (
    outbox_id UUID,
    emergency_event_id UUID,
    device_id TEXT,
    recipient_user_id UUID,
    push_token TEXT,
    channel TEXT,
    escalation_step INTEGER,
    payload JSONB,
    attempts INTEGER,
    max_attempts INTEGER,
    status TEXT,
    provider_ticket_id TEXT,
    owner_user_id UUID,
    event_lifecycle_state TEXT,
    is_test BOOLEAN,
    recovered_from_crash BOOLEAN,
    authorization_valid BOOLEAN,
    skip_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
    v_lease_until TIMESTAMPTZ := p_now + make_interval(secs => GREATEST(10, LEAST(300, p_lease_seconds)));
BEGIN
    -- Expire jobs past their TTL first
    UPDATE public.emergency_notification_outbox o
    SET status = 'expired',
        failure_classification = 'expired',
        dead_letter_at = COALESCE(o.dead_letter_at, p_now),
        last_error = COALESCE(o.last_error, 'Notification job expired past safety TTL'),
        updated_at = p_now
    WHERE o.status IN ('queued', 'pending', 'retrying', 'failed')
      AND o.expires_at < p_now;

    RETURN QUERY
    WITH claimable AS (
        SELECT o.id,
               (o.status IN ('processing', 'dispatching') AND o.lease_expires_at < p_now) AS was_stale_lease
        FROM public.emergency_notification_outbox o
        WHERE (
            (o.status IN ('queued', 'pending', 'retrying', 'failed', 'provider_accepted') AND o.next_attempt_at <= p_now)
            OR (o.status IN ('processing', 'dispatching') AND o.lease_expires_at < p_now)
        )
        ORDER BY o.next_attempt_at ASC, o.created_at ASC
        LIMIT GREATEST(1, LEAST(100, p_limit))
        FOR UPDATE OF o SKIP LOCKED
    ),
    updated AS (
        UPDATE public.emergency_notification_outbox o
        SET status = CASE WHEN o.status = 'provider_accepted' THEN 'provider_accepted' ELSE 'dispatching' END,
            lease_owner = p_worker_id,
            lease_expires_at = v_lease_until,
            locked_at = p_now,
            updated_at = p_now
        FROM claimable c
        WHERE o.id = c.id
        RETURNING o.*, c.was_stale_lease
    )
    SELECT
        u.id AS outbox_id,
        u.emergency_event_id,
        u.device_id,
        u.recipient_user_id,
        u.push_token,
        u.channel,
        u.escalation_step,
        u.payload,
        u.attempts,
        u.max_attempts,
        u.status,
        u.provider_ticket_id,
        d.owner_user_id,
        ee.lifecycle_state AS event_lifecycle_state,
        COALESCE(ee.is_test, false) AS is_test,
        u.was_stale_lease AS recovered_from_crash,
        (
            d.owner_user_id IS NOT NULL
            AND upper(COALESCE(ee.lifecycle_state, 'PERSISTED')) NOT IN ('RESOLVED', 'CANCELLED')
            AND (
                u.recipient_user_id = d.owner_user_id
                OR (
                    COALESCE(ee.is_test, false) = false
                    AND EXISTS (
                        SELECT 1 FROM public.device_caregivers dc
                        WHERE dc.device_id = d.id
                          AND dc.owner_user_id = d.owner_user_id
                          AND dc.caregiver_user_id = u.recipient_user_id
                          AND dc.status = 'active'
                    )
                )
                OR (
                    COALESCE(ee.is_test, false) = false
                    AND NOT EXISTS (
                        SELECT 1 FROM public.device_caregivers dc2
                        WHERE dc2.device_id = d.id
                          AND dc2.owner_user_id = d.owner_user_id
                          AND dc2.caregiver_user_id = u.recipient_user_id
                          AND dc2.status <> 'active'
                    )
                    AND EXISTS (
                        SELECT 1 FROM public.trusted_contacts tc
                        WHERE tc.device_id = d.id
                          AND tc.owner_user_id = d.owner_user_id
                          AND tc.contact_user_id = u.recipient_user_id
                          AND tc.status = 'accepted'
                    )
                )
            )
            AND (
                u.channel <> 'expo_push'
                OR EXISTS (
                    SELECT 1 FROM public.notification_devices nd
                    WHERE nd.user_id = u.recipient_user_id AND nd.push_token = u.push_token AND nd.is_active = true
                )
                OR EXISTS (
                    SELECT 1 FROM public.device_push_tokens dpt
                    WHERE dpt.device_id = d.id AND dpt.user_id::text = u.recipient_user_id::text AND dpt.push_token = u.push_token AND dpt.active = true
                )
            )
        ) AS authorization_valid,
        CASE
            WHEN d.owner_user_id IS NULL THEN 'device_unclaimed'
            WHEN upper(COALESCE(ee.lifecycle_state, 'PERSISTED')) IN ('RESOLVED', 'CANCELLED') THEN 'incident_closed'
            ELSE NULL
        END AS skip_reason
    FROM updated u
    JOIN public.emergency_events ee ON ee.id = u.emergency_event_id
    JOIN public.devices d ON d.id = u.device_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_emergency_outbox_jobs(TEXT, INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_emergency_outbox_jobs(TEXT, INTEGER, INTEGER, TIMESTAMPTZ) TO service_role;

-- 8. Reconcile Outbox Attempt & Deactivate Obsolete/Invalid Tokens
CREATE OR REPLACE FUNCTION public.reconcile_emergency_outbox_attempt(
    p_outbox_id UUID,
    p_outcome TEXT, -- 'provider_accepted' | 'delivery_receipt_ok' | 'transient_error' | 'timeout' | 'invalid_token' | 'permanent_error' | 'cancelled'
    p_provider_ticket_id TEXT DEFAULT NULL,
    p_error_code TEXT DEFAULT NULL,
    p_error_message TEXT DEFAULT NULL,
    p_latency_ms INTEGER DEFAULT NULL,
    p_now TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row public.emergency_notification_outbox%ROWTYPE;
    v_next_attempt_no INTEGER;
    v_backoff_sec INTEGER;
    v_new_status TEXT;
    v_failure_class TEXT := NULL;
    v_notif_status TEXT;
BEGIN
    SELECT * INTO v_row FROM public.emergency_notification_outbox WHERE id = p_outbox_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'OUTBOX_NOT_FOUND');
    END IF;

    v_next_attempt_no := COALESCE(v_row.attempts, 0) + 1;

    IF p_outcome = 'provider_accepted' THEN
        v_new_status := 'provider_accepted';
        v_notif_status := 'provider_accepted';
    ELSIF p_outcome = 'delivery_receipt_ok' THEN
        v_new_status := 'delivery_receipt_ok';
        v_notif_status := 'delivery_receipt_ok';
    ELSIF p_outcome = 'invalid_token' THEN
        v_new_status := 'dead_letter';
        v_failure_class := 'invalid_token';
        v_notif_status := 'provider_rejected';
        -- Deactivate invalidated push token immediately so future alerts skip it cleanly
        UPDATE public.notification_devices SET is_active = false, updated_at = p_now
        WHERE user_id = v_row.recipient_user_id AND push_token = v_row.push_token;
        UPDATE public.device_push_tokens SET active = false, updated_at = p_now
        WHERE user_id::text = v_row.recipient_user_id::text AND push_token = v_row.push_token;
    ELSIF p_outcome = 'cancelled' THEN
        v_new_status := 'cancelled';
        v_failure_class := 'unauthorized';
        v_notif_status := 'failed';
    ELSIF p_outcome = 'permanent_error' OR v_next_attempt_no >= COALESCE(v_row.max_attempts, 6) THEN
        v_new_status := 'dead_letter';
        v_failure_class := CASE WHEN p_outcome = 'timeout' THEN 'timeout' ELSE 'permanent' END;
        v_notif_status := 'failed';
    ELSE
        -- Bounded backoff retry: 10s, 20s, 40s, 80s, 160s, max 300s
        v_backoff_sec := LEAST(300, 10 * power(2, GREATEST(0, v_next_attempt_no - 1))::integer);
        v_new_status := 'retrying';
        v_failure_class := CASE WHEN p_outcome = 'timeout' THEN 'timeout' ELSE 'transient' END;
        v_notif_status := 'retrying';
    END IF;

    UPDATE public.emergency_notification_outbox
    SET status = v_new_status,
        attempts = CASE WHEN p_outcome = 'delivery_receipt_ok' THEN v_row.attempts ELSE v_next_attempt_no END,
        failure_classification = v_failure_class,
        provider_ticket_id = COALESCE(p_provider_ticket_id, provider_ticket_id),
        provider_receipt_status = CASE
            WHEN p_outcome = 'delivery_receipt_ok' THEN 'ok'
            WHEN p_outcome = 'invalid_token' THEN 'DeviceNotRegistered'
            WHEN p_outcome IN ('provider_accepted') THEN 'pending_receipt'
            ELSE provider_receipt_status
        END,
        receipt_checked_at = CASE WHEN p_outcome IN ('delivery_receipt_ok', 'invalid_token') THEN p_now ELSE receipt_checked_at END,
        last_error = left(COALESCE(p_error_message, last_error), 500),
        lease_owner = NULL,
        lease_expires_at = NULL,
        dead_letter_at = CASE WHEN v_new_status IN ('dead_letter', 'expired') THEN COALESCE(dead_letter_at, p_now) ELSE dead_letter_at END,
        next_attempt_at = CASE
            WHEN v_new_status = 'retrying' THEN p_now + make_interval(secs => v_backoff_sec)
            WHEN v_new_status = 'provider_accepted' THEN p_now + interval '20 seconds'
            ELSE p_now
        END,
        updated_at = p_now
    WHERE id = v_row.id;

    INSERT INTO public.emergency_delivery_attempts (
        outbox_id, emergency_event_id, device_id, recipient_user_id, channel,
        attempt_no, delivery_status, failure_classification, provider_ticket_id,
        error_code, error_message, latency_ms, attempted_at
    ) VALUES (
        v_row.id, v_row.emergency_event_id, v_row.device_id, v_row.recipient_user_id, v_row.channel,
        CASE WHEN p_outcome = 'delivery_receipt_ok' THEN GREATEST(1, v_row.attempts) ELSE v_next_attempt_no END,
        v_new_status, v_failure_class, COALESCE(p_provider_ticket_id, v_row.provider_ticket_id),
        p_error_code, left(p_error_message, 300), p_latency_ms, p_now
    );

    -- Upsert or insert notification audit summary without exposing raw push tokens
    INSERT INTO public.emergency_notifications (
        emergency_event_id, recipient_user_id, notification_type, status, provider_message_id,
        sent_at, delivered_at, failed_at, failure_reason
    ) VALUES (
        v_row.emergency_event_id,
        v_row.recipient_user_id,
        v_row.channel,
        v_notif_status,
        COALESCE(p_provider_ticket_id, v_row.provider_ticket_id),
        CASE WHEN p_outcome IN ('provider_accepted', 'delivery_receipt_ok') THEN p_now ELSE NULL END,
        CASE WHEN p_outcome = 'delivery_receipt_ok' THEN p_now ELSE NULL END,
        CASE WHEN v_new_status IN ('dead_letter', 'retrying', 'cancelled') THEN p_now ELSE NULL END,
        left(p_error_message, 300)
    );

    RETURN jsonb_build_object(
        'success', true,
        'outbox_id', v_row.id,
        'status', v_new_status,
        'failure_classification', v_failure_class,
        'attempts', CASE WHEN p_outcome = 'delivery_receipt_ok' THEN v_row.attempts ELSE v_next_attempt_no END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_emergency_outbox_attempt(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_emergency_outbox_attempt(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ) TO service_role;

-- 9. Upgrade acknowledge_emergency_synchronized so responder acknowledgement also updates lifecycle + halts automatic escalation cleanly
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
    v_target_lifecycle TEXT;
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
    v_target_lifecycle := CASE WHEN v_clean_action = 'acknowledged' THEN 'ACKNOWLEDGED' ELSE 'RESPONDING' END;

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

    IF upper(COALESCE(v_ev.lifecycle_state, '')) IN ('RESOLVED', 'CANCELLED')
       OR lower(COALESCE(v_ev.status, '')) IN ('resolved', 'cancelled') THEN
        RETURN jsonb_build_object(
            'success', false,
            'already_closed', true,
            'status', v_ev.status,
            'lifecycle_state', v_ev.lifecycle_state
        );
    END IF;

    v_effective_name := COALESCE(
        NULLIF(trim(COALESCE(p_actor_name, '')), ''),
        (SELECT NULLIF(trim(dc.display_name), '') FROM public.device_caregivers dc
         WHERE dc.device_id = v_dev.id AND dc.caregiver_user_id = v_uid AND dc.status = 'active' LIMIT 1),
        split_part(COALESCE(v_actor_email, 'Responder'), '@', 1)
    );

    -- Preserve compatibility with Phase 2B trigger (caregiver updates keep status='acknowledged' while advancing lifecycle_state)
    PERFORM set_config('wsg.allow_lifecycle_transition', 'on', true);
    UPDATE public.emergency_events
    SET status = CASE WHEN v_is_owner THEN v_clean_action ELSE 'acknowledged' END,
        lifecycle_state = v_target_lifecycle,
        acknowledged_at = COALESCE(acknowledged_at, v_now),
        acknowledged_by = COALESCE(acknowledged_by, v_uid),
        responding_user_id = v_uid,
        responding_actor_name = v_effective_name,
        responding_at = v_now,
        updated_at = v_now
    WHERE id = v_ev.id;
    PERFORM set_config('wsg.allow_lifecycle_transition', 'off', true);

    UPDATE public.emergencies
    SET status = 'ACKNOWLEDGED',
        acknowledged_at = COALESCE(acknowledged_at, v_now),
        acknowledged_by = COALESCE(acknowledged_by, v_uid)
    WHERE emergency_event_uuid = v_ev.id;

    -- Halt unattended server-side escalation because an authorized responder acknowledged
    UPDATE public.emergency_escalations
    SET status = 'halted_acknowledged',
        halt_reason = format('Acknowledged by %s (%s)', v_effective_name, v_role),
        lease_owner = NULL,
        lease_expires_at = NULL,
        updated_at = v_now
    WHERE emergency_event_id = v_ev.id
      AND status IN ('scheduled', 'escalating');

    INSERT INTO public.emergency_lifecycle_audit (
        emergency_event_id, device_id, from_state, to_state, actor_user_id, actor_role, reason, created_at
    ) VALUES (
        v_ev.id, v_dev.id, upper(COALESCE(v_ev.lifecycle_state, 'AWAITING_ACKNOWLEDGEMENT')),
        v_target_lifecycle, v_uid, v_role,
        format('%s marked incident %s', v_effective_name, v_clean_action),
        v_now
    );

    INSERT INTO public.emergency_acknowledgements (
        emergency_event_id, device_id, actor_user_id, actor_name, actor_email, actor_role, action, created_at
    ) VALUES (
        v_ev.id, v_dev.id, v_uid, v_effective_name, v_actor_email, v_role, v_clean_action, v_now
    );

    RETURN jsonb_build_object(
        'success', true,
        'event_id', v_ev.id,
        'status', CASE WHEN v_is_owner THEN v_clean_action ELSE 'acknowledged' END,
        'lifecycle_state', v_target_lifecycle,
        'responding_user_id', v_uid,
        'responding_actor_name', v_effective_name,
        'responding_at', v_now,
        'escalation_halted', true,
        'physical_alarm_silenced', false
    );
END;
$$;

-- 10. Claim Due Server-Side Escalations RPC (crash-recoverable lease!)
CREATE OR REPLACE FUNCTION public.claim_due_emergency_escalations(
    p_worker_id TEXT,
    p_limit INTEGER DEFAULT 20,
    p_lease_seconds INTEGER DEFAULT 45,
    p_now TIMESTAMPTZ DEFAULT now()
)
RETURNS TABLE (
    escalation_id UUID,
    emergency_event_id UUID,
    device_id TEXT,
    owner_user_id UUID,
    status TEXT,
    delay_seconds INTEGER,
    strategy TEXT,
    current_step INTEGER,
    max_steps INTEGER,
    event_lifecycle_state TEXT,
    event_trigger TEXT,
    is_test BOOLEAN,
    detected_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
    v_lease_until TIMESTAMPTZ := p_now + make_interval(secs => GREATEST(10, LEAST(300, p_lease_seconds)));
BEGIN
    RETURN QUERY
    WITH due AS (
        SELECT esc.id
        FROM public.emergency_escalations esc
        WHERE (
            (esc.status IN ('scheduled', 'escalating') AND esc.next_escalation_at <= p_now AND (esc.lease_expires_at IS NULL OR esc.lease_expires_at < p_now))
        )
        ORDER BY esc.next_escalation_at ASC
        LIMIT GREATEST(1, LEAST(100, p_limit))
        FOR UPDATE OF esc SKIP LOCKED
    ),
    locked AS (
        UPDATE public.emergency_escalations esc
        SET lease_owner = p_worker_id,
            lease_expires_at = v_lease_until,
            updated_at = p_now
        FROM due d
        WHERE esc.id = d.id
        RETURNING esc.*
    )
    SELECT
        l.id AS escalation_id,
        l.emergency_event_id,
        l.device_id,
        l.owner_user_id,
        l.status,
        l.delay_seconds,
        l.strategy,
        l.current_step,
        l.max_steps,
        ee.lifecycle_state AS event_lifecycle_state,
        ee.trigger AS event_trigger,
        COALESCE(ee.is_test, false) AS is_test,
        ee.detected_at
    FROM locked l
    JOIN public.emergency_events ee ON ee.id = l.emergency_event_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_emergency_escalations(TEXT, INTEGER, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_emergency_escalations(TEXT, INTEGER, INTEGER, TIMESTAMPTZ) TO service_role;

-- 11. Sanitized Emergency Monitoring Details RPC (NO push_tokens or internal secrets exposed)
CREATE OR REPLACE FUNCTION public.get_emergency_monitoring_details(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_ev public.emergency_events%ROWTYPE;
    v_dev public.devices%ROWTYPE;
    v_is_authorized BOOLEAN := false;
    v_esc JSONB;
    v_attempts JSONB;
    v_audit JSONB;
    v_acks JSONB;
    v_recipients JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    SELECT * INTO v_ev FROM public.emergency_events WHERE id = p_event_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'EVENT_NOT_FOUND');
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = v_ev.device_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'DEVICE_NOT_FOUND');
    END IF;

    v_is_authorized := (v_dev.owner_user_id = v_uid) OR (
        COALESCE(v_ev.is_test, false) = false
        AND EXISTS (
            SELECT 1 FROM public.device_caregivers dc
            WHERE dc.device_id = v_dev.id
              AND dc.owner_user_id = v_dev.owner_user_id
              AND dc.caregiver_user_id = v_uid
              AND dc.status = 'active'
        )
    );

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'FORBIDDEN: Not authorized to inspect monitoring details for this emergency';
    END IF;

    SELECT to_jsonb(esc) - 'lease_owner' INTO v_esc
    FROM public.emergency_escalations esc
    WHERE esc.emergency_event_id = v_ev.id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', da.id,
        'channel', da.channel,
        'attempt_no', da.attempt_no,
        'delivery_status', da.delivery_status,
        'failure_classification', da.failure_classification,
        'error_code', da.error_code,
        'error_message', da.error_message,
        'latency_ms', da.latency_ms,
        'attempted_at', da.attempted_at
    ) ORDER BY da.attempted_at DESC), '[]'::jsonb)
    INTO v_attempts
    FROM public.emergency_delivery_attempts da
    WHERE da.emergency_event_id = v_ev.id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', la.id,
        'from_state', la.from_state,
        'to_state', la.to_state,
        'actor_role', la.actor_role,
        'reason', la.reason,
        'created_at', la.created_at
    ) ORDER BY la.created_at ASC), '[]'::jsonb)
    INTO v_audit
    FROM public.emergency_lifecycle_audit la
    WHERE la.emergency_event_id = v_ev.id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', ea.id,
        'actor_name', ea.actor_name,
        'actor_role', ea.actor_role,
        'action', ea.action,
        'created_at', ea.created_at
    ) ORDER BY ea.created_at ASC), '[]'::jsonb)
    INTO v_acks
    FROM public.emergency_acknowledgements ea
    WHERE ea.emergency_event_id = v_ev.id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'user_id', r.uid,
        'display_name', r.label,
        'role', r.role
    )), '[]'::jsonb)
    INTO v_recipients
    FROM (
        SELECT v_dev.owner_user_id AS uid, 'Device Owner'::text AS label, 'owner'::text AS role
        UNION
        SELECT dc.caregiver_user_id AS uid, COALESCE(dc.display_name, 'Family Caregiver')::text AS label, dc.role::text AS role
        FROM public.device_caregivers dc
        WHERE COALESCE(v_ev.is_test, false) = false
          AND dc.device_id = v_dev.id
          AND dc.owner_user_id = v_dev.owner_user_id
          AND dc.status = 'active'
    ) r;

    RETURN jsonb_build_object(
        'event_id', v_ev.id,
        'external_event_id', v_ev.external_event_id,
        'device_id', v_ev.device_id,
        'detected_at', v_ev.detected_at,
        'server_received_at', v_ev.server_received_at,
        'lifecycle_state', v_ev.lifecycle_state,
        'status', v_ev.status,
        'is_test', COALESCE(v_ev.is_test, false),
        'responding_actor_name', v_ev.responding_actor_name,
        'responding_at', v_ev.responding_at,
        'resolved_at', v_ev.resolved_at,
        'authorized_recipients', v_recipients,
        'escalation', v_esc,
        'delivery_attempts', v_attempts,
        'lifecycle_audit', v_audit,
        'acknowledgements', v_acks
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_emergency_monitoring_details(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_emergency_monitoring_details(UUID) TO authenticated, service_role;
