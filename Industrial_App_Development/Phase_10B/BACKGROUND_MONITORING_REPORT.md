# Phase 10B — Background Monitoring & Continuity Report

## Native Android & Continuity Controls
- **Foreground Service (`WSGConnectedDeviceService.kt`):** Pre-validates runtime `BLUETOOTH_CONNECT`/location permissions before `startForegroundService()`, stops cleanly (`stopSelf()` + `START_NOT_STICKY`) on `SecurityException`, and supports lawful boot/BT recovery (`WSGBootReceiver.kt`) while documenting that Android **Force Stop** halts all background execution until manual app launch.
- **Monitoring Continuity UI (`HardwareDiagnosticsScreen.tsx` + `SystemRecoveryEngine.ts`):** Displays last verified gadget communication, last cloud sync, monitoring interruption duration, pending emergency sync count, recovery status, last recovery attempt, limited protection reason, and recommended user action.
