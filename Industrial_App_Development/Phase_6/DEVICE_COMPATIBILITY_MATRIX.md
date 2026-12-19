# WSG-01 Phase 6 — Android Version & OEM Compatibility Matrix

> **Verification Status Note:** Prebuild manifest generation was executed locally (`targetSdk 36`, `compileSdk 36`, `minSdk 24`). Physical device testing across OS versions and OEMs below has **not yet been executed** and must follow [PHYSICAL_HARDWARE_TEST_PLAN.md](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/Industrial_App_Development/Phase_6/PHYSICAL_HARDWARE_TEST_PLAN.md). Emulator testing validates API/UI flows but cannot substitute for OEM Bluetooth chips or aggressive OEM battery savers.

---

## 1. Android API Level Matrix (Android 12–16)

| OS Version | API | Key Platform Constraints | WSG-01 Adaptation Implemented |
|---|---|---|---|
| **Android 12 / 12L** | 31–32 | `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT` runtime permissions; FGS background start restrictions; `FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE` | `PermissionService` requests `BLUETOOTH_SCAN`/`CONNECT`; `WSGBootReceiver` exempted boot flow guarded cleanly |
| **Android 13** | 33 | Runtime `POST_NOTIFICATIONS`; `getDescriptor`/`onCharacteristicChanged` typed byte-array APIs | `PermissionService` checks/requests `POST_NOTIFICATIONS`; `WSGConnectedDeviceService` implements both API 33+ and legacy GATT callbacks |
| **Android 14** | 34 | Strict FGS runtime permission enforcement (`SecurityException`); `USE_FULL_SCREEN_INTENT` revocable / Playwright default denied (`canUseFullScreenIntent()`) | `hasConnectedDeviceRuntimePermissions()` checked pre-FGS; `canUseFullScreenIntent()` gated with compliant heads-up fallback + Settings deep link |
| **Android 15** | 35 | Stricter `BOOT_COMPLETED` FGS restrictions (`dataSync` time limits, `connectedDevice` requires held permissions) | Caught `SecurityException` / `ForegroundServiceStartNotAllowedException` cleanly; cloud push delivery remains independent of FGS |
| **Android 16** | 36 | Compiled against `compileSdk 36` / `targetSdk 36` via Expo SDK 57 Gradle toolchain; predictive back disabled cleanly | `app.json` targets SDK 36 stack cleanly; prebuild manifest verified |

---

## 2. OEM Background & Battery Behavior Reference

| Manufacturer | Known Background Behavior | Required User Setup | Expected Cloud Push Resilience |
|---|---|---|---|
| **Stock Android / Pixel** | Standard Doze & App Standby Buckets | Set Battery -> Unrestricted for long-running BLE | High-priority FCM wakes Doze via Expo Push (even when BLE sleeps) |
| **Samsung (One UI)** | "Put unused apps to sleep" / Sleeping & Deep Sleeping apps freeze background BLE & delayed alarms | Exclude WSG from **Sleeping / Deep sleeping apps**; enable **Unrestricted** battery | High-priority FCM unaffected unless added to Deep Sleeping list |
| **Xiaomi / Redmi (MIUI / HyperOS)** | Aggressive process killer on swipe from recents + disabled **Autostart** by default + Lockscreen / Background pop-up permissions | Enable **Autostart**, set Battery Saver -> **No restrictions**, allow **Show on Lock screen** | Cloud push still critical whenever MIUI kills local BLE on recents swipe |
| **Realme (Realme UI)** | Background freeze on idle & screen-off App Quick Freeze | Allow **Background activity** & **Auto-launch** in App Management | Dual BLE + High-priority Cloud Push |
| **Oppo / Vivo (ColorOS / FuntouchOS)** | Auto-kill background services + lock-screen notification suppression without manual opt-in | Enable **Allow background activity** & **Associated startup**, allow lock-screen display | Dual BLE + High-priority Cloud Push |
