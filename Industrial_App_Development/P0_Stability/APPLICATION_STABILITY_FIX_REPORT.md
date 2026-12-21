# WSG-01 Application Stability Fix Report (P0)

> **Branch:** `phase-9-commercial-ui-ux`  
> **Qualification Status:** TypeScript (`npm run tsc`) and Jest (33 suites / 273 tests) **PASSED locally**. Standalone Android CI APK assembly & live USB ADB physical reproduction pending.

---

## 1. Summary of Applied Fixes

| Area | File | Root Defect Addressed | Implemented Fix |
|---|---|---|---|
| **Native FGS Lifecycle** | `app/src/native-android/WSGConnectedDeviceService.kt` | `startForegroundService()` called without runtime BT permission or throwing `SecurityException` in `startForeground()` without `stopSelf()`, causing `ForegroundServiceDidNotStartInTimeException` & `START_STICKY` crash loops | Pre-check `hasConnectedDeviceRuntimePermissions(context)` before `startForegroundService()`; convert `ensureForegroundStarted()` to return `Boolean` and invoke `stopForegroundCompat()`, `running.set(false)`, `stopSelf()`, and return `START_NOT_STICKY` on failure |
| **Native Emergency Path** | `app/src/native-android/WSGConnectedDeviceService.kt` | `triggerEmergencyAlert()` required `connectedDevice` FGS even without Bluetooth permission | Extracted `dispatchCompliantEmergencyNotification(context, ...)` onto `companion object` as a direct safe notification + `WSGAlarmPlayer` fallback when BT permission or FGS eligibility is absent |
| **Notification NPE** | `app/src/native-android/WSGConnectedDeviceService.kt` | `PendingIntent.getActivity(..., getLaunchIntentForPackage(packageName), ...)` could receive `null` Intent | Null-safe `launchIntent?.let { PendingIntent.getActivity(...) }` guard |
| **Binder & Audio Guards** | `WSGConnectedDeviceService.kt`, `WSGNativeAckSync.kt`, `WSGAlarmPlayer.kt` | Uncaught GATT binder exceptions, notification channel errors, worker executor crashes, and DND query `SecurityException` | Added targeted `try/catch` guards cleanly preserving error telemetry and completion callbacks |
| **Expo Plugin Config** | `app/app.json` | Duplicate Sentry Expo plugin (`@sentry/react-native/expo` + `@sentry/react-native`) | Removed redundant `@sentry/react-native` entry while retaining `["@sentry/react-native/expo", ...]` |
| **Sentry Guard** | `app/src/services/sentryService.ts` | Placeholder DSN could initialize active reporting if opted in | Keep `enabled: this.optInEnabled && hasValidDsn` so placeholder DSNs never emit crash uploads |
| **Startup Crash Loop Guard & Cache Sanitization** | `app/src/utils/startupRecovery.ts`, `app/src/navigation/AppNavigator.tsx`, `app/src/store/useAppStore.ts`, `app/src/store/useDeviceStore.ts` | Corrupted legacy cache (`null` permissions / `quietHours`) or repeated startup crashes causing permanent boot loops | Added `beginStartupAttempt()` / `markStartupHealthy()` crash-loop guard (>=2 incomplete boots resets non-critical UI/cache keys, pauses cold-boot auto-FGS, and strictly preserves `wsg_pending_emergencies_*` and `wsg_pending_acks_*`); added schema sanitizers for `deviceConfig`, `hasPrimedPermissions`, and `devices` |
| **Lifecycle, Timers & ANR Mitigation** | `App.tsx`, `ConnectionManager.ts`, `BleForegroundService.ts`, `Bathroom3DCanvas.tsx`, `EmergencyScreen.tsx` | Uncleaned timers/animations/listeners, inaccurate `isForegroundActive` flag, 60fps 3D SVG re-render loop | Cleaned `voicePromptTimer`, stored `ConnectionManager` listener cleanup refs, stopped `pulseLoop` on unmount, tracked `isForegroundActive` only after real native/fallback success, and throttled `Bathroom3DCanvas` radar pulse animation on mobile (~15fps) |
| **Push Diagnostics** | `app/src/services/EmergencyPushService.ts`, `app/src/services/MonitoringReadinessService.ts` | Opaque push registration failure without pinpointing Firebase config absence | Recorded explicit `PushRegistrationFailureCode` (`FIREBASE_CONFIG_MISSING`, `PERMISSION_DENIED`, `UNAUTHENTICATED`, etc.) while keeping `Limited Protection` warnings 100% honest |

---

## 2. Verification Results Executed After Final Edit

| Check | Command | Scope & Result |
|---|---|---|
| **Config Plugin Syntax** | `node --check app/plugins/withWSGForegroundService.js` | **Passed** (exit code `0`) |
| **TypeScript Compile** | `npm run tsc` (inside `app/`) | **Passed** (exit code `0`, 0 errors) |
| **Automated Jest Suite** | `npx jest --runInBand` (inside `app/`) | **Passed: 33 / 33 suites, 273 / 273 tests** (includes new `phase9P0StabilityFix.test.ts` with 5 tests covering FGS `startForeground`/`stopSelf` contract, deduplicated Sentry plugin, malformed storage sanitization, crash-loop recovery preserving pending emergencies/acks, and honest Firebase missing diagnostics; `phase9P0StabilityFix.test.ts` mocks `expo-notifications` and `supabaseClient` in Jest environment) |
| **Native Kotlin / APK / Backend CI** | Pending push & workflow execution / physical ADB | See `PHYSICAL_REGRESSION_TEST_REPORT.md` |
