# Phase 10B — Physical Qualification Plan (Two Phones + WSG-01)

> **Status:** **NOT TESTED** — No Android phone is connected via USB ADB (`adb devices -l` empty), and Firebase `google-services.json` is absent.

| # | Controlled Physical Scenario | Status | Pass Criteria |
|---|---|---|---|
| 1 | Router power interruption (5 min) -> restore | **NOT TESTED** | BLE stays live; cloud sync resumes and flushes pending items |
| 2 | Phone Bluetooth disabled 5 min -> re-enable | **NOT TESTED** | Transitions `BLUETOOTH_OFF` -> auto-reconnects via `WSGBootReceiver` / `ConnectionManager` |
| 3 | Internet interruption during TEST_EMERGENCY | **NOT TESTED** | Local alarm fires immediately; outbox queues `PENDING_SYNC` and syncs on reconnect |
| 4 | Phone reboot with pending sync | **NOT TESTED** | `PendingEmergencyQueueService` WAL + `WSGNativeConfigStore` survive reboot and flush |
| 5 | ESP32 power cycle | **NOT TESTED** | App transitions `RECONNECTING` -> `CONNECTED` without duplicate alerts |
| 6 | Repeated connect/disconnect stress (10 cycles) | **NOT TESTED** | Zero `ForegroundServiceDidNotStartInTimeException` or memory leak |
| 7 | Extended 24-hour background monitoring | **NOT TESTED** | Measure real battery drain, wakeups, and BLE uptime via `dumpsys batterystats` |
| 8 | Remote caregiver notification after connectivity recovery | **NOT TESTED** | Caregiver Phone B receives remote push after Phone A / gadget recovers internet (requires Firebase) |
