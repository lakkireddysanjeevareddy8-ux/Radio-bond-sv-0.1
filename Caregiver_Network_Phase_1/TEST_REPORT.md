# WSG-01 Caregiver Network Phase 1 & 1.1 — Test Report

## 1. Executed Automated & CI Qualification Tests
- **GitHub Actions CI Run `52225496438`** (`caregiver-network-phase-1`, commit `a0b7e7df10c0729a378f7b313f9c0dd4125c4d40`):
  - `Deno Edge Function Checks & Unit Tests`: **PASSED**
  - `TypeScript & Jest Security Suite`: **PASSED** (`npm run tsc` exited `0`; **43/43 Jest suites, 316/316 tests passed**)
  - `Isolated Supabase Migrations, pgTAP & API Integration Tests`: **PASSED** (Migrations 01–24, rollback parity through Migration 24, all **113 pgTAP assertions** in `supabase/tests/rls_security.pgtap.sql`, and live HTTP `backendSecurity.integration.mjs`)
  - `Android Prebuild, Kotlin Compilation & Standalone Demo APK Verification`: **PASSED**
  - `ESP32 Firmware Compilation & Artifact Qualification`: **PASSED**

## 2. Pending Physical & Live Staging Tests
- **Live Staging (`nygtmrtanrdczvaponvf`):**
  - Apply Migration 24 (`docs/migrations/24_caregiver_network_phase1.sql`) and deploy updated Edge Functions (`accept-caregiver-invitation`, `create-caregiver-invitation`).
  - Verify `WSG-000001` is provisioned in `manufacturing_device_registry` (`.\scripts\provision_staging_physical_wsg01.ps1`) and claimed via `register_paired_device_atomic` (`.\scripts\diagnose_staging_device_ownership.ps1`).
- **Four-Phone Physical Matrix (Pending Staging APK & Deployment):**
  - **Phone A (Owner):** Pair `WSG-000001`, verify cloud ownership, create caregiver invitations, share link, revoke caregiver.
  - **Phone B (Caregiver 1 — Responder):** Sign in with verified email (no BLE pairing), view Received Invitations, accept, view shared device, test offline banner & revocation.
  - **Phone C (Caregiver 2 — Viewer):** Sign in with verified email, accept viewer role, verify read-only restrictions & Leave Shared Device.
  - **Phone D (Unauthorized):** Verify zero access to `WSG-000001`, invitations, or device secrets.
- Production (`xobasrolmpmvrnjcikcq`) remains untouched.
