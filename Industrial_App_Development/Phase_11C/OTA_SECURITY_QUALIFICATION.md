# WSG-01 Phase 11C — OTA Security Qualification

## 1. Current Gate Status
- `#define WSG_OTA_EXPERIMENTAL_ENABLED 0` in `firmware/WashroomSafety_ESP32_V2_Experimental/board_config.h`.
- OTA installation remains **DISABLED** until signed firmware, dual-partition rollback, and physical recovery are bench-qualified.

## 2. Required Espressif OTA Controls
- Minimum 4 MB / 8 MB dual-OTA partition layout (`ota_0`, `ota_1`, `otadata`).
- ECDSA P-256 signature verification + SHA-256 digest validation before marking `ota_1` bootable.
- Anti-rollback version check + `g_radarState != RADAR_EMERGENCY_ACTIVE` interlock.
- Automatic rollback (`esp_ota_mark_app_valid_cancel_rollback`) after post-boot self-test.
