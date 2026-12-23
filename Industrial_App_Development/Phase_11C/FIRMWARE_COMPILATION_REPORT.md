# WSG-01 Phase 11C — Firmware Compilation Report

**CI Run:** `51251199773` (commit `f22e834d3d3d52c2ccd2942359dbadedce57137e`)  
**Compiler:** `arduino-cli` `1.0.4` (`a0d912da`), `esp32:esp32` `3.0.7`, `ArduinoJson` `7.3.0`, `NimBLE-Arduino` `2.6.1`

## 1. Compilation Results by Target
| Target | Board / Partition FQBN | Status | Flash Usage | RAM (Global Vars) |
|---|---|---|---|---|
| `v1-prototype-esp32` | `esp32:esp32:esp32` | **FAILED (Pre-existing V1 errors)** | — | — |
| `v2-experimental-esp32` | `esp32:esp32:esp32:PartitionScheme=min_spiffs` | **PASS** | `1,836,033` / `1,966,080` bytes (**93%**) | `61,628` / `327,680` bytes (**18%**) |
| `v2-experimental-esp32s3` | `esp32:esp32:esp32s3:FlashSize=8M,PartitionScheme=default_8MB` | **PASS** | `1,631,297` / `3,342,336` bytes (**48%**) | `65,356` / `327,680` bytes (**19%**) |

## 2. Preserved V1 Prototype Findings
`firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino` was intentionally preserved untouched. Compiling it in isolation from sibling `WSG01_NimBLE_Connection_Test.ino` under `esp32:esp32@3.0.7` exposed pre-existing sketch errors:
- `'getStateString' cannot be used as a function` (lines 1956, 2020, 2236)
- `'LOG_W' was not declared in this scope` (line 2462)

## 3. Verified Artifact Checksums (`sha256sums.txt`)
- `v2-experimental-esp32/WashroomSafety_ESP32_V2_Experimental.ino.bin`: `dffd5247661afdb5ce52870addbcc0e0ada628e113152c9e466788669189d53d`
- `v2-experimental-esp32/WashroomSafety_ESP32_V2_Experimental.ino.bootloader.bin`: `b22f373e6194a62505034bbcd2828ab5eaa0fba62f3e4198fb7ae677c1d2f6f7`
- `v2-experimental-esp32/WashroomSafety_ESP32_V2_Experimental.ino.partitions.bin`: `0a8b5720e7b77ff11f1462458c3a509dee79224e5279898f26d6a2e3ae0517b7`
- `v2-experimental-esp32s3/WashroomSafety_ESP32_V2_Experimental.ino.bin`: `4ce7d97abb86dd9146b0728a47a9bd6ee5a3c445db202b8b428d0a59a519dd78`
- `v2-experimental-esp32s3/WashroomSafety_ESP32_V2_Experimental.ino.bootloader.bin`: `3f96a8eeff319a3934c7e654516326b81381a08ad94df2c4bbc95c81124e6eb8`
- `v2-experimental-esp32s3/WashroomSafety_ESP32_V2_Experimental.ino.partitions.bin`: `1d9cca96de0fe07ad7fc0648b9878ddecd9ce565e38b589ad20fea698ed4c80c`
