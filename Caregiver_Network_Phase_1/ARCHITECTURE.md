# WSG-01 Caregiver Network Phase 1 — Architecture

## Overview
The Caregiver Network enables one physical WSG-01 Washroom Safety Guardian device to be securely shared with multiple authorized family members or caregivers, each using their own authenticated WSG-01 account and smartphone, without Bluetooth pairing or physical hardware access.

## Canonical Components
- **Database (`docs/migrations/24_caregiver_network_phase1.sql`):**
  - `public.device_caregivers`: Canonical device-scoped caregiver memberships (`device_id`, `caregiver_user_id`, `owner_user_id`, `role`, `can_view_telemetry`, `can_acknowledge`, `status`).
  - `public.device_caregiver_invitations`: Single-use SHA-256 token-hashed invitations (`pending`, `accepted`, `declined`, `revoked`, `expired`).
  - `public.caregiver_audit_events`: Immutable lifecycle audit log populated by `audit_caregiver_lifecycle_changes()` triggers.
- **Edge Functions (`supabase/functions/`):**
  - `create-caregiver-invitation`: Validates owner, rate-limits, generates 32-byte CSPRNG token (stored as SHA-256), enqueues `email_outbox`, and returns a safe `inviteUrl` (`wsg01://invite?token=...`) containing zero hardware secrets.
  - `accept-caregiver-invitation`: Enforces verified email (`email_confirmed_at`), validates token hash / invitation ID, and atomically activates membership via `accept_caregiver_invitation_v2_atomic`.
  - `resend-caregiver-invitation`: Rotates token & enforces resend cooldown.
  - `revoke-caregiver-access`: Atomically revokes pending invitations or active memberships and clears outbox payloads.
- **Mobile Services & Stores (`app/src/`):**
  - `CaregiverInvitationService.ts`: Edge Function & RPC client (`getMyReceivedInvitations`, `acceptInvitationById`, `declineInvitation`, `leaveCaregiverRelationship`, `sendDeviceInvitation`).
  - `useTrustedContactStore.ts`: Caregiver invitations, received invitations, and family members state.
  - `useDeviceStore.ts`: Owned + cloud-verified shared devices (`loadSharedDevices`, `subscribeToMembershipChanges`, `clearAccountSessionDevices`, `sharedSyncStatus`).
- **UI Screens (`app/src/screens/`):**
  - `ManageTrustedContactsScreen.tsx`: Owner Caregiver Network management + WhatsApp / Native Share sheet.
  - `ReceivedInvitationsScreen.tsx`: Dedicated recipient inbox (accessible without paired hardware) with explicit Accept / Decline and privacy notice.
  - `DevicesScreen.tsx`: Shared Device cards with role badge, verified connectivity, offline sync warning, and Leave Shared Device action.
