-- ============================================================================
-- WSG-01 PHASE 3A: TRANSACTIONAL EMAIL OUTBOX, WEBHOOKS & CAREGIVER INVITES
-- Forward-compatible migration building cleanly on Migrations 01-13.
--
-- Features:
--   1. Extends device_caregiver_invitations with metadata, 24h expiration defaults,
--      resend counters, cooldown tracking, and revocation attribution.
--   2. Creates public.email_outbox (service_role ONLY) with idempotency keys,
--      exponential backoff scheduling, 24h expiry, and auto-cleared token payload.
--   3. Creates public.email_webhook_events for Svix ID deduplication & audit.
--   4. Creates public.email_rate_limits for invite/email anti-abuse throttling.
--   5. Adds atomic RPCs:
--      - claim_email_outbox_jobs(worker_id, limit) using FOR UPDATE SKIP LOCKED
--      - apply_resend_webhook_event(...) with out-of-order monotonic state guards
--      - get_owner_device_invitations(device_id) returning sanitized invite &
--        delivery status separately WITHOUT exposing token hashes or secrets.
-- ============================================================================

-- 1. Extend device_caregiver_invitations for 24h TTL, resend cooldown, and tracking
ALTER TABLE public.device_caregiver_invitations
    ALTER COLUMN expires_at SET DEFAULT (now() + interval '24 hours');

ALTER TABLE public.device_caregiver_invitations
    ADD COLUMN IF NOT EXISTS display_name TEXT,
    ADD COLUMN IF NOT EXISTS relationship TEXT DEFAULT 'Family / Caregiver',
    ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cooldown_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS resend_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS accepted_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS revoked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_dc_inv_token_sha256
    ON public.device_caregiver_invitations(token_sha256)
    WHERE status = 'pending';

-- 2. Persistent Transactional Email Outbox (strictly server/service_role accessible)
CREATE TABLE IF NOT EXISTS public.email_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email_type TEXT NOT NULL CHECK (
        email_type IN (
            'caregiver_invitation',
            'invitation_revoked',
            'ownership_transfer_notice',
            'security_alert',
            'emergency_fallback_email'
        )
    ),
    related_invitation_id UUID REFERENCES public.device_caregiver_invitations(id) ON DELETE CASCADE,
    owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id TEXT REFERENCES public.devices(id) ON DELETE CASCADE,
    recipient_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    template_name TEXT NOT NULL,
    template_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
    protected_token_payload TEXT, -- Cleared (NULL) immediately upon provider send, expiry, or permanent failure
    idempotency_key TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL DEFAULT 'resend',
    provider_message_id TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (
        status IN (
            'queued',
            'processing',
            'provider_accepted',
            'delivered',
            'delayed',
            'bounced',
            'failed',
            'expired'
        )
    ),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
    locked_by TEXT,
    locked_at TIMESTAMPTZ,
    last_error_code TEXT,
    last_error_message TEXT,
    provider_accepted_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    delayed_at TIMESTAMPTZ,
    bounced_at TIMESTAMPTZ,
    failed_at TIMESTAMPTZ,
    last_webhook_event_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_due
    ON public.email_outbox(status, next_attempt_at)
    WHERE status IN ('queued', 'failed');

CREATE INDEX IF NOT EXISTS idx_email_outbox_invitation
    ON public.email_outbox(related_invitation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_outbox_provider_msg
    ON public.email_outbox(provider_message_id)
    WHERE provider_message_id IS NOT NULL;

ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on email_outbox" ON public.email_outbox;
CREATE POLICY "Service role full access on email_outbox"
    ON public.email_outbox FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.email_outbox FROM PUBLIC, anon, authenticated;

-- 3. Signed Webhook Event Deduplication & Audit Table (service_role ONLY)
CREATE TABLE IF NOT EXISTS public.email_webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider TEXT NOT NULL DEFAULT 'resend',
    svix_id TEXT NOT NULL,
    provider_message_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    event_timestamp TIMESTAMPTZ NOT NULL,
    payload_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(provider, svix_id)
);

CREATE INDEX IF NOT EXISTS idx_email_webhook_msg
    ON public.email_webhook_events(provider_message_id, event_timestamp DESC);

ALTER TABLE public.email_webhook_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on email_webhook_events" ON public.email_webhook_events;
CREATE POLICY "Service role full access on email_webhook_events"
    ON public.email_webhook_events FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.email_webhook_events FROM PUBLIC, anon, authenticated;

-- 4. Email & Invitation Abuse Rate Limit Table (service_role ONLY)
CREATE TABLE IF NOT EXISTS public.email_rate_limits (
    scope_key TEXT PRIMARY KEY,
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    request_count INTEGER NOT NULL DEFAULT 1,
    last_sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.email_rate_limits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on email_rate_limits" ON public.email_rate_limits;
CREATE POLICY "Service role full access on email_rate_limits"
    ON public.email_rate_limits FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.email_rate_limits FROM PUBLIC, anon, authenticated;

-- 5. Concurrent-Safe Outbox Job Claiming RPC (FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.claim_email_outbox_jobs(
    p_worker_id TEXT,
    p_limit INTEGER DEFAULT 10
)
RETURNS SETOF public.email_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := now();
BEGIN
    -- Expire overdue jobs first and wipe any lingering protected token payload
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

    RETURN QUERY
    WITH due_jobs AS (
        SELECT id
        FROM public.email_outbox
        WHERE (
            (status = 'queued' AND next_attempt_at <= v_now)
            OR (status = 'processing' AND locked_at < (v_now - interval '5 minutes'))
        )
          AND expires_at > v_now
          AND attempt_count < max_attempts
        ORDER BY next_attempt_at ASC, created_at ASC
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

REVOKE ALL ON FUNCTION public.claim_email_outbox_jobs(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_email_outbox_jobs(TEXT, INTEGER) TO service_role;

-- 6. Out-of-Order & Deduplicated Resend Webhook Handler RPC (service_role ONLY)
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

    -- Idempotency deduplication by svix_id
    INSERT INTO public.email_webhook_events (
        provider, svix_id, provider_message_id, event_type, event_timestamp, payload_summary
    )
    VALUES (
        'resend', trim(p_svix_id), trim(p_provider_message_id), p_event_type, p_event_timestamp, COALESCE(p_summary, '{}'::jsonb)
    )
    ON CONFLICT (provider, svix_id) DO NOTHING;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('duplicate', true, 'applied', false);
    END IF;

    SELECT * INTO v_outbox
    FROM public.email_outbox
    WHERE provider_message_id = trim(p_provider_message_id)
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('duplicate', false, 'applied', false, 'reason', 'unknown_message_id');
    END IF;

    -- Monotonic status ranking handles out-of-order webhooks safely:
    -- queued(1) -> provider_accepted(2) -> delayed(3) -> delivered(4) | bounced/failed(5)
    v_current_rank := CASE v_outbox.status
        WHEN 'queued' THEN 1
        WHEN 'processing' THEN 1
        WHEN 'provider_accepted' THEN 2
        WHEN 'delayed' THEN 3
        WHEN 'delivered' THEN 4
        WHEN 'bounced' THEN 5
        WHEN 'failed' THEN 5
        WHEN 'expired' THEN 5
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
                WHEN v_target_status IN ('delivered', 'bounced', 'failed', 'expired') THEN NULL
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
        -- Still record audit timestamp without regressing state (e.g., delayed arriving after delivered)
        UPDATE public.email_outbox
        SET delayed_at = COALESCE(delayed_at, CASE WHEN p_event_type = 'email.delivery_delayed' THEN p_event_timestamp ELSE NULL END),
            provider_accepted_at = COALESCE(provider_accepted_at, CASE WHEN p_event_type = 'email.sent' THEN p_event_timestamp ELSE NULL END),
            last_webhook_event_at = GREATEST(COALESCE(last_webhook_event_at, p_event_timestamp), p_event_timestamp),
            updated_at = now()
        WHERE id = v_outbox.id;
    END IF;

    RETURN jsonb_build_object(
        'duplicate', false,
        'applied', v_incoming_rank > v_current_rank,
        'outbox_id', v_outbox.id,
        'status', CASE WHEN v_incoming_rank > v_current_rank THEN v_target_status ELSE v_outbox.status END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_resend_webhook_event(TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_resend_webhook_event(TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, JSONB) TO service_role;

-- 7. Sanitized Owner Read RPC (delivery state kept strictly separate from acceptance state; zero token/secret exposure)
CREATE OR REPLACE FUNCTION public.get_owner_device_invitations(p_device_id TEXT)
RETURNS TABLE (
    invitation_id UUID,
    device_id TEXT,
    invitee_email TEXT,
    display_name TEXT,
    relationship TEXT,
    role TEXT,
    invitation_status TEXT,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ,
    last_sent_at TIMESTAMPTZ,
    cooldown_until TIMESTAMPTZ,
    resend_count INTEGER,
    email_delivery_status TEXT,
    email_delivery_updated_at TIMESTAMPTZ,
    email_error_summary TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_device_id TEXT := trim(COALESCE(p_device_id, ''));
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.devices d
        WHERE d.id = v_clean_device_id AND d.owner_user_id = v_uid
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Only verified device owners can view device invitation delivery statuses';
    END IF;

    RETURN QUERY
    SELECT
        dci.id AS invitation_id,
        dci.device_id,
        dci.invitee_email,
        dci.display_name,
        dci.relationship,
        dci.role,
        CASE
            WHEN dci.status = 'pending' AND dci.expires_at <= now() THEN 'expired'
            ELSE dci.status
        END AS invitation_status,
        dci.expires_at,
        dci.created_at,
        dci.last_sent_at,
        dci.cooldown_until,
        dci.resend_count,
        COALESCE(latest_eo.status, 'not_queued') AS email_delivery_status,
        latest_eo.updated_at AS email_delivery_updated_at,
        latest_eo.last_error_message AS email_error_summary
    FROM public.device_caregiver_invitations dci
    LEFT JOIN LATERAL (
        SELECT eo.status, eo.updated_at, eo.last_error_message
        FROM public.email_outbox eo
        WHERE eo.related_invitation_id = dci.id
        ORDER BY eo.created_at DESC
        LIMIT 1
    ) latest_eo ON true
    WHERE dci.device_id = v_clean_device_id
      AND dci.owner_user_id = v_uid
    ORDER BY dci.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_owner_device_invitations(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_owner_device_invitations(TEXT) TO authenticated, service_role;
