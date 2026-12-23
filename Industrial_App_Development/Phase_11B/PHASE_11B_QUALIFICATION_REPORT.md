# WSG-01 Phase 11B — Qualification Report

**Branch:** `phase-11b-secure-firmware-integration`  
**Qualified Code Commit SHA:** `fa511e45c26b28eb097a5801b17cf99d9bebd4f3`  
**Application Version:** `v1.0.1` (Android `versionCode`: `8`)  
**GitHub Actions Run:** `51243173907` — https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51243173907

## 1. Automated Verification Results
| Check | Scope | Result |
|---|---|---|
| TypeScript (`npm run tsc`) | `app/` | **PASS** (exit code 0) |
| Jest Suite (`npx jest --runInBand`) | 38 suites, 295 tests (including `phase11bProtocolV2AndFirmware.test.ts`) | **PASS** (38/38 suites, 295/295 tests) |
| CI: Deno Edge Function Checks & Unit Tests | Run `51243173907` | **PASS** (`success`) |
| CI: TypeScript & Jest Security Suite | Run `51243173907` | **PASS** (`success`) |
| CI: Isolated Supabase Migrations, pgTAP & API Integration Tests | Run `51243173907` (96 pgTAP assertions) | **PASS** (`success`) |
| CI: Android Prebuild, Kotlin Compilation & Standalone Demo APK Verification | Run `51243173907` | **PASS** (`success`) |

## 2. Build 8 Standalone APK Artifact
- **Artifact Name:** `wsg-01-internal-demo-apk`
- **Artifact ID:** `17626073944`
- **Size:** `88,372,649` bytes
- **Run Artifacts Page:** https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51243173907#artifacts

## 3. Honest Firmware & Physical Qualification Status
- **V1 Prototype Firmware (`firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino`):** Preserved completely untouched.
- **V2 Experimental Firmware (`firmware/WashroomSafety_ESP32_V2_Experimental/`):** Implemented with verified TLS (`setCACert`), authenticated `/functions/v1/device-emergency-ingress`, SNTP sync, bounded CRC32 NVS ring buffer, deterministic 8-state radar machine, voice/I2S health & echo suppression, Protocol V2 telemetry, and disabled OTA gate (`WSG_OTA_EXPERIMENTAL_ENABLED = 0`).
- **Firmware Compilation:** `BLOCKED (LOCAL TOOLCHAIN MISSING)` — `arduino-cli`, `pio`, and `idf.py` are not installed on this workstation; no flash/RAM usage or binary checksums are claimed.
- **Physical Bench Testing:** `NOT EXECUTED` (requires physical WSG-01 unit and `arduino-cli` compilation).
