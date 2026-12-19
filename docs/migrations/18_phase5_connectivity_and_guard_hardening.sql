-- ============================================================================
-- WSG-01 PHASE 5: UNFORGEABLE LIFECYCLE AUTHORIZATION & REMOTE CONNECTIVITY SNAPSHOT
-- Forward-compatible migration building cleanly on Migrations 01-17.
--
-- Security Hardening:
--   1. Eliminates caller-controlled GUC (`wsg.allow_lifecycle_transition`) as an
--      authorization mechanism in `guard_emergency_events_caregiver_update()`.
--   2. Introduces private `wsg_internal.authorized_lifecycle_updates` table
--      (REVOKE ALL FROM PUBLIC, anon, authenticated), writable ONLY by
--      SECURITY DEFINER server RPCs (`transition_emergency_lifecycle`,
--      `ingest_emergency_atomic`, `acknowledge_emergency_synchronized`) scoped
--      to `(txid_current(), event_id)` and deleted immediately after UPDATE.
--   3. Adds `get_device_connectivity_snapshot(p_device_id TEXT)` so owners and
--      authorized active caregivers can inspect cloud connectivity health
--      (`online`, `degraded`, `offline`, `unknown`) without BLE pairing or
--      exposing credentials/push tokens.
-- ============================================================================

-- 1. Private internal schema & transaction-scoped grant table (unforgeable by callers)
CREATE SCHEMA IF NOT EXISTS wsg_internal;
REVOKE ALL ON SCHEMA wsg_internal FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA wsg_internal TO service_role;

CREATE TABLE IF NOT EXISTS wsg_internal.authorized_lifecycle_updates (
    txid BIGINT NOT NULL,
    event_id UUID NOT NULL,
    granted_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (txid, event_id)
);

REVOKE ALL ON TABLE wsg_internal.authorized_lifecycle_updates FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE wsg_internal.authorized_lifecycle_updates TO service_role;

-- 2. Harden guard_emergency_events_caregiver_update() so NO caller-controlled GUC grants privilege
CREATE OR REPLACE FUNCTION public.guard_emergency_events_caregiver_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, wsg_internal
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT := COALESCE(NULLIF(current_setting('role', true), ''), 'none');
    v_is_service_role BOOLEAN := (v_role = 'service_role');
    v_is_superuser_session BOOLEAN := (v_role IN ('none', 'postgres', 'supabase_admin'));
    v_is_owner BOOLEAN := (v_uid IS NOT NULL AND v_uid = OLD.owner_user_id);
    v_has_server_grant BOOLEAN := false;
BEGIN
    IF v_is_service_role OR v_is_superuser_session THEN
        RETURN NEW;
    END IF;

    -- Non-owners must NEVER alter ownership or source identity fields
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

    -- Verify UNFORGEABLE server-side transaction grant (caller-settable GUCs are ignored)
    SELECT EXISTS (
        SELECT 1 FROM wsg_internal.authorized_lifecycle_updates g
        WHERE g.txid = txid_current()
          AND g.event_id = NEW.id
    ) INTO v_has_server_grant;

    IF v_has_server_grant THEN
        IF NEW.status NOT IN ('acknowledged', 'responding')
           OR COALESCE(NEW.lifecycle_state, '') NOT IN ('ACKNOWLEDGED', 'RESPONDING') THEN
            RAISE EXCEPTION 'FORBIDDEN: Caregivers may only acknowledge or respond to real emergencies'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    -- Direct REST caregiver update may ONLY set simple status = 'acknowledged'
    -- without altering lifecycle_state or transitioning to 'responding'/'resolved'/'cancelled'
    IF NEW.status IS DISTINCT FROM 'acknowledged' THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers may only acknowledge real emergencies'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.lifecycle_state IS DISTINCT FROM OLD.lifecycle_state THEN
        RAISE EXCEPTION 'FORBIDDEN: Direct lifecycle state transitions require authorized server RPC'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

-- 3. Update transition_emergency_lifecycle to use wsg_internal grant instead of session GUC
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
SET search_path = public, wsg_internal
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

    INSERT INTO wsg_internal.authorized_lifecycle_updates (txid, event_id, granted_by)
    VALUES (txid_current(), v_ev.id, 'transition_emergency_lifecycle')
    ON CONFLICT (txid, event_id) DO UPDATE SET granted_by = EXCLUDED.granted_by;

    UPDATE public.emergency_events
    SET lifecycle_state = v_target,
        status = v_mapped_status,
        resolved_at = CASE WHEN v_target = 'RESOLVED' THEN COALESCE(resolved_at, v_now) ELSE resolved_at END,
        acknowledged_at = CASE WHEN v_target IN ('ACKNOWLEDGED', 'RESPONDING') THEN COALESCE(acknowledged_at, v_now) ELSE acknowledged_at END,
        updated_at = v_now
    WHERE id = v_ev.id;

    DELETE FROM wsg_internal.authorized_lifecycle_updates
    WHERE txid = txid_current() AND event_id = v_ev.id;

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

-- 4. Update acknowledge_emergency_synchronized to use unforgeable wsg_internal grant
CREATE OR REPLACE FUNCTION public.acknowledge_emergency_synchronized(
    p_event_id UUID,
    p_action TEXT DEFAULT 'responding',
    p_actor_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, wsg_internal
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

    INSERT INTO wsg_internal.authorized_lifecycle_updates (txid, event_id, granted_by)
    VALUES (txid_current(), v_ev.id, 'acknowledge_emergency_synchronized')
    ON CONFLICT (txid, event_id) DO UPDATE SET granted_by = EXCLUDED.granted_by;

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

    DELETE FROM wsg_internal.authorized_lifecycle_updates
    WHERE txid = txid_current() AND event_id = v_ev.id;

    UPDATE public.emergencies
    SET status = 'ACKNOWLEDGED',
        acknowledged_at = COALESCE(acknowledged_at, v_now),
        acknowledged_by = COALESCE(acknowledged_by, v_uid)
    WHERE emergency_event_uuid = v_ev.id;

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

REVOKE ALL ON FUNCTION public.acknowledge_emergency_synchronized(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_emergency_synchronized(UUID, TEXT, TEXT) TO authenticated, service_role;

-- 5. Update ingest_emergency_atomic to use unforgeable wsg_internal grant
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
SET search_path = public, wsg_internal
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
        INSERT INTO wsg_internal.authorized_lifecycle_updates (txid, event_id, granted_by)
        VALUES (txid_current(), p_event_uuid, 'ingest_emergency_atomic')
        ON CONFLICT (txid, event_id) DO UPDATE SET granted_by = EXCLUDED.granted_by;

        UPDATE public.emergency_events
        SET lifecycle_state = 'NOTIFICATION_QUEUED', updated_at = p_server_received_at
        WHERE id = p_event_uuid;

        DELETE FROM wsg_internal.authorized_lifecycle_updates
        WHERE txid = txid_current() AND event_id = p_event_uuid;
    END IF;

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

REVOKE ALL ON FUNCTION public.ingest_emergency_atomic(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_emergency_atomic(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT) TO service_role;

-- 6. Authorized Cloud Connectivity Monitoring Snapshot RPC (owner + active caregivers; honest online/degraded/offline/unknown)
-- Guarantee optional diagnostic columns exist across fresh (03) & legacy (05) installs cleanly
ALTER TABLE IF EXISTS public.device_health
    ADD COLUMN IF NOT EXISTS radar_status TEXT DEFAULT 'OK',
    ADD COLUMN IF NOT EXISTS wifi_status TEXT DEFAULT 'OFFLINE',
    ADD COLUMN IF NOT EXISTS ble_status TEXT DEFAULT 'IDLE',
    ADD COLUMN IF NOT EXISTS mic_level NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS speaker_status TEXT DEFAULT 'OK';

CREATE OR REPLACE FUNCTION public.get_device_connectivity_snapshot(p_device_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_id TEXT := trim(COALESCE(p_device_id, ''));
    v_dev public.devices%ROWTYPE;
    v_health public.device_health%ROWTYPE;
    v_has_health BOOLEAN := false;
    v_is_owner BOOLEAN := false;
    v_cg_can_view BOOLEAN := false;
    v_cg_role TEXT := NULL;
    v_last_hb TIMESTAMPTZ;
    v_age_sec DOUBLE PRECISION;
    v_cloud_state TEXT := 'unknown';
    v_wifi_state TEXT := 'unknown';
    v_radar_state TEXT := 'unknown';
    v_mic_state TEXT := 'unknown';
    v_active_emg INTEGER := 0;
    v_now TIMESTAMPTZ := now();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF v_clean_id = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: device_id is required';
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = v_clean_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORBIDDEN: Device not found or access denied' USING ERRCODE = '42501';
    END IF;

    v_is_owner := (v_dev.owner_user_id = v_uid);
    IF NOT v_is_owner THEN
        SELECT dc.can_view_telemetry, dc.role
        INTO v_cg_can_view, v_cg_role
        FROM public.device_caregivers dc
        WHERE dc.device_id = v_dev.id
          AND dc.owner_user_id = v_dev.owner_user_id
          AND dc.caregiver_user_id = v_uid
          AND dc.status = 'active'
        LIMIT 1;

        IF NOT FOUND OR COALESCE(v_cg_can_view, false) = false THEN
            RAISE EXCEPTION 'FORBIDDEN: Not authorized to view device connectivity snapshot' USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT * INTO v_health FROM public.device_health WHERE device_id = v_dev.id LIMIT 1;
    v_has_health := FOUND;

    -- Use ONLY explicit device_health heartbeat timestamps (never treat device creation time as a live heartbeat)
    IF v_has_health THEN
        v_last_hb := COALESCE(v_health.last_seen_at, v_health.updated_at);
    ELSE
        v_last_hb := NULL;
    END IF;

    IF v_last_hb IS NULL THEN
        v_cloud_state := 'unknown';
        v_wifi_state := 'unknown';
        v_radar_state := 'unknown';
        v_mic_state := 'unknown';
    ELSE
        v_age_sec := GREATEST(0, extract(epoch FROM (v_now - v_last_hb)));
        IF v_age_sec <= 90 THEN
            v_cloud_state := 'connected';
        ELSIF v_age_sec <= 300 THEN
            v_cloud_state := 'degraded';
        ELSE
            v_cloud_state := 'disconnected';
        END IF;

        IF v_age_sec > 300 THEN
            v_wifi_state := 'unknown';
            v_radar_state := 'unknown';
            v_mic_state := 'unknown';
        ELSE
            v_wifi_state := CASE upper(COALESCE(v_health.wifi_status, ''))
                WHEN 'CONNECTED' THEN 'connected'
                WHEN 'CONNECTING' THEN 'connecting'
                WHEN 'DISCONNECTED' THEN 'disconnected'
                WHEN 'OFFLINE' THEN 'disconnected'
                ELSE 'unknown'
            END;
            v_radar_state := CASE upper(COALESCE(v_health.radar_status, ''))
                WHEN 'OK' THEN 'connected'
                WHEN 'DEGRADED' THEN 'degraded'
                WHEN 'FAULT' THEN 'disconnected'
                ELSE 'unknown'
            END;
            v_mic_state := CASE
                WHEN upper(COALESCE(v_health.speaker_status, '')) = 'FAULT' THEN 'degraded'
                WHEN v_health.mic_level IS NOT NULL THEN 'connected'
                ELSE 'unknown'
            END;
        END IF;
    END IF;

    SELECT count(*)::integer INTO v_active_emg
    FROM public.emergency_events ee
    WHERE ee.device_id = v_dev.id
      AND COALESCE(ee.is_test, false) = false
      AND lower(ee.status) IN ('active', 'detected', 'escalating', 'acknowledged', 'responding');

    RETURN jsonb_build_object(
        'device_id', v_dev.id,
        'device_name', COALESCE(v_dev.device_name, v_dev.name, v_dev.id),
        'room', COALESCE(v_dev.room, 'Washroom'),
        'firmware_version', v_dev.firmware_version,
        'user_role', CASE WHEN v_is_owner THEN 'owner' ELSE COALESCE(v_cg_role, 'caregiver') END,
        'can_provision', v_is_owner,
        'cloud_state', v_cloud_state,
        'wifi_state', v_wifi_state,
        'radar_state', v_radar_state,
        'mic_state', v_mic_state,
        'battery_pct', CASE WHEN v_has_health THEN v_health.battery_pct ELSE NULL END,
        'rssi', CASE WHEN v_has_health THEN v_health.rssi ELSE NULL END,
        'last_heartbeat_at', v_last_hb,
        'heartbeat_age_seconds', CASE WHEN v_last_hb IS NOT NULL THEN round(v_age_sec::numeric, 1) ELSE NULL END,
        'is_stale', (v_last_hb IS NULL OR v_age_sec > 90),
        'active_emergency_count', v_active_emg,
        'checked_at', v_now
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_device_connectivity_snapshot(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_device_connectivity_snapshot(TEXT) TO authenticated, service_role;
