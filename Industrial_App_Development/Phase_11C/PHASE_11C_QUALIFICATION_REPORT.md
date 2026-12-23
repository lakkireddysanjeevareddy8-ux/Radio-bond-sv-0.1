# WSG-01 Phase 11C — Qualification Report

**Branch:** `phase-11c-firmware-qualification`  
**Qualified Code Commit SHA:** `f22e834d3d3d52c2ccd2942359dbadedce57137e`  
**Application Version:** `v1.0.1` (Android `versionCode`: `8`)  
**GitHub Actions Run:** `51251199773` — https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51251199773

## 1. CI & Automated Test Results (All 5 Jobs Passed)
| Job / Check | Result | Notes |
|---|---|---|
| TypeScript & Jest Security Suite | **PASS (`success`)** | 39 suites, 299 tests passing (including `phase11cFirmwareParityAndOta.test.ts`) |
| Deno Edge Function Checks & Unit Tests | **PASS (`success`)** | All 11 Edge Functions + ingress unit tests |
| Isolated Supabase Migrations, pgTAP & API Integration Tests | **PASS (`success`)** | Migrations 01–22, rollback parity, 96 pgTAP assertions, HTTP integration |
| Android Prebuild, Kotlin Compilation & Standalone Demo APK Verification | **PASS (`success`)** | Build 8 APK (`wsg-01-internal-demo-apk`, id `17629218020`, `88,372,645` bytes) |
| ESP32 Firmware Compilation & Artifact Qualification | **PASS (`success`)** | `v2-experimental-esp32` (93% flash, 18% RAM) & `v2-experimental-esp32s3` (48% flash, 19% RAM); `v1-prototype-esp32` failed on pre-existing V1 errors (preserved untouched) |

## 2. Firmware & APK Artifact Links
- **Run Artifacts Page:** https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51251199773#artifacts
- **Experimental Firmware Artifacts:** `wsg-01-experimental-firmware-artifacts` (`id: 17629295280`, `21,457,398` bytes)
- **Build 8 Android Demo APK:** `wsg-01-internal-demo-apk` (`id: 17629218020`, `88,372,645` bytes)

## 3. Honest Remaining Blockers & Unexecuted Physical Tests
- **V1 Prototype Compilation:** `WashroomSafety_ESP32.ino` has pre-existing compilation errors under `esp32:esp32@3.0.7` (`getStateString` and `LOG_W`), preserved untouched per baseline rules.
- **Physical Bench Tests:** Radar reflection/exit, INMP441 acoustic/water-noise matrix, NVS power-loss, 24h/72h endurance, and OTA dual-partition rollback remain **NOT TESTED** pending physical bench qualification.
- **OTA Gate:** `WSG_OTA_EXPERIMENTAL_ENABLED` remains `0` (disabled).
