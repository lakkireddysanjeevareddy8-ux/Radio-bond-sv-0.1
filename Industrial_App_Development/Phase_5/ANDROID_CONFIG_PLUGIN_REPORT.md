# WSG-01 Phase 5 — Android Config Plugin Integration Report

**Modified Plugin:** `app/plugins/withWSGForegroundService.js`  
**Qualified Test Coverage:** Test 8 in `app/src/services/__tests__/phase5ConnectivityReliability.test.ts` (Kotlin and Java `MainApplication` transforms verified for idempotency)

---

## 1. Issue Resolved from Phase 4

In Phase 4 audit, `app/plugins/withWSGForegroundService.js` copied the native Kotlin service and receiver files into the Android project and injected permissions/service declarations into `AndroidManifest.xml`, **but did not register `WSGForegroundPackage` inside `MainApplication`**. Consequently, any fresh `expo prebuild` dropped the React Native bridge package needed by JavaScript to control `WSGConnectedDeviceService`.

---

## 2. Phase 5 Fix Implemented

Updated `app/plugins/withWSGForegroundService.js`:
- Exported pure helper `registerWSGForegroundPackage(contents, language)` (`'kt' | 'java'`).
- Wired Expo `withMainApplication` config mod inside `withWSGForegroundService`:
  - **Kotlin (`MainApplication.kt`):** Ensures `import com.sanjuamazing.app.WSGForegroundPackage` and inserts `add(WSGForegroundPackage())` inside `PackageList(this).packages.apply { ... }`.
  - **Java (`MainApplication.java`):** Ensures `import com.sanjuamazing.app.WSGForegroundPackage;` and inserts `packages.add(new WSGForegroundPackage());` before `return packages;` in `getPackages()`.
  - **Idempotency:** Running the transform twice produces identical output without duplicate imports or duplicate package registrations (verified in Jest unit test 8 for both Kotlin and Java).

---

## 3. Remaining Phase 6 Native Android Work (Out of Scope for Phase 5)

Phase 5 intentionally does **not** claim production qualification for killed-app, force-stopped, OEM battery-killer, or locked-screen foreground BLE survival. Those remain dedicated to **Phase 6**:
1. End-to-end physical device `expo prebuild --clean` and Release/Debug APK verification of `WSGConnectedDeviceService`, `EmergencyAlertActivity`, `WSGAlarmPlayer`, and `WSGBootReceiver`.
2. OEM battery optimization exemptions and Android 14+ foreground service `connectedDevice` runtime permission enforcement.
3. Physical verification of killed-app and screen-off BLE + FCM/Expo push wakeup flows without duplicate alarms.
