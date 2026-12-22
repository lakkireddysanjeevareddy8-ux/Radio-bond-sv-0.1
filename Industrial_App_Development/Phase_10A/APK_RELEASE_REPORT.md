# Phase 10A — Standalone APK Release Report

- **Branch:** `phase-10a-remote-emergency-delivery`
- **Verified Build Commit SHA:** `8f09c70a8b5410c56a06948b92034f4549cb9b36`
- **Application Version:** `1.0.1` (`android.versionCode: 4`, `v1.0.1 (Build 4)`)
- **Build Configuration:** **Configuration-Incomplete Internal Standalone Debug APK** (`WSG_SELF_CONTAINED_APK=1`, `debuggableVariants = []`, Hermes JS bundle embedded, `com.sanjuamazing.app`, `google-services.json` absent).
- **CI Run:** [50991482710](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50991482710) (`completed` / `success`)
- **APK Artifact Download Link (GitHub Sign-In Required):**
  https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50991482710/artifacts/17519369544
  - Artifact Name: `wsg-01-internal-demo-apk` (`88,362,824` bytes zipped)
- **SHA-256 Checksum Artifact:** Recorded inside `android-native-verification-logs` (`ci-logs/apk-sha256.txt`, Artifact ID `17519486859`: https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50991482710/artifacts/17519486859).
- **Packaged Components Verified in CI:**
  - `WSGConnectedDeviceService`, `EmergencyAlertActivity`, `WSGBootReceiver`, `WSGAlarmPlayer`, `WSGNotificationActionReceiver`, `WSGNativeAckSync`, `WSGNativeConfigStore`, `WSGForegroundPackage`, `WSGForegroundServiceModule`
  - `assets/index.android.bundle` (including `beginStartupAttempt` / `startupRecovery`)
  - `res/raw/wsg_siren.wav`, `res/raw/emergency_siren.wav`
- **Upgrade Compatibility:** Preserves existing account/AsyncStorage/Keystore data across compatible `versionCode 3 -> 4` upgrades when signed with the same debug keystore.
