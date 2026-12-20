# WSG-01 Internal Demonstration APK Verification Report

**Phase:** 6C — Live Emergency Notification Integration  
**CI Run:** [`50603934152`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50603934152) (`ec44b65d63aad18a1f53908ccf765052b0c08513`)  
**Artifact Name:** `wsg-01-internal-demo-apk` (`artifact id: 17357397153`, `88,295,075` bytes)  
**Logs Artifact:** `android-native-verification-logs` (`artifact id: 17357630876`, `33,644` bytes)  
**Distribution Scope:** Internal engineering / NIDHI-PRAYAS demonstration only; NOT published to Google Play.

---

## 1. Build & Compilation Checks Executed (`ubuntu-latest`)

All steps in `Android Prebuild, Kotlin Compilation & Standalone Demo APK Verification` passed on commit `ec44b65d63aad18a1f53908ccf765052b0c08513`:

1. **Android Toolchain Verification:** Android SDK platform `android-36`, `build-tools;36.0.0`, `ndk;27.1.12297006`, `cmake;3.22.1`, JDK 17 (`temurin`), Node `22.11.0`.
2. **Idempotent Prebuild Check (`WSG_SELF_CONTAINED_APK=1`):**
   - Executed `npx expo prebuild --platform android --clean --no-install` followed by `npx expo prebuild --platform android --no-install`.
   - Verified `WSGForegroundPackage()` registered exactly once (`grep -c ... | grep -qx "1"`) in `MainApplication.kt`.
   - Verified `debuggableVariants = []` injected into `android/app/build.gradle` for Metro-independent standalone JS execution.
3. **Kotlin Compilation & Debug APK Assembly:**
   - Executed `./gradlew :app:compileDebugKotlin :app:assembleDebug --no-daemon --stacktrace` cleanly (exit code `0`).

---

## 2. Compiled APK Manifest, DEX & Embedded Bundle Verification

Verified directly against compiled `app/android/app/build/outputs/apk/debug/app-debug.apk`:

- **Hermes JS Bundle Embedded (`unzip -l`):** `assets/index.android.bundle` present (does not require Metro dev server laptop).
- **Local Emergency Siren Audio Resources:** Both `res/raw/wsg_siren.wav` and `res/raw/emergency_siren.wav` packaged inside APK.
- **Packaged DEX Native Classes Verified via `dexdump`:**
  - `Lcom/sanjuamazing/app/WSGConnectedDeviceService;`
  - `Lcom/sanjuamazing/app/EmergencyAlertActivity;`
  - `Lcom/sanjuamazing/app/WSGAlarmPlayer;`
  - `Lcom/sanjuamazing/app/WSGBootReceiver;`
  - `Lcom/sanjuamazing/app/WSGNotificationActionReceiver;`
  - `Lcom/sanjuamazing/app/WSGNativeAckSync;`
  - `Lcom/sanjuamazing/app/WSGNativeConfigStore;`
  - `Lcom/sanjuamazing/app/WSGForegroundPackage;`
  - `Lcom/sanjuamazing/app/WSGForegroundServiceModule;`
- **Compiled `AndroidManifest.xml` Verified via `aapt2 dump xmltree`:**
  - Components present: `WSGConnectedDeviceService` (`connectedDevice` / `foregroundServiceType`), `EmergencyAlertActivity`, `WSGBootReceiver`, `WSGNotificationActionReceiver`.
  - Required permissions present: `POST_NOTIFICATIONS`, `USE_FULL_SCREEN_INTENT`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`.

---

## 3. Firebase Push Credential Caveat for This APK Artifact

- This CI-built artifact intentionally contains **no `google-services.json`** or Google Play private credentials.
- Therefore, BLE connectivity, local siren audio playback, native `EmergencyAlertActivity`, Dashboard readiness diagnostics, offline hardware alarms, and caregiver Supabase queries function normally, **while remote `ExponentPushToken[...]` acquisition requires building locally/on EAS after adding `google-services.json` and FCM v1 Service Account keys** per [`FIREBASE_SETUP_GUIDE.md`](FIREBASE_SETUP_GUIDE.md).
