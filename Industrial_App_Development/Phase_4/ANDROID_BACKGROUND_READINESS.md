# WSG-01 Phase 4 — Android Background & Notification Readiness Audit

## 1. Audited Components & Configuration

Inspected files:
- `app/app.json`
- `app/plugins/withWSGForegroundService.js`
- `app/src/native-android/WSGConnectedDeviceService.kt`
- `app/src/native-android/EmergencyAlertActivity.kt`
- `app/src/native-android/WSGAlarmPlayer.kt`
- `app/src/native-android/WSGBootReceiver.kt`
- `app/src/native-android/WSGForegroundServiceModule.kt`
- `app/src/native-android/WSGForegroundPackage.kt`

---

## 2. Verified Capabilities & Channel Consistency

- **Channel Consistency:** `WSGConnectedDeviceService.EMERGENCY_CHANNEL_ID`, `device-emergency-ingress/index.ts`, `emergency-push-dispatch/index.ts`, `escalate-emergency/index.ts`, `send-caregiver-test-alert/index.ts`, and `channels.ts` all consistently use **`emergency_alerts_v2`** (`IMPORTANCE_HIGH`, `AudioAttributes.USAGE_ALARM`, bypass DND enabled when user permitted, lockscreen `VISIBILITY_PUBLIC`, bundled `wsg_siren`/`emergency_siren.wav`).
- **Permissions Declared (`app.json` + `withWSGForegroundService.js`):**
  `POST_NOTIFICATIONS`, `USE_FULL_SCREEN_INTENT`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, `WAKE_LOCK`, `VIBRATE`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, BLE scan/connect permissions.
- **Full-Screen Lock-Screen Activity (`EmergencyAlertActivity.kt`):**
  Correctly uses `setShowWhenLocked(true)`, `setTurnScreenOn(true)`, `FLAG_KEEP_SCREEN_ON`, `USAGE_ALARM` playback (`WSGAlarmPlayer`), and explicit caution copy that dismissing mobile alarm does not cancel physical ESP32 hardware siren.
- **Android 14+ Checks (`WSGForegroundServiceModule.kt`):**
  Exposes `canUseFullScreenIntent()`, `openFullScreenIntentSettings()`, and `getAlarmVolumeStatus()` (`STREAM_ALARM`).

---

## 3. Gaps Identified for Dedicated Android Background Reliability Phase

1. **CRITICAL — Missing `MainApplication` Native Package Registration in `withWSGForegroundService.js`:**
   - `withWSGForegroundService.js` injects AndroidManifest entries and copies `.kt` files into `android/app/src/main/java/com/sanjuamazing/app/`, **but currently lacks a `withMainApplication` mod to add `packages.add(WSGForegroundPackage())`**.
   - Impact: On fresh `expo prebuild` / EAS APK builds, `NativeModules.WSGForegroundService` will be `null` until `withMainApplication` injects `WSGForegroundPackage()`.
2. **HIGH — Android 14+ (API 34+) `BOOT_COMPLETED` Restriction on `connectedDevice` Foreground Service (`WSGBootReceiver.kt`):**
   - `WSGBootReceiver` calls `WSGConnectedDeviceService.startService(...)` directly inside `ACTION_BOOT_COMPLETED`. Android 14+ throws `ForegroundServiceStartNotAllowedException` if an app starts a `connectedDevice` foreground service from `BOOT_COMPLETED` unless `CompanionDeviceManager` association exists or fallback gracefully catches & falls back to a notification / WorkManager check.
3. **MEDIUM — Direct Native Button Sync & Doze / Force-Stop Limits:**
   - Tapping `SILENCE ALARM / ACKNOWLEDGE` inside offline `EmergencyAlertActivity.kt` currently stops local `WSGAlarmPlayer` without triggering `acknowledge_emergency_synchronized` in Supabase until MainActivity/JS opens.
   - Android OEM force-stop behavior halts background receivers/BLE until user manually reopens the app (cloud FCM wake-up via `expo_push` also cannot launch an app in Android "stopped" state until user-initiated launch).
   - No background restrictions or fake incoming calls are used or proposed to bypass Android policies.
