# WSG-01 Phase 6B — Standalone Demo APK Build Verification

**Build Commit:** `fbd1bb2195168435db8843f08aa35ec95abdadda`  
**CI Run:** [`50473550318`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50473550318) (`job/155739835938`: `completed successfully`)  
**Internal Artifact:** `wsg-01-internal-demo-apk` (Artifact ID `17304711935`, `84.2 MB`)  
**Artifact SHA-256 Digest (GitHub Actions zip container):** `sha256:9c84f86ccdaeb17b32e57104448bf28da064289ae1f48ac60202c58fb9e92679`  
**Logs Artifact:** `android-native-verification-logs` (Artifact ID `17304636995`, `32.9 KB`, `sha256:73b359e8e9bf61761ff44b58a9f7f36a2491fcf4156395e3bf799cbba7cc2987` — contains raw APK `ci-logs/apk-sha256.txt`, `ci-logs/apk-manifest.txt`, `ci-logs/apk-contents.txt`, and `ci-logs/android-gradle.log`)

---

## 1. Self-Contained Offline-Bundle Configuration

React Native `debug` APKs skip bundling JS by default and look for Metro (`localhost:8081`). To guarantee the internal demonstration APK installs and runs **without a laptop or Metro dev server**, `app/plugins/withWSGForegroundService.js` exports `enableStandaloneDemoBundle()`:
- When `WSG_SELF_CONTAINED_APK=1` is set during `npx expo prebuild --platform android`, `withAppBuildGradle` inserts `debuggableVariants = []` inside `react { ... }`.
- This triggers `expo export:embed` + Hermes compilation during `./gradlew :app:assembleDebug` and embeds `assets/index.android.bundle` directly inside `app-debug.apk`.
- The CI job explicitly asserted via `unzip -l app-debug.apk`:
  - `assets/index.android.bundle` present (standalone Hermes JS bundle)
  - `res/raw/wsg_siren.wav` present (`176,444` bytes)
  - `res/raw/emergency_siren.wav` present (`176,444` bytes)

---

## 2. Compiled APK Manifest Inspection (`aapt2 dump xmltree`)

CI verified the actual compiled binary `AndroidManifest.xml` inside `app-debug.apk` contains:
- `com.sanjuamazing.app.WSGConnectedDeviceService` (`foregroundServiceType` `connectedDevice`, `stopWithTask="false"`)
- `com.sanjuamazing.app.EmergencyAlertActivity` (`showWhenLocked="true"`, `turnScreenOn="true"`, `excludeFromRecents="true"`)
- `com.sanjuamazing.app.WSGBootReceiver` (`BOOT_COMPLETED`, `QUICKBOOT_POWERON`, `MY_PACKAGE_REPLACED`, `android.bluetooth.adapter.action.STATE_CHANGED`)
- `com.sanjuamazing.app.WSGNotificationActionReceiver` (`exported="false"`)
- Permissions: `USE_FULL_SCREEN_INTENT`, `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, `WAKE_LOCK`, `VIBRATE`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`

---

## 3. How to Retrieve & Install the Internal APK (Private CI Artifact Only)

1. Open CI Run [`50473550318`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50473550318) while signed into GitHub.
2. Scroll to **Artifacts** and download **`wsg-01-internal-demo-apk`** (extracts `app-debug.apk`).
3. Verify its raw SHA-256 against `ci-logs/apk-sha256.txt` inside **`android-native-verification-logs`**.
4. Install onto Owner & Caregiver test phones (`adb install -r app-debug.apk` or direct APK sideload).
- **Distribution Restriction:** Not uploaded to Google Play, GitHub Releases, or any public URL.
