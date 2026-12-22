# Phase 10C — Android Background Reliability Report

- **Foreground Service (`WSGConnectedDeviceService.kt`):** `connectedDevice` FGS on `ble_background_monitoring` (`IMPORTANCE_LOW`) with runtime permission pre-checks, `stopSelf()` + `START_NOT_STICKY` failure exit, and direct `dispatchCompliantEmergencyNotification` fallback.
- **Screen Lock & Minimized App:** Uses `EmergencyAlertActivity` (`setShowWhenLocked(true)`, `setTurnScreenOn`), `canUseFullScreenIntent()` check on Android 14+, and heads-up notification fallback on `emergency_alerts_v2` (`IMPORTANCE_HIGH`, `USAGE_ALARM`).
- **Reboot & BT Toggle (`WSGBootReceiver.kt`):** Restores armed monitoring on `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, and `BluetoothAdapter.ACTION_STATE_CHANGED` (`STATE_ON`) when permissions are granted.
- **Platform Limits Communicated Honestly:** Android **Force Stop** halts all background services and broadcasts until manual app launch; OEM battery savers may restrict background BLE unless set to Unrestricted.
