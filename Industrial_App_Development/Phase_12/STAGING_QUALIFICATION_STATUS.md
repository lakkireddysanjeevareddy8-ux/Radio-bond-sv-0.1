# WSG-01 Phase 12 — Staging Qualification Status (`nygtmrtanrdczvaponvf`)

**Staging Project:** `nygtmrtanrdczvaponvf` (`https://nygtmrtanrdczvaponvf.supabase.co`, `eu-west-1`)  
**Production Project (`xobasrolmpmvrnjcikcq`):** **UNTOUCHED**

## 1. Completed & Verified on Staging
- **23 Migrations Applied:** `20260101000000_base_schema_bootstrap.sql` + `docs/migrations/01`–`22` applied cleanly.
- **Schema & RPCs Verified:** `68` OpenAPI paths active (`devices`, `emergencies`, `emergency_events`, `device_caregivers`, `device_caregiver_invitations`, `email_outbox`, `emergency_notification_outbox`, `device_secrets`, `device_health_history`, `firmware_releases`, `manufacturing_device_registry`, and all Phase 2A–11A RPCs).
- **Anon RLS Verified:** All 8 sensitive tables return `HTTP 401` under the anon key.
- **All 11 Edge Functions Live & Auth-Enforced:** Zero `404` responses across all 11 functions.
- **Authenticated E2E Smoke Test Passed:**
  - `create-caregiver-invitation` -> `success: true`, `invitationStatus: 'pending'`, `emailDeliveryStatus: 'queued'`
  - Cross-account isolation -> `0` devices visible to unrelated user
  - `device-emergency-ingress` (with `x-device-token`) -> `HTTP 200`, `lifecycleState: 'AWAITING_ACKNOWLEDGEMENT'`, `pushDeliveryState: 'no_active_tokens'`
  - `revoke-caregiver-access` -> `{ success: true, revoked: true }`

## 2. Remaining Blockers (Honest Reporting)
1. **Local Android NDK License (`ndk;27.1.12297006`):** Local Gradle build failed with `LicenceNotAcceptedException` (`sdkmanager.bat` not installed locally). Build 10 APK can be built via GitHub Actions `workflow_dispatch` with `supabase_url=https://nygtmrtanrdczvaponvf.supabase.co` or after accepting the NDK license in Android Studio.
2. **Resend Secrets:** `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `RESEND_WEBHOOK_SECRET` are not yet set on `nygtmrtanrdczvaponvf` (live email delivery is **not** claimed).
3. **Firebase (`google-services.json` & EAS FCM v1):** `app/google-services.json` is not present (`False`), blocking live two-phone remote FCM push delivery until configured.
