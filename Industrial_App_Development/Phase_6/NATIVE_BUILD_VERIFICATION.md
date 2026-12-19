# WSG-01 Phase 6 — Native Build & Prebuild Verification

**Prebuild Command Executed:** `npx expo prebuild --platform android --clean --no-install` (plus idempotent second pass `npx expo prebuild --platform android --no-install`)  
**Gradle Invocation Tested:** `app/android/gradlew.bat :app:compileDebugKotlin --no-daemon`

---

## 1. Expo Config Plugin & Generated Prebuild Results (Verified)

1. **`withWSGForegroundService.js` Executed Cleanly (`exit 0` both passes):**
   - Copied all 9 Kotlin files into `app/android/app/src/main/java/com/sanjuamazing/app/`:
     - `EmergencyAlertActivity.kt`
     - `WSGAlarmPlayer.kt`
     - `WSGBootReceiver.kt`
     - `WSGConnectedDeviceService.kt`
     - `WSGForegroundPackage.kt`
     - `WSGForegroundServiceModule.kt`
     - `WSGNativeAckSync.kt`
     - `WSGNativeConfigStore.kt`
     - `WSGNotificationActionReceiver.kt`
   - Copied raw audio assets `emergency_siren.wav` and `wsg_siren.wav` (`176,444` bytes each) to `app/android/app/src/main/res/raw/`.
   - Wired `MainApplication.kt` line 24 (`add(WSGForegroundPackage())`) idempotently — confirmed single registration on both clean prebuild and second prebuild pass.
2. **Generated `AndroidManifest.xml` Inspected:**
   - Permissions verified: `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, `WAKE_LOCK`, `USE_FULL_SCREEN_INTENT`, `POST_NOTIFICATIONS`, `VIBRATE`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `BLUETOOTH_CONNECT`, `BLUETOOTH_SCAN`.
   - Service verified: `.WSGConnectedDeviceService` (`android:enabled="true"`, `android:exported="false"`, `android:foregroundServiceType="connectedDevice"`, `android:stopWithTask="false"`).
   - Activities verified: `.EmergencyAlertActivity` (`android:exported="false"`, `android:launchMode="singleTask"`, `android:excludeFromRecents="true"`, `android:showWhenLocked="true"`, `android:turnScreenOn="true"`, `android:showForAllUsers="true"`) and `.MainActivity` lock-screen flags.
   - Receivers verified: `.WSGBootReceiver` (`BOOT_COMPLETED`, `QUICKBOOT_POWERON`, `MY_PACKAGE_REPLACED`, `android.bluetooth.adapter.action.STATE_CHANGED`) and `.WSGNotificationActionReceiver` (`android:exported="false"`).
3. **Firebase Client Configuration Audit:**
   - Zero Firebase server credentials or Supabase `service_role` keys exist in `app/app.json`, `app/src/`, or `app/src/native-android/`.
   - Live FCM delivery requires supplying `google-services.json` (`android.googleServicesFile` / EAS secret `GOOGLE_SERVICES_JSON`) and configuring EAS FCM v1 credentials during the approved internal EAS test-build stage.

---

## 2. Gradle Compilation Status & Documented Local SDK Blocker

- **Toolchain Observed:** `JAVA_HOME = C:\Program Files\Eclipse Adoptium\jdk-17.0.21.9-hotspot\`, `ANDROID_HOME = C:\Users\Sanjeeva Reddy\AppData\Local\Android\Sdk`, Gradle `9.3.1`, Expo SDK 57 (`compileSdk 36`, `targetSdk 36`, `minSdk 24`, `buildTools 36.0.0`, `kotlin 2.1.20`, `ndk 27.1.12297006`).
- **Observed Result:** Gradle successfully compiled all Expo & React Native Gradle plugins (`32 actionable tasks: 32 executed`) and evaluated `:app`. Compilation stopped with:
  ```
  com.android.builder.sdk.LicenceNotAcceptedException:
  Failed to install the following Android SDK packages as some licences have not been accepted.
  ndk;27.1.12297006 NDK (Side by side) 27.1.12297006
  ```
- **Blocker Honesty:** Because host Android SDK NDK licenses are not accepted on this workstation (and were intentionally not modified outside workspace controls), native Kotlin compilation (`:app:compileDebugKotlin`) and Android JUnit/instrumentation execution remain **blocked locally** until either:
  1. You run `sdkmanager --licenses` (or accept NDK `27.1.12297006` via Android Studio SDK Manager) locally, **OR**
  2. You approve running an internal EAS preview APK build on GitHub Actions / EAS (`release-preview.yml`).
- Note: Temporary `app/android/` was cleaned up after inspection so the repository stays pristine cleanly.

---

## 3. Internal Test-Build Procedure (Do Not Execute Until Approved)

```powershell
# Option A: Local Debug APK after accepting SDK NDK license
cd app
npx expo prebuild --platform android --clean
cd android
.\gradlew.bat :app:compileDebugKotlin :app:assembleDebug

# Option B: EAS Internal Preview Build (with GOOGLE_SERVICES_JSON & EAS FCM v1 credentials configured)
cd app
eas build --platform android --profile preview
```
