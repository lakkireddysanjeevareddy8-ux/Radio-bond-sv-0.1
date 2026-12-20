# WSG-01 Firebase Cloud Messaging (FCM v1) & Expo Push Setup Guide

**Phase:** 6C — Live Emergency Notification Integration  
**Android Package Identifier:** `com.sanjuamazing.app`  
**EAS Project ID:** `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf` (`owner: "sanjuamazing"`)  
**Notification Channel:** `emergency_alerts_v2` (`IMPORTANCE_HIGH`, bundled alarm WAV)

---

## 1. Current Repository & CLI Audit

Verified during Phase 6C inspection:
- `app/app.json` configures Android package `com.sanjuamazing.app`, `expo-notifications` sound `./assets/emergency_siren.wav`, and EAS project UUID `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf`.
- **No `google-services.json` file** exists anywhere in the repository (`app/` or `app/android/app/`), nor are any Firebase API keys or service-account private keys committed.
- **No Firebase CLI or Firebase project credentials** exist in the development environment (`firebase` CLI not installed; authenticated Google/Firebase browser session unavailable here).
- Because EAS + Expo Push (`https://exp.host/--/api/v2/push/send`) routes Android notifications over Firebase Cloud Messaging v1 under the hood, standalone Android APKs built with `expo-notifications` require a configured Firebase Android app + FCM v1 Service Account credential uploaded to EAS before `Notifications.getExpoPushTokenAsync()` can obtain a live `ExponentPushToken[...]` on a physical device.

---

## 2. Step-by-Step Manual Firebase & EAS Setup Instructions

### Step 1: Create or Select a Firebase Project
1. Sign in to the Firebase Console (`https://console.firebase.google.com`) using the authorized team Google account.
2. Create an isolated staging/demo Firebase project (for example `wsg-01-staging` or `wsg-01-prayas-demo`) rather than mixing prototype builds into a future consumer production project.

### Step 2: Register the Android App
1. Inside Firebase Project Overview, choose **Add app -> Android**.
2. Set **Android package name** to the exact value in `app/app.json`:
   ```text
   com.sanjuamazing.app
   ```
3. Download the generated `google-services.json` configuration file.

### Step 3: Supply `google-services.json` Securely (Without Committing Secrets)
1. Place `google-services.json` locally only during build preparation at:
   - `app/google-services.json`
2. Configure `app.json` (`expo.android.googleServicesFile`) when ready to wire it in a controlled build environment, OR provide it via EAS File Secrets (`EAS Build`).
3. Ensure `.gitignore` excludes private service-account JSON keys (`*firebase-adminsdk*.json`, `service-account*.json`). Never commit raw FCM server credentials or private keys.

### Step 4: Upload FCM v1 Service Account Key to EAS
Expo's Push Notification service uses the **HTTP v1 FCM API** (legacy Cloud Messaging server keys are deprecated by Google).
1. In Firebase Console -> **Project Settings -> Service accounts -> Generate new private key**, download the Firebase Admin SDK JSON file to a secure local folder outside the Git repository.
2. Navigate to `app/` and upload the FCM v1 Service Account credential to EAS:
   ```powershell
   eas credentials --platform android
   ```
   Select **Push Notifications (FCM v1)** -> **Google Service Account Key** and attach the downloaded JSON file for project `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf`.
3. Immediately shred/delete temporary local copies outside encrypted password management once uploaded to EAS.

### Step 5: Rebuild & Verify Live Token Acquisition
1. Prebuild and assemble the standalone APK after adding `google-services.json`:
   ```powershell
   $env:WSG_SELF_CONTAINED_APK = "1"
   cd app
   npx expo prebuild --platform android --clean
   cd android
   ./gradlew :app:assembleDebug
   ```
2. Install on a physical Android phone with Google Play Services and verify log output shows:
   - `[EmergencyPushService] Push registration skipped` is **not** logged.
   - `notification_devices` and `device_push_tokens` contain an active `ExponentPushToken[...]` row for the signed-in user.

---

## 3. Code-Level Hardening Implemented in Phase 6C

`app/src/services/EmergencyPushService.ts` now implements:
- `unregisterInvalidOrExpiredToken(token, reason)`: calls `deactivate_user_push_token` RPC in Supabase and deletes any matching local cached `wsg_current_expo_push_token` key so rejected/expired tokens (e.g., `DeviceNotRegistered`) are removed cleanly.
- **Token Rotation Cleanup**: whenever `registerForPushNotifications(deviceId)` receives a new `ExponentPushToken[...]` that differs from the previously cached local token, the old cached token is deactivated first before saving the replacement.
- **Channel & Handler Parity**: both server-side dispatch (`supabase/functions/_shared/emergency/channels.ts`, `emergency-push-dispatch/index.ts`) and Android native/Expo client handlers target `channelId: "emergency_alerts_v2"` with a single shared `eventId` deduplication key so BLE and cloud notifications do not spawn duplicate alarm players.

---

## 4. Credential & Security Boundary

- **Never** embed Supabase `service_role` keys, Firebase Admin private keys (`private_key`), or `OUTBOX_WORKER_SECRET` into the mobile app bundle or ESP32 firmware.
- `android.permission.POST_NOTIFICATIONS` and `android.permission.USE_FULL_SCREEN_INTENT` remain declared cleanly in `app/app.json` and `AndroidManifest.xml`, with runtime OS permission checks enforced honestly by `MonitoringReadinessService.ts`.
