# WSG-01 Phase 8 Physical Hardware & Field Diagnostic Test Plan

**Execution Status in Workspace:** **NOT EXECUTED** (`adb devices -l` empty; WSG-01 ESP32 prototype not connected to development sandbox). Execute on physical WSG-01 hardware (`v1.2.0-esp32`) + physical Owner/Caregiver Android phones after APK build.

---

## Physical Hardware Verification Checklist

| ID | Scenario | Expected Measured Outcome |
| :--- | :--- | :--- |
| **HT-01** | Healthy BLE Connect + Heartbeat Wait | Transitions from `UNKNOWN` on initial connect to `LIMITED_FUNCTIONALITY` (radar `OK`, diagnostic FW `VOICE_INFERENCE_DISABLED`), showing real `free_heap`, `min_free_heap`, `uptime`, and `Battery: Not Supported`. |
| **HT-02** | Verified 11-Point Self-Test Suite | `esp32_comm` & `bluetooth_comm` return genuine `PONG` latency (ms); `radar_comm` reports `PASSED`; `mic_capture`, `speaker_playback`, and `battery_monitoring` report honest `UNSUPPORTED`. |
| **HT-03** | Active Emergency Priority Guard | Trigger `TEST_EMERGENCY` or physical button -> tap **Run Verified 11-Point Self-Test Suite** -> verify UI refuses interrupt with **Emergency Priority Active**. |
| **HT-04** | Radar Fault Disconnect / Simulation | Trigger UART2 fault on test bench -> verify health switches to `CRITICAL_FAULT` (`RADAR_COMM_FAILURE`) and logs `fault_opened`; restore -> logs `fault_recovered` cleanly without duplicate rows. |
| **HT-05** | Unexpected ESP32 Restarts | Power-cycle ESP32 twice during monitoring -> confirm `UNEXPECTED_GADGET_RESTARTS` triggers cleanly with USB power inspection recommendation. |
| **HT-06** | Sanitized Support Export | Generate diagnostic report with paired device + active Wi-Fi SSID -> inspect shared JSON text to verify **zero** device tokens, **zero** Wi-Fi passwords, and **zero** push tokens / emails. |
| **HT-07** | Caregiver Health Access & Revocation | Caregiver views remote health history (`can_record: false`); Owner revokes caregiver -> caregiver refresh immediately loses access (`42501`). |
