# WSG-01 Phase 6B — Remaining Blockers & Known Platform Limits

1. **Firebase Project `google-services.json` & EAS FCM v1 Credentials (Required for Remote Killed-App Cloud Push):**
   - No `google-services.json` file or Firebase server credentials exist in the repository (`FIREBASE_CONFIGURATION_REPORT.md`).
   - Remote closed-app/locked-screen push notifications over cellular/Wi-Fi via Expo Push API require configuring an authorized Firebase project (`com.sanjuamazing.app`) + EAS FCM v1 key before final demo packaging.

2. **Local Windows Workstation Android Build Environment:**
   - The local Windows machine has JDK 17 and `platform-tools` (`adb.exe`), but lacks Android SDK platforms, build-tools, NDK `27.1.12297006`, CMake, `cmdline-tools`, and accepted SDK licenses.
   - Resolved for verification via GitHub Actions CI (`android-native-qualification` job on `ubuntu-latest`), which installs SDK 36 + NDK `27.1.12297006` cleanly and produces `wsg-01-internal-demo-apk`.

3. **Physical Hardware-in-the-Loop Execution (`Tests 1–14`):**
   - Zero Android phones were attached via `adb devices` in the development workspace; live ESP32 + Owner/Caregiver phone timings must be recorded using the CI-built `app-debug.apk` before the NIDHI-PRAYAS presentation.

4. **ESP32 Firmware Event Buffering & Voice Inference (`WashroomSafety_ESP32.ino`):**
   - BLE notifications (`pEventLogChar->notify()`) are single-shot without a firmware-level sequence replay queue if BLE drops momentarily during handover; Wi-Fi cloud ingress + `GET_STATUS` cover most intervals.
   - Firmware voice keyword inference remains diagnostic/disabled; do not claim validated AI voice triggers during the live demo unless explicitly enabled and tested on hardware.

5. **Android OS Platform Boundaries:**
   - **Force Stop:** Android Settings -> Force Stop blocks all broadcasts and background services until manual reopen (expected OS security behavior).
   - **Android 14+ Full-Screen Intent Policy:** Non-calling/alarm apps require Play declaration or explicit user opt-in via `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`; high-priority heads-up notification fallback is active automatically when denied.
