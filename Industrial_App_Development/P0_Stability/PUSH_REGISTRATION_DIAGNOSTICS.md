# WSG-01 Remote Push Registration Diagnostics

> **Status:** External Firebase / FCM Configuration Blocker Confirmed  
> **UI Behavior:** Dashboard **honestly** displays **`Limited Protection`** (`"Local BLE monitoring is active, but remote emergency push registration is incomplete."`) — preserved intentionally without fabrication.

---

## 1. Exact Diagnostic Findings

Inspection of `app/app.json`, `app/eas.json`, `app/src/services/EmergencyPushService.ts`, `app/src/services/MonitoringReadinessService.ts`, and `app/src/screens/DashboardScreen.tsx` verified all components of the remote push chain:

| Component | Current Verified State | Diagnostic Result |
|---|---|---|
| **Android Package ID** | `com.sanjuamazing.app` (`app/app.json`) | Configured |
| **EAS Project ID** | `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf` (`app/app.json`) | Configured |
| **Expo Notifications Plugin** | `expo-notifications ~57.0.25` in `app/app.json` + channel `emergency_alerts_v2` | Configured |
| **Firebase Android Client Config (`google-services.json`)** | **ABSENT** (`Test-Path app/google-services.json` = `False`) | **BLOCKER** |
| **`expo.android.googleServicesFile` in `app/app.json`** | **NOT CONFIGURED** (`undefined`) | **BLOCKER** |
| **Firebase FCM v1 Server Credentials in Expo / EAS** | Not configured in repository / external EAS credential required | **BLOCKER** |
| **Supabase Token Tables (`notification_devices`, `device_push_tokens`)** | Upsert + rotation + invalid token cleanup implemented in `EmergencyPushService.ts` | Ready once token is acquired |
| **Notification Permission Check** | Checked dynamically via `PermissionService` (`POST_NOTIFICATIONS` on Android 13+) | Runtime verified per phone |

### Why `Limited Protection` Appears on the Phone
1. On standalone Android builds (`com.sanjuamazing.app`), `EmergencyPushService.registerForPushNotifications()` invokes `Notifications.getExpoPushTokenAsync({ projectId })`.
2. Because `google-services.json` is not bundled into the Android APK (`expo.android.googleServicesFile` is absent), Firebase Messaging is uninitialized inside `com.sanjuamazing.app` (`Default FirebaseApp is not initialized in this process com.sanjuamazing.app`).
3. `wsg_current_expo_push_token` remains `null`, so `EmergencyPushService.getPushReadinessSummary()` returns `hasExpoToken: false` and `diagnosticCode: 'FIREBASE_CONFIG_MISSING'`.
4. `MonitoringReadinessService.evaluateReadiness()` marks `pushToken.ok = false` (`UNREGISTERED (Firebase google-services.json missing)`), and `DashboardScreen.tsx` displays `LIMITED_PROTECTION`.

---

## 2. Exact External Setup Steps Required to Resolve Push Registration

1. **Create / Select Firebase Project (External Firebase Console):**
   - Open Firebase Console -> select or create the WSG-01 Firebase project.
   - Add an Android app with exact package name **`com.sanjuamazing.app`**.
   - Download **`google-services.json`**.
2. **Configure Client APK (Development / Internal Build):**
   - Place `google-services.json` at `app/google-services.json` (ensure private server keys are **never** committed; `google-services.json` contains public Firebase Android client identifiers only, or supply via EAS Secret file `GOOGLE_SERVICES_JSON` during CI/EAS builds).
   - Add `"googleServicesFile": "./google-services.json"` under `expo.android` in `app/app.json`.
3. **Upload FCM v1 Service Account Key to Expo / EAS (External Expo Dashboard):**
   - In Firebase Console -> Project Settings -> Cloud Messaging -> ensure **Firebase Cloud Messaging API (V1)** is enabled -> Service Accounts -> **Generate New Private Key** (JSON).
   - Never commit that private JSON to GitHub or embed it in the mobile app or ESP32 firmware.
   - Run `eas credentials --platform android` -> upload the FCM v1 Service Account key for EAS project `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf`.
4. **Rebuild APK & Verify End-to-End:**
   - Re-run `npx expo prebuild --platform android --clean` and assemble APK (`gradlew :app:assembleDebug` / `eas build --profile preview`).
   - Sign in on Android phone -> grant Notification permission -> confirm `device_push_tokens` / `notification_devices` receives an `ExponentPushToken[...]` row and `MonitoringReadinessService` flips `pushToken.ok` to `true`.
