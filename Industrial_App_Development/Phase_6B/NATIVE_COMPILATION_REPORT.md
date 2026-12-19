# WSG-01 Phase 6B — Native Compilation Verification Report

**Branch:** `phase-6b-native-qualification`  
**Verified Commit:** `fbd1bb2195168435db8843f08aa35ec95abdadda`  
**CI Run:** [`50473550318`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50473550318)  
**Native CI Job:** `android-native-qualification` (`job/155739835938` -> `completed successfully`)

---

## 1. Local Windows Environment vs CI Compilation Environment

| Component | Local Windows Workstation | GitHub Actions Runner (`ubuntu-latest`) |
|---|---|---|
| **JDK** | Temurin `17.0.21+9` (`C:\Program Files\Eclipse Adoptium\jdk-17.0.21.9-hotspot\`) | Temurin JDK `17` (`actions/setup-java@v4`) |
| **Android `platform-tools`** | Installed (`adb.exe` verified, `0` attached devices) | Preinstalled |
| **Android SDK / Build Tools / NDK / CMake / Licenses** | Missing (`platforms`, `build-tools`, `ndk`, `cmake`, `licenses`, `cmdline-tools` absent) | Installed & licensed cleanly via `$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager`: `platforms;android-36`, `build-tools;36.0.0`, `ndk;27.1.12297006`, `cmake;3.22.1` |
| **Expo Prebuild (`android --clean`)** | Passed (`exit 0`, regenerated `MainApplication.kt` & `AndroidManifest.xml`, cleaned afterwards) | Passed x2 passes (verified idempotent `WSGForegroundPackage()` & `debuggableVariants = []`) |
| **Gradle Kotlin Compilation & APK Assembly** | Blocked locally by absent SDK/NDK/licenses | **Executed & Passed (`:app:compileDebugKotlin :app:assembleDebug --no-daemon --stacktrace`)** |

---

## 2. Compiled Kotlin Classes Verified in APK DEX

The `android-native-qualification` CI job extracted `classes*.dex` directly from `app/android/app/build/outputs/apk/debug/app-debug.apk` and verified every native Kotlin class using `${ANDROID_HOME}/build-tools/36.0.0/dexdump`:

1. `Lcom/sanjuamazing/app/WSGConnectedDeviceService;`
2. `Lcom/sanjuamazing/app/EmergencyAlertActivity;`
3. `Lcom/sanjuamazing/app/WSGAlarmPlayer;`
4. `Lcom/sanjuamazing/app/WSGBootReceiver;`
5. `Lcom/sanjuamazing/app/WSGNotificationActionReceiver;`
6. `Lcom/sanjuamazing/app/WSGNativeAckSync;`
7. `Lcom/sanjuamazing/app/WSGNativeConfigStore;`
8. `Lcom/sanjuamazing/app/WSGForegroundPackage;`
9. `Lcom/sanjuamazing/app/WSGForegroundServiceModule;`

All 9 Kotlin files compiled cleanly under Kotlin `2.1.20` and Android `compileSdk 36` / `targetSdk 36` / `minSdk 24` without stripping or disabling native functionality.
