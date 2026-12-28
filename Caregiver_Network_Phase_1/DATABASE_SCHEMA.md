# WSG-01 Caregiver Network Phase 1 — Database Schema

## Canonical Tables
1. **`public.device_caregivers`** (Migrations 13, 16)
   - `id UUID PRIMARY KEY`
   - `device_id TEXT REFERENCES public.devices(id) ON DELETE CASCADE`
   - `owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE`
   - `caregiver_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE`
   - `role TEXT CHECK (role IN ('viewer', 'responder'))`
   - `can_view_telemetry BOOLEAN`, `can_acknowledge BOOLEAN`
   - `status TEXT CHECK (status IN ('active', 'revoked'))`
   - `revoked_at TIMESTAMPTZ`, `revoked_by UUID`
   - `UNIQUE(device_id, caregiver_user_id)`

2. **`public.device_caregiver_invitations`** (Migrations 13, 14, 24)
   - `id UUID PRIMARY KEY`
   - `device_id TEXT REFERENCES public.devices(id) ON DELETE CASCADE`
   - `owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE`
   - `invitee_email TEXT NOT NULL`
   - `token_sha256 TEXT NOT NULL`
   - `role TEXT CHECK (role IN ('viewer', 'responder'))`
   - `status TEXT CHECK (status IN ('pending', 'accepted', 'declined', 'revoked', 'expired'))` (extended in Migration 24)
   - `expires_at TIMESTAMPTZ DEFAULT (now() + interval '24 hours')`
   - `declined_at TIMESTAMPTZ`, `declined_by UUID` (added in Migration 24)

3. **`public.caregiver_audit_events`** (Migration 24)
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `device_id TEXT NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE`
   - `actor_user_id UUID`, `target_user_id UUID`, `invitation_id UUID`
   - `event_type TEXT CHECK (event_type IN ('invitation_created','invitation_resent','invitation_accepted','invitation_declined','invitation_revoked','invitation_expired','caregiver_activated','caregiver_revoked','caregiver_left'))`
   - `metadata JSONB`, `created_at TIMESTAMPTZ DEFAULT now()`

## Phase 1 RPCs (Migration 24)
- `public.get_my_received_invitations()` — `SECURITY DEFINER SET search_path = public, auth`
- `public.decline_caregiver_invitation_atomic(p_invitation_id UUID)` — `SECURITY DEFINER SET search_path = public, auth`
- `public.leave_caregiver_relationship_atomic(p_device_id TEXT)` — `SECURITY DEFINER SET search_path = public`
