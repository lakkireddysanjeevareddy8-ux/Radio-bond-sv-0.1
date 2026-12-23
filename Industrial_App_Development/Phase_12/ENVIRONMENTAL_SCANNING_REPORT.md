# WSG-01 Phase 12 — Environmental Scanning Report

- **UART Protocol:** LD2410C engineering mode frames (`0xFD 0xFC 0xFB 0xFA` config header, `0x00FF` enable config, `0x0062` engineering mode, `0x0061` read parameters, `0x00FE` end config) at `256000` baud on `PIN_RADAR_UART_RX`/`TX`.
- **Collected Telemetry:** Per-gate moving energy (`g_calGateMovingMax[0..8]`), stationary energy (`g_calGateStatMax[0..8]`), scan sample count, and instability flag (`g_calUnstableDuringScan`).
- **Rejection Guards:** Scans without explicit user empty confirmation, outside 60–120 s, with `radarConnected: false`, or with human-level energy (`> 80`) are rejected.
