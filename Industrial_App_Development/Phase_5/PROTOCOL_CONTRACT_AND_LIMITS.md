# WSG-01 Phase 5 — BLE Protocol Contract & Firmware Limits

**Verified Firmware Baseline:** `firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino` (read-only audit; firmware was NOT modified or flashed in Phase 5).

---

## 1. Verified GATT Service & Characteristics

| Attribute | UUID | Purpose in Mobile & Firmware |
|---|---|---|
| Service | `4fafc201-1fb5-459e-8fcc-c5c9c331914b` | Primary WSG-01 GATT service |
| Command / Provisioning | `beb5483e-36e1-4688-b7f5-ea07361b26a8` | App -> ESP32 JSON commands (`PROV_WIFI`, `SCAN_WIFI`, `GET_STATUS`, `FORGET_WIFI`, `PING`, `TEST_EMERGENCY`, etc.) |
| Status | `beb5483e-36e1-4688-b7f5-ea07361b26a9` | ESP32 -> App JSON status notifications (`PONG`, `CONNECTED`, `WIFI_FAILED`, `SCAN_WIFI`, health) |
| Event Log | `beb5483e-36e1-4688-b7f5-ea07361b26aa` | ESP32 -> App real-time emergency & test events |
| Config | `beb5483e-36e1-4688-b7f5-ea07361b26ab` | Escalation configuration read/write |

**MTU Ceiling:** Firmware configures `BLEDevice::setMTU(247)`. Effective single-write ATT payload ceiling is bounded cleanly (`<= 244` bytes per write via `BluetoothService.getNegotiatedPayloadLimit(session)` and enforced pre-write in `BluetoothService.sendCommand` and `DeviceProvisioningService`).

---

## 2. Mobile Protocol Hardening Implemented (Zero Firmware Changes Required)

1. **Priority-Serialized Command Queue (`BluetoothService.enqueueBleOperation`):**
   - Prevents overlapping GATT writes across diagnostics, Wi-Fi scans, and emergencies.
   - Emergency commands (`TEST_EMERGENCY`, `CANCEL_TEST`, `ACK_EMERGENCY`, `RESOLVE_EMERGENCY`) preempt queued non-critical diagnostic commands (`GET_STATUS`, `PING`, `SCAN_WIFI`).
2. **Verified Execution vs Write-Ack Separation (`BluetoothService.sendCommandAndWait` & `pingDevice`):**
   - `sendCommand()` resolves only when the BLE stack writes the characteristic.
   - `pingDevice()` uses `sendCommandAndWait()` to require an explicit `pong` notification from `CHAR_STATUS_UUID` (`{"status":"PONG"}`) within timeout, recording actual round-trip latency (`lastCommandRttMs`) in `ConnectionManager`. Timeout or absent `PONG` rejects cleanly rather than simulating health.
3. **Fragmented & Malformed Stream Recovery (`BluetoothService.handleIncomingBleNotification`):**
   - Corrupted preamble frames (`<<<GARBAGE_BYTES>>>`) are discarded safely without poisoning subsequent JSON fragments (`{"status":"CONNECTED","state":"WIFI_CON` + `NECTED",...}`), and `WIFI_FAILED` / `AUTH_FAILED` are surfaced cleanly as failures (`'FAILED'`).

---

## 3. Documented Firmware Limitations (Deferred Until Approved Firmware Phase)

These behaviors exist in the current untouched firmware and define the exact contract for any future OTA/firmware upgrade:

1. **No Command Correlation ID (`reqId`) on `PONG`:**
   - Firmware line 1352 emits `{"status":"PONG"}` without echoing a caller `reqId`. If multiple identical diagnostic probes overlap, FIFO serialization at `BluetoothService` mitigates misattribution today; adding `reqId` echo in firmware will allow strict request-response correlation.
2. **Bluetooth `PROV_WIFI` with `use_saved: true` (`CONNECT_SAVED_WIFI`):**
   - Current firmware auto-reconnects to NVS-stored Wi-Fi credentials at boot, while `PROV_WIFI` validates `ssid` (`1–32` chars) and `pass` (`<= 64` chars). Sending `use_saved: true` from the app preserves UI/test backward compatibility cleanly without breaking current firmware error handling.
3. **Active Speaker Self-Test Tone:**
   - No firmware command currently exercises an audible speaker test tone over BLE; `HardwareDiagnosticsScreen.tsx` validates BLE `PING`/`PONG` reachability honestly rather than faking speaker audio confirmation.
