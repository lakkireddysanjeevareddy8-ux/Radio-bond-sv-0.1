-- ============================================================================
-- WSG-01 PHASE 2B ROLLBACK SCRIPT
-- Safely reverts Migration 13 corrective triggers, Phase 3 staging tables, and outbox
-- while preserving all Phase 2A protections (Migration 12) and historical records.
-- ============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_guard_devices_owner_update ON public.devices;
DROP TRIGGER IF EXISTS trg_guard_emergency_events_caregiver_update ON public.emergency_events;
DROP TRIGGER IF EXISTS trg_guard_emergencies_caregiver_update ON public.emergencies;
DROP TRIGGER IF EXISTS trg_guard_trusted_contacts_invitee_update ON public.trusted_contacts;
DROP TRIGGER IF EXISTS trg_guard_contact_invitations_invitee_update ON public.contact_invitations;

DROP FUNCTION IF EXISTS public.guard_devices_owner_column_update();
DROP FUNCTION IF EXISTS public.guard_emergency_events_caregiver_update();
DROP FUNCTION IF EXISTS public.guard_emergencies_caregiver_update();
DROP FUNCTION IF EXISTS public.guard_trusted_contacts_invitee_update();
DROP FUNCTION IF EXISTS public.guard_contact_invitations_invitee_update();
DROP FUNCTION IF EXISTS public.rotate_device_secret(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.accept_contact_invitation_atomic(UUID);

DROP TABLE IF EXISTS public.emergency_notification_outbox;
DROP TABLE IF EXISTS public.device_caregiver_invitations;
DROP TABLE IF EXISTS public.device_caregivers;

COMMIT;
