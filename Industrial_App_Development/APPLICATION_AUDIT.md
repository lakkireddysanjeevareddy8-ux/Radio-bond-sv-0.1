# WSG-01 Application Architecture, Code Quality & Product Readiness Audit

**Audit Date:** 2026-12-18  
**Scope:** Complete repository (`app/`, `firmware/`, `supabase/`, `docs/`, `.github/`)  
**Phase:** Phase 1 — Investigation Only (no source/firmware/DB mutations performed)

---

## 1. Executive Verdict

The WSG-01 Washroom Safety Guardian codebase has progressed beyond a basic UI demo into a rich feature set (BLE GATT control, Wi-Fi provisioning, Android Kotlin foreground/alarm modules, Supabase Edge Functions, RLS migrations, and a 3D Bathroom Designer). However, **it is NOT yet ready for commercial manufacturing or safety-critical consumer deployment**.

Several **P0 (Critical Safety/Delivery)** and **P1 (High-Impact Security/Reliability)** integration gaps exist between modules that look implemented individually in isolation or unit mocks, but disconnect or fail silently when assembled into a real Android APK, Supabase backend, and ESP32 firmware pipeline.

### Severity Summary Across All Audited Domains

| Severity | Definition | Count | Key Verified Examples |
| :--- | :--- | :---: | :--- |
| **P0** | Critical safety or emergency delivery failure | **7** | `WSGForegroundPackage` never registered in `MainApplication`; `device-emergency-ingress` syntax crash + auth bypass (`device_token` null) + UUID/column schema mismatch; ESP32 `BACKEND_EMERGENCY_URL` empty + missing HTTPS CA + uptime sent as timestamp; `emergency_alerts` vs `emergency_alerts_v2` channel mismatch; escalation timer runs only in JS foreground; `WSG01_NimBLE_Connection_Test.ino` immobility prompt never escalates to emergency. |
| **P1** | High-impact reliability or security issue | **11** | `emergencies`/`telemetry`/`device_health` allow any authenticated user `INSERT WITH CHECK (true)`; `device_token` readable by caregivers/unowned select; BLE pairing token exposed unencrypted during 5-min window; `HardwareDiagnosticsScreen` fakes Ping & Speaker test passes; `SettingsScreen` never sends `SET_ESCALATION_CONFIG`; `EmergencyAlertSettingsScreen` switches are ephemeral + fake `"GRANTED"`/`"ACTIVE"`; startup `AppNavigator` state clobber; `EventsScreen` queries nonexistent `emergency_events.trigger`; `EmergencyAlertActivity` acknowledge does not update DB/BLE; `WSGBootReceiver` violates Android 15 FGS rules; `useDeviceStore` hardcodes `isOnline: true` on Supabase load. |
| **P2** | Functional or performance issue | **9** | Outbound BLE writes lack MTU chunking/framing; duplicate emergency sound/notification firing across 3 engines; `EmergencyContactService.getEmergencyHistory` vs `EscalationEngineService` fallback cross-user token leak risk; `BleForegroundService` leaks no-op if native module missing; Jest suite fails `reliableBleBehavior.test.ts` (174/175); `tsc --noEmit` overflows default Node stack in CI unless `--stack-size=8192`; `npm` binary bloat (195 MB APK/ZIP checked into `app/`); duplicate root vs `app/` configs. |
| **P3** | UI/UX and maintainability improvement | **6** | Triple contact store duplication (`useContactStore` with Jane Doe mock still wired into `EmergencyScreen`); dead screens (`LoginScreen.tsx`, `PlaceholderScreen.tsx`, `Test.txt`); fake `'18 min 32 sec'` duration fallback; `EmergencyAlertSettingsScreen` missing lock-screen privacy toggle; hard-coded Sentry example DSN fallback; Expo SDK 57 / RN 0.86 bleeding-edge dependency stability & `app.json` vs `package.json` version drift. |

---

## 2. Repository & Stack Inventory (Verified)

- **Mobile Framework:** Expo `~57.0.33`, React `19.2.3`, React Native `0.86.3`, TypeScript `~6.0.3` (`app/package.json:14-43`).
- **BLE Stack:** `react-native-ble-plx` `^3.5.1` (`app/src/services/nativeBluetoothService.ts`) + Web Bluetooth fallback (`app/src/services/bluetoothService.ts`).
- **State Management:** Zustand `^5.0.15` across 6 stores (`useAppStore`, `useConnectionStore`, `useDeviceStore`, `useContactStore`, `useTrustedContactStore`, `useEmergencyContactStore`).
- **Native Android Layer:** Custom config plugin `app/plugins/withWSGForegroundService.js` + 5 Kotlin files (`WSGConnectedDeviceService.kt`, `EmergencyAlertActivity.kt`, `WSGAlarmPlayer.kt`, `WSGBootReceiver.kt`, `WSGForegroundServiceModule.kt`, `WSGForegroundPackage.kt`).
- **Backend & Edge:** Supabase JS `^2.115.0`, SQL schema (`docs/supabase_schema.sql`) + 11 SQL migrations (`docs/migrations/01`–`11`), 3 Deno Edge Functions (`device-emergency-ingress`, `emergency-push-dispatch`, `escalate-emergency`).
- **Firmware:** Two diverging sketches under `firmware/WashroomSafety_ESP32/`:
  - `WSG01_NimBLE_Connection_Test.ino` (946 lines — active NimBLE 2.6.0 diagnostic firmware, mic disabled, no cloud URL).
  - `WashroomSafety_ESP32.ino` (2,681 lines — legacy Classic BLE / WebServer / different GPIO pins).

---

## 3. Code Quality & Architecture Audit Findings

### 3.1 Startup & Initialization Sequence (`P1`)
- **Finding [Verified]:** `app/src/navigation/AppNavigator.tsx:103-105` executes `await ConnectionManager.init()` **before** `await useConnectionStore.getState().initConnectionStore()`. `ConnectionManager.init()` immediately transitions to `'CHECKING'` and initiates background BLE verification/connect (`ConnectionManager.ts:89-111`), which is then overwritten by `initConnectionStore()` setting `{ status: 'disconnected', connectedDevice: null }` and resetting `bluetoothStatus` to `'DISCONNECTED'` (`useConnectionStore.ts:273-276`).
- **Finding [Verified]:** `app/App.tsx:161-176` ties `deviceService.connectToSupabaseDevice(realTargetId)` directly to `connectedDevice?.id`, which in BLE mode is the **Bluetooth MAC address** (`24:6F:...`), whereas Supabase `devices`, `emergencies`, and `device_health` key on the **logical device ID** (`WSG-000001`). Consequently, Supabase Realtime filters (`device_id=eq.${deviceId}`) subscribe to the MAC address and miss cloud rows; furthermore, any transient `connectedDevice?.id` change triggers `useEffect` cleanup -> `deviceService.disconnect()`.
- **Finding [Verified]:** `app/App.tsx:57` fires `useDeviceStore.getState().initDeviceStore()` without `await` or error handling, creating a race with `AppNavigator` permission/onboarding evaluation (`AppNavigator.tsx:105-110`). Notice `AppNavigator.tsx:108` auto-completes onboarding (`if (persistedCompleted || report.allEssentialGranted)`) even if user never paired a device or logged in, while `LoginScreen.tsx` is completely unreferenced by `AppNavigator.tsx`!

### 3.2 Native-to-JS Plugin Wiring Defect (`P0`)
- **Finding [Verified]:** `app/plugins/withWSGForegroundService.js` copies Kotlin classes and `emergency_siren.wav`, and modifies `AndroidManifest.xml`, **but omits `withMainApplication`**. `WSGForegroundPackage` (`app/src/native-android/WSGForegroundPackage.kt:10-18`) is **never added** to `MainApplication`'s package list (`git grep WSGForegroundPackage` returns only `WSGForegroundPackage.kt` itself).
- **Finding [Verified]:** Inspection of the checked-in compiled `app/installed-wsg/AndroidManifest.xml` confirms zero occurrences of `WSGConnectedDeviceService`, `EmergencyAlertActivity`, `WSGBootReceiver`, or `foregroundServiceType="connectedDevice"`. At runtime in that APK, `NativeModules.WSGForegroundService` is `undefined`.

### 3.3 Simulated / Dishonest Hardware & Cloud Status Reporting (`P1` / `P2`)
Commercial safety products must never fabricate operational health:
1. **`HardwareDiagnosticsScreen.tsx:100-129, 181-202` (`P1`):** `handlePingTest` measures only the local BLE characteristic write promise duration and prints `"PONG received in X ms"` without waiting for a `PONG` notification from the ESP32. `handleSpeakerTest` sends `{"cmd":"PING"}` and reports `"Audio line checked (PAM8403 on GPIO25). Device check-in prompt: 880Hz + 660Hz dual tone"` even though `WSG01_NimBLE_Connection_Test.ino:382-385` only replies `{"status":"PONG"}` and emits no sound.
2. **`Esp32Service.ts:58-74` (`P1`):** In `verifyDeviceOverNetwork()`, any network error/timeout enters the `catch` block and returns `{ status: 'ONLINE', model: 'WSG-01', sensor: 'LD2410C', uptime: 1 }`!
3. **`EmergencyAlertSettingsScreen.tsx:54-56, 324-328` (`P1`):** Falls back to `setCanUseFullScreen(true)` if `WSGForegroundService` native module is missing, and hardcodes `Cloud Fallback & Family Push` badge as `ACTIVE` regardless of actual push token registration or `esp32CloudStatus`.
4. **`PermissionService.ts:272-281` (`P1`):** `checkBackgroundAlerts()` unconditionally returns `'granted'` without checking Android 14+ `canUseFullScreenIntent`, battery optimization exemption, or DND bypass.
5. **`EmergencySoundService.ts:641-645` (`P3`):** `formatDuration()` falls back to `'18 min 32 sec'` whenever `presenceDuration <= 0` or `undefined`.
6. **`useDeviceStore.ts:109, 175` (`P1`):** `loadOwnedDevices()` and `loadSharedDevices()` hardcode `isOnline: true` for all rows fetched from Supabase regardless of `last_seen` age or connection state.

### 3.4 Duplicate & Dead Modules (`P2` / `P3`)
- **Three overlapping Contact Stores:**
  - `useContactStore.ts` (local storage + hardcoded `'Jane Doe'` / `'John Smith'` `DEFAULT_CONTACTS`, still wired into `App.tsx:58`, `EmergencyScreen.tsx:41`, `SettingsScreen.tsx:110`).
  - `useTrustedContactStore.ts` (targets `trusted_contacts` table from migration `01` / `08`).
  - `useEmergencyContactStore.ts` (targets `emergency_contacts`, `contact_invitations`, `trusted_contact_users` from migration `09`).
- **Dual Firmware Files:** `WSG01_NimBLE_Connection_Test.ino` uses NimBLE + GPIO 16/17 (UART2 radar) + GPIO 4 (buzzer) + GPIO 25 (PAM8403), whereas `WashroomSafety_ESP32.ino` uses Bluedroid Classic BLE + GPIO 4 (radar digital OUT) + GPIO 18 (buzzer) + GPIO 14 (button). Docs and code frequently conflate the two pinmaps.
- **Duplicate Configs & Binary Bloat:** Root directory duplicates `eas.json`, `vercel.json`, `tsconfig.json`, and `package-lock.json` alongside `app/`. Tracked binaries `app/installed-wsg.apk` (97.6 MB), `app/installed-wsg.zip` (97.6 MB), and unzipped `app/installed-wsg/` inflate Git history by >200 MB. Dead files `app/src/screens/Test.txt`, `PlaceholderScreen.tsx`, and unused `LoginScreen.tsx` (1,001 lines) remain in `app/src/screens/`.

---

## 4. Verification Status Legend (Applied Across All Audit Documents)

- **[Verified]:** Directly observed in source code, SQL migrations, compiled manifest (`installed-wsg/AndroidManifest.xml`), or command execution (`tsc`, `jest`, `expo config`).
- **[Assumed / Unverified Runtime]:** Cannot be directly observed offline without live credentials or hardware access (e.g., deployed Supabase Edge Function versions/secrets, live Postgres RLS state, Apple Critical Alerts entitlement approval, physical OEM device behavior).
