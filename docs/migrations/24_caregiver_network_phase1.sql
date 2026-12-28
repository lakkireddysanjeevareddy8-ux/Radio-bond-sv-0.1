-- ============================================================================
-- 24_caregiver_network_phase1.sql
-- Phase 1: Caregiver Network — Declined Invitations, Caregiver Audit Events,
-- Received Invitations Listing, Decline RPC, and Leave Relationship RPC
-- ============================================================================

-- 1. Extend device_caregiver_invitations to support explicit 'declined' status
ALTER TABLE public.device_caregiver_invitations
    ADD COLUMN IF NOT EXISTS declined_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS declined_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

DO $$
DECLARE
    v_conname TEXT;
BEGIN
    SELECT c.conname INTO v_conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'device_caregiver_invitations'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%status%pending%accepted%'
    LIMIT 1;

    IF v_conname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.device_caregiver_invitations DROP CONSTRAINT %I', v_conname);
    END IF;
END $$;

ALTER TABLE public.device_caregiver_invitations
    ADD CONSTRAINT device_caregiver_invitations_status_check
    CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired'));

-- 2. Dedicated Caregiver Audit Events table (non-destructive, tenant-scoped)
CREATE TABLE IF NOT EXISTS public.caregiver_audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    target_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    invitation_id UUID REFERENCES public.device_caregiver_invitations(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'invitation_created',
            'invitation_resent',
            'invitation_accepted',
            'invitation_declined',
            'invitation_revoked',
            'invitation_expired',
            'caregiver_activated',
            'caregiver_revoked',
            'caregiver_left'
        )
    ),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_caregiver_audit_device_created
    ON public.caregiver_audit_events(device_id, created_at DESC);

ALTER TABLE public.caregiver_audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.caregiver_audit_events FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.caregiver_audit_events TO authenticated;
GRANT ALL ON TABLE public.caregiver_audit_events TO service_role;

DROP POLICY IF EXISTS "Owners and involved caregivers can view caregiver_audit_events" ON public.caregiver_audit_events;
CREATE POLICY "Owners and involved caregivers can view caregiver_audit_events"
    ON public.caregiver_audit_events FOR SELECT TO authenticated
    USING (
        actor_user_id = auth.uid()
        OR target_user_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM public.devices d
            WHERE d.id = caregiver_audit_events.device_id
              AND d.owner_user_id = auth.uid()
        )
    );

-- 3. Automatic audit trigger on invitation & membership lifecycle changes
CREATE OR REPLACE FUNCTION public.audit_caregiver_lifecycle_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_TABLE_NAME = 'device_caregiver_invitations' THEN
        IF TG_OP = 'INSERT' THEN
            INSERT INTO public.caregiver_audit_events (
                device_id, actor_user_id, invitation_id, event_type, metadata
            ) VALUES (
                NEW.device_id, NEW.owner_user_id, NEW.id, 'invitation_created',
                jsonb_build_object('role', NEW.role, 'relationship', NEW.relationship)
            );
        ELSIF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM NEW.status THEN
            INSERT INTO public.caregiver_audit_events (
                device_id, actor_user_id, target_user_id, invitation_id, event_type, metadata
            ) VALUES (
                NEW.device_id,
                COALESCE(NEW.revoked_by, NEW.declined_by, NEW.consumed_by, NEW.owner_user_id),
                COALESCE(NEW.accepted_user_id, NEW.consumed_by, NEW.declined_by),
                NEW.id,
                CASE NEW.status
                    WHEN 'accepted' THEN 'invitation_accepted'
                    WHEN 'declined' THEN 'invitation_declined'
                    WHEN 'revoked' THEN 'invitation_revoked'
                    ELSE 'invitation_expired'
                END,
                jsonb_build_object('from_status', OLD.status, 'to_status', NEW.status, 'role', NEW.role)
            );
        END IF;
    ELSIF TG_TABLE_NAME = 'device_caregivers' THEN
        IF TG_OP = 'INSERT' AND NEW.status = 'active' THEN
            INSERT INTO public.caregiver_audit_events (
                device_id, actor_user_id, target_user_id, event_type, metadata
            ) VALUES (
                NEW.device_id, NEW.owner_user_id, NEW.caregiver_user_id, 'caregiver_activated',
                jsonb_build_object('role', NEW.role, 'relationship', NEW.relationship)
            );
        ELSIF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM NEW.status THEN
            INSERT INTO public.caregiver_audit_events (
                device_id, actor_user_id, target_user_id, event_type, metadata
            ) VALUES (
                NEW.device_id,
                COALESCE(NEW.revoked_by, NEW.owner_user_id),
                NEW.caregiver_user_id,
                CASE
                    WHEN NEW.status = 'active' THEN 'caregiver_activated'
                    WHEN NEW.revoked_by = NEW.caregiver_user_id THEN 'caregiver_left'
                    ELSE 'caregiver_revoked'
                END,
                jsonb_build_object('from_status', OLD.status, 'to_status', NEW.status, 'role', NEW.role)
            );
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_dc_invitations ON public.device_caregiver_invitations;
CREATE TRIGGER trg_audit_dc_invitations
    AFTER INSERT OR UPDATE ON public.device_caregiver_invitations
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_caregiver_lifecycle_changes();

DROP TRIGGER IF EXISTS trg_audit_device_caregivers ON public.device_caregivers;
CREATE TRIGGER trg_audit_device_caregivers
    AFTER INSERT OR UPDATE ON public.device_caregivers
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_caregiver_lifecycle_changes();

-- 4. RPC: List pending unexpired invitations addressed to the authenticated, verified user
CREATE OR REPLACE FUNCTION public.get_my_received_invitations()
RETURNS TABLE (
    invitation_id UUID,
    device_id TEXT,
    device_name TEXT,
    room TEXT,
    owner_user_id UUID,
    owner_email TEXT,
    owner_name TEXT,
    role TEXT,
    relationship TEXT,
    can_view_telemetry BOOLEAN,
    can_acknowledge BOOLEAN,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT;
    v_confirmed TIMESTAMPTZ;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    SELECT lower(trim(u.email)), u.email_confirmed_at
    INTO v_email, v_confirmed
    FROM auth.users u
    WHERE u.id = v_uid;

    IF v_email IS NULL OR v_confirmed IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        inv.id AS invitation_id,
        inv.device_id,
        COALESCE(d.device_name, d.name, inv.device_id) AS device_name,
        COALESCE(d.room, 'Washroom') AS room,
        inv.owner_user_id,
        lower(trim(owner_u.email)) AS owner_email,
        COALESCE(NULLIF(trim(owner_u.raw_user_meta_data->>'full_name'), ''), split_part(owner_u.email, '@', 1)) AS owner_name,
        inv.role,
        COALESCE(inv.relationship, 'Family / Caregiver') AS relationship,
        true AS can_view_telemetry,
        (inv.role = 'responder') AS can_acknowledge,
        inv.expires_at,
        inv.created_at
    FROM public.device_caregiver_invitations inv
    JOIN public.devices d ON d.id = inv.device_id
    LEFT JOIN auth.users owner_u ON owner_u.id = inv.owner_user_id
    WHERE lower(trim(inv.invitee_email)) = v_email
      AND inv.status = 'pending'
      AND inv.expires_at > now()
    ORDER BY inv.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_received_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_received_invitations() TO authenticated, service_role;

-- 5. RPC: Explicit recipient decline (atomic, verified email match, wipes outbox token)
CREATE OR REPLACE FUNCTION public.decline_caregiver_invitation_atomic(
    p_invitation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT;
    v_confirmed TIMESTAMPTZ;
    v_inv RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    SELECT lower(trim(u.email)), u.email_confirmed_at
    INTO v_email, v_confirmed
    FROM auth.users u
    WHERE u.id = v_uid;

    IF v_email IS NULL OR v_confirmed IS NULL THEN
        RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Verified email required to decline invitation';
    END IF;

    SELECT * INTO v_inv
    FROM public.device_caregiver_invitations
    WHERE id = p_invitation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Invitation not found';
    END IF;

    IF lower(trim(v_inv.invitee_email)) IS DISTINCT FROM v_email THEN
        RAISE EXCEPTION 'FORBIDDEN: Invitation belongs to a different account';
    END IF;

    IF v_inv.status <> 'pending' THEN
        RAISE EXCEPTION 'INVALID_STATE: Invitation is already %', v_inv.status;
    END IF;

    UPDATE public.device_caregiver_invitations
    SET status = 'declined',
        declined_at = now(),
        declined_by = v_uid
    WHERE id = v_inv.id;

    UPDATE public.email_outbox
    SET status = 'cancelled',
        protected_token_payload = NULL,
        cancelled_at = now(),
        updated_at = now()
    WHERE related_invitation_id = v_inv.id
      AND status IN ('queued', 'delayed');

    RETURN jsonb_build_object('success', true, 'invitation_id', v_inv.id, 'status', 'declined');
END;
$$;

REVOKE ALL ON FUNCTION public.decline_caregiver_invitation_atomic(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decline_caregiver_invitation_atomic(UUID) TO authenticated, service_role;

-- 6. RPC: Caregiver self-leave relationship (atomic)
CREATE OR REPLACE FUNCTION public.leave_caregiver_relationship_atomic(
    p_device_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_id TEXT := trim(COALESCE(p_device_id, ''));
    v_row RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF v_clean_id = '' THEN
        RAISE EXCEPTION 'INVALID_INPUT: device_id is required';
    END IF;

    SELECT * INTO v_row
    FROM public.device_caregivers
    WHERE device_id = v_clean_id
      AND caregiver_user_id = v_uid
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Active caregiver membership not found';
    END IF;

    UPDATE public.device_caregivers
    SET status = 'revoked',
        revoked_at = now(),
        revoked_by = v_uid,
        updated_at = now()
    WHERE id = v_row.id;

    UPDATE public.trusted_contacts
    SET status = 'revoked',
        updated_at = now()
    WHERE device_id = v_clean_id
      AND contact_user_id = v_uid
      AND status = 'accepted';

    RETURN jsonb_build_object('success', true, 'device_id', v_clean_id, 'status', 'revoked');
END;
$$;

REVOKE ALL ON FUNCTION public.leave_caregiver_relationship_atomic(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_caregiver_relationship_atomic(TEXT) TO authenticated, service_role;

-- 7. Harden accept_caregiver_invitation_v2_atomic to enforce authoritative email_confirmed_at
-- and declined-state rejection inside the privileged backend transaction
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
SET search_path = public, auth
AS $$
DECLARE
    v_inv public.device_caregiver_invitations%ROWTYPE;
    v_dev public.devices%ROWTYPE;
    v_clean_email TEXT := lower(trim(COALESCE(p_caller_email, '')));
    v_auth_email TEXT;
    v_auth_confirmed TIMESTAMPTZ;
BEGIN
    SELECT lower(trim(u.email)), u.email_confirmed_at
    INTO v_auth_email, v_auth_confirmed
    FROM auth.users u
    WHERE u.id = p_caller_user_id;

    IF NOT FOUND OR v_auth_confirmed IS NULL OR v_auth_email IS DISTINCT FROM v_clean_email THEN
        RETURN jsonb_build_object('error', 'EMAIL_NOT_VERIFIED', 'status_code', 403);
    END IF;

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

    IF v_inv.status = 'declined' THEN
        RETURN jsonb_build_object('error', 'INVITATION_DECLINED', 'status_code', 409);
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
