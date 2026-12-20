# WSG-01 Hardware Diagnostics & Self-Test Report

**Screen:** `app/src/screens/HardwareDiagnosticsScreen.tsx`  
**Verification Engine:** `app/src/services/DeviceHealthService.ts` (`runDiagnosticCheck`)

---

## 1. 11-Point Verification Matrix & Result States

Every diagnostic check exposes deterministic states (`PENDING`, `RUNNING`, `PASSED`, `FAILED`, `UNSUPPORTED`, `INCONCLUSIVE`) and **never** counts a BLE characteristic write acknowledgement as a hardware pass:

| # | Test Key | Verification Basis | Emergency Interaction |
| :--- | :--- | :--- | :--- |
| 1 | `esp32_comm` | Sends BLE `PING`; requires genuine firmware `PONG` within 4000 ms + records RTT | Safe read-only link probe |
| 2 | `bluetooth_comm` | Verifies active GATT transport + genuine `PONG` roundtrip | Safe |
| 3 | `radar_comm` | Validates `deviceHealth.radarStatus === 'OK'` or live LD2410C frames | Aborted (`INCONCLUSIVE`) if genuine emergency active |
| 4 | `presence_detect` | Observes live `telemetry.presence` (`PASSED` only when target confirmed) | Aborted if genuine emergency active |
| 5 | `stationary_target` | Observes stationary micro-motion (`presence && !movement` + stillness timer) | Aborted if genuine emergency active |
| 6 | `mic_capture` | Checks `micStatus` and reports `UNSUPPORTED` honestly on `v1.2.0-esp32` | Non-disruptive |
| 7 | `speaker_playback` | Returns `UNSUPPORTED` on protocol `v1` (directs to GPIO buzzer); v2+ requires user confirmation | Aborted (`INCONCLUSIVE`) if genuine emergency active |
| 8 | `wifi_connectivity` | Checks verified device Wi-Fi station status | Non-disruptive |
| 9 | `cloud_comm` | Probes Supabase ingress reachability & measures HTTP roundtrip latency | Non-disruptive |
| 10 | `battery_monitoring` | Reports `UNSUPPORTED` on mains `v1.2.0-esp32` unless real ADC metrics arrive | Non-disruptive |
| 11 | `emergency_notification` | Checks OS notification permission + `emergency_alerts_v2` channel availability | Non-disruptive |

---

## 2. Emergency Priority Enforcement

If `activeEmergency.status === 'ACTIVE'` during diagnostics:
- `HardwareDiagnosticsScreen.handleRunFullSuite()` blocks the suite immediately with an **Emergency Priority Active** notice.
- `DeviceHealthService.runDiagnosticCheck()` independently guards physical actuator/radar probes and returns `{ state: 'INCONCLUSIVE', detail: 'Skipped: Active genuine emergency takes strict priority over diagnostic actions.' }`.
