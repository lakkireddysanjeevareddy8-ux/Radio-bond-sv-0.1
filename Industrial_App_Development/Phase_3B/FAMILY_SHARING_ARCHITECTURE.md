# WSG-01 Phase 3B — Unified Family Sharing Architecture

## 1. Purpose & Consolidation Summary

Before Phase 3B, caregiver data spanned multiple tables with inconsistent semantics:
- `device_caregivers` (Phase 2B/3A unified per-device table)
- `device_caregiver_invitations` (Phase 3A tokenized 24-hour single-use email invitations)
- `trusted_contacts` (legacy per-device table, some unbound legacy rows)
- `emergency_contacts` + `trusted_contact_users` (legacy global owner-level contact tables)
- `notification_devices` + `device_push_tokens` (push registrations across multi-device/legacy paths)

Phase 3B consolidates authoritative family sharing around **device-scoped memberships in `public.device_caregivers`** via **Migration 16 (`docs/migrations/16_phase3b_family_safety_network.sql`)**.

---

## 2. Database Consolidation (Migration 16)

1. **Safe Legacy Backfill:**
   - Bound `trusted_contacts` rows (`status = 'accepted'`, `contact_user_id IS NOT NULL`, `owner_user_id = devices.owner_user_id`, and `contact_user_id <> devices.owner_user_id`) are idempotently migrated into `public.device_caregivers` using `ON CONFLICT (device_id, caregiver_user_id) DO NOTHING`.
   - Unbound legacy rows (`contact_user_id IS NULL`) are **never** auto-linked or promoted based on email matching.

2. **Self-Caregiver Prevention:**
   - Constraint `device_caregivers_not_self_check` enforces `CHECK (owner_user_id <> caregiver_user_id)` at the PostgreSQL schema layer.

3. **Backend Authorization & Overview RPCs:**
   - `get_device_family_overview(p_device_id TEXT)`: `SECURITY DEFINER` RPC callable only by verified `devices.owner_user_id = auth.uid()`. Aggregates active caregivers with push notification readiness (`has_active_push_token`, `active_push_devices_count`, `push_platforms`, `last_push_seen_at`) without exposing `device_secrets` or push tokens themselves.
   - `get_my_shared_devices()`: Returns only devices where `device_caregivers.caregiver_user_id = auth.uid()` and `status = 'active'` (joined with `devices` and latest `device_health` metrics including `battery_pct`, `health_last_seen_at`, `monitoring_status`, and `has_active_emergency`).
   - `deactivate_user_push_token(p_push_token TEXT)`: Deactivates only the caller's `(user_id = auth.uid(), push_token = p_push_token)` records across `notification_devices` and `device_push_tokens` during sign-out or account switching.

---

## 3. Shared Data-Access Invariants

| Layer | Enforcement Point |
|---|---|
| Database RLS | `device_caregivers`, `device_caregiver_invitations`, `emergency_events` (`is_test = false` only for active caregivers), `emergency_acknowledgements` |
| Edge Functions | `emergency-push-dispatch`, `send-caregiver-test-alert`, `create-caregiver-invitation`, `accept-caregiver-invitation`, `revoke-caregiver-access` |
| Mobile State | `useDeviceStore.loadSharedDevices()`, `useTrustedContactStore.loadFamilyMembers()`, `EmergencyContactService.getEmergencyHistory()` |

### Immediate Revocation Override
In `supabase/functions/emergency-push-dispatch/index.ts`, any caregiver marked non-active (`status !== 'active'`) in `device_caregivers` is placed into `revokedCaregiverIds` and explicitly excluded even if an uncleaned row exists in `trusted_contacts` or `trusted_contact_users`. Simultaneously, `useDeviceStore.loadSharedDevices()` prunes revoked shared devices from local state on reload.
