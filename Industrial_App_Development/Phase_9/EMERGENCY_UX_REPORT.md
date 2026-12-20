# WSG-01 Emergency Screen & Notification UX Report

**Files:** `app/src/screens/EmergencyScreen.tsx`, `app/src/native-android/EmergencyAlertActivity.kt`, `app/src/native-android/WSGConnectedDeviceService.kt`

---

## 1. High-Urgency Ergonomics & Action Separation

`EmergencyScreen.tsx` enforces crystal-clear separation between the three distinct safety actions during an active alarm:
1. **Mute / Silence Local Phone:** Stops audible alarm only on the user's own handset (`EmergencySoundService.toggleMute()`); never silences other caregivers or the physical WSG-01 gadget alarm.
2. **Acknowledge / I'm Responding:** Authenticates the responder via `acknowledge_emergency_synchronized` (or queues offline cleanly in `PendingAckQueueService`), notifies the owner and caregivers live that someone is attending, and halts repeated server escalations (`halted_acknowledged`)—**while keeping the physical WSG-01 hardware buzzer active** (`physical_alarm_silenced: false`).
3. **Resolve Safe / Cancel Test:** Requires intentional confirmation once safety is verified on-site (cancelling `TEST_EMERGENCY` over BLE cleanly or recording real-incident feedback).

## 2. Sensory & Accessibility Safeguards During Emergencies

- **Reduced Motion Honor:** `isReduceMotionPreferred(reducedMotionEnabled)` checks OS Accessibility Settings + WSG app preference before running `pulseAnim`, preventing discomfort for vestibular-sensitive users during stressful emergencies.
- **Urgent Legibility:** High-contrast dark backdrop (`>= 4.5:1` / large white text), prominent test vs real differentiation badges, visible installation location, device ID, trigger timestamp, live caregiver responder timeline, and direct one-tap `tel:` emergency contact dialing (`>= 48dp` targets).
- **Android Lock-Screen & Background Behavior:** `EmergencyAlertActivity.kt` and `WSGConnectedDeviceService.kt` remain wired for `emergency_alerts_v2` heads-up and policy-compliant full-screen intents without bypassing lock-screen authentication.
