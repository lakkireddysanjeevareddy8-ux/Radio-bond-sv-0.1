# WSG-01 Crash Root Cause Report (P0 Stability Investigation)

> **Investigation Baseline:** Branch `phase-9-commercial-ui-ux`, baseline commit `e0f087c46e41f1da640763f58e2b7e934f371ae3` (`app/package.json`: `expo ~57.0.33`, `react-native 0.86.3`, `app/app.json`: `version 1.0.1`, `versionCode 2`, `package com.sanjuamazing.app`).

---

## 1. Executive Summary & Live ADB Evidence Status

**Important Qualification Disclosure:**
- **Physical ADB Device Status:** Running `adb devices -l` on the workstation reported `List of devices attached` (zero connected devices/emulators).
- Because no physical phone is attached over USB/ADB in this session, **live Logcat stack traces, exact handset OS build number, and live on-device reproduction could NOT be executed yet.** Live crash reproduction on the handset remains **BLOCKED — Physical USB ADB Connection Required**.
- **Local `installed-wsg.apk` Artifact Inspected:** Forensics on `app/installed-wsg.apk` (97,650,109 bytes, modified `2026-12-07 16:50:26`, `package="com.sanjuamazing.app"`, `versionName="1.0.1"`) and its extracted `app/installed-wsg/` contents show:
  - `classes.dex`–`classes4.dex` do **not** yet include `WSGConnectedDeviceService`, `EmergencyAlertActivity`, or the Phase 9 JS bundle (`startupRecovery` / `LIMITED_PROTECTION` are absent in `assets/index.android.bundle`).
  - `AndroidManifest.xml` includes `FirebaseInitProvider` and `ExpoFirebaseMessagingService` (via `expo-notifications`), while `google-services.json` is absent — explaining why `Default FirebaseApp is not initialized` occurs on token acquisition.
  - Meanwhile, deep static inspection of the current `phase-9-commercial-ui-ux` native Kotlin modules, Expo config plugins, React Native runtime initialization, state hydration, and critical UI components identified **multiple genuine fatal Android OS and runtime crash vectors** in the current codebase that would trigger Android's `"App closed because this app has a bug."` dialog, all of which have now been hardened in commit `80d3ff4`.

---

## 2. Verified Static Native & Runtime Crash Vectors

### Critical Crash Vector #1 (P0) — Android `ForegroundServiceDidNotStartInTimeException` & `START_STICKY` Crash Loop
- **Affected File & Method:** `app/src/native-android/WSGConnectedDeviceService.kt` (`startService`, `updateService`, `setJsBleHandover`, `triggerEmergencyAlert`, `recoverMonitoring`, `dispatchServiceIntent`, `onStartCommand`, `ensureForegroundStarted`).
- **Mechanism:**
  1. Multiple callers invoked `context.startForegroundService(intent)` via `dispatchServiceIntent(..., requireForeground = true)`.
  2. Once `startForegroundService()` is queued, Android 8–15 strictly enforces that `Service.startForeground()` be called within ~5–10 seconds, or Android terminates the process on the main thread with **`android.app.ForegroundServiceDidNotStartInTimeException`** (`RemoteServiceException`), triggering Android's system dialog `"App closed because this app has a bug."`.
  3. Previously in `ensureForegroundStarted()`, if `hasConnectedDeviceRuntimePermissions(this)` returned `false` (missing `BLUETOOTH_CONNECT` on Android 12+ or location permission on older Android), the method logged a warning and posted a regular notification **without calling `startForeground()` and without calling `stopSelf()`**.
  4. Similarly, if `startForeground(..., ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)` threw a `SecurityException` (e.g., on Android 14/15 when `connectedDevice` foreground eligibility is restricted from background/boot receivers such as `WSGBootReceiver`, or when runtime permissions are revoked), the catch block logged the error **without calling `stopSelf()`**.
  5. `onStartCommand` returned `START_STICKY` unconditionally, causing Android to repeatedly re-launch the broken service into the same fatal timeout loop.
  6. `triggerEmergencyAlert()` also routed emergency notification presentation through `dispatchServiceIntent(..., requireForeground = true)` (`connectedDevice` FGS) even when Bluetooth permissions were not granted (such as remote cloud push alerts or caregiver devices).

### Critical Crash Vector #2 (P0) — Unchecked Nullable `LaunchIntent` NPE in `buildMonitoringNotification()`
- **Affected File & Method:** `app/src/native-android/WSGConnectedDeviceService.kt` (`buildMonitoringNotification`).
- **Mechanism:** `packageManager.getLaunchIntentForPackage(packageName)` was passed directly to `PendingIntent.getActivity(this, 0, launchIntent, ...)` without a null guard. On OEM/work-profile/early-boot contexts where `getLaunchIntentForPackage` returns `null`, Android throws a `NullPointerException` (`Intent cannot be null`) inside `ensureForegroundStarted()` and `updateMonitoringNotificationUnsafe()`, killing the service and preventing `startForeground()` from completing.

### High-Impact Stability Vector #3 (P1) — Duplicate `@sentry/react-native` Expo Config Plugin & Placeholder DSN
- **Affected Files:** `app/app.json`, `app/src/services/sentryService.ts`.
- **Mechanism:**
  1. `app/app.json` declared both `["@sentry/react-native/expo", { "organization": "wsg-safety", "project": "wsg-01" }]` and `"@sentry/react-native"` (whose `app.plugin.js` exports `./expo`), executing Sentry's prebuild plugin twice on every `npx expo prebuild`.
  2. `sentryService.ts` initialized Sentry with placeholder DSN `'https://examplePublicKey@o0.ingest.sentry.io/0'` and `enabled: this.optInEnabled` even when no real `EXPO_PUBLIC_SENTRY_DSN` was provided.

### High-Impact Native Binder / Channel Guards (#4, P1)
- **Affected Files:** `app/src/native-android/WSGConnectedDeviceService.kt`, `app/src/native-android/WSGNativeAckSync.kt`, `app/src/native-android/WSGAlarmPlayer.kt`.
- **Mechanism:**
  - `BluetoothGatt` callbacks (`onConnectionStateChange` fallback `discoverServices`, `onMtuChanged`, `onServicesDiscovered`, `onDescriptorWrite`, `subscribeNextCharacteristic`) and `createChannels()`/`notify()` lacked `try/catch` protection if Bluetooth was turned off mid-handshake (`DeadObjectException`/`SecurityException`) or OEM notification channel creation failed.
  - `WSGNativeAckSync` background executor lambdas were not wrapped in top-level `try/catch` before invoking completion callbacks (`promise.resolve`).
  - `WSGAlarmPlayer.getAlarmVolumeStatus` read `currentInterruptionFilter` / `isNotificationPolicyAccessGranted` without exception guards on restricted OEM profiles.

### High-Impact JS Hydration, UI Thread & Listener Defects (#5, P1–P2)
- **Corrupt Storage Hydration (`useAppStore.ts`, `useDeviceStore.ts`):** `loadPersistedPrimedPermissionsSync()`, `loadPersistedConfigSync()`, `initAppStore()`, and `initDeviceStore()` trusted raw `JSON.parse` shapes; corrupted/null `quietHours`, `emergencyKeywords`, or `hasPrimedPermissions = null` from an older APK install could cause uncaught render/runtime `TypeError`s (`ErrorUtils` -> `originalHandler(error, true)` fatal app exit).
- **UI Thread Saturation (`Bathroom3DCanvas.tsx`):** `requestAnimationFrame` called `setPulsePhase` at 60fps, triggering 60Hz full 3D SVG polygon re-projections and posing ANR/memory risk on Android phones.
- **Timer / Listener Cleanup (`App.tsx`, `ConnectionManager.ts`, `EmergencyScreen.tsx`, `BleForegroundService.ts`):** Uncleaned voice-prompt timeout (`App.tsx`), unstored `ConnectionManager.init()` listener handles, unstopped `pulseLoop` animation handle (`EmergencyScreen.tsx`), and premature `isForegroundActive = true` before native `startService()` succeeded (`BleForegroundService.ts`).

---

## 3. Commands Required to Capture Live Crash Trace When Handset Is Connected

Connect the affected Android phone with **Developer Options -> USB Debugging** enabled, authorize the RSA prompt on the phone, and run:

```powershell
adb devices -l
adb shell dumpsys package com.sanjuamazing.app | Select-String "versionCode|versionName|firstInstallTime|lastUpdateTime|targetSdk"
adb logcat -c
adb logcat -v threadtime *:E AndroidRuntime:E ActivityManager:W ReactNativeJS:E WSGConnectedService:D
```
