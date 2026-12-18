# WSG-01 Android Compatibility, Permissions & Background Execution Audit

**Audit Date:** 2026-12-18  
**Verified Files:** `app/app.json`, `app/eas.json`, `app/plugins/withWSGForegroundService.js`, `app/src/native-android/*.kt`, `app/installed-wsg/AndroidManifest.xml`, `app/src/services/PermissionService.ts`, `app/src/services/BatteryOptimizationService.ts`, `app/src/services/BleForegroundService.ts`, `app/src/services/wifiService.ts`

---

## 1. Declared vs Compiled vs Runtime Android Permissions

| Permission | In `app.json` & Plugin | Status in `app/installed-wsg/AndroidManifest.xml` | Runtime Request & Compliance Status |
| :--- | :--- | :--- | :--- |
| `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT` (API 31+) | `app.json:42-43` | Present (`react-native-ble-plx`) | **Verified:** Requested in `PermissionService.ts:80-83` and `nativeBluetoothService.ts:91-94`. Missing `neverForLocation` flag analysis: `ACCESS_FINE_LOCATION` is also declared, so BLE-only scanning doesn't opt out of location unless `usesPermissionFlags="neverForLocation"` is added when appropriate (note `wifiService.ts` also uses Location/Nearby Wi-Fi). |
| `ACCESS_FINE_LOCATION` / `COARSE_LOCATION` | `app.json:35-36` | Present | Requested on Android <=11 for BLE and Android 12 for Wi-Fi fallback (`wifiService.ts:70`). |
| `NEARBY_WIFI_DEVICES` (API 33+) | `app.json:39` | Present | Requested in `wifiService.ts:74-76`. |
| `POST_NOTIFICATIONS` (API 33+) | `app.json:44` + Plugin | Present | Requested via `PermissionService.ts:211` and `EmergencyPushService.ts:201`. |
| `FOREGROUND_SERVICE` & `FOREGROUND_SERVICE_CONNECTED_DEVICE` (API 34+) | `app.json:48-49` + Plugin | **MISSING `WSGConnectedDeviceService`!** (`installed-wsg` lacks service & `connectedDevice` declaration) | **P0 Bug:** Android 14+ throws `SecurityException` / `MissingForegroundServiceTypeException` if `startForeground()` is called without `<service android:foregroundServiceType="connectedDevice" .../>` and `BLUETOOTH_CONNECT` granted beforehand! |
| `USE_FULL_SCREEN_INTENT` (API 34+) | `app.json:45` + Plugin | Present in manifest | **P1 Gap:** Android 14+ denies `USE_FULL_SCREEN_INTENT` by default unless app qualifies as alarm/call on Play Store, OR user grants it via `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`. `WSGForegroundServiceModule.kt:120-159` implements this properly, **but** native module isn't registered in `MainApplication` so JS can't call it! |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | `app.json:51` + Plugin | Present | `BatteryOptimizationService.ts:48` launches `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` intent. **Play Store Policy Risk (`P1`):** Google Play strictly restricts `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` and `USE_FULL_SCREEN_INTENT` to specific exempt categories (or apps must link to `IGNORE_BATTERY_OPTIMIZATION_SETTINGS` list without direct package request to avoid rejection). |
| `RECEIVE_BOOT_COMPLETED` | `app.json:50` + Plugin | Only Expo/Firebase boot receivers; `WSGBootReceiver` absent in `installed-wsg` | **P1 Bug (Android 14/15):** `WSGBootReceiver.kt:11` calls `WSGConnectedDeviceService.startService(...)` from `BOOT_COMPLETED`. **Android 15 (API 35) strictly forbids starting `connectedDevice` foreground services from `BOOT_COMPLETED`** and throws `ForegroundServiceStartNotAllowedException` (crash)! |

---

## 2. Expo Prebuild & Native Integration Gaps (`withWSGForegroundService.js`)

Inspecting `app/plugins/withWSGForegroundService.js` (`lines 1-171`):
1. **Missing `MainApplication` Package Registration (`P0`):** No `withMainApplication` mod exists to register `WSGForegroundPackage()`. Even after running `npx expo prebuild`, `NativeModules.WSGForegroundService` remains `undefined` at runtime!
2. **Audio Resource Extension Risk (`P2`):** `lines 162-163` copies `assets/emergency_siren.wav` into `res/raw/emergency_siren.wav` and `res/raw/wsg_siren.wav`, while `app.json:79` ALSO configures `expo-notifications` plugin with `sounds: ["./assets/emergency_siren.wav"]`. Both copying `emergency_siren.wav` to `res/raw/emergency_siren.wav` risks an Android AAPT2 duplicate resource merge build error (`Duplicate resources: raw/emergency_siren`) during Gradle `mergeReleaseResources`!
3. **Hardcoded Package Path (`P3`):** `withWSGForegroundService.js:126` hardcodes `com/sanjuamazing/app` instead of deriving it dynamically from `config.android.package`.
4. **No `googleServicesFile` for Native FCM (`P0`):** `app.json` omits `android.googleServicesFile`. Although Firebase libraries are pulled in transitively by `expo-notifications` (seen in `installed-wsg/AndroidManifest.xml`), EAS Android builds fail FCM registration at runtime without `google-services.json` + EAS FCM v1 server credentials uploaded to Expo.

---

## 3. Android OS Lifecycle, Doze & OEM Background Restrictions

| Scenario | OS Mechanism | Current App Handling & Remaining Risks |
| :--- | :--- | :--- |
| **App Minimized / Screen Locked** | App idle + Doze + Wi-Fi/BLE throttling | Without native `WSGConnectedDeviceService` (`MainApplication` bug), Android stops/freezes JS process and drops BLE notifications in minutes. Even WITH `WSGConnectedDeviceService` running, `WSGConnectedDeviceService.kt` holds **no native Android `BluetoothGatt` connection or `PowerManager.WakeLock`** — BLE still lives purely in the RN JS/ble-plx runtime. |
| **Swiped from Recents** | `onTaskRemoved` | `WSGConnectedDeviceService.kt:157` sets `android:stopWithTask="false"` and `START_STICKY`. However, on stock Android / OEMs when RN Activity task is removed, the JS bridge can be torn down unless headless/service architecture keeps `BleManager` alive natively, and many OEMs (Xiaomi/Vivo/Oppo/Realme) aggressively kill the process regardless of `START_STICKY`. |
| **Device Reboot** | `BOOT_COMPLETED` | `WSGBootReceiver.kt` tries to launch `connectedDevice` FGS on boot -> crashes on Android 14/15 (`ForegroundServiceStartNotAllowedException`), and has no BLE MAC target or RN JS runtime initialized anyway. |
| **Force-Stopped in Settings** | Android Hard OS Policy | Android blocks ALL services, alarms, `BOOT_COMPLETED`, and FCM push until the user manually launches the app. Correctly documented in `BatteryOptimizationService.ts:79` and `TroubleshootingScreen.tsx`, **but** requires server-side ESP32 Wi-Fi -> Cloud -> Caregivers push to cover the victim/caregiver if primary phone is force-stopped. |
| **Alarm Audio vs Silent / DND** | `AudioAttributes.USAGE_ALARM` | `WSGAlarmPlayer.kt:83-116` uses `USAGE_ALARM` + `MediaPlayer` + `Vibrator` with 3-min cutoff (sound engineering design!), **subject to alarm stream volume (`getAlarmVolumeStatus`)**. However, currently unreachable in APK due to `MainApplication` bug, and `EmergencySoundService.ts:478` plays via `expo-audio` instead (which routes through media/playback stream, **muted when phone media volume is 0!**). |
| **OEM Aggressive Killing** | Xiaomi MIUI Autostart, Samsung Sleeping Apps, Oppo/Vivo Auto-launch | `BatteryOptimizationService.ts:69-77` explains OEM settings, but there is **no runtime check** (`PowerManager.isIgnoringBatteryOptimizations()`) to show verified exemption status; the modal is shown only once (`BATTERY_OPT_PROMPTED_KEY`) and never tracks actual exemption state. |

---

## 4. Google Play Policy & Target SDK Compliance Risks (`P1`)

- **Expo SDK 57 / RN 0.86.3:** Verify EAS build image compatibility — `package.json` uses Expo SDK 57 / TypeScript 6.0.3 (bleeding-edge versions; verify CI / EAS image availability before release).
- **Google Play `USE_FULL_SCREEN_INTENT` Declaration:** Since Android 14 / May 2024 Play policy, apps using `USE_FULL_SCREEN_INTENT` that are not core calling/alarm apps are revoked permission by default and must justify life-safety/critical alert use or gracefully handle `canUseFullScreenIntent() == false` (fallback to MAX heads-up notification). Native `WSGForegroundServiceModule` already implements `canUseFullScreenIntent()` and `openFullScreenIntentSettings()`, which is compliant **once wired**.
- **Google Play `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`:** Direct `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` dialog triggers Play Store review scrutiny unless covered by Play's safety-critical exemption criteria; safer to use `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` list + user guidance.
