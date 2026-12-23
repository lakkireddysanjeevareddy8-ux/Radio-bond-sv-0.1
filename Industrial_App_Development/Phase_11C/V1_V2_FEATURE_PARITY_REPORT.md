# WSG-01 Phase 11C — V1 vs V2 Feature Parity Report

| Feature | V1 Prototype (`WashroomSafety_ESP32.ino`) | V2 Experimental (`WashroomSafety_ESP32_V2_Experimental.ino`) | Status |
|---|---|---|---|
| BLE GATT Service & UUIDs (`4fafc201-...`, `26a8..26ab`) | Yes | Yes (`WsgServerCallbacks`, `WsgCommandCallbacks`) | **Parity Verified** |
| Pairing Token Auth (`AUTH` / `PAIR`) | Yes | Yes (`verifyCommandToken`, NVS `pair_tok`) | **Parity Verified** |
| `PING` / `GET_STATUS` | Yes | Yes (Protocol V2 JSON) | **Parity Verified** |
| `SCAN_WIFI` / `PROV_WIFI` / `FORGET_WIFI` | Yes | Yes (`WiFi.scanNetworks`, NVS `wifi_ssid`/`wifi_pass`) | **Parity Verified** |
| `TEST_EMERGENCY` / `CANCEL_TEST` / `ACK_EMERGENCY` | Yes | Yes | **Parity Verified** |
| Adjustable Monitoring Parameters (`SET_CONFIG`) | Yes | Yes (`stationary_checkin_sec`, `checkin_grace_sec`, `sensitivity`) | **Parity Verified** |
| Physical Emergency Button (`PIN_BUTTON_EMG`) | Yes | Yes (active LOW in `loop()`) | **Parity Verified** |
| Autonomous Local Buzzer & LED Alarm | Yes | Yes (`activateLocalAlarm`) | **Parity Verified** |
| Verified TLS (`setCACert`) + Edge Ingress | No (`setInsecure()`) | Yes (`/functions/v1/device-emergency-ingress`) | **Upgraded** |
| Bounded NVS Ring Buffer + Overflow Counter | Basic | Yes (`wsg01_v2_q`, CRC32 + `emg_overflow_count`) | **Upgraded** |
