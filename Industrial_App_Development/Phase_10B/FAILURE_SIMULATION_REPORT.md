# Phase 10B — Network & Failure Simulation Report

## Deterministic Jest Simulation Matrix (`phase10bOfflineResilience.test.ts` & `phase7OfflineReliability.test.ts`)
- **HTTP 429 / 5xx / Timeout:** Verified `PendingEmergencyQueueService` keeps `PENDING_SYNC`, increments `attempts`, and schedules bounded jittered backoff without silent deletion.
- **Expired Auth Session (HTTP 401 / JWT Expired):** Transitions item to `AUTH_EXPIRED` while preserving payload until fresh sign-in.
- **Repeated BLE Disconnections & Recovery Loops:** Verified `SystemRecoveryEngine.recover()` enforces 15s per-trigger cooldown and 5-per-5m sliding window cap.
- **Emergency Priority Resource Guard:** Verified `isEmergencyPriorityActive()` defers routine diagnostics (`HardwareDiagnosticsScreen`) and pauses 3D radar animation frames (`Bathroom3DCanvas`) during active emergencies.
- **Corrupt Cache & Account Switch:** Verified `CORRUPTED_CACHE` sanitization and `SystemRecoveryEngine.resetForAccountSwitch()` + per-user queue isolation.
- *Disclosure:* Simulation tests run in Jest with mocked Supabase RPC / `expo-notifications`; physical RF/router outage tests remain `NOT TESTED` pending hardware connection.
