# WSG-01 Security, Authentication, RLS & Credential Audit

**Audit Date:** 2026-12-18  
**Verified Files:** `docs/supabase_schema.sql`, `docs/migrations/01–11`, `supabase/functions/*`, `app/src/utils/secureTokenStorage.ts`, `app/src/services/BiometricAuthService.ts`, `app/src/services/supabaseClient.ts`, `app/src/utils/logger.ts`, `app/src/services/sentryService.ts`, `firmware/WashroomSafety_ESP32/WSG01_NimBLE_Connection_Test.ino`  
**Note:** No live production Supabase instance was accessed; all findings are verified against SQL migrations, Edge Function TypeScript, and client code in the repository. Live deployed DB state is **[Unverified Runtime]**.

---

## 1. Supabase Row-Level Security (RLS) & Database Vulnerabilities

| Finding | Location | Classification | Details & Exploitation Risk |
| :--- | :--- | :---: | :--- |
| **Wide-open `INSERT WITH CHECK (true)` for any authenticated user** | `docs/migrations/10_harden_rls_security.sql:53-55, 89-91, 135-137` | **P0** | Policies `"Authenticated users and devices can insert emergencies"`, `"Authenticated devices can insert telemetry"`, and `"Authenticated devices can insert or update device_health"` allow **any** signed-in user to insert fake emergencies, fake telemetry, or fake sensor faults into **any victim's `device_id`**, because devices do not use authenticated Supabase JWTs anyway (ESP32 uses an Edge Function with service role). |
| **Raw `device_token` exposed on `devices` table to caregivers & unowned devices** | `docs/migrations/11_device_token_vault_and_transfer.sql:7-15`, `10_harden_rls_security.sql:13-19` | **P0** | Migration 11 added `device_token TEXT` directly to `public.devices` and commented *"We can implement this via a security definer view or column privilege enforcement"* — **but never implemented column restriction**. Because `devices` `SELECT` allows `is_device_caregiver(id) OR owner_user_id IS NULL`, any caregiver or any authenticated user querying unowned devices can read raw pairing tokens and issue `PROV_WIFI`, `TEST_EMERGENCY`, `START_OTA`, or `SET_PAIRING_TOKEN` over BLE! |
| **Any caller can pass empty `device_token` in Edge Function** | `supabase/functions/device-emergency-ingress/index.ts:120` | **P0** | `else if (devRecord.device_token && devRecord.device_token.trim() !== deviceToken)` — if `devRecord.device_token` is `NULL` or `""` in Postgres, the condition is `false` and **any arbitrary `x-device-token` string is accepted as authenticated!** Furthermore, lines 99-120 fallback to `WSG-000001` leaves `devRecord` as `null`, causing `effectiveOwnerId = undefined`. |
| **Broken cross-tenant authorization in `escalate-emergency`** | `supabase/functions/escalate-emergency/index.ts:80-89` | **P0** | To check if `callerUserId` is a trusted contact of `event.owner_user_id`, it queries `trusted_contact_users` filtering **only** `.eq('contact_user_id', callerUserId).eq('status', 'active')` without joining `emergency_contacts.owner_user_id = event.owner_user_id`! Thus, **any person who is an accepted caregiver for User A is authorized to escalate emergencies belonging to User B**. |
| **SQL Migration 11 references non-existent tables** | `docs/migrations/11_device_token_vault_and_transfer.sql:70-84` | **P1** | `transfer_device_ownership()` deletes from `public.device_shares` and inserts into `public.audit_logs`, neither of which is defined in `docs/supabase_schema.sql` or migrations `01`–`10` (`trusted_contacts` / `trusted_contact_users` are used instead). Calling this RPC in Postgres will fail with `relation "public.device_shares" does not exist`. |
| **`owner_user_id IS NULL` legacy escape hatch** | `docs/migrations/09:243`, `10_harden_rls_security.sql:18, 190` | **P1** | `devices` `SELECT` allows `owner_user_id IS NULL` and `emergency_events` `INSERT` allows `owner_user_id IS NULL`, enabling unowned/orphan records to be read across tenants. |
| **Split email-based authorization (`trusted_contacts` vs `emergency_contacts`)** | `01_trusted_contacts.sql:52`, `08_family_sharing_access.sql:21`, `09_app_only_emergency_system.sql:149` | **P2** | Authorization grants access if JWT `email` matches `contact_email`. Requires strict Supabase config guaranteeing email verification prior to JWT issuance; otherwise unverified email claims could gain caregiver visibility. |

---

## 2. BLE Pairing, Token Storage & Firmware Security

### Verified Strengths
- Per-device 128-bit hex pairing token generated via `esp_random()` (`WSG01_NimBLE_Connection_Test.ino:135-143`) and stored in ESP32 NVS (`"wsg01"`).
- Client stores tokens in hardware-backed `expo-secure-store` (`SecureTokenStorage`, `AFTER_FIRST_UNLOCK`), never AsyncStorage (`app/src/utils/secureTokenStorage.ts:46-48`).
- `logger.ts` and `sentryService.ts` redact `token`, `pass`, `password`, `apikey`, etc.
- `WiFi` passwords are never returned by ESP32 over BLE (`saved` flag + `saved_ssid` only).

### Verified Security Gaps
1. **Unencrypted BLE Pairing Token Exposure Window (`P1`):**
   - `WSG01_NimBLE_Connection_Test.ino:410-420`: On **every boot/power-cycle**, `pairingWindowActive` opens for 5 minutes and any BLE client nearby can send unauthenticated `{"cmd":"GET_STATUS"}` and receive `deviceToken` in cleartext (NimBLE security / LE Secure Connections / MITM bonding is not enabled in `setupBLE()`). An attacker within BLE range during boot (or able to power-cycle a shared facility washroom) can extract the token and own the device.
2. **Hardcoded Static `DEVICE_ID = "WSG-000001"` (`P1`):**
   - `WSG01_NimBLE_Connection_Test.ino:43` hardcodes `DEVICE_ID = "WSG-000001"` for every compiled unit instead of deriving a unique chip/eFuse MAC ID (`WSG-<EFUSE_MAC>`). In commercial multi-unit production, two units in one facility or different homes collide on `WSG-000001` in `devices`, `emergency_events`, and `SecureTokenStorage` alias lookup (`['WSG-000001', 'WSG001']`!).
3. **Inconsistent BLE Command Auth & Unauthenticated Recon/Settings (`P1`):**
   - `SCAN_WIFI` and `GET_ESCALATION_CONFIG` and `SET_LOG_LEVEL` require no token (`WSG01_NimBLE_Connection_Test.ino:517, 545, 573`), allowing nearby attackers to trigger Wi-Fi scans or silence serial logs.
   - `FORGET_WIFI`, `ACK_EMERGENCY`, and `SET_ESCALATION_CONFIG` check `if (tokenIsConfigured() && ...)` rather than unconditionally rejecting missing tokens.
4. **Cloud Backup of Cleartext Token & Memory Fallback (`P2`):**
   - `SecureTokenStorage.ts:14` falls back to unencrypted in-memory `Map` if `SecureStore.isAvailableAsync()` is false (e.g., Web).
   - `SecureTokenStorage.ts:70` uploads raw `device_token` to `devices.device_token` in cleartext; coupled with the RLS issue above, token secrecy is compromised.
5. **OTA Firmware Signature & Transport Gap (`P1`):**
   - `WSG01_NimBLE_Connection_Test.ino` does NOT even implement `START_OTA` (it is only in `WashroomSafety_ESP32.ino` and `protocol.ts:204` -> returns `UNKNOWN_CMD`).
   - `FirmwareUpdateService.ts:27` contains a fallback `sha256` equal to the SHA-256 of an empty string (`e3b0c44...`) and relies on `DEFAULT_FALLBACK_RELEASE` pointing to a public Supabase Storage URL (`line 26`). There is no asymmetric ECDSA/RSA code signing check planned yet beyond SHA-256.
6. **Edge Function CORS & Rate Limiting (`P2`):**
   - All 3 Edge Functions set `Access-Control-Allow-Origin: '*'` on `OPTIONS` (and omit CORS headers on non-OPTIONS error responses), have **zero rate limiting / brute-force lockout** on `device-emergency-ingress` `x-device-token` verification, and lack replay/nonce checks.

---

## 3. Biometric & Device PIN Lock (`SettingsScreen` / `BiometricAuthService`)

### Verified Strengths
- `BiometricAuthService.ts` (`lines 63-106`) calls `LocalAuthentication.authenticateAsync({ disableDeviceFallback: false })`, allowing fingerprint, Face ID, and native device PIN/pattern/password without ever handling raw PINs.
- Auto-locks on 60s timeout (`SESSION_TIMEOUT_MS = 60000`), `AppState` transition to `background`/`inactive` (`line 25`), and `navigation.addListener('blur')` in `SettingsScreen.tsx:244-247`.
- Never gates emergency triggers, emergency cancellation, or emergency acknowledgement.

### Verified Gaps
1. **Local-Only Client Gate (`P2`):** `BiometricAuthService` gates `SettingsScreen` edit mode only in JS state (`isEditing`); it does **not** gate `EmergencyAlertSettingsScreen`, `HardwareDiagnosticsScreen`, `DevicesScreen` (`Forget Wi-Fi` / `PROV_WIFI`), or `BluetoothService.sendCommand` directly.
2. **Sign-out Relock Gap (`P3`):** `useAppStore.signOut()` does not explicitly call `BiometricAuthService.lockSettings()` (though navigation normally triggers `blur`).
3. **Simulator / Unenrolled Fallback (`Verified Safe`):** When `!capability.canAuthenticate`, it refuses unlock and prompts user to open OS Security Settings rather than bypassing.
