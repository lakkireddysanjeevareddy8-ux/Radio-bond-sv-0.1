# WSG-01 Phase 9 Redesigned Demonstration APK Verification Report

**Phase:** 9 — Premium Commercial UI, User Experience & Accessibility  
**Branch:** `phase-9-commercial-ui-ux`  
**Verified Build Commit:** `4537ff32dd122b0ac508487b514b30f77ef18462`  
**GitHub Actions Run:** [`50651378829`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50651378829)  
**APK Artifact:** `wsg-01-internal-demo-apk` (`artifact id: 17376033270`, `88,350,316` bytes)  
**Verification Logs Artifact:** `android-native-verification-logs` (`artifact id: 17376961042`, `33,622` bytes)

---

## 1. Automated Build & Binary Qualification Results (`ubuntu-latest`)

All steps in **`Android Prebuild, Kotlin Compilation & Standalone Demo APK Verification`** succeeded cleanly:

1. **Idempotent Prebuild Check (`WSG_SELF_CONTAINED_APK=1`):**
   - Executed `npx expo prebuild --platform android --clean --no-install` + second `npx expo prebuild --platform android --no-install`.
   - Verified `WSGForegroundPackage()` single registration in `MainApplication.kt` and `debuggableVariants = []` in `android/app/build.gradle`.
2. **Native Kotlin Compilation & APK Assembly:**
   - Executed `./gradlew :app:compileDebugKotlin :app:assembleDebug --no-daemon --stacktrace` (exit `0`).
3. **Compiled APK Bundle, DEX & Manifest Checks:**
   - Embedded Hermes JS bundle confirmed: `assets/index.android.bundle` (no Metro laptop required during demonstration).
   - Native siren WAV resources packaged: `res/raw/wsg_siren.wav`, `res/raw/emergency_siren.wav`.
   - All 9 Kotlin classes verified present via `dexdump` (`WSGConnectedDeviceService`, `EmergencyAlertActivity`, `WSGAlarmPlayer`, `WSGBootReceiver`, `WSGNotificationActionReceiver`, `WSGNativeAckSync`, `WSGNativeConfigStore`, `WSGForegroundPackage`, `WSGForegroundServiceModule`).
   - Compiled `AndroidManifest.xml` verified via `aapt2` with `USE_FULL_SCREEN_INTENT`, `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, and `connectedDevice` foreground service declaration.

---

## 2. Distribution & Firebase Constraint

- Built strictly as a GitHub Actions internal verification/demonstration artifact (`app-debug.apk`), **not** published publicly or submitted to Google Play.
- As documented in Phase 6C (`FIREBASE_SETUP_GUIDE.md`), remote `ExponentPushToken[...]` acquisition requires supplying team `google-services.json` + FCM v1 EAS Service Account credentials before final pre-show rebuild.
