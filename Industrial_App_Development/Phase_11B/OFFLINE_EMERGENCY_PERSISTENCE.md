# WSG-01 Phase 11B — Offline Emergency Persistence Report

## 1. Autonomous Local Safety
Local emergency detection, buzzer activation (`PIN_BUZZER`), and status LED (`PIN_STATUS_LED`) operate independently of Wi-Fi, BLE, and cloud connectivity.

## 2. Bounded NVS Ring Buffer (`wsg01_v2_q`)
- **Capacity:** `WSG_EMG_QUEUE_CAP = 12` slots (`slot_0` .. `slot_11`).
- **Write-Wear Management:** Circular `head`/`tail` pointers rotate across NVS keys instead of rewriting a single slot.
- **Corruption Recovery:** Every `QueuedEmergencyRecord` carries a `crc32` checksum (`computeCrc32`). On `peekEmergencyNvs()` length mismatch or CRC failure, the corrupted slot is skipped and `head`/`count` are safely advanced.
- **Draining:** Records are popped only after `postEmergencyWithVerifiedTls()` receives an HTTP 2xx response from `/functions/v1/device-emergency-ingress`.
