# WSG-01 Deterministic Fault Detection & Escalation Matrix

**Engine:** `app/src/services/DeviceHealthService.ts`  
**Default Thresholds:** `DEFAULT_HEALTH_THRESHOLDS` (configurable per runtime/profile)

---

## 1. Supported Fault Codes, Thresholds & Actions

| Fault Code | Trigger Condition (Evidence-Based) | Severity | Rule-Based Maintenance Action |
| :--- | :--- | :--- | :--- |
| `COMMUNICATION_LOSS` | `!bleConnected && !gadgetCloudConnected` | `critical` | Move near WSG-01 & reconnect Bluetooth |
| `STALE_TELEMETRY` | `dataAgeMs > 90_000 ms` while `!bleConnected` | `warning` | Reconnect link & verify freshness |
| `REPEATED_BLE_DISCONNECTS` | `reconnectAttempts >= 3` in session | `warning` | Check phone proximity & interference |
| `REPEATED_WIFI_FAILURES` | `wifiFailureCount >= 2` or explicit `AUTH_FAILED` / `WIFI_TIMEOUT` | `warning` | Restore 2.4GHz Wi-Fi credentials |
| `LOW_BATTERY` | `batteryPct <= 20%` and not charging (only when hardware supports ADC) | `warning` | Recharge or connect 5V mains power |
| `CHARGING_ABNORMALITY` | Observed discharge while `isCharging === true` | `warning` | Inspect USB power cable & adapter safely |
| `RADAR_COMM_FAILURE` | `radarStatus === 'FAULT'` over UART2 | `critical` | Inspect UART2 wiring / contact support |
| `MIC_CAPTURE_FAILURE` | `micStatus === 'FAULT'` | `warning` | Run microphone test / check diagnostic FW |
| `VOICE_INFERENCE_DISABLED` | `audioInferenceStatus` is `DISABLED` or `NOT_SUPPORTED` | `info` | Informational only (radar remains active) |
| `UNEXPECTED_GADGET_RESTARTS` | >= 2 uptime regressions (`newUptime + 5 < prevUptime`) | `warning` | Check 5V power supply stability |
| `ABNORMAL_MEMORY_USAGE` | `freeHeap < 40 KB` (40,960 B) or `minFreeHeap < 24 KB` (24,576 B) | `warning` | Reboot gadget or update firmware |
| `FAILED_EMERGENCY_SYNC` | Unsynchronized/auth-expired alerts > 0 in emergency outbox | `critical` | Restore internet / re-authenticate session |
| `EXCESSIVE_PENDING_EMERGENCIES` | Pending offline emergencies >= 5 | `warning` | Sync queue with cloud backend |
| `INCOMPATIBLE_PROTOCOL_OR_FW` | `protocolCompatible === false` or `protocolVersion < 1` | `warning` | Update compatible firmware when released |

---

## 2. Fault Deduplication & Recovery Tracking

- `DeviceHealthService.recordTransitionIfNeeded()` tracks `lastAssessedStateByDevice`, `activeFaultsByDevice`, and a `5s` per-`(deviceId, faultCode)` cooldown so repeating heartbeats with unchanged faults produce **0 duplicate `fault_opened` writes**.
- When an active fault clears on a subsequent assessment, `recordTransitionIfNeeded()` emits a `fault_recovered` transition and Supabase RPC `record_device_health_history()` automatically stamps `fault_recovered_at` on the matching open fault record.
