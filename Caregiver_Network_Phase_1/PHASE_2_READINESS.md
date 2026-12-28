# WSG-01 Caregiver Network Phase 1 — Phase 2 Readiness

## Recipient Resolution for Simultaneous Emergency Dispatch
Phase 2 emergency alert distribution can deterministically resolve all authorized recipients for a device without modifying Phase 1 membership rules:
1. **Device Owner:** `public.devices.owner_user_id`
2. **Active Caregivers:** `public.device_caregivers` where `device_id = <id> AND status = 'active'` (bound to immutable `caregiver_user_id`, with `role` and `can_acknowledge`).
3. **Active Phone Registrations:** `public.notification_devices` / `public.device_push_tokens` scoped by `user_id` and `is_active = true`.
4. **Revocation Isolation:** `revoke_caregiver_access_atomic` and `leave_caregiver_relationship_atomic` immediately transition `device_caregivers.status` to `'revoked'`, preventing future alert fan-out.

## Remaining Items for Phase 2
- Multi-phone simultaneous FCM v1 delivery verification on physical Android handsets (Phone A Owner, Phone B Caregiver 1, Phone C Caregiver 2, Phone D Unauthorized).
- Live Resend verified-domain configuration for email fallback alerts.
- End-to-end physical hardware (WSG-01) -> Supabase -> multi-caregiver push latency & delivery-receipt qualification.
