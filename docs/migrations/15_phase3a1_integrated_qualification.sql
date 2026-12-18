-- ============================================================================
-- WSG-01 PHASE 3A.1: INTEGRATED BACKEND & EMAIL QUALIFICATION HARDENING
-- Forward-compatible migration building cleanly on Migrations 01-14 without
-- altering applied history.
--
-- Integrates & Hardens:
--   1. Phase 2C: Tightens is_device_caregiver() (no unlinked email auto-grant)
--      & adds ingest_emergency_atomic() (atomic ingress + outbox + strict
--      monotonic reboot wrap).
--   2. Email Outbox v2: Adds 'cancelled' state, ambiguous_timeout_at,
--      cancelled_at, encrypted-payload DB check, worker lease-recovery v2 RPC,
--      and buffered webhook replay (handles webhook arriving BEFORE worker stores
--      provider_message_id without event loss).
--   3. Atomic Invitation Operations (4 single-transaction RPCs):
--      - create_caregiver_invitation_atomic(...)
--      - resend_caregiver_invitation_atomic(...)
--      - accept_caregiver_invitation_v2_atomic(...)
--      - revoke_caregiver_access_atomic(...)
-- ============================================================================

-- 1. Phase 2C: Tighten is_device_caregiver() (explicit contact_user_id = auth.uid() required)
CREATE OR REPLACE FUNCTION public.is_device_caregiver(p_device_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.device_caregivers dc
        JOIN public.devices d ON d.id = dc.device_id
        WHERE dc.device_id = p_device_id
          AND dc.owner_user_id = d.owner_user_id
          AND dc.caregiver_user_id = auth.uid()
          AND dc.status = 'active'
    )
    OR EXISTS (
        SELECT 1
        FROM public.trusted_contacts tc
        JOIN public.devices d ON d.id = tc.device_id
        WHERE tc.device_id = p_device_id
          AND tc.owner_user_id = d.owner_user_id
          AND tc.status = 'accepted'
          AND tc.contact_user_id IS NOT NULL
          AND tc.contact_user_id = auth.uid()
    )
    OR EXISTS (
        SELECT 1
        FROM public.devices d
        JOIN public.emergency_contacts ec ON ec.owner_user_id = d.owner_user_id
        JOIN public.trusted_contact_users tcu ON tcu.contact_id = ec.id
        WHERE d.id = p_device_id
          AND ec.is_enabled = true
          AND tcu.status = 'active'
          AND tcu.contact_user_id = auth.uid()
    );
$$;

REVOKE ALL ON FUNCTION public.is_device_caregiver(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_device_caregiver(TEXT) TO authenticated, service_role;

-- 2. Phase 2C: Atomic Emergency Persistence + Durable Outbox Enqueue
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
    v_outbox_jobs JSONB := '[]'::jsonb;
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
                'outbox_jobs', '[]'::jsonb
            );
        END IF;
    END IF;

    INSERT INTO public.emergency_events (
        id, owner_user_id, device_id, external_event_id, event_type, severity,
        status, detected_at, server_received_at, hardware_timestamp_raw,
        hardware_uptime_sec, source, trigger, is_test, location_lat, location_lng,
        location_shared, metadata, created_at, updated_at
    ) VALUES (
        p_event_uuid, p_owner_user_id, p_device_id, v_effective_ext_id, p_event_type, p_severity,
        'active', p_detected_at, p_server_received_at, p_hardware_timestamp_raw,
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

    SELECT COALESCE(es.notify_owner, true) INTO v_notify_owner
    FROM public.emergency_settings es
    WHERE es.user_id = p_owner_user_id;
    IF NOT FOUND THEN
        v_notify_owner := true;
    END IF;

    FOR v_rec IN
        WITH authorized_users AS (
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
            UNION
            SELECT tc.contact_user_id AS uid
            FROM public.trusted_contacts tc
            WHERE COALESCE(p_is_test, false) = false
              AND tc.device_id = p_device_id
              AND tc.owner_user_id = p_owner_user_id
              AND tc.status = 'accepted'
              AND tc.contact_user_id IS NOT NULL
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
                emergency_event_id, device_id, recipient_user_id, push_token, payload, status, attempts
            )
            SELECT
                p_event_uuid,
                p_device_id,
                t.user_id,
                t.push_token,
                jsonb_build_object(
                    'title', p_push_title,
                    'body', p_push_body,
                    'eventId', p_event_uuid,
                    'externalEventId', v_effective_ext_id,
                    'deviceId', p_device_id,
                    'trigger', p_trigger,
                    'isTest', COALESCE(p_is_test, false)
                ),
                'pending',
                0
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

    RETURN jsonb_build_object(
        'duplicate', false,
        'reboot_disambiguated', v_is_reboot_collision,
        'event_uuid', p_event_uuid,
        'external_event_id', v_effective_ext_id,
        'detected_at', p_detected_at,
        'outbox_jobs', v_outbox_jobs
    );
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_emergency_atomic(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_emergency_atomic(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT) TO service_role;

-- 3. Strengthen email_outbox & email_webhook_events tables
ALTER TABLE public.email_outbox
    ADD COLUMN IF NOT EXISTS ambiguous_timeout_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

DO $$
DECLARE
    v_conname TEXT;
BEGIN
    SELECT c.conname INTO v_conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.email_outbox'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%status%queued%';

    IF v_conname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.email_outbox DROP CONSTRAINT %I', v_conname);
    END IF;
END $$;

ALTER TABLE public.email_outbox
    DROP CONSTRAINT IF EXISTS email_outbox_status_v2_check,
    ADD CONSTRAINT email_outbox_status_v2_check CHECK (
        status IN (
            'queued',
            'processing',
            'provider_accepted',
            'delivered',
            'delayed',
            'bounced',
            'failed',
            'expired',
            'cancelled'
        )
    );

-- Database defense-in-depth: forbid unencrypted plaintext fallback tokens in email_outbox!
ALTER TABLE public.email_outbox
    DROP CONSTRAINT IF EXISTS email_outbox_no_plaintext_token_check,
    ADD CONSTRAINT email_outbox_no_plaintext_token_check CHECK (
        protected_token_payload IS NULL OR protected_token_payload LIKE 'aesgcm:%'
    );

ALTER TABLE public.email_webhook_events
    ADD COLUMN IF NOT EXISTS applied BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_email_webhook_unapplied
    ON public.email_webhook_events(provider_message_id, event_timestamp ASC)
    WHERE applied = false;

-- Allow 'revoked' cleanly on legacy trusted_contacts during atomic revocation
DO $$
DECLARE
    v_tc_con TEXT;
BEGIN
    SELECT c.conname INTO v_tc_con
    FROM pg_constraint c
    WHERE c.conrelid = 'public.trusted_contacts'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%pending%accepted%';
    IF v_tc_con IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.trusted_contacts DROP CONSTRAINT %I', v_tc_con);
    END IF;
END $$;

ALTER TABLE public.trusted_contacts
    DROP CONSTRAINT IF EXISTS trusted_contacts_status_v2_check,
    ADD CONSTRAINT trusted_contacts_status_v2_check CHECK (
        status IN ('pending', 'accepted', 'rejected', 'revoked')
    );

-- 4. Atomic Caregiver Invitation Creation + Prior Pending Cancellation + Outbox Enqueue
CREATE OR REPLACE FUNCTION public.create_caregiver_invitation_atomic(
    p_owner_user_id UUID,
    p_device_id TEXT,
    p_invitee_email TEXT,
    p_token_sha256 TEXT,
    p_sealed_token_payload TEXT,
    p_role TEXT,
    p_display_name TEXT,
    p_relationship TEXT,
    p_subject TEXT,
    p_template_vars JSONB,
    p_expires_at TIMESTAMPTZ,
    p_cooldown_until TIMESTAMPTZ,
    p_now TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_dev public.devices%ROWTYPE;
    v_clean_email TEXT := lower(trim(COALESCE(p_invitee_email, '')));
    v_recent public.device_caregiver_invitations%ROWTYPE;
    v_inv public.device_caregiver_invitations%ROWTYPE;
    v_outbox public.email_outbox%ROWTYPE;
    v_idem TEXT;
BEGIN
    IF p_sealed_token_payload IS NULL OR p_sealed_token_payload NOT LIKE 'aesgcm:%' THEN
        RAISE EXCEPTION 'ENCRYPTION_REQUIRED: Encrypted protected_token_payload is mandatory';
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = trim(p_device_id) FOR SHARE;
    IF NOT FOUND OR v_dev.owner_user_id IS DISTINCT FROM p_owner_user_id THEN
        RAISE EXCEPTION 'FORBIDDEN: Only verified device owner can invite caregivers';
    END IF;

    SELECT * INTO v_recent
    FROM public.device_caregiver_invitations
    WHERE device_id = v_dev.id
      AND owner_user_id = p_owner_user_id
      AND invitee_email = v_clean_email
      AND status = 'pending'
    FOR UPDATE;

    IF FOUND AND v_recent.cooldown_until IS NOT NULL AND v_recent.cooldown_until > p_now THEN
        RETURN jsonb_build_object(
            'cooldown_active', true,
            'cooldown_until', v_recent.cooldown_until
        );
    END IF;

    -- Expire prior pending invites and cancel any unsent outbox emails atomically
    WITH expired_invites AS (
        UPDATE public.device_caregiver_invitations
        SET status = 'expired'
        WHERE device_id = v_dev.id
          AND owner_user_id = p_owner_user_id
          AND invitee_email = v_clean_email
          AND status = 'pending'
        RETURNING id
    )
    UPDATE public.email_outbox
    SET status = 'cancelled',
        protected_token_payload = NULL,
        cancelled_at = p_now,
        updated_at = p_now
    WHERE related_invitation_id IN (SELECT id FROM expired_invites)
      AND status IN ('queued', 'delayed', 'processing');

    INSERT INTO public.device_caregiver_invitations (
        device_id, owner_user_id, invitee_email, token_sha256,
        role, display_name, relationship, status,
        expires_at, last_sent_at, cooldown_until, resend_count
    ) VALUES (
        v_dev.id, p_owner_user_id, v_clean_email, p_token_sha256,
        CASE WHEN p_role = 'viewer' THEN 'viewer' ELSE 'responder' END,
        NULLIF(trim(COALESCE(p_display_name, '')), ''),
        COALESCE(NULLIF(trim(COALESCE(p_relationship, '')), ''), 'Family / Caregiver'),
        'pending',
        p_expires_at, p_now, p_cooldown_until, 0
    )
    RETURNING * INTO v_inv;

    v_idem := 'invite:' || v_inv.id::text || ':attempt:' || floor(extract(epoch FROM p_now) * 1000)::bigint::text;

    INSERT INTO public.email_outbox (
        email_type, related_invitation_id, owner_user_id, device_id,
        recipient_email, subject, template_name, template_vars,
        protected_token_payload, idempotency_key, provider, status,
        attempt_count, max_attempts, next_attempt_at, expires_at,
        locked_by, locked_at
    ) VALUES (
        'caregiver_invitation', v_inv.id, p_owner_user_id, v_dev.id,
        v_clean_email, p_subject, 'caregiver_invitation_v1', COALESCE(p_template_vars, '{}'::jsonb),
        p_sealed_token_payload, v_idem, 'resend', 'processing',
        1, 5, p_now, p_expires_at,
        'create-invite-' || floor(extract(epoch FROM p_now) * 1000)::bigint::text, p_now
    )
    RETURNING * INTO v_outbox;

    RETURN jsonb_build_object(
        'cooldown_active', false,
        'invitation', to_jsonb(v_inv),
        'outbox_job', to_jsonb(v_outbox)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_caregiver_invitation_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_caregiver_invitation_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- 5. Atomic Invitation Resend + Token Rotation + Prior Outbox Cancellation + New Enqueue
CREATE OR REPLACE FUNCTION public.resend_caregiver_invitation_atomic(
    p_owner_user_id UUID,
    p_invitation_id UUID,
    p_new_token_sha256 TEXT,
    p_sealed_token_payload TEXT,
    p_subject TEXT,
    p_template_vars JSONB,
    p_expires_at TIMESTAMPTZ,
    p_cooldown_until TIMESTAMPTZ,
    p_now TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_inv public.device_caregiver_invitations%ROWTYPE;
    v_dev public.devices%ROWTYPE;
    v_outbox public.email_outbox%ROWTYPE;
    v_next_count INTEGER;
    v_idem TEXT;
BEGIN
    IF p_sealed_token_payload IS NULL OR p_sealed_token_payload NOT LIKE 'aesgcm:%' THEN
        RAISE EXCEPTION 'ENCRYPTION_REQUIRED: Encrypted protected_token_payload is mandatory';
    END IF;

    SELECT * INTO v_inv
    FROM public.device_caregiver_invitations
    WHERE id = p_invitation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'NOT_FOUND', 'status_code', 404);
    END IF;

    IF v_inv.owner_user_id IS DISTINCT FROM p_owner_user_id THEN
        RETURN jsonb_build_object('error', 'FORBIDDEN', 'status_code', 403);
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = v_inv.device_id FOR SHARE;
    IF NOT FOUND OR v_dev.owner_user_id IS DISTINCT FROM p_owner_user_id THEN
        RETURN jsonb_build_object('error', 'FORBIDDEN', 'status_code', 403);
    END IF;

    IF v_inv.status = 'accepted' THEN
        RETURN jsonb_build_object('error', 'ALREADY_ACCEPTED', 'status_code', 409);
    END IF;
    IF v_inv.status = 'revoked' THEN
        RETURN jsonb_build_object('error', 'INVITATION_REVOKED', 'status_code', 403);
    END IF;
    IF COALESCE(v_inv.resend_count, 0) >= 5 THEN
        RETURN jsonb_build_object('error', 'MAX_RESENDS_EXCEEDED', 'status_code', 429);
    END IF;
    IF v_inv.cooldown_until IS NOT NULL AND v_inv.cooldown_until > p_now THEN
        RETURN jsonb_build_object(
            'error', 'RESEND_COOLDOWN_ACTIVE',
            'status_code', 429,
            'cooldown_until', v_inv.cooldown_until
        );
    END IF;

    v_next_count := COALESCE(v_inv.resend_count, 0) + 1;

    UPDATE public.device_caregiver_invitations
    SET token_sha256 = p_new_token_sha256,
        status = 'pending',
        expires_at = p_expires_at,
        last_sent_at = p_now,
        cooldown_until = p_cooldown_until,
        resend_count = v_next_count
    WHERE id = v_inv.id;

    UPDATE public.email_outbox
    SET status = 'cancelled',
        protected_token_payload = NULL,
        cancelled_at = p_now,
        updated_at = p_now
    WHERE related_invitation_id = v_inv.id
      AND status IN ('queued', 'delayed', 'processing');

    v_idem := 'invite:' || v_inv.id::text || ':resend:' || v_next_count::text || ':' || floor(extract(epoch FROM p_now) * 1000)::bigint::text;

    INSERT INTO public.email_outbox (
        email_type, related_invitation_id, owner_user_id, device_id,
        recipient_email, subject, template_name, template_vars,
        protected_token_payload, idempotency_key, provider, status,
        attempt_count, max_attempts, next_attempt_at, expires_at,
        locked_by, locked_at
    ) VALUES (
        'caregiver_invitation', v_inv.id, p_owner_user_id, v_dev.id,
        v_inv.invitee_email, p_subject, 'caregiver_invitation_v1', COALESCE(p_template_vars, '{}'::jsonb),
        p_sealed_token_payload, v_idem, 'resend', 'processing',
        1, 5, p_now, p_expires_at,
        'resend-invite-' || floor(extract(epoch FROM p_now) * 1000)::bigint::text, p_now
    )
    RETURNING * INTO v_outbox;

    RETURN jsonb_build_object(
        'error', NULL,
        'resend_count', v_next_count,
        'outbox_job', to_jsonb(v_outbox)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resend_caregiver_invitation_atomic(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resend_caregiver_invitation_atomic(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- 6. Atomic Invitation Acceptance + Single-Use Consumption + Caregiver Activation + Payload Wipe
CREATE OR REPLACE FUNCTION public.accept_caregiver_invitation_v2_atomic(
    p_caller_user_id UUID,
    p_caller_email TEXT,
    p_caller_display_name TEXT,
    p_token_sha256 TEXT,
    p_invitation_id UUID,
    p_now TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_inv public.device_caregiver_invitations%ROWTYPE;
    v_dev public.devices%ROWTYPE;
    v_clean_email TEXT := lower(trim(COALESCE(p_caller_email, '')));
BEGIN
    IF trim(COALESCE(p_token_sha256, '')) <> '' THEN
        SELECT * INTO v_inv
        FROM public.device_caregiver_invitations
        WHERE token_sha256 = trim(p_token_sha256)
        FOR UPDATE;
    ELSIF p_invitation_id IS NOT NULL THEN
        SELECT * INTO v_inv
        FROM public.device_caregiver_invitations
        WHERE id = p_invitation_id
        FOR UPDATE;
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'INVITATION_INVALID', 'status_code', 404);
    END IF;

    IF lower(trim(COALESCE(v_inv.invitee_email, ''))) <> v_clean_email THEN
        RETURN jsonb_build_object('error', 'EMAIL_MISMATCH', 'status_code', 403);
    END IF;

    IF v_inv.status = 'revoked' THEN
        RETURN jsonb_build_object('error', 'INVITATION_REVOKED', 'status_code', 403);
    END IF;

    IF v_inv.status = 'accepted' THEN
        RETURN jsonb_build_object('error', 'INVITATION_ALREADY_CONSUMED', 'status_code', 409);
    END IF;

    IF v_inv.status = 'expired' OR v_inv.expires_at <= p_now THEN
        IF v_inv.status = 'pending' THEN
            UPDATE public.device_caregiver_invitations SET status = 'expired' WHERE id = v_inv.id;
            UPDATE public.email_outbox
            SET status = 'expired', protected_token_payload = NULL, updated_at = p_now
            WHERE related_invitation_id = v_inv.id AND status IN ('queued', 'delayed');
        END IF;
        RETURN jsonb_build_object('error', 'INVITATION_EXPIRED', 'status_code', 410);
    END IF;

    SELECT * INTO v_dev FROM public.devices WHERE id = v_inv.device_id FOR SHARE;
    IF NOT FOUND OR v_dev.owner_user_id IS DISTINCT FROM v_inv.owner_user_id THEN
        RETURN jsonb_build_object('error', 'DEVICE_OWNERSHIP_CHANGED', 'status_code', 409);
    END IF;

    UPDATE public.device_caregiver_invitations
    SET status = 'accepted',
        consumed_at = p_now,
        consumed_by = p_caller_user_id,
        accepted_user_id = p_caller_user_id
    WHERE id = v_inv.id AND status = 'pending';

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'INVITATION_ALREADY_CONSUMED', 'status_code', 409);
    END IF;

    UPDATE public.email_outbox
    SET protected_token_payload = NULL,
        status = CASE WHEN status IN ('queued', 'delayed') THEN 'cancelled' ELSE status END,
        cancelled_at = CASE WHEN status IN ('queued', 'delayed') THEN p_now ELSE cancelled_at END,
        updated_at = p_now
    WHERE related_invitation_id = v_inv.id;

    INSERT INTO public.device_caregivers (
        device_id, owner_user_id, caregiver_user_id, caregiver_email,
        display_name, relationship, role, can_view_telemetry, can_acknowledge,
        status, revoked_at, revoked_by, updated_at
    ) VALUES (
        v_inv.device_id,
        v_inv.owner_user_id,
        p_caller_user_id,
        v_clean_email,
        COALESCE(NULLIF(trim(COALESCE(v_inv.display_name, '')), ''), NULLIF(trim(COALESCE(p_caller_display_name, '')), '')),
        COALESCE(NULLIF(trim(COALESCE(v_inv.relationship, '')), ''), 'Family / Caregiver'),
        CASE WHEN v_inv.role = 'viewer' THEN 'viewer' ELSE 'responder' END,
        true,
        (v_inv.role IS DISTINCT FROM 'viewer'),
        'active',
        NULL,
        NULL,
        p_now
    )
    ON CONFLICT (device_id, caregiver_user_id) DO UPDATE SET
        owner_user_id = EXCLUDED.owner_user_id,
        caregiver_email = EXCLUDED.caregiver_email,
        display_name = EXCLUDED.display_name,
        relationship = EXCLUDED.relationship,
        role = EXCLUDED.role,
        can_view_telemetry = EXCLUDED.can_view_telemetry,
        can_acknowledge = EXCLUDED.can_acknowledge,
        status = 'active',
        revoked_at = NULL,
        revoked_by = NULL,
        updated_at = p_now;

    RETURN jsonb_build_object(
        'error', NULL,
        'invitation_id', v_inv.id,
        'device_id', v_inv.device_id,
        'device_name', COALESCE(v_dev.device_name, v_dev.name, v_inv.device_id),
        'role', CASE WHEN v_inv.role = 'viewer' THEN 'viewer' ELSE 'responder' END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_caregiver_invitation_v2_atomic(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_caregiver_invitation_v2_atomic(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ) TO service_role;

-- 7. Atomic Caregiver Revocation + Unsent Outbox Cancel + Push & Legacy Cleanup
CREATE OR REPLACE FUNCTION public.revoke_caregiver_access_atomic(
    p_owner_user_id UUID,
    p_invitation_id UUID,
    p_device_id TEXT,
    p_caregiver_user_id UUID,
    p_now TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_inv public.device_caregiver_invitations%ROWTYPE;
    v_dev public.devices%ROWTYPE;
    v_eff_device_id TEXT := NULLIF(trim(COALESCE(p_device_id, '')), '');
    v_eff_cg_uid UUID := p_caregiver_user_id;
BEGIN
    IF p_invitation_id IS NOT NULL THEN
        SELECT * INTO v_inv
        FROM public.device_caregiver_invitations
        WHERE id = p_invitation_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('error', 'NOT_FOUND', 'status_code', 404);
        END IF;
        IF v_inv.owner_user_id IS DISTINCT FROM p_owner_user_id THEN
            RETURN jsonb_build_object('error', 'FORBIDDEN', 'status_code', 403);
        END IF;

        v_eff_device_id := COALESCE(v_eff_device_id, v_inv.device_id);
        v_eff_cg_uid := COALESCE(v_eff_cg_uid, v_inv.accepted_user_id, v_inv.consumed_by);

        UPDATE public.device_caregiver_invitations
        SET status = 'revoked',
            revoked_at = p_now,
            revoked_by = p_owner_user_id
        WHERE id = v_inv.id;

        UPDATE public.email_outbox
        SET status = 'cancelled',
            protected_token_payload = NULL,
            cancelled_at = p_now,
            updated_at = p_now
        WHERE related_invitation_id = v_inv.id
          AND status IN ('queued', 'delayed', 'processing');
    END IF;

    IF v_eff_device_id IS NOT NULL THEN
        SELECT * INTO v_dev FROM public.devices WHERE id = v_eff_device_id FOR SHARE;
        IF NOT FOUND OR v_dev.owner_user_id IS DISTINCT FROM p_owner_user_id THEN
            RETURN jsonb_build_object('error', 'FORBIDDEN', 'status_code', 403);
        END IF;

        IF v_eff_cg_uid IS NOT NULL THEN
            UPDATE public.device_caregivers
            SET status = 'revoked',
                revoked_at = p_now,
                revoked_by = p_owner_user_id,
                updated_at = p_now
            WHERE device_id = v_eff_device_id
              AND caregiver_user_id = v_eff_cg_uid
              AND owner_user_id = p_owner_user_id;

            UPDATE public.device_push_tokens
            SET active = false,
                updated_at = p_now
            WHERE device_id = v_eff_device_id
              AND user_id::text = v_eff_cg_uid::text;

            -- Revoke matching legacy links cleanly too so revoked users retain zero access
            UPDATE public.trusted_contacts
            SET status = 'revoked'
            WHERE device_id = v_eff_device_id
              AND owner_user_id = p_owner_user_id
              AND contact_user_id = v_eff_cg_uid;

            -- Also cancel pending invites for same email/user on this device
            UPDATE public.device_caregiver_invitations
            SET status = 'revoked',
                revoked_at = p_now,
                revoked_by = p_owner_user_id
            WHERE device_id = v_eff_device_id
              AND owner_user_id = p_owner_user_id
              AND accepted_user_id = v_eff_cg_uid
              AND status = 'pending';
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'error', NULL,
        'revoked', true,
        'device_id', v_eff_device_id,
        'caregiver_user_id', v_eff_cg_uid
    );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_caregiver_access_atomic(UUID, UUID, TEXT, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_caregiver_access_atomic(UUID, UUID, TEXT, UUID, TIMESTAMPTZ) TO service_role;

-- 8. Outbox Worker v2 Claiming (lease recovery, cancellation cleanup, idempotency window enforcement)
CREATE OR REPLACE FUNCTION public.claim_email_outbox_jobs_v2(
    p_worker_id TEXT,
    p_limit INTEGER DEFAULT 10,
    p_lease_seconds INTEGER DEFAULT 300,
    p_idempotency_retention_seconds INTEGER DEFAULT 86400
)
RETURNS SETOF public.email_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := now();
    v_lease_interval INTERVAL := make_interval(secs => GREATEST(30, COALESCE(p_lease_seconds, 300)));
    v_idem_interval INTERVAL := make_interval(secs => GREATEST(300, COALESCE(p_idempotency_retention_seconds, 86400)));
BEGIN
    -- 1. Cancel unsent jobs whose related caregiver invitation is revoked/accepted/expired
    UPDATE public.email_outbox eo
    SET status = 'cancelled',
        protected_token_payload = NULL,
        locked_by = NULL,
        locked_at = NULL,
        cancelled_at = v_now,
        last_error_code = 'INVITATION_NO_LONGER_PENDING',
        last_error_message = 'Invitation cancelled, expired, or already accepted',
        updated_at = v_now
    FROM public.device_caregiver_invitations dci
    WHERE eo.related_invitation_id = dci.id
      AND eo.status IN ('queued', 'delayed', 'processing')
      AND (eo.locked_at IS NULL OR eo.locked_at < (v_now - v_lease_interval) OR eo.status IN ('queued', 'delayed'))
      AND (dci.status <> 'pending' OR dci.expires_at <= v_now);

    -- 2. Fail stale ambiguous-timeout jobs past provider idempotency retention window (prevents duplicate emails!)
    UPDATE public.email_outbox
    SET status = 'failed',
        protected_token_payload = NULL,
        locked_by = NULL,
        locked_at = NULL,
        failed_at = v_now,
        last_error_code = 'IDEMPOTENCY_WINDOW_EXPIRED',
        last_error_message = 'Provider idempotency retention period expired after ambiguous timeout',
        updated_at = v_now
    WHERE status IN ('queued', 'processing')
      AND ambiguous_timeout_at IS NOT NULL
      AND created_at <= (v_now - v_idem_interval);

    -- 3. Expire overdue jobs & wipe any sensitive payload
    UPDATE public.email_outbox
    SET status = 'expired',
        protected_token_payload = NULL,
        locked_by = NULL,
        locked_at = NULL,
        last_error_code = COALESCE(last_error_code, 'JOB_EXPIRED'),
        last_error_message = COALESCE(last_error_message, 'Outbox job exceeded expiration window'),
        updated_at = v_now
    WHERE status IN ('queued', 'delayed', 'processing')
      AND expires_at <= v_now;

    -- 4. Recover abandoned lease-expired processing jobs or claim due queued jobs
    RETURN QUERY
    WITH due_jobs AS (
        SELECT eo.id
        FROM public.email_outbox eo
        WHERE (
            (eo.status = 'queued' AND eo.next_attempt_at <= v_now)
            OR (eo.status = 'processing' AND eo.locked_at < (v_now - v_lease_interval))
        )
          AND eo.expires_at > v_now
          AND eo.attempt_count < eo.max_attempts
        ORDER BY eo.next_attempt_at ASC, eo.created_at ASC
        LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50))
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.email_outbox eo
    SET status = 'processing',
        attempt_count = eo.attempt_count + 1,
        locked_by = COALESCE(NULLIF(trim(p_worker_id), ''), 'edge-worker'),
        locked_at = v_now,
        updated_at = v_now
    FROM due_jobs
    WHERE eo.id = due_jobs.id
    RETURNING eo.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_email_outbox_jobs_v2(TEXT, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_email_outbox_jobs_v2(TEXT, INTEGER, INTEGER, INTEGER) TO service_role;

-- 9. Webhook Buffering & Monotonic Replay RPCs
CREATE OR REPLACE FUNCTION public.apply_resend_webhook_event(
    p_svix_id TEXT,
    p_provider_message_id TEXT,
    p_event_type TEXT,
    p_event_timestamp TIMESTAMPTZ,
    p_error_reason TEXT DEFAULT NULL,
    p_summary JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_outbox public.email_outbox%ROWTYPE;
    v_current_rank INTEGER;
    v_incoming_rank INTEGER;
    v_target_status TEXT;
BEGIN
    IF trim(COALESCE(p_svix_id, '')) = '' OR trim(COALESCE(p_provider_message_id, '')) = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: svix_id and provider_message_id are required';
    END IF;

    INSERT INTO public.email_webhook_events (
        provider, svix_id, provider_message_id, event_type, event_timestamp, payload_summary, applied
    )
    VALUES (
        'resend', trim(p_svix_id), trim(p_provider_message_id), p_event_type, p_event_timestamp, COALESCE(p_summary, '{}'::jsonb), false
    )
    ON CONFLICT (provider, svix_id) DO NOTHING;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('duplicate', true, 'applied', false, 'buffered', false);
    END IF;

    SELECT * INTO v_outbox
    FROM public.email_outbox
    WHERE provider_message_id = trim(p_provider_message_id)
    FOR UPDATE;

    -- Worker may still be committing provider_message_id: buffer event (applied=false) for automatic replay!
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'duplicate', false,
            'applied', false,
            'buffered', true,
            'reason', 'buffered_before_worker_commit'
        );
    END IF;

    v_current_rank := CASE v_outbox.status
        WHEN 'queued' THEN 1
        WHEN 'processing' THEN 1
        WHEN 'provider_accepted' THEN 2
        WHEN 'delayed' THEN 3
        WHEN 'delivered' THEN 4
        WHEN 'bounced' THEN 5
        WHEN 'failed' THEN 5
        WHEN 'expired' THEN 5
        WHEN 'cancelled' THEN 5
        ELSE 0
    END;

    v_target_status := CASE p_event_type
        WHEN 'email.sent' THEN 'provider_accepted'
        WHEN 'email.delivery_delayed' THEN 'delayed'
        WHEN 'email.delivered' THEN 'delivered'
        WHEN 'email.bounced' THEN 'bounced'
        WHEN 'email.complained' THEN 'bounced'
        WHEN 'email.failed' THEN 'failed'
        ELSE v_outbox.status
    END;

    v_incoming_rank := CASE v_target_status
        WHEN 'provider_accepted' THEN 2
        WHEN 'delayed' THEN 3
        WHEN 'delivered' THEN 4
        WHEN 'bounced' THEN 5
        WHEN 'failed' THEN 5
        ELSE 0
    END;

    IF v_incoming_rank > v_current_rank THEN
        UPDATE public.email_outbox
        SET status = v_target_status,
            protected_token_payload = CASE
                WHEN v_target_status IN ('delivered', 'bounced', 'failed', 'expired', 'cancelled') THEN NULL
                ELSE protected_token_payload
            END,
            provider_accepted_at = COALESCE(provider_accepted_at, CASE WHEN p_event_type = 'email.sent' THEN p_event_timestamp ELSE NULL END),
            delayed_at = COALESCE(delayed_at, CASE WHEN p_event_type = 'email.delivery_delayed' THEN p_event_timestamp ELSE NULL END),
            delivered_at = COALESCE(delivered_at, CASE WHEN p_event_type = 'email.delivered' THEN p_event_timestamp ELSE NULL END),
            bounced_at = COALESCE(bounced_at, CASE WHEN p_event_type IN ('email.bounced', 'email.complained') THEN p_event_timestamp ELSE NULL END),
            failed_at = COALESCE(failed_at, CASE WHEN p_event_type = 'email.failed' THEN p_event_timestamp ELSE NULL END),
            last_error_code = CASE WHEN p_event_type IN ('email.bounced', 'email.complained', 'email.failed') THEN p_event_type ELSE last_error_code END,
            last_error_message = COALESCE(p_error_reason, last_error_message),
            last_webhook_event_at = GREATEST(COALESCE(last_webhook_event_at, p_event_timestamp), p_event_timestamp),
            updated_at = now()
        WHERE id = v_outbox.id;
    ELSE
        UPDATE public.email_outbox
        SET delayed_at = COALESCE(delayed_at, CASE WHEN p_event_type = 'email.delivery_delayed' THEN p_event_timestamp ELSE NULL END),
            provider_accepted_at = COALESCE(provider_accepted_at, CASE WHEN p_event_type = 'email.sent' THEN p_event_timestamp ELSE NULL END),
            last_webhook_event_at = GREATEST(COALESCE(last_webhook_event_at, p_event_timestamp), p_event_timestamp),
            updated_at = now()
        WHERE id = v_outbox.id;
    END IF;

    UPDATE public.email_webhook_events
    SET applied = true
    WHERE provider = 'resend' AND svix_id = trim(p_svix_id);

    RETURN jsonb_build_object(
        'duplicate', false,
        'applied', v_incoming_rank > v_current_rank,
        'buffered', false,
        'outbox_id', v_outbox.id,
        'status', CASE WHEN v_incoming_rank > v_current_rank THEN v_target_status ELSE v_outbox.status END
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.store_outbox_provider_accepted(
    p_outbox_id UUID,
    p_provider TEXT,
    p_provider_message_id TEXT,
    p_accepted_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_outbox public.email_outbox%ROWTYPE;
    v_evt RECORD;
    v_replayed INTEGER := 0;
    v_curr_rank INTEGER;
    v_next_status TEXT;
    v_next_rank INTEGER;
BEGIN
    SELECT * INTO v_outbox
    FROM public.email_outbox
    WHERE id = p_outbox_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'not_found');
    END IF;

    UPDATE public.email_outbox
    SET provider = COALESCE(NULLIF(trim(p_provider), ''), provider),
        provider_message_id = trim(p_provider_message_id),
        status = CASE WHEN status IN ('queued', 'processing') THEN 'provider_accepted' ELSE status END,
        protected_token_payload = NULL,
        locked_by = NULL,
        locked_at = NULL,
        provider_accepted_at = COALESCE(provider_accepted_at, p_accepted_at),
        last_error_code = NULL,
        last_error_message = NULL,
        updated_at = p_accepted_at
    WHERE id = v_outbox.id
    RETURNING * INTO v_outbox;

    FOR v_evt IN
        SELECT *
        FROM public.email_webhook_events
        WHERE provider = 'resend'
          AND provider_message_id = trim(p_provider_message_id)
          AND applied = false
        ORDER BY event_timestamp ASC, processed_at ASC
    LOOP
        SELECT * INTO v_outbox FROM public.email_outbox WHERE id = p_outbox_id;
        v_curr_rank := CASE v_outbox.status
            WHEN 'queued' THEN 1
            WHEN 'processing' THEN 1
            WHEN 'provider_accepted' THEN 2
            WHEN 'delayed' THEN 3
            WHEN 'delivered' THEN 4
            WHEN 'bounced' THEN 5
            WHEN 'failed' THEN 5
            WHEN 'expired' THEN 5
            WHEN 'cancelled' THEN 5
            ELSE 0
        END;
        v_next_status := CASE v_evt.event_type
            WHEN 'email.sent' THEN 'provider_accepted'
            WHEN 'email.delivery_delayed' THEN 'delayed'
            WHEN 'email.delivered' THEN 'delivered'
            WHEN 'email.bounced' THEN 'bounced'
            WHEN 'email.complained' THEN 'bounced'
            WHEN 'email.failed' THEN 'failed'
            ELSE v_outbox.status
        END;
        v_next_rank := CASE v_next_status
            WHEN 'provider_accepted' THEN 2
            WHEN 'delayed' THEN 3
            WHEN 'delivered' THEN 4
            WHEN 'bounced' THEN 5
            WHEN 'failed' THEN 5
            ELSE 0
        END;

        IF v_next_rank > v_curr_rank THEN
            UPDATE public.email_outbox
            SET status = v_next_status,
                delivered_at = COALESCE(delivered_at, CASE WHEN v_evt.event_type = 'email.delivered' THEN v_evt.event_timestamp ELSE NULL END),
                delayed_at = COALESCE(delayed_at, CASE WHEN v_evt.event_type = 'email.delivery_delayed' THEN v_evt.event_timestamp ELSE NULL END),
                bounced_at = COALESCE(bounced_at, CASE WHEN v_evt.event_type IN ('email.bounced', 'email.complained') THEN v_evt.event_timestamp ELSE NULL END),
                failed_at = COALESCE(failed_at, CASE WHEN v_evt.event_type = 'email.failed' THEN v_evt.event_timestamp ELSE NULL END),
                last_webhook_event_at = GREATEST(COALESCE(last_webhook_event_at, v_evt.event_timestamp), v_evt.event_timestamp),
                updated_at = now()
            WHERE id = v_outbox.id;
        END IF;

        UPDATE public.email_webhook_events SET applied = true WHERE id = v_evt.id;
        v_replayed := v_replayed + 1;
    END LOOP;

    SELECT status INTO v_next_status FROM public.email_outbox WHERE id = p_outbox_id;
    RETURN jsonb_build_object('updated', true, 'replayed_webhooks', v_replayed, 'status', v_next_status);
END;
$$;

REVOKE ALL ON FUNCTION public.store_outbox_provider_accepted(UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_outbox_provider_accepted(UUID, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

-- 10. Periodic Worker Scheduling Check (registers pg_cron job only if pg_cron + settings exist)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
       AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
       AND NULLIF(current_setting('app.settings.outbox_worker_url', true), '') IS NOT NULL
       AND NULLIF(current_setting('app.settings.outbox_worker_secret', true), '') IS NOT NULL THEN
        PERFORM cron.schedule(
            'wsg-process-email-outbox',
            '* * * * *',
            format(
                'SELECT net.http_post(url := %L, headers := %L::jsonb, body := %L::jsonb);',
                current_setting('app.settings.outbox_worker_url', true),
                jsonb_build_object(
                    'Content-Type', 'application/json',
                    'x-outbox-secret', current_setting('app.settings.outbox_worker_secret', true)
                )::text,
                '{"workerId":"pg-cron-scheduler","limit":20}'
            )
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    -- Local/CI minimal Postgres stacks may omit pg_cron/pg_net; CI & Edge schedulers invoke process-email-outbox directly
    NULL;
END $$;
