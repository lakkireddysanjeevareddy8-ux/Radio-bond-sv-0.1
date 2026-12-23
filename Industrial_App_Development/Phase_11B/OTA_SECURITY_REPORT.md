# WSG-01 Phase 11B — OTA Security Report

## 1. Experimental Gate
- `#define WSG_OTA_EXPERIMENTAL_ENABLED 0` in `firmware/WashroomSafety_ESP32_V2_Experimental/board_config.h`.
- OTA flashing remains strictly disabled in firmware and blocked by `FirmwareUpdateService` (`enforceVerifiedOta: true` on prototype devices) until physical qualification.

## 2. Security Prerequisites for Activation
1. ECDSA P-256 signature verification against pinned public key (`wsgVerifyAndStageOtaManifest`).
2. SHA-256 image digest validation.
3. Anti-rollback version enforcement.
4. Emergency-state lock (`g_radarState != RADAR_EMERGENCY_ACTIVE`).
5. Dual-OTA partition table with automatic rollback on boot failure (`esp_ota_mark_app_valid_cancel_rollback`).
