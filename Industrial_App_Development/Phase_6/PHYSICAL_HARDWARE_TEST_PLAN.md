# WSG-01 Phase 6 — Controlled Physical Hardware-in-the-Loop Test Plan

**Required Hardware & Accounts:**
- 1x WSG-01 ESP32-WROOM prototype (flashed with approved firmware, provisioned to test Wi-Fi router)
- 1x Owner Android phone (e.g., Android 14/15 with internal preview APK installed)
- 1x Authorized Responder Caregiver Android phone (separate user account accepted via Phase 3B invite)

> **Rule:** Never fabricate measurements. Record exact stopwatch latencies, ADB logcat observations, missed events, and recovery times in the table below during physical testing. Label all triggered drills explicitly as `TEST EMERGENCY`.

---

## 1. Test Scenarios & Acceptance Criteria

| # | Scenario | Setup & Steps | Expected Behavior | Measured Latency / Pass-Fail |
|---|---|---|---|---|
| **P6-01** | **Foreground App Open** | App active on Owner & Caregiver phones; trigger `TEST_EMERGENCY` from ESP32 | Immediate foreground popup/siren; BLE + Cloud deduplicated (`1` alert, no double ring); Caregiver receives cloud push | `[Pending physical test]` |
| **P6-02** | **App Minimized** | Home button pressed (`setJsBleActive(false)`); wait 30s; trigger `TEST_EMERGENCY` | `WSGConnectedDeviceService` receives BLE event or Cloud Push arrives; siren + heads-up / `EmergencyAlertActivity` appears | `[Pending physical test]` |
| **P6-03** | **Phone Screen Locked / Doze** | Lock both phones (`adb shell dumpsys deviceidle force-idle` after 5 min); trigger `TEST_EMERGENCY` | Wakes screen if `canUseFullScreenIntent` granted, or posts `PRIORITY_MAX` lock-screen alert + `USAGE_ALARM` audio; respects Lock-Screen Privacy setting | `[Pending physical test]` |
| **P6-04** | **Removed from Recent Apps** | Swipe WSG app from Recent Apps; verify `ble_background_monitoring` notification persists; trigger `TEST_EMERGENCY` | `onTaskRemoved()` maintains `WSGConnectedDeviceService`; BLE or cloud alert rings natively without JS UI | `[Pending physical test]` |
| **P6-05** | **Ordinary OS Background Kill** | Trigger background LMK kill (non-force-stop); wait for `START_STICKY` or push | `WSGConnectedDeviceService` restores (`sticky_os_restart`) or Cloud Push wakes `EmergencyAlertActivity` | `[Pending physical test]` |
| **P6-06** | **Device Reboot** | Reboot phone (`BOOT_COMPLETED`); leave locked; verify notification tray & logs | `WSGBootReceiver` checks permissions and restores service ONLY if armed & logged in; never crashes Android 14+ | `[Pending physical test]` |
| **P6-07** | **Wi-Fi Router Disconnected** | Unplug Wi-Fi router; trigger `TEST_EMERGENCY` within BLE range | Owner phone receives local BLE alert + native `WSGAlarmPlayer` audio within `<3s`; ESP32 buzzer operates locally | `[Pending physical test]` |
| **P6-08** | **Bluetooth Disabled + Remote Wi-Fi** | Turn Bluetooth OFF on Owner phone; keep ESP32 on Wi-Fi; trigger `TEST_EMERGENCY` | Supabase `device-emergency-ingress` -> `emergency-push-dispatch` delivers high-priority push independently | `[Pending physical test]` |
| **P6-09** | **Multiple Rapid Events** | Trigger `EVT-A` then `EVT-B` (`test`) within 5s | Distinct notification IDs (`notificationIdForEvent`); both alerts visible, UI updates via `onNewIntent` | `[Pending physical test]` |
| **P6-10** | **Offline Acknowledgement & Reconnect Sync** | Enable Airplane Mode on Caregiver phone -> tap **ACKNOWLEDGE** -> disable Airplane Mode | Native displays `"QUEUED OFFLINE (PENDING SYNC)"` immediately; auto-flushes to `SYNCED` when online; Owner sees responding actor | `[Pending physical test]` |
| **P6-11** | **Revoked Caregiver Attempt** | Owner revokes Caregiver while Caregiver queued offline ack or taps stale alert | Server rejects `42501`; `PendingAckQueueService` / `WSGNativeAckSync` purges entry cleanly & reports denied | `[Pending physical test]` |
| **P6-12** | **Simultaneous Owner & Caregiver Ack** | Both tap **ACKNOWLEDGE** within 1s | Server records valid responder transition atomically without errors; physical ESP32 siren stays on until manual reset/resolve | `[Pending physical test]` |
| **P6-13** | **Android Force Stop (Known Failure Mode)** | Settings -> App Info -> **Force Stop**; trigger emergency | Confirmed expected limitation: Android blocks `BOOT_COMPLETED`, FGS, and background push until user reopens app; readiness warns clearly | `[Pending physical test]` |
