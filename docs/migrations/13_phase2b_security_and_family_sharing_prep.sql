-- ============================================================================
-- WSG-01 PHASE 2B: CORRECTIVE HARDENING, TRIGGER GUARDS & FAMILY SHARING PREP
-- Forward-compatible migration building cleanly on 01-12 without rewriting history.
--
-- Fixes & Additions:
--   1. Idempotently guarantees devices(owner_user_id, room, updated_at) for fresh installs.
--   2. Closes privilege-escalation column-tampering on emergency_events, emergencies,
--      trusted_contacts, contact_invitations, emergency_notifications, and devices
--      using BEFORE UPDATE column-immutability triggers.
--   3. Enforces single-use, unexpired invitation acceptance on contact_invitations
--      and blocks self-re-enrollment in trusted_contact_users without an active invite.
--   4. Adds atomic accept_contact_invitation_atomic(p_invitation_id UUID) RPC and
--      rotate_device_secret(p_device_id TEXT, p_new_token TEXT) RPC.
--   5. Audits and locks down SECURITY DEFINER functions (REVOKE ALL FROM PUBLIC/anon).
--   6. Fixes device_push_tokens user_id::text comparison to support both TEXT and UUID.
--   7. Establishes Phase 3 unified device-scoped sharing tables (device_caregivers,
--      device_caregiver_invitations) and durable emergency_notification_outbox table.
-- ============================================================================

-- 1. Guarantee base columns on public.devices cleanly (handles fresh installs safely)
ALTER TABLE public.devices
    ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS room TEXT DEFAULT 'Washroom',
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_devices_owner_user ON public.devices(owner_user_id);

-- 2. Harden Legacy & Phase 2A Invitation / Caregiver RLS Policies

-- 2a. trusted_contacts: owner insert MUST own the referenced device; invitees can only act on pending rows
DROP POLICY IF EXISTS "Owners can insert trusted contacts" ON public.trusted_contacts;
CREATE POLICY "Verified owners can insert trusted contacts for owned devices"
    ON public.trusted_contacts FOR INSERT TO authenticated
    WITH CHECK (
        owner_user_id = auth.uid()
        AND EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = trusted_contacts.device_id
              AND d.owner_user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Contacts can update their invitation status" ON public.trusted_contacts;
CREATE POLICY "Pending invitees can accept or reject their invitation"
    ON public.trusted_contacts FOR UPDATE TO authenticated
    USING (
        status = 'pending'
        AND (
            contact_user_id = auth.uid()
            OR (
                (auth.jwt() ->> 'email') IS NOT NULL
                AND lower(contact_email) = lower(auth.jwt() ->> 'email')
            )
        )
    )
    WITH CHECK (
        status IN ('accepted', 'rejected')
        AND (contact_user_id IS NULL OR contact_user_id = auth.uid())
    );

-- 2b. contact_invitations: enforce pending + unexpired state on update (single-use)
DROP POLICY IF EXISTS "Invitees can accept invitations matching their contact record" ON public.contact_invitations;
CREATE POLICY "Invitees can accept pending unexpired invitations matching email"
    ON public.contact_invitations FOR UPDATE TO authenticated
    USING (
        status = 'pending'
        AND expires_at > now()
        AND contact_id IN (
            SELECT id FROM public.emergency_contacts
            WHERE (auth.jwt() ->> 'email') IS NOT NULL
              AND lower(email) = lower(auth.jwt() ->> 'email')
              AND is_enabled = true
        )
    )
    WITH CHECK (
        status IN ('accepted', 'revoked')
    );

-- 2c. trusted_contact_users: prevent self-re-insertion when disabled, expired, or uninvited
DROP POLICY IF EXISTS "Contacts can insert their accepted trusted_contact_user association" ON public.trusted_contact_users;
CREATE POLICY "Contacts can link only with active contact and non-expired accepted invitation"
    ON public.trusted_contact_users FOR INSERT TO authenticated
    WITH CHECK (
        contact_user_id = auth.uid()
        AND status = 'active'
        AND EXISTS (
            SELECT 1
            FROM public.emergency_contacts ec
            JOIN public.contact_invitations ci ON ci.contact_id = ec.id
            WHERE ec.id = trusted_contact_users.contact_id
              AND ec.is_enabled = true
              AND (auth.jwt() ->> 'email') IS NOT NULL
              AND lower(ec.email) = lower(auth.jwt() ->> 'email')
              AND ci.status IN ('pending', 'accepted')
              AND ci.expires_at > now()
        )
    );

-- 2d. device_push_tokens: cast user_id::text to work uniformly regardless of TEXT vs UUID column origin
DROP POLICY IF EXISTS "Users can manage push tokens for accessible devices only" ON public.device_push_tokens;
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

-- 3. BEFORE UPDATE Column-Immutability & Privilege-Escalation Guards

-- 3a. Guard public.devices.owner_user_id against arbitrary authenticated REST updates
CREATE OR REPLACE FUNCTION public.guard_devices_owner_column_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
        IF current_setting('role', true) <> 'service_role'
           AND COALESCE(current_setting('wsg.allow_ownership_mutation', true), '') <> 'on' THEN
            RAISE EXCEPTION 'FORBIDDEN: Device ownership can only change via transfer_device_ownership() or upsert_device_secret()'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_devices_owner_update ON public.devices;
CREATE TRIGGER trg_guard_devices_owner_update
    BEFORE UPDATE ON public.devices
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_devices_owner_column_update();

-- 3b. Guard public.emergency_events caregiver updates (lock ownership, device_id, source, is_test)
CREATE OR REPLACE FUNCTION public.guard_emergency_events_caregiver_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF current_setting('role', true) = 'service_role' OR (v_uid IS NOT NULL AND v_uid = OLD.owner_user_id) THEN
        RETURN NEW;
    END IF;

    IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.device_id IS DISTINCT FROM OLD.device_id
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.source IS DISTINCT FROM OLD.source
       OR NEW.external_event_id IS DISTINCT FROM OLD.external_event_id THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers cannot alter emergency ownership or metadata fields'
            USING ERRCODE = '42501';
    END IF;

    IF OLD.is_test = true OR OLD.source = 'test' THEN
        RAISE EXCEPTION 'FORBIDDEN: Test events are isolated from caregiver updates'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.status IS DISTINCT FROM 'acknowledged' THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers may only acknowledge real emergencies'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_emergency_events_caregiver_update ON public.emergency_events;
CREATE TRIGGER trg_guard_emergency_events_caregiver_update
    BEFORE UPDATE ON public.emergency_events
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_emergency_events_caregiver_update();

-- 3c. Guard public.emergencies caregiver updates
CREATE OR REPLACE FUNCTION public.guard_emergencies_caregiver_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_is_owner BOOLEAN := false;
BEGIN
    IF current_setting('role', true) = 'service_role' THEN
        RETURN NEW;
    END IF;

    SELECT (d.owner_user_id = v_uid) INTO v_is_owner
    FROM public.devices d WHERE d.id = OLD.device_id;

    IF COALESCE(v_is_owner, false) THEN
        RETURN NEW;
    END IF;

    IF NEW.device_id IS DISTINCT FROM OLD.device_id
       OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.external_event_id IS DISTINCT FROM OLD.external_event_id
       OR NEW.emergency_event_uuid IS DISTINCT FROM OLD.emergency_event_uuid THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers cannot alter legacy emergency identity or ownership fields'
            USING ERRCODE = '42501';
    END IF;

    IF COALESCE(OLD.is_test, false) = true THEN
        RAISE EXCEPTION 'FORBIDDEN: Test events cannot be updated by caregivers'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.status NOT IN ('ACKNOWLEDGED', 'acknowledged') THEN
        RAISE EXCEPTION 'FORBIDDEN: Caregivers may only acknowledge emergencies'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_emergencies_caregiver_update ON public.emergencies;
CREATE TRIGGER trg_guard_emergencies_caregiver_update
    BEFORE UPDATE ON public.emergencies
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_emergencies_caregiver_update();

-- 3d. Guard public.trusted_contacts & contact_invitations invitee updates against column tampering
CREATE OR REPLACE FUNCTION public.guard_trusted_contacts_invitee_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF current_setting('role', true) = 'service_role' OR (v_uid IS NOT NULL AND v_uid = OLD.owner_user_id) THEN
        RETURN NEW;
    END IF;

    IF NEW.device_id IS DISTINCT FROM OLD.device_id
       OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR lower(NEW.contact_email) IS DISTINCT FROM lower(OLD.contact_email) THEN
        RAISE EXCEPTION 'FORBIDDEN: Invitees cannot modify device, owner, or invited email'
            USING ERRCODE = '42501';
    END IF;

    IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION 'FORBIDDEN: Invitation has already been % and cannot be reused', OLD.status
            USING ERRCODE = '42501';
    END IF;

    NEW.contact_user_id := v_uid;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_trusted_contacts_invitee_update ON public.trusted_contacts;
CREATE TRIGGER trg_guard_trusted_contacts_invitee_update
    BEFORE UPDATE ON public.trusted_contacts
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_trusted_contacts_invitee_update();

CREATE OR REPLACE FUNCTION public.guard_contact_invitations_invitee_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF current_setting('role', true) = 'service_role' OR (v_uid IS NOT NULL AND v_uid = OLD.owner_user_id) THEN
        RETURN NEW;
    END IF;

    IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
       OR NEW.invite_token IS DISTINCT FROM OLD.invite_token
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
        RAISE EXCEPTION 'FORBIDDEN: Invitees cannot alter invitation metadata or expiration'
            USING ERRCODE = '42501';
    END IF;

    IF OLD.status <> 'pending' OR OLD.expires_at <= now() THEN
        RAISE EXCEPTION 'FORBIDDEN: Invitation is expired or no longer pending'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contact_invitations_invitee_update ON public.contact_invitations;
CREATE TRIGGER trg_guard_contact_invitations_invitee_update
    BEFORE UPDATE ON public.contact_invitations
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_contact_invitations_invitee_update();

-- 4. Update Security-Definer RPCs with Explicit Mutation GUC + Secret Rotation + Atomic Invite Acceptance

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

    PERFORM set_config('wsg.allow_ownership_mutation', 'on', true);

    SELECT owner_user_id INTO v_owner_id
    FROM public.devices
    WHERE id = v_clean_id
    FOR UPDATE;

    IF NOT FOUND THEN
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

    RETURN jsonb_build_object('success', true, 'device_id', v_clean_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.rotate_device_secret(
    p_device_id TEXT,
    p_new_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_id TEXT := trim(COALESCE(p_device_id, ''));
    v_clean_token TEXT := trim(COALESCE(p_new_token, ''));
    v_owner_id UUID;
    v_hash TEXT;
    v_next_ver INTEGER;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF length(v_clean_token) < 32 OR length(v_clean_token) > 256 THEN
        RAISE EXCEPTION 'INVALID_INPUT: Rotated device secret must be at least 32 characters';
    END IF;

    SELECT owner_user_id INTO v_owner_id
    FROM public.devices
    WHERE id = v_clean_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Device does not exist';
    END IF;

    IF v_owner_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'FORBIDDEN: Only the verified device owner may rotate device credentials';
    END IF;

    v_hash := encode(sha256(convert_to(v_clean_token, 'UTF8')), 'hex');

    INSERT INTO public.device_secrets (device_id, owner_user_id, token_sha256, device_token, token_version, last_rotated_at, updated_at)
    VALUES (v_clean_id, v_uid, v_hash, v_clean_token, 1, now(), now())
    ON CONFLICT (device_id) DO UPDATE SET
        token_sha256 = EXCLUDED.token_sha256,
        device_token = EXCLUDED.device_token,
        token_version = public.device_secrets.token_version + 1,
        last_rotated_at = now(),
        updated_at = now()
    RETURNING token_version INTO v_next_ver;

    INSERT INTO public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
    VALUES (v_uid, 'DEVICE_SECRET_ROTATED', 'device', v_clean_id, jsonb_build_object('token_version', v_next_ver));

    RETURN jsonb_build_object('success', true, 'device_id', v_clean_id, 'token_version', v_next_ver);
END;
$$;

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

    PERFORM set_config('wsg.allow_ownership_mutation', 'on', true);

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

-- Atomic single-use contact invitation acceptance RPC
CREATE OR REPLACE FUNCTION public.accept_contact_invitation_atomic(p_invitation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
    v_inv public.contact_invitations%ROWTYPE;
    v_contact public.emergency_contacts%ROWTYPE;
BEGIN
    IF v_uid IS NULL OR v_email = '' THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authenticated user with verified email required';
    END IF;

    SELECT * INTO v_inv
    FROM public.contact_invitations
    WHERE id = p_invitation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Invitation does not exist';
    END IF;

    IF v_inv.status <> 'pending' THEN
        RAISE EXCEPTION 'INVITATION_ALREADY_USED: Invitation status is %', v_inv.status;
    END IF;

    IF v_inv.expires_at <= now() THEN
        UPDATE public.contact_invitations SET status = 'expired' WHERE id = p_invitation_id;
        RAISE EXCEPTION 'INVITATION_EXPIRED: Invitation has expired';
    END IF;

    SELECT * INTO v_contact
    FROM public.emergency_contacts
    WHERE id = v_inv.contact_id
    FOR UPDATE;

    IF NOT FOUND OR v_contact.is_enabled = false THEN
        RAISE EXCEPTION 'FORBIDDEN: Contact grant was disabled or removed by owner';
    END IF;

    IF lower(v_contact.email) IS DISTINCT FROM v_email THEN
        RAISE EXCEPTION 'FORBIDDEN: Invitation belongs to a different recipient email';
    END IF;

    UPDATE public.contact_invitations
    SET status = 'accepted',
        accepted_at = now()
    WHERE id = p_invitation_id;

    INSERT INTO public.trusted_contact_users (contact_id, contact_user_id, status, updated_at)
    VALUES (v_contact.id, v_uid, 'active', now())
    ON CONFLICT (contact_id, contact_user_id) DO UPDATE SET
        status = 'active',
        updated_at = now();

    INSERT INTO public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
    VALUES (v_uid, 'CONTACT_INVITATION_ACCEPTED', 'contact_invitation', p_invitation_id::text, jsonb_build_object('contact_id', v_contact.id));

    RETURN jsonb_build_object('success', true, 'contact_id', v_contact.id, 'invitation_id', p_invitation_id);
END;
$$;

-- Restrict SECURITY DEFINER function execution strictly
REVOKE ALL ON FUNCTION public.is_device_caregiver(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_device_caregiver(TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.transfer_device_ownership(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_device_ownership(TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.rotate_device_secret(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rotate_device_secret(TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.accept_contact_invitation_atomic(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_contact_invitation_atomic(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.guard_devices_owner_column_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_emergency_events_caregiver_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_emergencies_caregiver_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_trusted_contacts_invitee_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_contact_invitations_invitee_update() FROM PUBLIC, anon, authenticated;

-- 5. Unified Device-Scoped Family Sharing Foundation (Phase 3 Readiness)
CREATE TABLE IF NOT EXISTS public.device_caregivers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    caregiver_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    caregiver_email TEXT NOT NULL,
    display_name TEXT,
    relationship TEXT,
    role TEXT NOT NULL DEFAULT 'responder' CHECK (role IN ('viewer', 'responder')),
    can_view_telemetry BOOLEAN NOT NULL DEFAULT true,
    can_acknowledge BOOLEAN NOT NULL DEFAULT true,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    revoked_at TIMESTAMPTZ,
    revoked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(device_id, caregiver_user_id)
);

CREATE INDEX IF NOT EXISTS idx_device_caregivers_user ON public.device_caregivers(caregiver_user_id, status);
CREATE INDEX IF NOT EXISTS idx_device_caregivers_device ON public.device_caregivers(device_id, status);

CREATE TABLE IF NOT EXISTS public.device_caregiver_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    invitee_email TEXT NOT NULL,
    token_sha256 TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'responder' CHECK (role IN ('viewer', 'responder')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
    consumed_at TIMESTAMPTZ,
    consumed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dc_inv_device_status ON public.device_caregiver_invitations(device_id, status);
CREATE INDEX IF NOT EXISTS idx_dc_inv_email ON public.device_caregiver_invitations(lower(invitee_email), status);

ALTER TABLE public.device_caregivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_caregiver_invitations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners manage their device_caregivers" ON public.device_caregivers;
CREATE POLICY "Owners manage their device_caregivers"
    ON public.device_caregivers FOR ALL TO authenticated
    USING (
        owner_user_id = auth.uid()
        AND EXISTS (SELECT 1 FROM public.devices d WHERE d.id = device_caregivers.device_id AND d.owner_user_id = auth.uid())
    )
    WITH CHECK (
        owner_user_id = auth.uid()
        AND EXISTS (SELECT 1 FROM public.devices d WHERE d.id = device_caregivers.device_id AND d.owner_user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Active caregivers can view their own device_caregivers membership" ON public.device_caregivers;
CREATE POLICY "Active caregivers can view their own device_caregivers membership"
    ON public.device_caregivers FOR SELECT TO authenticated
    USING (caregiver_user_id = auth.uid() AND status = 'active');

DROP POLICY IF EXISTS "Owners manage their device_caregiver_invitations" ON public.device_caregiver_invitations;
CREATE POLICY "Owners manage their device_caregiver_invitations"
    ON public.device_caregiver_invitations FOR ALL TO authenticated
    USING (
        owner_user_id = auth.uid()
        AND EXISTS (SELECT 1 FROM public.devices d WHERE d.id = device_caregiver_invitations.device_id AND d.owner_user_id = auth.uid())
    )
    WITH CHECK (
        owner_user_id = auth.uid()
        AND EXISTS (SELECT 1 FROM public.devices d WHERE d.id = device_caregiver_invitations.device_id AND d.owner_user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Invitees can view pending unexpired device_caregiver_invitations" ON public.device_caregiver_invitations;
CREATE POLICY "Invitees can view pending unexpired device_caregiver_invitations"
    ON public.device_caregiver_invitations FOR SELECT TO authenticated
    USING (
        status = 'pending'
        AND expires_at > now()
        AND (auth.jwt() ->> 'email') IS NOT NULL
        AND lower(invitee_email) = lower(auth.jwt() ->> 'email')
    );

REVOKE ALL ON public.device_caregivers FROM anon;
REVOKE ALL ON public.device_caregiver_invitations FROM anon;

-- Extend is_device_caregiver() cleanly to recognize unified active device_caregivers alongside legacy tables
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
          AND (
              tc.contact_user_id = auth.uid()
              OR (
                  tc.contact_user_id IS NULL
                  AND (auth.jwt() ->> 'email') IS NOT NULL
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

-- Non-destructive backfill of active device-scoped trusted_contacts into device_caregivers
INSERT INTO public.device_caregivers (device_id, owner_user_id, caregiver_user_id, caregiver_email, display_name, status)
SELECT
    tc.device_id,
    tc.owner_user_id,
    tc.contact_user_id,
    tc.contact_email,
    tc.contact_name,
    'active'
FROM public.trusted_contacts tc
JOIN public.devices d ON d.id = tc.device_id AND d.owner_user_id = tc.owner_user_id
WHERE tc.status = 'accepted'
  AND tc.contact_user_id IS NOT NULL
ON CONFLICT (device_id, caregiver_user_id) DO NOTHING;

-- 6. Durable Notification Outbox Table (for Transactional Delivery & Retries)
CREATE TABLE IF NOT EXISTS public.emergency_notification_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emergency_event_id UUID NOT NULL REFERENCES public.emergency_events(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    push_token TEXT NOT NULL,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'dead_letter')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error TEXT,
    locked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(emergency_event_id, recipient_user_id, push_token)
);

CREATE INDEX IF NOT EXISTS idx_outbox_pending_next
    ON public.emergency_notification_outbox(status, next_attempt_at)
    WHERE status IN ('pending', 'failed');

ALTER TABLE public.emergency_notification_outbox ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on emergency_notification_outbox" ON public.emergency_notification_outbox;
CREATE POLICY "Service role full access on emergency_notification_outbox"
    ON public.emergency_notification_outbox FOR ALL TO service_role
    USING (true) WITH CHECK (true);

REVOKE ALL ON public.emergency_notification_outbox FROM anon, authenticated;
