# Phase 10A — Firebase Cloud Messaging Integration Report

- **Package ID:** `com.sanjuamazing.app` (`app/app.json`)
- **EAS Project ID:** `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf` (`app/app.json`)
- **Status:** **EXTERNAL CREDENTIAL BLOCKER** (`app/google-services.json` absent; `expo.android.googleServicesFile` unconfigured; FCM v1 service account key not attached to EAS).

## Implemented Software Capabilities
1. **Token Registration, Rotation & Cleanup (`app/src/services/EmergencyPushService.ts`):**
   - Requests Android 13+ `POST_NOTIFICATIONS` permission via `PermissionService`.
   - Calls `Notifications.getExpoPushTokenAsync({ projectId })` and stores tokens in both `notification_devices` and `device_push_tokens` scoped to the authenticated `user_id`.
   - Listens for token rotation (`addPushTokenListener`) and invokes `deactivate_user_push_token` RPC to retire stale/invalid tokens (`DeviceNotRegistered`).
   - Records explicit diagnostic codes (`FIREBASE_CONFIG_MISSING`, `PERMISSION_DENIED`, `UNAUTHENTICATED`, `SUPABASE_UPSERT_FAILED`) instead of failing silently.
2. **Honest Limited Protection (`NotificationHealthService.ts` + `MonitoringReadinessService.ts` + `EmergencyAlertSettingsScreen.tsx`):**
   - Preserves the **Limited Protection** warning whenever `google-services.json` is absent or push token registration fails.

## Required External Setup Steps (Owner Action Required)
1. Create/open Firebase project in Firebase Console -> register Android app **`com.sanjuamazing.app`** -> download **`google-services.json`**.
2. Place `google-services.json` at `app/google-services.json` (or configure `GOOGLE_SERVICES_JSON` EAS secret) and add `"googleServicesFile": "./google-services.json"` under `expo.android` in `app/app.json`.
3. Enable **Firebase Cloud Messaging API (V1)** in Firebase Console -> generate a Service Account private key JSON -> upload via `eas credentials --platform android` for project `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf`.
4. **Never commit** Firebase private service account JSON files or backend secrets to Git.
5. Rebuild APK and verify `NotificationHealthService` flips `firebaseInitialized` to `true` and `device_push_tokens` records `ExponentPushToken[...]`.
