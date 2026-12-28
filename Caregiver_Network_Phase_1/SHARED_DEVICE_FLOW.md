# WSG-01 Caregiver Network Phase 1 — Shared Device Flow

1. **Owner Creates Invite:** Owner opens `Settings` -> `Manage & Invite Caregivers`, selects owned device, enters caregiver email, name, relationship, and role (`responder` or `viewer`), and sends. Owner may also share the single-use `inviteUrl` via WhatsApp or native Share sheet.
2. **Recipient Views Received Invitations:** Recipient signs in with their own verified email account (no WSG-01 hardware or Bluetooth pairing required) and opens `Settings` -> `Received Invitations (Accept / Decline)` (or opens `wsg01://invite?token=...`).
3. **Explicit Acceptance or Decline:**
   - **Accept:** Calls `accept-caregiver-invitation` -> `accept_caregiver_invitation_v2_atomic`, creating an active `device_caregivers` row bound to `auth.uid()`, then calls `useDeviceStore.getState().loadSharedDevices()`.
   - **Decline:** Calls `decline_caregiver_invitation_atomic`, marking the invitation `declined` and cancelling queued outbox jobs.
4. **Live Sync, Resume Refresh & Revocation:**
   - `useDeviceStore.initDeviceStore()` loads owned & shared devices and subscribes to Supabase Realtime `postgres_changes` on `device_caregivers`.
   - `AppNavigator` refreshes `loadSharedDevices()` and `loadReceivedInvitations()` whenever `AppState` transitions to `'active'`.
   - Revoked devices are immediately pruned from `useDeviceStore.devices` and persisted storage.
   - If cloud refresh fails, `sharedSyncStatus` is set to `'offline'` and `DevicesScreen` displays an offline authorization warning banner.
   - `clearAccountSessionDevices()` unsubscribes from Realtime and clears shared devices on sign-out or account switch.
