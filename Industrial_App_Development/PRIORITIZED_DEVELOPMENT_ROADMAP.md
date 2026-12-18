# WSG-01 Prioritized Commercial Development Roadmap

**Audit Date:** 2026-12-18  
**Constraint:** Do NOT modify firmware protocol UUIDs, break working features, or deploy to production until explicitly approved after Phase 1 audit sign-off.

---

## Roadmap Overview (4 Engineering Phases)

### Phase 2 — Critical Life-Safety & Delivery Blockers (P0 Fixes)
**Objective:** Guarantee that real emergencies trigger reliably on the ESP32 and reach authorized users in foreground, background, locked-screen, and offline-BLE (cloud Wi-Fi) scenarios without fail.

1. **Fix Native Android Plugin Registration (`app/plugins/withWSGForegroundService.js`)**
   - Add `withMainApplication` mod (supporting Kotlin `MainApplication.kt` in Expo SDK 57) to import and register `WSGForegroundPackage()`.
   - Deduplicate `emergency_siren.wav` resource copying vs `expo-notifications` plugin so Gradle `mergeResources` never fails; derive package path dynamically from `config.android.package`.
   - Remove `WSGConnectedDeviceService.startService` from `WSGBootReceiver.kt` (forbidden for `connectedDevice` on Android 14/15) or replace boot recovery with `WorkManager` / standard notification reminder to reopen monitoring.
2. **Repair End-to-End Cloud Ingress & Push Pipeline (`supabase/functions/` & `docs/migrations/`)**
   - Fix syntax error (`lines 313-318`), strict `device_token` non-null/non-empty validation, and schema mapping in `device-emergency-ingress/index.ts`.
   - Align `emergency_events` schema (allow custom/device eventId lookup or add `external_event_id TEXT UNIQUE`, add `trigger`, `is_test`, or map cleanly into `metadata` across **all** Edge Functions & `EmergencyContactService.getEmergencyHistory()`).
   - Change `channelId` in `emergency-push-dispatch`, `escalate-emergency`, and `EscalationEngineService` from `'emergency_alerts'` to `'emergency_alerts_v2'`.
   - Add FCM `google-services.json` (`android.googleServicesFile` in `app.json`) + `projectId` to `Notifications.getExpoPushTokenAsync({ projectId })`.
   - Implement headless background notification handling (`FirebaseMessagingService` / `expo-task-manager`) so incoming FCM emergency pushes launch `WSGConnectedDeviceService.triggerEmergencyAlert` (`EmergencyAlertActivity` + `USAGE_ALARM`) even when app is killed!
3. **Unify Audio/Notification Authority & Native Ack Sync**
   - Avoid triple sound playback in `EmergencySoundService.dispatchEmergencyNotification`: delegate Android emergency alarm playback + full-screen intent + notification solely to `WSGConnectedDeviceService` + `WSGAlarmPlayer` (`USAGE_ALARM`), keeping `expo-audio` / JS notifications strictly for iOS/Web or native-unavailable fallback.
   - Wire `EmergencyAlertActivity` Acknowledge button to emit a native event / launch headless service / persist acknowledgment and dismiss notification ID `2000`.
4. **Move Escalation Countdown Server-Side**
   - Trigger `escalate-emergency` via Postgres `pg_cron` / scheduled Supabase Edge Function checking unacknowledged `emergency_events` past `escalation_delay_seconds`, removing single-point failure on the victim's phone JS timer.
5. **Configure ESP32 Cloud Endpoint & Immobility Escalation (Firmware Sub-Project — Requires Separate Approval)**
   - Add second-stage `responseTimeout` escalation in `WSG01_NimBLE_Connection_Test.ino` so prolonged stillness escalates from check-in tone to `publishEmergency()`.
   - Add NTP epoch sync (`configTime`), non-blocking FreeRTOS HTTPS POST task with root CA (`WiFiClientSecure`) to `device-emergency-ingress` (sending `x-device-id`, `x-device-token`, `apikey`), and RAM-bounded retry queue.

---

### Phase 3 — Security Hardening & Multi-Unit Readiness (P0/P1 Security)
**Objective:** Make Supabase RLS, token handling, and hardware identity secure for multi-tenant consumer sales.

1. **Harden Supabase RLS & Secrets (`Migration 12`)**
   - Remove `WITH CHECK (true)` on `emergencies`, `telemetry`, and `device_health`; force ESP32 ingestion strictly through authenticated Edge Functions using `service_role`.
   - Extract `device_token` out of `public.devices` into a private owner-only table `device_secrets` (or column-restricted RPC) so `is_device_caregiver()` and `owner_user_id IS NULL` queries can never leak pairing tokens.
   - Fix cross-tenant check in `escalate-emergency/index.ts:81` to join `emergency_contacts.owner_user_id = event.owner_user_id`.
   - Fix `EscalationEngineService.ts:244` legacy `device_push_tokens` query to filter strictly by `device_id` / `user_id` (and eliminate client-side direct Expo Push calls in favor of calling authenticated Edge Function).
   - Fix `Migration 11` `transfer_device_ownership()` references (`trusted_contact_users` / create `audit_logs`), and wire `useDeviceStore.transferOwnership()` to call that RPC.
2. **Secure Per-Unit Hardware Identity & BLE Pairing**
   - Derive `DEVICE_ID` from ESP32 eFuse MAC (`WSG-XXXXXX`) instead of static `WSG-000001`.
   - Require pairing token authentication consistently on `SCAN_WIFI`, `FORGET_WIFI`, `ACK_EMERGENCY`, `SET_ESCALATION_CONFIG`, and `SET_LOG_LEVEL`.
   - Implement physical button / short pairing confirmation (e.g., button press on ESP32 to open 5-minute pairing window rather than open unauthenticated window on every power cycle).

---

### Phase 4 — Reliability, Diagnostics Truthfulness & Offline Resilience (P1/P2)
**Objective:** Ensure 100% honest hardware reporting, persistent background monitoring, and resilient recovery.

1. **Fix Startup & Connection Lifecycle**
   - Fix `AppNavigator.tsx` initialization order so `initConnectionStore()` runs before `ConnectionManager.init()`.
   - Key `App.tsx` Supabase Realtime subscriptions on `logicalDeviceId` (`WSG-XXXXXX`), never BLE MAC address, and debounce disconnect/reconnect on device ID discovery.
   - Ensure background `ConnectionManager` never permanently abandons reconnection (`FAILED`) while minimized when `AppState !== 'active'`; maintain capped 60s silent retry via native/WorkManager/BLE background loop.
   - Remove hardcoded `isOnline: true` in `useDeviceStore` (`loadOwnedDevices` / `loadSharedDevices`), and default `useAppStore.radarStatus` to `'UNKNOWN'` until live telemetry arrives.
2. **Truthful Hardware & Settings Integration**
   - Wire `SettingsScreen.handleSaveSettings` to `BluetoothService.writeEscalationConfig()`.
   - Wire `EmergencyAlertSettingsScreen` switches (`fullScreenEnabled`, `wakeScreenEnabled`, `alarmAudioEnabled`, `vibrationEnabled`, lock-screen privacy) to persisted `AsyncStorage` + native `SharedPreferences` read by `WSGConnectedDeviceService` / `WSGAlarmPlayer`; remove fake `"GRANTED"` / `"ACTIVE"` fallbacks.
   - Fix `HardwareDiagnosticsScreen` to await actual `PONG` notification with timeout, add genuine firmware speaker/buzzer/mic diagnostic test commands (without fake passes), and remove `Esp32Service.ts` catch-block fake `'ONLINE'` return.
   - Add LD2410C UART frame timeout watchdog on ESP32 (`radarHealthy = false` if frames stop for >5s), align app heartbeat staleness threshold with firmware `hb_interval` (e.g., `3 * expectedInterval`), and fix `battery_pct` `?? 100` fallback in `DeviceCommunicationService`.
   - Add shared `eventId` across ESP32 `STATUS` and `EVENT` emergency notifications to guarantee exact BLE deduplication, plus an `AsyncStorage` offline queue for unacknowledged/failed emergency syncs.
   - Add BLE payload framing / chunking for payloads > negotiated ATT MTU (`START_OTA`, long Wi-Fi passwords) and unify `requestMTU(247)`.

---

### Phase 5 — Code Consolidation, UI/UX Polish, Testing & CI Readiness (P2/P3)
**Objective:** Clean codebase, enforce automated quality gates, and achieve commercial release readiness.

1. **Consolidate Stores & Remove Dead Code**
   - Merge `useContactStore`, `useTrustedContactStore`, and `useEmergencyContactStore` into one canonical Caregiver/Emergency Contact store; delete `Test.txt`, `PlaceholderScreen.tsx`, hardcoded `Jane Doe` & `MOCK_EVENTS` arrays, and either integrate `LoginScreen.tsx` as optional auth gate or remove dead code.
   - Remove tracked binary APKs/ZIPs (`app/installed-wsg*`) from Git (`git rm --cached` + BFG/filter if desired) and deduplicate root vs `app/` config files.
   - Replace `'18 min 32 sec'` duration fallback in `EmergencySoundService.formatDuration()` with `'Just detected'` / omitted duration when `0`.
   - Replace placeholder Sentry DSN with explicit opt-in empty-check guard so crashes aren't sent to `examplePublicKey`.
2. **Test Suite, Prebuild CI & Physical QA Matrix**
   - Fix `reliableBleBehavior.test.ts:100` and Jest mock ESM configs (`expo-audio`, `expo-notifications`), fix open handles causing worker force-exit, and expand unit/integration coverage from `40.8%` toward `>= 75%` across `ConnectionManager`, `bluetoothService`, `DeviceCommunicationService`, `EmergencyPushService`, and `EscalationEngineService`.
   - Update `.github/workflows/ci.yml` to run `npm run tsc -- --noEmit` (with `--stack-size=8192`), `expo prebuild --platform android`, and Android Gradle debug compile / Kotlin unit checks.
   - Execute full physical test matrix on Android 12/13/14/15 (Samsung, Pixel, Xiaomi/OnePlus), iOS (once Apple Critical Alerts entitlement approved), and multi-unit ESP32 hardware soak tests (72h BLE + Wi-Fi + UART fault injection).
