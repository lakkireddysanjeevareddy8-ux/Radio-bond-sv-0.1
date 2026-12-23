# WSG-01 Phase 11C — Firmware Build Environment

- **CI Runner:** `ubuntu-latest` (GitHub Actions `firmware-qualification` job in `.github/workflows/backend-security-ci.yml`)
- **Compiler CLI:** `arduino-cli` `1.0.4` (`arduino/setup-arduino-cli@v2`)
- **Board Core:** `esp32:esp32` pinned to `3.0.7` (`https://espressif.github.io/arduino-esp32/package_esp32_index.json`)
- **Libraries:** `ArduinoJson@7.3.0` + ESP32 Core built-in `WiFiClientSecure`, `BLEDevice`, `Preferences`, `HTTPClient`, `esp_task_wdt`, `esp_ota_ops`
- **Local Workstation Status:** `arduino-cli`, `pio`, and `idf.py` are not installed locally; reproducible compilation executes in GitHub Actions CI.
