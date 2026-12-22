# Phase 10B — Offline Reliability Architecture

## Core Layers Consolidated
1. **Transport & Reconnect (`ConnectionManager.ts` + `BluetoothService.ts`):** Single authoritative BLE state machine (`IDLE -> CHECKING -> CONNECTING -> CONNECTED -> RECONNECTING -> FAILED / BLUETOOTH_OFF`) with bounded exponential backoff + jitter.
2. **Durable Outbox (`PendingEmergencyQueueService.ts` + `PendingAckQueueService.ts` + `WSGNativeConfigStore.kt`):** Account-scoped AsyncStorage + Write-Ahead Log (`WAL`) + SecureStore sensitive payload isolation, plus native Android Keystore-backed pending queues.
3. **Self-Recovery Coordinator (`SystemRecoveryEngine.ts`):** Centralizes recovery for stalled BLE, invalid connection states, stale telemetry, failed cloud sync, corrupted cache, expired auth sessions, failed push registration, and interrupted native FGS — with 15s per-trigger cooldown and 5-per-5m sliding window cap.
4. **Emergency Priority Guard:** `SystemRecoveryEngine.isEmergencyPriorityActive()` pauses routine BLE diagnostics and mobile 3D radar animation frames while an active emergency is in progress.
