# Phase 11A — Firmware Rollback & Recovery Strategy

- **Dual-Partition Strategy (ESP-IDF `ota_0` / `ota_1`):** New firmware writes to inactive OTA partition, verifies SHA-256 + ECDSA-P256 signature before `esp_ota_set_boot_partition()`, and boots in `ESP_OTA_IMG_PENDING_VERIFY` state.
- **60-Second Health Rollback Window (`FirmwareUpdateService.startRollbackWatchdog`):** App waits up to 75s (60s + 15s margin) for post-reboot healthy BLE/status confirmation. If firmware crashes or fails health check before calling `esp_ota_mark_app_valid_cancel_rollback()`, the bootloader automatically reverts to the previous partition.
- **Anti-Rollback:** Firmware eFuse security version + `FirmwareUpdateService.validateReleaseIntegrity()` reject version downgrades.
