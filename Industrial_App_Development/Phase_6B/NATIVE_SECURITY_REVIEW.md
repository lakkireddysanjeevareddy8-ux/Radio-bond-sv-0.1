# WSG-01 Phase 6B — Native Security, BLE Handover & Acknowledgement Review

**Audited Code:** `WSGNativeConfigStore.kt`, `WSGNativeAckSync.kt`, `WSGConnectedDeviceService.kt`, `PendingAckQueueService.ts`, `ConnectionManager.ts`, `DeviceCommunicationService.ts`, `EmergencyScreen.tsx`  
**Regression Tests:** [phase6AndroidBackgroundReliability.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/phase6AndroidBackgroundReliability.test.ts) & [phase6bNativeQualification.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/phase6bNativeQualification.test.ts) (`28/28` suites, `244/244` tests passed)

---

## 1. Security Audit Findings & Hardening Applied

1. **Keystore AES-256-GCM Token Protection (`WSGNativeConfigStore.kt`):**
   - **Upgrade:** `saveAuthSession()` now encrypts `userAccessToken` using hardware-backed `AndroidKeyStore` (`KeyGenParameterSpec`, `AES/GCM/NoPadding`, `256`-bit key alias `wsg_native_session_key_v1`) stored under `user_access_token_enc` and explicitly removes any legacy `user_access_token` plaintext key.
   - **Logout Cleanup:** `clearSessionAndArmedState()` wipes `armed_enabled`, device ID/address, encrypted JWT, `user_id`, `user_email`, `token_expires_at`, `pending_acks`, and `processed_events`.
   - **Zero Credential Leaks:** Verified programmatically (`phase6AndroidBackgroundReliability.test.ts` Test 4) that all 9 `.kt` files contain zero `service_role` or `sb_secret_` references and do not log access tokens.

2. **Token Expiration, Account Isolation & Revoked Caregivers (`WSGNativeAckSync.kt` & `PendingAckQueueService.ts`):**
   - Checks `tokenExpiresAtSec` and HTTP `401` (`AUTH_EXPIRED`) before/during backend submission.
   - Rejects & **purges** `403` / SQLSTATE `42501` (`UNAUTHORIZED_FORBIDDEN`) from the queue immediately so a revoked caregiver cannot continue retrying unauthorized actions.
   - Binds every `PendingAckEntry` to its originating `userId` and refuses cross-user replay (`if (item.userId != userId) continue`).

3. **Honest Offline vs Server-Confirmed UI (`EmergencyScreen.tsx` & `DeviceCommunicationService.ts`):**
   - **Phase 6B Fix:** Previously `EmergencyScreen.tsx` optimistically rendered `RESPONDING (ACKNOWLEDGED)` even when `acknowledgeEmergency()` queued offline. Now `acknowledgeEmergencyWithDetails()` inspects `PendingAckQueueService` and renders:
     - `SYNCED` -> **`RESPONDING (SERVER CONFIRMED)`** / **`I'M CHECKING (SERVER CONFIRMED)`**
     - `PENDING_SYNC` -> **`QUEUED OFFLINE (PENDING SYNC)`** (with explicit alert explaining server confirmation waits for internet restoration)
     - `AUTH_EXPIRED` / `UNAUTHORIZED_FORBIDDEN` -> resets state without claiming acknowledgement.

---

## 2. BLE Foreground/Background Handover & Firmware Buffering Limitations

- **Dual-GATT Bug Fixed (`ConnectionManager.ts`):** Previously backgrounding called `setJsBleActive(false)` while JS still held its `react-native-ble-plx` `BluetoothGatt` handle open. Fixed so while JS maintains a live verified `activeSession` in background (protected by the `connectedDevice` foreground notification), native service stays in standby (`jsBleActive = true`) with **zero** disconnect/reconnect handover gap. Native `WSGConnectedDeviceService` opens GATT strictly when `jsBleActive == false` (process killed / `onTaskRemoved` / `START_STICKY` / boot restore / failed JS reconnect). Upon resume (`AppState === 'active'`), JS awaits `setJsBleActive(true)` before attaching BLE and sends `GET_STATUS`.
- **Remaining Firmware Event Replay Limitation (`WashroomSafety_ESP32.ino`):** Lines 1372–1407 emit single un-acknowledged BLE notifications (`pEventLogChar->notify()` / `pStatusChar->notify()`) without a ring-buffer replay index for missed emergencies during a momentary handover reconnect (`~300–1200ms`). On Wi-Fi-provisioned devices, independent HTTPS ingress (`device-emergency-ingress` -> Supabase -> push outbox) covers that window remotely.
