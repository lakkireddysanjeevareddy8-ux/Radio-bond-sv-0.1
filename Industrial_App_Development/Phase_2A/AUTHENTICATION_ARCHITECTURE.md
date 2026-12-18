# WSG-01 Phase 2A Authentication Architecture

## 1. Trust Boundaries & Credential Separation

| Principal | Credential / Proof | Allowed Scope | Blocked Scope |
| :--- | :--- | :--- | :--- |
| **WSG-01 Hardware (Ingress)** | `x-device-id` + raw 32-byte pairing token (`x-device-token` / `body.token`) hashed with SHA-256 and constant-time matched against `public.device_secrets.token_sha256` | `POST` to `device-emergency-ingress` for its own claimed `device_id` only | Never receives `service_role`, cannot query tables directly, blocked if `devices.owner_user_id IS NULL` |
| **Device Owner (Mobile App)** | Supabase Auth JWT (`auth.uid() = devices.owner_user_id`) + OS Keychain/Keystore (`expo-secure-store`) | Full control of owned devices, test alerts, emergency ack/cancel/resolve, owner RPC vault recovery (`get_owner_device_secret`, `upsert_device_secret`, `transfer_device_ownership`) | Cannot query `device_secrets` directly via REST, cannot access other accounts' devices or tokens |
| **Active Enabled Caregiver** | Supabase Auth JWT where `emergency_contacts.is_enabled = true AND trusted_contact_users.status = 'active'` OR `trusted_contacts.status = 'accepted'` tied to current owner | `SELECT` non-test emergencies, device status, telemetry; `UPDATE` real emergencies ONLY to `status = 'acknowledged'` | Blocked from reading/recovering `device_secrets` or pairing tokens; blocked from `cancel`/`resolve`, test emergencies, settings/ownership transfer |
| **Revoked / Disabled Caregiver** | `is_enabled = false` OR `status <> 'active'` OR deleted contact row | None for revoked owner/device | Immediately denied RLS reads/acks, push dispatch (`device_push_tokens` & `notification_devices`), and escalation |
| **Supabase Webhook / Internal Jobs** | `x-webhook-secret === WEBHOOK_SECRET` OR `Authorization: Bearer <SERVICE_ROLE_KEY>` | Server-side dispatch via `emergency-push-dispatch` and `escalate-emergency` | Owner identity is still re-verified from `public.devices` in DB rather than trusting webhook payload fields |

---

## 2. Device Pairing & Owner Recovery Flow

1. **Initial BLE Provisioning (`deviceProvisioningService` -> `SecureTokenStorage.saveDeviceToken`)**:
   - Mobile app generates a 32-byte hex pairing token (`crypto`), programs ESP32 NVS via authenticated BLE command, stores the raw token locally in `expo-secure-store`, and invokes `supabase.rpc('upsert_device_secret', { p_device_id, p_raw_token, p_claim_proof })`.
   - `upsert_device_secret` verifies `auth.uid()` is signed in, requires `p_claim_proof` (`>= 4` chars) to claim an unowned or new hardware ID, binds `owner_user_id = auth.uid()` on both `devices` and `device_secrets`, stores both `token_sha256` and owner-vaulted `device_token`, and logs `DEVICE_SECRET_UPSERTED` into `public.audit_logs`.
2. **Fresh Install / Second Authorized Phone Recovery (`SecureTokenStorage.getDeviceToken` / `syncOwnerDeviceTokens`)**:
   - If local `expo-secure-store` has no token, `SecureTokenStorage` checks `supabase.auth.getUser()` and calls `get_owner_device_secret(p_device_id)` (or `get_owner_device_secrets()`).
   - Server RPC checks `devices.owner_user_id = auth.uid()` AND `device_secrets.owner_user_id = auth.uid()`. Caregivers or unrelated users receive `FORBIDDEN` (`SecureTokenStorage` logs the block cleanly and never falls back to public queries).
3. **Ownership Transfer (`useDeviceStore.transferOwnership` -> `transfer_device_ownership`)**:
   - Atomically reassigns `devices.owner_user_id` and `device_secrets.owner_user_id` to recipient user, clears prior owner's `trusted_contacts` grants for that device, logs `OWNERSHIP_TRANSFERRED`, and deletes the local token from the former owner's `expo-secure-store`.

---

## 3. Secret Hygiene

- No Supabase `service_role` key, Firebase server key, or hardcoded pairing token exists in `app/` or `firmware/`.
- Edge Function HTTP responses never echo `device_token`, `token_sha256`, `Authorization` headers, or stack traces.
- `EmergencyPushService` log output was sanitized to avoid printing partial Expo push tokens.
