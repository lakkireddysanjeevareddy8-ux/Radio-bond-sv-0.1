# Phase 10B — Automatic Recovery & Self-Healing Report

## Centralized Recovery Matrix (`app/src/services/SystemRecoveryEngine.ts`)
| Trigger | Recovery Action | Anti-Loop Protection |
|---|---|---|
| `STALLED_BLE` | Invokes bounded `ConnectionManager.retry()` when `IDLE`/`DISCONNECTED`/`FAILED` | 15s per-trigger cooldown + max 5/5m |
| `INVALID_CONNECTION_STATE` | Reconciles `useAppStore.bluetoothStatus` with `ConnectionManager.getState()` | 15s cooldown |
| `STALE_TELEMETRY` | Sends `GET_STATUS` over active BLE session; marks stale if offline (never fabricates) | 15s cooldown |
| `FAILED_CLOUD_SYNC` | Flushes `PendingEmergencyQueueService` & `PendingAckQueueService` | 15s cooldown |
| `CORRUPTED_CACHE` | Runs `sanitizeDeviceConfig` & `sanitizeSavedDevicesList` non-destructively | Preserves outbox & pairing keys |
| `EXPIRED_AUTH_SESSION` | Marks `AUTH_EXPIRED`, keeps records, prompts sign-in | Never deletes queued emergencies |
| `FAILED_PUSH_REGISTRATION` | Retries `EmergencyPushService.registerForPushNotifications()` | Preserves `Limited Protection` |
| `NATIVE_SERVICE_INTERRUPTED` | Re-requests `WSGForegroundService.startService` when armed & permitted | Skips if permission denied |
