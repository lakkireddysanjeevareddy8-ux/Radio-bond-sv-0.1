# WSG-01 Phase 12 — Qualification Report

**Branch:** `phase-12-intelligent-washroom-calibration`  
**Qualified Code Commit SHA:** `dfd833eefa421c2ee7e7ed6e0448c4a234fce139`  
**Application Version:** `v1.0.1` (Android `versionCode`: `9`)  
**GitHub Actions Run:** `51255273501` — https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51255273501

## 1. CI & Automated Test Results (All 5 Jobs Passed)
| Job / Check | Result | Notes |
|---|---|---|
| TypeScript & Jest Security Suite | **PASS (`success`)** | 40 suites, 304 tests passing (including `phase12SmartSenseCalibration.test.ts`) |
| Deno Edge Function Checks & Unit Tests | **PASS (`success`)** | All 11 Edge Functions + ingress unit tests |
| Isolated Supabase Migrations, pgTAP & API Integration Tests | **PASS (`success`)** | Migrations 01–22, rollback parity, 96 pgTAP assertions, HTTP integration |
| Android Prebuild, Kotlin Compilation & Standalone Demo APK Verification | **PASS (`success`)** | Build 9 APK (`wsg-01-internal-demo-apk`, id `17631585135`, `88,373,219` bytes) |
| ESP32 Firmware Compilation & Artifact Qualification | **PASS (`success`)** | Phase 12 V2 `esp32:esp32:esp32` & `esp32:esp32:esp32s3` compiled (`wsg-01-experimental-firmware-artifacts`, id `17629914181`, `21,525,321` bytes) |

## 2. Artifact Links
- **Run Artifacts Page:** https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51255273501#artifacts
- **Build 9 Android Demo APK:** `wsg-01-internal-demo-apk` (`id: 17631585135`, `88,373,219` bytes)
- **Experimental Firmware Artifacts:** `wsg-01-experimental-firmware-artifacts` (`id: 17629914181`, `21,525,321` bytes)

## 3. Limitations & Remaining Physical Testing Requirements
- **Estimated 3D Coverage:** The 3D washroom designer estimates radar coverage geometrically and does not generate a physically measured 3D room map.
- **Physical Qualification (`NOT TESTED`):** Live LD2410C engineering-mode gate tuning in an occupied/empty washroom, standing/walking/sitting/lying presence tests, door open/closed bleed, running water/exhaust fan acoustic matrix, NVS power-loss interruption, and 24h/72h endurance runs remain **NOT TESTED** pending physical bench qualification.
- **Preservation:** `main`, production Supabase, and V1 prototype firmware (`WashroomSafety_ESP32.ino`) remain untouched.
