# WSG-01 Phase 6 — Android Permission & Google Play Policy Audit

**Readiness Evaluator:** `app/src/services/MonitoringReadinessService.ts`  
**UI Surface:** `app/src/screens/EmergencyAlertSettingsScreen.tsx`  
**Native Telemetry API:** `WSGForegroundServiceModule.getReadinessMetrics`

---

## 1. 9-Point Honest Monitoring Readiness Check

`MonitoringReadinessService.evaluateReadiness()` evaluates all 9 operational prerequisites without fabricating `READY`:

| # | Check Key | Mandatory? | Source Verified |
|---|---|---|---|
| 1 | `notifications` | Mandatory | `PermissionService.checkNotificationPermission()` (`POST_NOTIFICATIONS` on API 33+) |
| 2 | `bluetooth` | Mandatory | `PermissionService.checkBluetoothPermission()` (`BLUETOOTH_SCAN` + `BLUETOOTH_CONNECT` on API 31+, Location < 31) |
| 3 | `channelImportance` | Mandatory | `WSGForegroundService.getReadinessMetrics()` checking `emergency_alerts_v2` importance (`>= 4`) & `!blocked` |
| 4 | `nativeService` | Mandatory (Android) | `WSGConnectedDeviceService.isServiceRunning()` + connectedDevice permission check |
| 5 | `pushToken` | Mandatory | `EmergencyPushService.getPushReadinessSummary()` (`hasExpoToken`) |
| 6 | `internet` | Mandatory | `useAppStore.supabaseStatus` / `ConnectionManager.getDiagnostics().phoneInternetState` |
| 7 | `gadget` | Mandatory | `ConnectionManager.getDiagnostics().bleState === 'connected' || gadgetCloudState === 'connected'` |
| 8 | `fullScreenIntent` | Optional (Policy-Gated) | Android 14+ `NotificationManager.canUseFullScreenIntent()`; degrades cleanly to `DEGRADED` with heads-up fallback |
| 9 | `batteryOptimization` | Optional | Android `PowerManager.isIgnoringBatteryOptimizations()`; degrades to `DEGRADED` with settings remediation |

---

## 2. Google Play Policy & OS Compliance

1. **Foreground Service Type (`connectedDevice`):** Compliant when monitoring an active paired WSG-01 BLE peripheral with runtime `BLUETOOTH_CONNECT`. `WSGBootReceiver` and `WSGConnectedDeviceService.ensureForegroundStarted()` verify runtime permissions before calling `startForeground(..., FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)` to prevent Android 14+ `SecurityException`.
2. **Full-Screen Intent (`USE_FULL_SCREEN_INTENT`):** Under Google Play policy, automatic grant on Android 14+ is restricted strictly to calling and alarm apps; general emergency/safety apps must either qualify or gracefully allow user opt-in via `Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`. `WSGConnectedDeviceService` checks `canUseFullScreenIntent()` dynamically before calling `setFullScreenIntent()` and provides `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT` remediation plus heads-up notification fallback.
3. **No DND or Volume Overrides:** `WSGAlarmPlayer` uses standard `AudioAttributes.USAGE_ALARM` and queries `STREAM_ALARM` volume + `NotificationManager.currentInterruptionFilter` / `isNotificationPolicyAccessGranted`, warning users clearly when muted/DND without silently modifying system volume.
4. **No Fake Recovery After Force Stop:** Android's Force Stop transitions the package to the `stopped` state where `BOOT_COMPLETED`, background jobs, and alarms are suppressed until manual user launch. `MonitoringReadinessService` & `BatteryOptimizationService` disclose this limitation explicitly.
