# Phase 11A — OTA Update Architecture

- **Release Manifests (`docs/migrations/22_phase11a_device_management_and_ota.sql`):** `public.firmware_releases` stores `version`, `fw`, `sha256`, `signature`, `signature_algorithm` (`ECDSA-P256-SHA256`), `supported_hardware_revisions`, `min_compatible_version`, `rollback_protected`, and `ota_verified`.
- **Verification Gate (`FirmwareUpdateService.ts` + `FirmwareUpdateScreen.tsx`):** Checks `isOtaSupported()` and `validateReleaseIntegrity()` (SHA-256 format, cryptographic signature presence, hardware revision match, anti-rollback).
- **Prototype Safety Gate:** Prototype v1 firmware has `ota_verified: false` and displays **`Not Supported`** in `FirmwareUpdateScreen.tsx`; unqualified OTA installation is blocked. No signing private keys exist anywhere in the repo, app, or firmware.
