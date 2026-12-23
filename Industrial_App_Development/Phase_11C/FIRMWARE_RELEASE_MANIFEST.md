# WSG-01 Phase 11C — Firmware Release Manifest

All compiled binaries are labeled **EXPERIMENTAL (DO NOT FLASH WITHOUT OWNER APPROVAL)**:

- **V1 Prototype Target:** `v1-prototype-esp32` (`esp32:esp32:esp32`, `firmware/WashroomSafety_ESP32`)
- **V2 Experimental ESP32 Target:** `v2-experimental-esp32` (`esp32:esp32:esp32`, `WSG-01-REV1`)
- **V2 Experimental ESP32-S3 Target:** `v2-experimental-esp32s3` (`esp32:esp32:esp32s3`, `WSG-01-REV2-S3`)
- **Dependency Manifest:** `firmware/WashroomSafety_ESP32_V2_Experimental/dependency_manifest.json` (`esp32:esp32@3.0.7`, `ArduinoJson@7.3.0`)
- **CI Artifact Bundle:** `wsg-01-experimental-firmware-artifacts` (contains `.bin`, `.bootloader.bin`, `.partitions.bin`, `.elf`, `sha256sums.txt`, `compiler-version.txt`, `compile-summary.txt`, `build.log`).
