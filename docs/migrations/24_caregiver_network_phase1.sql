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
