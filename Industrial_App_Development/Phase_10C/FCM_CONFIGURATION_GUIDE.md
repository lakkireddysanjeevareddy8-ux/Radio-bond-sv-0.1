# Phase 10C — Firebase & FCM v1 Configuration Guide

- **Package Identifier:** `com.sanjuamazing.app`
- **EAS Project ID:** `e138e27e-ca73-416e-a6e8-49f4e1a1ebdf`
- **Current Credential Status:** **EXTERNAL BLOCKER** (`app/google-services.json` absent; `expo.android.googleServicesFile` unconfigured; FCM v1 private key not attached to EAS).

## Setup Steps (Owner Action Required)
1. Register Android app **`com.sanjuamazing.app`** in Firebase Console and download **`google-services.json`**.
2. Place it at `app/google-services.json` (or EAS secret `GOOGLE_SERVICES_JSON`) and set `"googleServicesFile": "./google-services.json"` under `expo.android` in `app/app.json`.
3. Enable **Firebase Cloud Messaging API (V1)** in Firebase Console, generate a Service Account JSON key, and upload it via `eas credentials --platform android` (never commit private keys to Git).
4. Rebuild APK and verify `NotificationHealthService` reports `firebaseInitialized: true` and `Limited Protection` clears once push token + backend link are verified.
