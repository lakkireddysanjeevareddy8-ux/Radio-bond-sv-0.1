-- ============================================================================
-- WSG-01 PHASE 2A: CRITICAL BACKEND SECURITY, TOKEN VAULT & INGRESS SCHEMA
-- Forward-compatible migration (does NOT rewrite historical migrations 01-11).
--
-- Fixes:
--   1. Drops unrestricted WITH CHECK (true) / USING (true) / owner_user_id IS NULL policies.
--   2. Isolates hardware device pairing tokens into server/owner-restricted public.device_secrets
--      and drops device_token from public.devices so caregivers/unclaimed queries never see tokens.
--   3. Creates public.audit_logs and fixes transfer_device_ownership() to use real tables.
--   4. Aligns public.emergency_events and public.emergencies schemas with edge functions and
--      adds DB-level idempotency via UNIQUE(device_id, external_event_id).
--   5. Adds ingress rate-limit and replay-protection backing tables (service_role only).
--   6. Enforces strict cross-tenant isolation, caregiver revocation, and test-event separation.
-- ============================================================================

-- 1. Audit Logs Table (required by ownership & credential transitions)
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON public.audit_logs(target_type, target_id, created_at DESC);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own audit logs" ON public.audit_logs;
CREATE POLICY "Users can view their own audit logs"
    ON public.audit_logs FOR SELECT TO authenticated
    USING (actor_user_id = auth.uid());

DROP POLICY IF EXISTS "Service role full access on audit_logs" ON public.audit_logs;
CREATE POLICY "Service role full access on audit_logs"
    ON public.audit_logs FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.audit_logs FROM anon;

-- 2. Ingress Rate Limit & Replay Cache Tables (Edge Functions / service_role only)
CREATE TABLE IF NOT EXISTS public.ingress_rate_limits (
    scope_key TEXT PRIMARY KEY,
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    request_count INTEGER NOT NULL DEFAULT 1,
    last_event_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.ingress_rate_limits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on ingress_rate_limits" ON public.ingress_rate_limits;
CREATE POLICY "Service role full access on ingress_rate_limits"
    ON public.ingress_rate_limits FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.ingress_rate_limits FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.ingress_replay_cache (
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
    PRIMARY KEY (device_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_ingress_replay_expires ON public.ingress_replay_cache(expires_at);

ALTER TABLE public.ingress_replay_cache ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on ingress_replay_cache" ON public.ingress_replay_cache;
CREATE POLICY "Service role full access on ingress_replay_cache"
    ON public.ingress_replay_cache FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.ingress_replay_cache FROM anon, authenticated;

-- 3. Isolated Server/Owner Device Secrets Vault
CREATE TABLE IF NOT EXISTS public.device_secrets (
    device_id TEXT PRIMARY KEY REFERENCES public.devices(id) ON DELETE CASCADE,
    owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    token_sha256 TEXT NOT NULL,
    device_token TEXT,
    token_version INTEGER NOT NULL DEFAULT 1,
    last_rotated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.device_secrets_quarantine (
    device_id TEXT PRIMARY KEY,
    previous_token_sha256 TEXT NOT NULL,
    quarantined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason TEXT NOT NULL DEFAULT 'unclaimed_device_token_removed_during_phase2a'
);

ALTER TABLE public.device_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_secrets_quarantine ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on device_secrets" ON public.device_secrets;
CREATE POLICY "Service role full access on device_secrets"
    ON public.device_secrets FOR ALL TO service_role
    USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Service role full access on device_secrets_quarantine" ON public.device_secrets_quarantine;
CREATE POLICY "Service role full access on device_secrets_quarantine"
    ON public.device_secrets_quarantine FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- Block direct REST table queries against device_secrets and quarantine from anon & authenticated;
-- Owners retrieve/rotate their own credentials strictly through SECURITY DEFINER RPCs below.
REVOKE ALL ON public.device_secrets FROM anon, authenticated;
REVOKE ALL ON public.device_secrets_quarantine FROM anon, authenticated;

-- Migrate existing claimed device tokens cleanly into public.device_secrets
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'devices'
          AND column_name = 'device_token'
    ) THEN
        -- Migrate tokens belonging to verified owners
        INSERT INTO public.device_secrets (device_id, owner_user_id, token_sha256, device_token)
        SELECT
            d.id,
            d.owner_user_id,
            encode(sha256(convert_to(trim(d.device_token), 'UTF8')), 'hex'),
            trim(d.device_token)
        FROM public.devices d
        WHERE d.owner_user_id IS NOT NULL
          AND d.device_token IS NOT NULL
          AND length(trim(d.device_token)) > 0
        ON CONFLICT (device_id) DO UPDATE SET
            owner_user_id = EXCLUDED.owner_user_id,
            token_sha256 = EXCLUDED.token_sha256,
            device_token = EXCLUDED.device_token,
            updated_at = now();

        -- Quarantine hashes of any unclaimed/orphaned device tokens without exposing plaintext
        INSERT INTO public.device_secrets_quarantine (device_id, previous_token_sha256)
        SELECT
            d.id,
            encode(sha256(convert_to(trim(d.device_token), 'UTF8')), 'hex')
        FROM public.devices d
        WHERE d.owner_user_id IS NULL
          AND d.device_token IS NOT NULL
          AND length(trim(d.device_token)) > 0
        ON CONFLICT (device_id) DO NOTHING;

        -- Remove device_token from public.devices so SELECT * / caregiver views cannot leak credentials
        ALTER TABLE public.devices DROP COLUMN IF EXISTS device_token;
    END IF;
END $$;

-- 4. Owner-Only Credential RPCs (caregivers, unclaimed queries, and anon strictly blocked)
CREATE OR REPLACE FUNCTION public.upsert_device_secret(
    p_device_id TEXT,
    p_raw_token TEXT,
    p_claim_proof TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_id TEXT := trim(COALESCE(p_device_id, ''));
    v_clean_token TEXT := trim(COALESCE(p_raw_token, ''));
    v_owner_id UUID;
    v_hash TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF v_clean_id = '' OR v_clean_id !~ '^[A-Za-z0-9_.:-]{4,64}$' THEN
        RAISE EXCEPTION 'INVALID_INPUT: Invalid device identifier format';
    END IF;

    IF length(v_clean_token) < 16 OR length(v_clean_token) > 256 THEN
        RAISE EXCEPTION 'INVALID_INPUT: Device pairing token must be between 16 and 256 characters';
    END IF;

    v_hash := encode(sha256(convert_to(v_clean_token, 'UTF8')), 'hex');

    SELECT owner_user_id INTO v_owner_id
    FROM public.devices
    WHERE id = v_clean_id
    FOR UPDATE;

    IF NOT FOUND THEN
        -- New physical hardware claim requires explicit proof (BLE identifier / provisioning proof)
        IF p_claim_proof IS NULL OR length(trim(p_claim_proof)) < 4 THEN
            RAISE EXCEPTION 'CLAIM_PROOF_REQUIRED: Hardware claim proof is required to register a new device';
        END IF;

        INSERT INTO public.devices (id, owner_user_id, name, device_name, updated_at)
        VALUES (v_clean_id, v_uid, 'Washroom Guardian', 'WSG-01 (' || v_clean_id || ')', now());

        v_owner_id := v_uid;
    ELSIF v_owner_id IS NULL THEN
        IF p_claim_proof IS NULL OR length(trim(p_claim_proof)) < 4 THEN
            RAISE EXCEPTION 'CLAIM_PROOF_REQUIRED: Hardware claim proof is required to claim an unowned device';
        END IF;

        UPDATE public.devices
        SET owner_user_id = v_uid,
            updated_at = now()
        WHERE id = v_clean_id AND owner_user_id IS NULL;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'CONFLICT: Device ownership changed concurrently';
        END IF;

        v_owner_id := v_uid;
    ELSIF v_owner_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'FORBIDDEN: Device is already owned by another account';
    END IF;

    INSERT INTO public.device_secrets (device_id, owner_user_id, token_sha256, device_token, token_version, last_rotated_at, updated_at)
    VALUES (v_clean_id, v_uid, v_hash, v_clean_token, 1, now(), now())
    ON CONFLICT (device_id) DO UPDATE SET
        owner_user_id = v_uid,
        token_sha256 = EXCLUDED.token_sha256,
        device_token = EXCLUDED.device_token,
        token_version = public.device_secrets.token_version + 1,
        last_rotated_at = now(),
        updated_at = now();

    INSERT INTO public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
    VALUES (
        v_uid,
        'DEVICE_SECRET_UPSERTED',
        'device',
        v_clean_id,
        jsonb_build_object('proof_present', p_claim_proof IS NOT NULL)
    );

    RETURN jsonb_build_object(
        'success', true,
        'device_id', v_clean_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_owner_device_secrets()
RETURNS TABLE (
    device_id TEXT,
    device_token TEXT,
    token_version INTEGER,
    last_rotated_at TIMESTAMPTZ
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
    SELECT ds.device_id, ds.device_token, ds.token_version, ds.last_rotated_at
    FROM public.device_secrets ds
    JOIN public.devices d ON d.id = ds.device_id
    WHERE ds.owner_user_id = v_uid
      AND d.owner_user_id = v_uid
      AND ds.device_token IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_owner_device_secret(p_device_id TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_owner_id UUID;
    v_token TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    SELECT d.owner_user_id INTO v_owner_id
    FROM public.devices d
    WHERE d.id = trim(COALESCE(p_device_id, ''));

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Device does not exist';
    END IF;

    IF v_owner_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'FORBIDDEN: Only the verified device owner may access device credentials';
    END IF;

    SELECT ds.device_token INTO v_token
    FROM public.device_secrets ds
    WHERE ds.device_id = trim(p_device_id)
      AND ds.owner_user_id = v_uid;

    RETURN v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_device_secret(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_device_secret(TEXT, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_owner_device_secrets() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_owner_device_secrets() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_owner_device_secret(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_owner_device_secret(TEXT) TO authenticated, service_role;

-- Fix transfer_device_ownership() from migration 11 (removes broken missing-table reference,
-- migrates secret ownership atomically so prior owner immediately loses credential access).
CREATE OR REPLACE FUNCTION public.transfer_device_ownership(
    p_device_id TEXT,
    p_new_owner_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_current_owner_id UUID := auth.uid();
    v_new_owner_id UUID;
    v_device_record public.devices%ROWTYPE;
    v_clean_email TEXT := lower(trim(COALESCE(p_new_owner_email, '')));
BEGIN
    IF v_current_owner_id IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    SELECT * INTO v_device_record
    FROM public.devices
    WHERE id = p_device_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Device % not found', p_device_id;
    END IF;

    IF v_device_record.owner_user_id IS DISTINCT FROM v_current_owner_id THEN
        RAISE EXCEPTION 'FORBIDDEN: Only the current verified owner can transfer ownership of this device';
    END IF;

    IF v_clean_email = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: Valid recipient email address is required';
    END IF;

    SELECT id INTO v_new_owner_id
    FROM auth.users
    WHERE lower(email) = v_clean_email
    LIMIT 1;

    IF v_new_owner_id IS NULL THEN
        RAISE EXCEPTION 'RECIPIENT_NOT_FOUND: No registered user found with email %', p_new_owner_email;
    END IF;

    IF v_new_owner_id = v_current_owner_id THEN
        RAISE EXCEPTION 'INVALID_INPUT: Device is already owned by this account';
    END IF;

    UPDATE public.devices
    SET owner_user_id = v_new_owner_id,
        updated_at = now()
    WHERE id = p_device_id;

    UPDATE public.device_secrets
    SET owner_user_id = v_new_owner_id,
        updated_at = now()
    WHERE device_id = p_device_id;

    -- Remove previous device caregiver grants tied to old owner
    DELETE FROM public.trusted_contacts
    WHERE device_id = p_device_id
      AND owner_user_id = v_current_owner_id;

    INSERT INTO public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
    VALUES (
        v_current_owner_id,
        'OWNERSHIP_TRANSFERRED',
        'device',
        p_device_id,
        jsonb_build_object('new_owner_id', v_new_owner_id, 'new_owner_email', v_clean_email)
    );

    RETURN jsonb_build_object(
        'success', true,
        'device_id', p_device_id,
        'new_owner_id', v_new_owner_id,
        'transferred_at', now()
    );
END;
$$;

-- 5. Align emergency_events & emergencies Schemas + DB-Level Idempotency
ALTER TABLE public.emergency_events
    ADD COLUMN IF NOT EXISTS external_event_id TEXT,
    ADD COLUMN IF NOT EXISTS trigger TEXT,
    ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS hardware_timestamp_raw TEXT,
    ADD COLUMN IF NOT EXISTS hardware_uptime_sec BIGINT,
    ADD COLUMN IF NOT EXISTS server_received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_emergency_events_device_external_id
    ON public.emergency_events(device_id, external_event_id)
    WHERE device_id IS NOT NULL AND external_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_emergency_events_is_test
    ON public.emergency_events(owner_user_id, is_test, created_at DESC);

ALTER TABLE public.emergencies
    ADD COLUMN IF NOT EXISTS external_event_id TEXT,
    ADD COLUMN IF NOT EXISTS emergency_event_uuid UUID REFERENCES public.emergency_events(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS hardware_uptime_sec BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_emergencies_device_external_id
    ON public.emergencies(device_id, external_event_id)
    WHERE device_id IS NOT NULL AND external_event_id IS NOT NULL;

-- 6. Strengthen Caregiver Verification Helper (checks accepted legacy grant OR active+enabled modern caregiver)
CREATE OR REPLACE FUNCTION public.is_device_caregiver(p_device_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.trusted_contacts tc
        JOIN public.devices d ON d.id = tc.device_id
        WHERE tc.device_id = p_device_id
          AND tc.owner_user_id = d.owner_user_id
          AND tc.status = 'accepted'
          AND (
              tc.contact_user_id = auth.uid()
              OR (
                  (auth.jwt() ->> 'email') IS NOT NULL
                  AND lower(tc.contact_email) = lower(auth.jwt() ->> 'email')
              )
          )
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

-- 7. Remove ALL Unrestricted / Permissive / Unclaimed Policies & Replace With Strict Tenant-Scoped RLS

-- 7a. devices
DROP POLICY IF EXISTS "Authenticated users can view owned or shared devices" ON public.devices;
DROP POLICY IF EXISTS "Users can insert devices they own" ON public.devices;
DROP POLICY IF EXISTS "Owners can update devices they own" ON public.devices;
DROP POLICY IF EXISTS "Owners can delete devices they own" ON public.devices;
DROP POLICY IF EXISTS "Caregivers can view shared devices" ON public.devices;

CREATE POLICY "Verified owners and caregivers can view owned or shared devices"
    ON public.devices FOR SELECT TO authenticated
    USING (
        owner_user_id = auth.uid()
        OR public.is_device_caregiver(id)
    );

CREATE POLICY "Owners can insert their own devices"
    ON public.devices FOR INSERT TO authenticated
    WITH CHECK (owner_user_id = auth.uid());

CREATE POLICY "Owners can update their own devices"
    ON public.devices FOR UPDATE TO authenticated
    USING (owner_user_id = auth.uid())
    WITH CHECK (owner_user_id = auth.uid());

CREATE POLICY "Owners can delete their own devices"
    ON public.devices FOR DELETE TO authenticated
    USING (owner_user_id = auth.uid());

-- 7b. emergencies (Drop permissive WITH CHECK (true) INSERT policy!)
DROP POLICY IF EXISTS "Authenticated users and devices can insert emergencies" ON public.emergencies;
DROP POLICY IF EXISTS "Caregivers and owners can update emergencies" ON public.emergencies;
DROP POLICY IF EXISTS "Authenticated users can view emergencies for their devices" ON public.emergencies;
DROP POLICY IF EXISTS "Owners can delete emergencies" ON public.emergencies;
DROP POLICY IF EXISTS "Caregivers can view shared emergencies" ON public.emergencies;

CREATE POLICY "Owners and active caregivers can view emergencies"
    ON public.emergencies FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = emergencies.device_id AND d.owner_user_id = auth.uid()
        )
        OR (
            public.is_device_caregiver(emergencies.device_id)
            AND COALESCE(emergencies.is_test, false) = false
        )
    );

CREATE POLICY "Only verified owners can insert emergencies via client"
    ON public.emergencies FOR INSERT TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = emergencies.device_id AND d.owner_user_id = auth.uid()
        )
    );

CREATE POLICY "Owners have full emergency update rights"
    ON public.emergencies FOR UPDATE TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = emergencies.device_id AND d.owner_user_id = auth.uid()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = emergencies.device_id AND d.owner_user_id = auth.uid()
        )
    );

CREATE POLICY "Active caregivers can only acknowledge non-test emergencies"
    ON public.emergencies FOR UPDATE TO authenticated
    USING (
        public.is_device_caregiver(emergencies.device_id)
        AND COALESCE(emergencies.is_test, false) = false
    )
    WITH CHECK (
        public.is_device_caregiver(emergencies.device_id)
        AND status IN ('ACKNOWLEDGED', 'acknowledged')
    );

CREATE POLICY "Owners can delete emergencies"
    ON public.emergencies FOR DELETE TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = emergencies.device_id AND d.owner_user_id = auth.uid()
        )
    );

-- 7c. emergency_events (Remove owner_user_id IS NULL leak and require ec.is_enabled = true on caregiver ack!)
DROP POLICY IF EXISTS "Owners have full control over their emergency_events" ON public.emergency_events;
DROP POLICY IF EXISTS "Authenticated users can create emergency_events" ON public.emergency_events;
DROP POLICY IF EXISTS "Active trusted contacts can view emergencies" ON public.emergency_events;
DROP POLICY IF EXISTS "Active trusted contacts can acknowledge emergencies" ON public.emergency_events;

CREATE POLICY "Owners have full control over their own emergency_events"
    ON public.emergency_events FOR ALL TO authenticated
    USING (owner_user_id = auth.uid())
    WITH CHECK (
        owner_user_id = auth.uid()
        AND (
            device_id IS NULL
            OR EXISTS (
                SELECT 1 FROM public.devices d
                WHERE d.id = emergency_events.device_id AND d.owner_user_id = auth.uid()
            )
        )
    );

CREATE POLICY "Active enabled caregivers can view real owner emergencies"
    ON public.emergency_events FOR SELECT TO authenticated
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
    );

CREATE POLICY "Active enabled caregivers can only acknowledge real emergencies"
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
    );

-- 7d. telemetry & device_health (Drop permissive WITH CHECK (true) INSERT policies)
DROP POLICY IF EXISTS "Authenticated devices can insert telemetry" ON public.telemetry;
CREATE POLICY "Owners can insert telemetry for their own devices"
    ON public.telemetry FOR INSERT TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = telemetry.device_id AND d.owner_user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Authenticated devices can insert or update device_health" ON public.device_health;
DROP POLICY IF EXISTS "Allow update device health" ON public.device_health;
DROP POLICY IF EXISTS "Allow public read device health" ON public.device_health;

-- 7e. visit_log (Drop public anon USING (true) / WITH CHECK (true) policies from 02_wellness_visits.sql)
DROP POLICY IF EXISTS "Users can view visit logs for their devices" ON public.visit_log;
DROP POLICY IF EXISTS "Allow visit inserts" ON public.visit_log;

CREATE POLICY "Owners and caregivers can view visit logs"
    ON public.visit_log FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = visit_log.device_id AND d.owner_user_id = auth.uid()
        )
        OR public.is_device_caregiver(visit_log.device_id)
    );

CREATE POLICY "Owners can insert visit logs for their devices"
    ON public.visit_log FOR INSERT TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = visit_log.device_id AND d.owner_user_id = auth.uid()
        )
    );

CREATE POLICY "Service role full access on visit_log"
    ON public.visit_log FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.visit_log FROM anon;

-- 7f. device_push_tokens (Prevent cross-account device_id push-token injection)
DROP POLICY IF EXISTS "Users can manage their own device_push_tokens" ON public.device_push_tokens;

CREATE POLICY "Users can manage push tokens for accessible devices only"
    ON public.device_push_tokens FOR ALL TO authenticated
    USING (user_id::text = auth.uid()::text)
    WITH CHECK (
        user_id::text = auth.uid()::text
        AND (
            device_id IS NULL
            OR EXISTS (
                SELECT 1 FROM public.devices d
                WHERE d.id = device_push_tokens.device_id AND d.owner_user_id = auth.uid()
            )
            OR public.is_device_caregiver(device_push_tokens.device_id)
        )
    );

-- 7g. Revoke legacy anon access across all operational tables
REVOKE ALL ON public.devices FROM anon;
REVOKE ALL ON public.emergencies FROM anon;
REVOKE ALL ON public.telemetry FROM anon;
REVOKE ALL ON public.device_health FROM anon;
REVOKE ALL ON public.device_quiet_hours FROM anon;
REVOKE ALL ON public.device_push_tokens FROM anon;
REVOKE ALL ON public.trusted_contacts FROM anon;
REVOKE ALL ON public.emergency_contacts FROM anon;
REVOKE ALL ON public.emergency_events FROM anon;
REVOKE ALL ON public.emergency_notifications FROM anon;
REVOKE ALL ON public.notification_devices FROM anon;
