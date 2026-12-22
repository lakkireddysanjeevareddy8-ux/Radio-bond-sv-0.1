# Phase 10C — Qualification Summary Report

> **Commercial / Safety Qualification Status:** **NOT YET QUALIFIED FOR COMMERCIAL RELEASE** — All automated software, database security, Edge Function, and Android APK build checks passed for `Version 1.0.1 (Build 6)`, while physical hardware testing, Firebase credentials, Resend verified domain, and ESP32 firmware TLS/NVS/ingress updates remain **external blockers / NOT TESTED**.

## 1. Build 6 APK & CI Verification
- **Branch:** `phase-10c-integration-qualification`
- **Verified Build Commit SHA:** `8c27f1e24116ed74ac1eec7c6c29c2614de8f0bf`
- **Application Version:** `1.0.1` (`android.versionCode: 6`, `v1.0.1 (Build 6)`)
- **GitHub Actions Run:** [51097811177](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51097811177) (`completed` / `success` across all 4 jobs)
- **APK Artifact Link (GitHub Sign-In Required):** https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51097811177/artifacts/17565590586 (`wsg-01-internal-demo-apk`, `88,372,362` bytes zipped)
- **SHA-256 Checksum & Verification Logs:** `android-native-verification-logs` (`ci-logs/apk-sha256.txt`, Artifact ID `17562719741`: https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/51097811177/artifacts/17562719741)

## 2. Remaining Actions Requiring Owner Credentials / Hardware
1. **Firebase `google-services.json` + FCM v1 Service Account Key:** Required in `app/app.json` and EAS (`Limited Protection` remains active honestly until configured).
2. **Resend Verified Domain & `RESEND_API_KEY`:** Required for live external transactional email.
3. **Physical Smartphones (Owner + Caregiver) & WSG-01 Prototype:** Required to execute `PHYSICAL_TEST_CHECKLIST.md` (`adb devices -l` empty).
4. **ESP32 Firmware Update Approval:** Required to replace `client.setInsecure()`, direct `/rest/v1/*` anon POSTs, and volatile RAM queue with TLS CA pinning, `/functions/v1/device-emergency-ingress`, and NVS event persistence (`FIRMWARE_INTEGRATION_PLAN.md`).
