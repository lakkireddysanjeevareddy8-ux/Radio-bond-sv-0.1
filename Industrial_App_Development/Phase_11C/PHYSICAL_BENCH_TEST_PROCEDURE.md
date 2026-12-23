# WSG-01 Phase 11C — Physical Bench Test Procedure

All items below are `NOT EXECUTED` until bench qualification with physical WSG-01 hardware:

1. **Backup V1 Flash:** Read existing flash image with `esptool.py read_flash` before any bench test.
2. **Flash Experimental V2 (Test Unit Only):** Flash `v2-experimental-esp32` `.bin`, `.bootloader.bin`, `.partitions.bin` after verifying `sha256sums.txt`.
3. **Verify V1/V2 BLE Parity:** Test `AUTH`, `PING`, `GET_STATUS`, `SCAN_WIFI`, `PROV_WIFI`, `FORGET_WIFI`, `SET_CONFIG`, `TEST_EMERGENCY`, `CANCEL_TEST`, `ACK_EMERGENCY`, and GPIO 14 physical button against Build 8 APK.
4. **Verify TLS & Edge Ingress:** Confirm `setCACert(SUPABASE_ROOT_CA)` succeeds against staging `/functions/v1/device-emergency-ingress` with valid `x-device-token` and rejects invalid/revoked tokens.
5. **NVS Offline & Overflow Test:** Disconnect Wi-Fi, trigger >12 events, verify `emg_overflow_count` increments, reconnect Wi-Fi, and verify queued events drain in order.
6. **24h / 72h Endurance Run:** Log `reset_reason`, `free_heap`, `min_free_heap`, and radar fault recovery latency.
