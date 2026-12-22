# Phase 10A — Android Notification Qualification Report

## Native & JS Notification Architecture
- **Foreground Service (`WSGConnectedDeviceService.kt`):** `connectedDevice` foreground service on `ble_background_monitoring` (`IMPORTANCE_LOW`), with runtime permission pre-checks and `stopSelf()`/`START_NOT_STICKY` guards preventing `ForegroundServiceDidNotStartInTimeException`.
- **Emergency Channel (`emergency_alerts_v2`):** `IMPORTANCE_HIGH`, `USAGE_ALARM`, `wsg_siren.wav` / `emergency_siren.wav`, urgent vibration pattern, `VISIBILITY_PUBLIC` / privacy mode support, and DND bypass where OS policy permits.
- **Lock-Screen & Actions (`EmergencyAlertActivity.kt`, `WSGNotificationActionReceiver.kt`):** Displays device name, trigger, location (respecting `lockScreenHideLocation`), timestamp, `ACKNOWLEDGE`, `SILENCE PHONE`, and `VIEW EMERGENCY` actions.
- **Notification Health Dashboard (`NotificationHealthService.ts` + `EmergencyAlertSettingsScreen.tsx`):** Exposes Firebase init status, OS permissions, push token status, last verified test notification timestamp, background readiness, cloud connectivity, family caregiver count, email domain status, and `Send Test Notification`.

## Platform Restrictions Documented Honestly
- **Force-Stopped App:** Android halts all background services and broadcasts (`BOOT_COMPLETED`, `ACTION_MY_PACKAGE_REPLACED`) until the user manually reopens the app.
- **Android 14+ Full-Screen Intent:** Requires `canUseFullScreenIntent()`; automatically falls back to high-priority heads-up notification when denied.
- **No Guaranteed Delivery Claim:** Delivery depends on OEM battery settings, network reachability, and Firebase/FCM configuration.
