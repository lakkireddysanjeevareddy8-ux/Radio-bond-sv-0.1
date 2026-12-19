# WSG-01 Phase 6 — Lock-Screen Alert & Full-Screen Intent Report

**Activity:** `app/src/native-android/EmergencyAlertActivity.kt`  
**Manifest Declaration:** `android:showWhenLocked="true"`, `android:turnScreenOn="true"`, `android:excludeFromRecents="true"`, `android:launchMode="singleTask"`, `android:exported="false"`

---

## 1. Lock-Screen Safety & Policy Compliance

- **No Lock-Screen Bypass:** `EmergencyAlertActivity` renders above the lock screen using official `setShowWhenLocked(true)` and `setTurnScreenOn(prefs.wakeScreenEnabled)` APIs without attempting to bypass device PIN/biometric security or spawn unlawful overlays (`SYSTEM_ALERT_WINDOW` is NOT used for lock-screen emergency spoofing).
- **Explicit User Unlock Prompt for App Navigation:** Tapping **VIEW EMERGENCY DETAILS** calls `KeyguardManager.requestDismissKeyguard(...)` on Android 8+ only after an explicit user button press so the user unlocks cleanly into RN's `EmergencyScreen`.
- **Android 14+ `USE_FULL_SCREEN_INTENT` Gating:** In `WSGConnectedDeviceService.dispatchCompliantEmergencyNotification()`, API 34+ checks `NotificationManager.canUseFullScreenIntent()`:
  - **If granted & enabled in user settings:** Attaches `.setFullScreenIntent(fullScreenPendingIntent, true)` so waking alarms appear cleanly when locked/sleeping.
  - **If denied / Google Play policy-restricted:** Omits `setFullScreenIntent` and posts a compliant `PRIORITY_MAX` / `IMPORTANCE_HIGH` heads-up notification carrying **VIEW EMERGENCY**, **ACKNOWLEDGE**, and **SILENCE PHONE** action buttons (`WSGNotificationActionReceiver`), surfacing in `EmergencyAlertSettingsScreen` + `MonitoringReadinessService` as `DEGRADED` with a direct `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT` settings button.

---

## 2. EmergencyAlertActivity Presentation & Accessibility

- **Information Shown:** Prominent red/amber header (`CRITICAL EMERGENCY` vs clear `TEST EMERGENCY` drill banner + test badge), Device Name & ID, Washroom Location (masked as `"Protected Room (Unlock for details)"` when device is locked and **Lock-Screen Privacy Mode** is enabled), Trigger reason, localized formatted Event Time, and Event ID.
- **`onNewIntent()` Refresh:** Re-renders content card views cleanly if a subsequent emergency event arrives while `EmergencyAlertActivity` is already visible.
- **Accessibility & Touch Ergonomics:** High-contrast `#0F172A` / `#1E293B` surface, `minHeight = 144` px buttons, bold 14–28sp text, and descriptive `contentDescription` tags for screen readers (TalkBack).
- **Safe Action Separation:** Clearly informs the responder that acknowledging on the phone notifies family members but does **not** silence the ESP32 unit's local buzzer or resolve the emergency as safe.
