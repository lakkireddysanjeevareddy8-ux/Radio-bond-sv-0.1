# Phase 10A — Family Safety Network Report

## Architecture & Workflow
1. **Owner Device Claiming:** Owner claims WSG-01 device (`devices.owner_user_id`), isolating device secrets in `device_secrets`.
2. **Secure Caregiver Invitation:** Owner invites a family member by email via `create-caregiver-invitation` Edge Function (cryptographically random single-use token; SHA-256 hash stored in `device_caregiver_invitations` with 24h expiry).
3. **Caregiver Onboarding & Acceptance:** Caregiver signs in with their own Supabase Auth account (`accept-caregiver-invitation`), verifies email match, and accepts access into `device_caregivers` without sharing owner credentials or requiring Bluetooth pairing.
4. **Remote Alerting & Sync:** Shared device appears in `useDeviceStore.loadSharedDevices()`. Remote emergencies arrive via `emergency-push-dispatch` + Supabase Realtime, and acknowledgements synchronize via `acknowledge_emergency_synchronized` without silencing the physical bathroom siren.
5. **Lifecycle & Revocation Controls:** Supports multiple family members, pending/expired/accepted states, `resend-caregiver-invitation` cooldowns, and immediate access revocation via `revoke-caregiver-access` (verified by pgTAP assertions 88 & 90).

## Role Separation
- **Caregivers cannot:** read `device_secrets`, alter Wi-Fi credentials, change detection thresholds, transfer/delete ownership, or call owner-only health transition RPCs (`record_device_health_history`).
