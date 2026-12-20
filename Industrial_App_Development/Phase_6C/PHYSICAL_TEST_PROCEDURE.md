# WSG-01 Physical Hardware & Multi-Phone Test Procedure

**Phase:** 6C — Live Emergency Notification Integration  
**Test Execution Status in Development Sandbox:** **NOT EXECUTED** (`adb devices -l` confirmed 0 attached Android phones; no `google-services.json` FCM credential provisioned; no ESP32 hardware attached to workspace). Follow this checklist on two physical Android devices once Firebase FCM v1 (`FIREBASE_SETUP_GUIDE.md`) and an isolated staging backend (`STAGING_DEPLOYMENT_GUIDE.md`) are configured.

---

## 1. Test Equipment Required

- **Hardware Unit:** 1x WSG-01 prototype (`v1.2.0-esp32`, LD2410 radar + GPIO 14 button + GPIO 18 buzzer)
- **Phone A (Owner):** Physical Android device (Android 11–15 recommended), Bluetooth + Location + Wi-Fi enabled
- **Phone B (Caregiver):** Physical Android device on **separate cellular data or separate Wi-Fi**, Bluetooth **OFF** (to prove remote delivery without proximity)
- **APK:** `wsg-01-internal-demo-apk` (`com.sanjuamazing.app`, built after placing `google-services.json` for FCM v1)

---

## 2. Two-Phone Physical Verification Matrix

Record **Device Model**, **Android Version**, **Pass/Fail**, **Measured Latency (s)**, and **Observed Issues** for every case below:

| ID | Scenario | Steps & Verification Criteria |
| :--- | :--- | :--- |
| **PT-01** | Fresh Sign-In & Owner Pairing | Sign in on Phone A -> grant Notification & Nearby Devices permissions -> pair WSG-01 via BLE -> confirm push token saved. |
| **PT-02** | Caregiver Invite & Remote Onboarding | Phone A creates invitation for Phone B email (`responder`) -> Phone B signs in with own account -> accepts invitation -> sees device under **Shared Devices** without BLE pairing. |
| **PT-03** | Readiness Verification (No Dishonest Green) | Temporarily revoke Notifications on Phone A -> return to Dashboard -> verify Safety Card downgrades to `LIMITED PROTECTION` (never `SAFE`). Re-enable permission -> verify ready. |
| **PT-04** | Foreground Alert + Alarm | Trigger emergency (`TEST_EMERGENCY` or button) while Phone A open -> verify visible TEST banner, siren audio, and vibration. Repeat on Phone B. |
| **PT-05** | Minimized / Another App Running | Switch Phone A & B to YouTube/Chrome -> trigger emergency -> confirm high-priority heads-up notification arrives (`emergency_alerts_v2`) with **Acknowledge** & **Respond** actions. |
| **PT-06** | Locked Screen / Screen Off | Lock Phone A & Phone B (screen off for 2+ min) -> trigger emergency -> verify heads-up/full-screen presentation (if permitted) and alarm sound according to Android volume/DND policy. |
| **PT-07** | App Swiped from Recent Apps | Swipe WSG app from Recent Apps on Phone A & B -> trigger authenticated emergency via cloud -> confirm FCM v1 push wakes notification presentation cleanly. (Note: **Force Stop** in Android Settings intentionally blocks background delivery and must be noted separately.) |
| **PT-08** | Phone A Bluetooth Disabled | Turn Bluetooth OFF on Phone A -> submit emergency to cloud -> verify BOTH Phone A and Phone B receive remote push alerts over internet. |
| **PT-09** | BLE + Cloud Deduplication | With Bluetooth ON on Phone A and staging cloud active, trigger emergency sharing a single `eventId` -> verify Phone A rings **once** (no double/echo alarm). |
| **PT-10** | Full-Screen Intent Denied Fallback | On Android 14+, deny Full-Screen Intent in App Settings -> trigger emergency -> verify `MonitoringReadinessService` reports status accurately and OS delivers high-importance heads-up notification with action buttons cleanly. |
| **PT-11** | Caregiver ACK & Owner Sync | Phone B taps **Respond / Acknowledge** -> confirm Phone A reflects responder identity immediately, `process-emergency-escalation` halts escalation (`halted_acknowledged`), **while ESP32 physical buzzer stays active**. |
| **PT-12** | Caregiver Revocation | Owner revokes Phone B from Family Safety -> trigger new emergency -> confirm Phone B receives zero notifications and loses shared device access. |
| **PT-13** | Unattended Escalation (`pg_cron`) | Trigger emergency and wait configured escalation timeout (e.g. 30–60s) with **both apps closed** -> verify `pg_cron` runs `process-emergency-escalation` and increments escalation attempt. |
| **PT-14** | Force-Stop & OEM Battery Test | Perform Android Settings -> **Force Stop** and verify OS blocks launches until reopened cleanly, matching documented Android platform limits. |
| **PT-15** | Local Offline Hardware Fallback | Disconnect router internet -> press physical button / hold still -> verify ESP32 GPIO 18 siren rings continuously with zero cloud dependency. |
