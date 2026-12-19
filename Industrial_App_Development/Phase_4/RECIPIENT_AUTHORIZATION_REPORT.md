# WSG-01 Phase 4 — Dispatch-Time Recipient Authorization Report

## 1. Defense Against Stale, Revoked & Logged-Out Recipients

Authorizing recipients only at event creation time creates a dangerous race window if an escalation or retry runs seconds/minutes after:
- A caregiver's access is revoked,
- A caregiver or owner logs out or switches accounts on a shared phone, or
- A device changes ownership.

Phase 4 enforces **re-verification at both ingress enqueue AND worker claim/dispatch time**:

1. **Enqueue Filter (`ingest_emergency_atomic`):**
   - Collects `revoked_cg` (`device_caregivers.status <> 'active'`) and explicitly excludes revoked users from legacy `trusted_contacts` / `trusted_contact_users` unions.
2. **Claim/Dispatch Verification (`claim_emergency_outbox_jobs`):**
   - Evaluates live `authorization_valid` boolean for every job at claim time against `public.devices`, `public.emergency_events.lifecycle_state`, `public.device_caregivers`, `public.notification_devices.is_active`, and `public.device_push_tokens.active`.
   - If `authorization_valid = false` (incident closed, device unclaimed, caregiver revoked, or token deactivated on logout), `process-emergency-escalation` immediately calls `reconcile_emergency_outbox_attempt(..., 'cancelled', ...)` and skips network dispatch.
3. **Sanitized Monitoring Privacy (`get_emergency_monitoring_details`):**
   - Returns only authorized recipient display names/roles (`Owner`, `responder`, `viewer`) — **zero raw `ExponentPushToken[` strings, emails, or `device_secrets`**.
   - Confirmed via pgTAP assertion asserting serialized RPC output never contains `'ExponentPushToken['`.
