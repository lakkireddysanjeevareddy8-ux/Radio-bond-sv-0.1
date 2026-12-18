# WSG-01 Phase 3B — Emergency Routing, Push Registration & Synchronized Acknowledgement Report

## 1. Multi-Phone & Multi-Account Push Token Lifecycle

1. **Registration (`EmergencyPushService.ts`):**
   - Each authenticated phone registers its Expo push token into `notification_devices` (`onConflict: 'user_id,push_token'`) and `device_push_tokens` (`active = true`), and persists the token for the current installation under `wsg_current_expo_push_token`.
   - Multiple phones signed into the same caregiver user account each create distinct active `push_token` rows, enabling simultaneous alerts across all authorized devices.
2. **Scoped Logout Cleanup (`useAppStore.ts` -> `deactivate_user_push_token`):**
   - Signing out executes `EmergencyPushService.deactivateCurrentInstallationToken()` **before** `supabase.auth.signOut()`, calling `deactivate_user_push_token(p_push_token)` which updates ONLY `user_id = auth.uid() AND push_token = p_push_token` to `is_active = false` / `active = false`.
   - Other authorized phones belonging to the same user or other family caregivers remain active.
   - `useDeviceStore.clearAccountSessionDevices()` and `useTrustedContactStore.resetStore()` remove account-scoped shared devices and invitations from memory/cache before login switching.

---

## 2. Emergency Alert Routing (`emergency-push-dispatch/index.ts`)

1. **Recipient Resolution at Dispatch Time:**
   - Derives `devices.owner_user_id` strictly from `public.devices`.
   - Queries `public.device_caregivers` (`status = 'active'`); any user with a non-active `device_caregivers` record is placed in `revokedCaregiverIds` so stale legacy rows in `trusted_contacts` or `trusted_contact_users` cannot leak newly dispatched alerts.
   - Deduplicates Expo push tokens by string before sending.
2. **Caregiver Test Isolation (`send-caregiver-test-alert/index.ts`):**
   - Protected by `verify_jwt = true` in `supabase/config.toml` and server-side check requiring `caller.id === dev.owner_user_id`.
   - Records an isolated `emergency_events` row with `trigger = 'CAREGIVER_TEST'` and `is_test = true`, dispatching `[TEST ALERT]` notifications only to active `device_caregivers` with `escalationSuppressed: true`.
   - Test events remain invisible to caregiver history (`emergency_events` RLS requires `is_test = false` for caregivers) and never trigger escalation.

---

## 3. Synchronized Responder Acknowledgement (`acknowledge_emergency_synchronized`)

- **Database Schema (`Migration 16`):**
  - `emergency_events` gains `responding_user_id`, `responding_actor_name`, and `responding_at`.
  - `emergency_acknowledgements` records append-only responder events (`acknowledged`, `responding`, `resolved`, `cancelled`) with actor identity, role, and timestamp.
- **RPC & Mobile Integration:**
  - `DeviceCommunicationService.acknowledgeEmergency()` invokes `acknowledge_emergency_synchronized(eventId, 'responding', actorName)`.
  - Caregivers (`can_acknowledge = true`) can update shared status to `'responding'` (visible on both owner and caregiver `EmergencyScreen.tsx` and `EventsScreen.tsx`) but are blocked by PostgreSQL RLS & RPC from `'resolved'` or `'cancelled'`.
  - `acknowledge_emergency_synchronized` returns `physical_alarm_silenced: false` — physical WSG-01 siren operation remains unchanged until cleared on-site or by authorized owner cancellation.
