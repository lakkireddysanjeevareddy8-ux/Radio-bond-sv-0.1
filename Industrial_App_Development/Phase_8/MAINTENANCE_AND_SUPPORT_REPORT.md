# WSG-01 Maintenance Recommendations & Technical Support Bundle Report

**Implementation:** `app/src/services/DeviceHealthService.ts` + `app/src/screens/HardwareDiagnosticsScreen.tsx`

---

## 1. Rule-Based Maintenance Recommendations

Recommendations are strictly deterministic and tied directly to observed diagnostic/fault evidence (never speculative or AI-claimed):
- `COMMUNICATION_LOSS` / `REPEATED_BLE_DISCONNECTS` -> **Move near WSG-01 & reconnect Bluetooth / check interference**
- `REPEATED_WIFI_FAILURES` -> **Restore 2.4GHz Wi-Fi credentials**
- `!cloudReachable` / `FAILED_EMERGENCY_SYNC` -> **Check phone internet connectivity / re-authenticate session**
- `notificationPermissionOk === false` -> **Enable mobile emergency notifications**
- `LOW_BATTERY` -> **Recharge or connect 5V mains power**
- `CHARGING_ABNORMALITY` / `UNEXPECTED_GADGET_RESTARTS` -> **Check 5V power cable & adapter safely**
- `MIC_CAPTURE_FAILURE` -> **Run microphone diagnostic test**
- `INCOMPATIBLE_PROTOCOL_OR_FW` -> **Update WSG-01 firmware when available**
- `RADAR_COMM_FAILURE` / `ABNORMAL_MEMORY_USAGE` -> **Inspect wiring / reboot gadget / seek technical assistance**

---

## 2. Sanitized Technical Support Bundle (`generateSanitizedSupportReport`)

Users can generate and share a JSON troubleshooting bundle directly from **Hardware Diagnostics -> Generate Sanitized Support Report** displaying:
- Device ID, application version (`APP_VERSION_STRING`), firmware & protocol version, connection states (`bleState`, `wifiStatus`, `cloudStatus`, `gadgetCloud`), normalized metrics (`Not Supported` / `Unavailable` explicit), last communication timestamps, active faults, recent diagnostic results, and rule-based recommendations.
- **Recursive Secret Redaction:** Automatically redacts any matching `token`, `password`, `secret`, `jwt`, `apikey`, `authorization`, `email`, `phone`, `lat`, `lng` fields as `[REDACTED]`, plus raw `ExponentPushToken[...]` and JWT strings (`eyJ...`) anywhere in nested values.
