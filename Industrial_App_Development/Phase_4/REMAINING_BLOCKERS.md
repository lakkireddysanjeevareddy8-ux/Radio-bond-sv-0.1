# WSG-01 Phase 4 — Remaining Blockers & Pre-Production Gates

## 1. Software & CI Blockers Closed in Phase 4

- Server-authoritative emergency state machine (`DETECTED` through `RESOLVED` / `CANCELLED`), caregiver `emergency_events` ownership immutability (`guard_emergency_events_caregiver_update` + RLS `WITH CHECK` defense-in-depth), atomic escalation scheduling, durable crash-recoverable outbox leases, `DeviceNotRegistered` token deactivation, Expo push receipt reconciliation, and CI qualification (Migrations `01`–`17`, `70/70` pgTAP assertions, `11/11` Deno checks, live local HTTP integration, `25/25` Jest suites / `229/229` tests, `0` TypeScript errors) are **complete** and verified in CI run `50450423906` (`c756bf8959ed9d3e9613cfd2a03c441b49a9ec23`).

---

## 2. Remaining Blockers Before Production Launch

### A. Native Android Background & Config Plugin Completion (Next Dedicated Android Phase)
Documented in detail in `ANDROID_BACKGROUND_READINESS.md`:
1. **`withWSGForegroundService.js` missing `withMainApplication` registration:** `WSGForegroundPackage()` is copied into Android sources during prebuild, but is not yet registered in `MainApplication`, meaning `NativeModules.WSGForegroundService` will be `null` on fresh prebuilt APKs until added.
2. **`WSGBootReceiver.kt` on Android 14+ (API 34+):** Calling `connectedDevice` foreground service directly from `ACTION_BOOT_COMPLETED` raises `ForegroundServiceStartNotAllowedException` on Android 14+ unless `CompanionDeviceManager` association is completed or graceful fallback notifications/WorkManager checks are used.
3. **Native Offline Notification ACK Sync:** Silencing the local siren from `EmergencyAlertActivity.kt` while JS is terminated does not yet call `acknowledge_emergency_synchronized` directly from native HTTP until React Native initializes.

### B. Unconfigured External Escalation & Email Credentials
1. **Verified Resend Domain Pending:** GitHub Education domain/Resend verification is still pending; therefore `UnconfiguredEscalationChannel` cleanly rejects `email_fallback` until approved domain credentials are provisioned in staging/production Supabase secrets.
2. **SMS & Automated Voice Call Channels:** Stubbed behind `UnconfiguredEscalationChannel` (`sms`, `voice_call`) to avoid unauthorized provider costs or unapproved credentials; requires Twilio/provider integration in a later milestone if enabled.
3. **Worker Cron Activation:** `process-emergency-escalation` is implemented and tested via HTTP trigger; production/staging still requires a scheduled cron invocation (e.g., Supabase `pg_cron` + `pg_net` every 15–30 seconds passing `x-outbox-secret`) once staging Edge Functions are deployed after explicit user approval.

### C. Physical Hardware & Multi-Device Validation (Blocked Until Approval & Flash)
As required, no ESP32 firmware was flashed, no APKs were built/distributed, and no live production push/email dispatches were executed. All physical multi-phone and ESP32 hardware-in-the-loop scenarios in `HARDWARE_INTEGRATION_TEST_PLAN.md` remain **pending physical validation** (ESP32 HTTPS ingress endpoint alignment, locked-screen/Doze delivery across separate networks, Wi-Fi/BLE loss fallback, and caregiver escalation continuity when the owner's phone is offline).
