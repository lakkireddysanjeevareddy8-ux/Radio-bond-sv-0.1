# WSG-01 Phase 6B — Firebase & Remote Notification Qualification Report

**Audited Files:** `app/app.json`, `app/eas.json`, `app/src/services/EmergencyPushService.ts`, `app/src/services/EmergencySoundService.ts`, `supabase/functions/emergency-push-dispatch/index.ts`, `supabase/functions/_shared/emergency/channels.ts`

---

## 1. Current Configuration Audit

| Item | Status Observed | Exact Finding / Value |
|---|---|---|
| **Android Package Name** | Aligned | `com.sanjuamazing.app` across `app.json`, all Kotlin classes, and `AndroidManifest.xml` |
| **EAS Project ID** | Aligned | `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf` (`app.json` -> `extra.eas.projectId`) |
| **Expo Push Token Registration** | Fixed in Phase 6 | `EmergencyPushService.registerForPushNotifications()` explicitly passes `{ projectId }` from `expo-constants` to `getExpoPushTokenAsync()` + subscribes `addPushTokenListener` |
| **Android Notification Channel** | Consistent End-to-End | `emergency_alerts_v2` across `WSGConnectedDeviceService.kt`, `EmergencySoundService.ts`, `channels.ts`, and `emergency-push-dispatch/index.ts` |
| **Native Push Action Handling** | Ready without RN UI | `WSGNotificationActionReceiver.kt` handles `ACKNOWLEDGE` and `SILENCE_PHONE` independently of active JS |
| **Expiry & Deduplication** | Active & Tested | `ttl: 900`, `>60m`/`>30m` wall-clock suppression (safely ignoring pre-NTP monotonic ESP32 uptime dates), `processedEventIds` + `WSGNativeConfigStore` |
| **`google-services.json` (Firebase Client)** | **Not present / Blocked on Project Selection** | Zero `google-services.json` files exist in the repository (`Get-ChildItem` scan confirmed), and no Firebase server keys are committed |

---

## 2. Impact & Approved Setup Steps for Live Remote FCM Wakeups

- While the phone screen is awake or when BLE `WSGConnectedDeviceService` is in range, WSG-01 delivers local alerts natively without Firebase.
- **When the phone is remote (cellular / outside BLE range) or killed/dozed**, Expo Push Service relies on Firebase Cloud Messaging (FCM v1) for Android delivery, which requires:
  1. Creating or selecting the authorized development/staging Firebase project (`com.sanjuamazing.app`).
  2. Placing `google-services.json` locally as an uncommitted build input (or `GOOGLE_SERVICES_JSON` CI/EAS secret) referenced via `android.googleServicesFile`.
  3. Uploading an FCM v1 Service Account JSON directly into Expo (`eas credentials` -> Android -> Push Notifications) — **never** committing it to Git.
- Consistent with Phase 6B restrictions (`No unauthorized Firebase configuration changes`, `No secrets committed`), no unapproved Firebase project credentials were invented or checked in.
