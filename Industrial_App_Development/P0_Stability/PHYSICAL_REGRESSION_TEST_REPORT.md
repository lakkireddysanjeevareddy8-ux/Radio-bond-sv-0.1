# WSG-01 Physical Regression Test Report (P0 Stability)

> **Important Note:** In accordance with P0 qualification standards, CI builds and unit tests do **NOT** replace live phone verification. Because zero Android devices are currently connected via USB/ADB (`adb devices -l` returned empty), every on-device physical scenario below is **BLOCKED — Pending Physical Handset Connection & Hardened APK Installation**.

---

## 1. Automated Verification Completed Locally (Pre-Device)

| Suite / Tool | Command | Outcome | Notes |
|---|---|---|---|
| **Config Plugin Syntax** | `node --check app/plugins/withWSGForegroundService.js` | **PASS** | Exit code 0 |
| **TypeScript Static Type Check** | `npm run tsc` (`app/`) | **PASS** | Exit code 0, 0 errors |
| **Jest Unit & Stability Regression** | `npx jest --runInBand` (`app/`) | **PASS** | 33 / 33 suites, 273 / 273 tests passing (`phase9P0StabilityFix.test.ts` uses mocked `expo-notifications` & Supabase client) |

---

## 2. Physical Handset Regression Matrix (Requires USB ADB / Affected Phone)

| # | Scenario | Status | Verification Criteria on Physical Phone |
|---|---|---|---|
| 1 | **Baseline Logcat Crash Capture** | **BLOCKED (No ADB Device)** | Capture pre-fix `AndroidRuntime` / `ActivityManager` fatal stack trace & `dumpsys package com.sanjuamazing.app` before installing hardened APK |
| 2 | **Cold Startup (5 consecutive launches)** | **PENDING** | App reaches interactive Home/Onboarding screen with zero OS `"App closed because this app has a bug"` dialogs |
| 3 | **Permission-Denied BLE Connect / FGS Attempt** | **PENDING** | Denying `BLUETOOTH_CONNECT` or Nearby Devices must NOT throw `ForegroundServiceDidNotStartInTimeException` |
| 4 | **Open / Minimize / Background Resume Cycle (10x)** | **PENDING** | `ConnectionManager` maintains/reuses session cleanly without FGS start crash or UI freeze |
| 5 | **Screen Lock / Doze & Unlock** | **PENDING** | Background BLE / notification channel stays alive and unlocks without `NullPointerException` in notification `PendingIntent` |
| 6 | **Bluetooth Adapter Toggle OFF -> ON** | **PENDING** | `WSGConnectedDeviceService` closes GATT binder safely (`DeadObjectException` guarded) and cleanly transitions to `BLUETOOTH_OFF` |
| 7 | **Wi-Fi Interruption & Offline Queue Persistence** | **PENDING** | Emergencies triggered/detected while offline stay persisted in `PendingEmergencyQueueService` / `WSGNativeConfigStore` and sync cleanly on reconnect |
| 8 | **WSG-01 Gadget Restart & Auto-Reconnect** | **PENDING** | Gadget reboot transitions through `RECONNECTING` -> `CONNECTED` cleanly |
| 9 | **Screen Navigation Stress (Home -> Devices -> 3D Bathroom Designer -> Diagnostics -> Emergency Alert Settings)** | **PENDING** | 3D SVG radar sweep runs smoothly (~15fps throttled) with zero ANR or frame-drop crash |
| 10 | **Emergency Reception (Foreground & Locked Screen)** | **PENDING** | Triggers emergency alert cleanly via notification + `WSGAlarmPlayer` with clear acknowledgment synchronization |
| 11 | **Account Logout -> Different Account Login** | **PENDING** | Clears `ConnectionManager`, `WSGNativeConfigStore`, and push token cleanly with zero cross-account leakage or crash |
| 12 | **Firebase `google-services.json` Verification** | **EXTERNAL BLOCKER** | Remains `Limited Protection` honestly until `google-services.json` + FCM v1 credentials are supplied and rebuilt |
