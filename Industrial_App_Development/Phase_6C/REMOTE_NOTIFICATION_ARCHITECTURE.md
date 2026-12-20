# WSG-01 Remote Notification & Local Alert Architecture

**Phase:** 6C — Live Emergency Notification Integration  
**Channel ID:** `emergency_alerts_v2` (Android `IMPORTANCE_HIGH`, sound `./assets/emergency_siren.wav`)  

---

## 1. End-to-End Emergency Delivery Pipeline

```text
[WSG-01 Prototype]
   |
   +--> (Local Hardware Path: 0 internet dependency)
   |       GPIO 18 Active Buzzer + GPIO 2 Status LED alarm loop (<1s reaction)
   |
   +--> (Direct BLE Path: Foreground / ConnectedDevice Foreground Service)
   |       CHAR_EVENT_LOG_UUID ("beb5483e-36e1-4688-b7f5-ea07361b26aa")
   |       CHAR_STATUS_UUID    ("beb5483e-36e1-4688-b7f5-ea07361b26a9")
   |       -> Owner phone receives JSON { eventId, trigger, status, timestamp }
   |       -> triggers WSGConnectedDeviceService / EmergencyAlertActivity + WSGAlarmPlayer
   |
   +--> (Remote Multi-Phone Cloud Path: BLE-independent once firmware targets ingress)
           HTTPS POST /functions/v1/device-emergency-ingress
             headers: x-device-id, x-device-token
           -> Atomic PostgreSQL ingest_emergency_atomic():
                1. Persists emergency_events (owner_user_id, external_event_id, hardware_uptime_sec)
                2. Enqueues emergency_notification_outbox per verified active owner & responder caregiver
                3. Creates scheduled emergency_escalations deadline row (isolated_test if is_test=true)
           -> process-emergency-escalation (pg_cron every 60s via Migration 19):
                1. Claims due outbox jobs with lease recovery
                2. Verifies recipient still active in device_caregivers or owner before dispatch
                3. Dispatches Expo Push API (priority: "high", channelId: "emergency_alerts_v2", shared eventId)
                4. Reconciles Expo receipts & deactivates DeviceNotRegistered tokens
           -> Owner & Caregiver Android Devices:
                FCM v1 -> Android notification / EmergencyAlertActivity / EmergencyPushService deduplication
```

---

## 2. Duplicate Alarm Prevention Across BLE + Cloud Paths

When the Owner phone is within Bluetooth range *and* receives cloud push simultaneously:
1. Both BLE notification payloads and remote Expo push payloads carry the shared incident identifier (`eventId`).
2. `EmergencyPushService.ts` maintains `processedEventIds` deduplication tracking so a second delivery channel does not spawn overlapping alarm audio.
3. Native Android components (`WSGConnectedDeviceService`, `EmergencyAlertActivity`, `WSGAlarmPlayer`) coordinate active `eventId` playback via single-instance `WSGAlarmPlayer` state so the siren never layers twice.

---

## 3. Distinguishing Transport States (Zero Dishonest Green Claims)

WSG-01 separates five independent readiness checkpoints inside `DashboardScreen.tsx` and `MonitoringReadinessService.ts`:

| Checkpoint | Verified By | UI Behavior When Unavailable |
| :--- | :--- | :--- |
| **Bluetooth Connection** | Active BLE GATT session / `ConnectionManager` | Offline/Reconnecting banner without resetting cached telemetry blindly |
| **Gadget Wi-Fi** | Verified `GET_STATUS` / `PING` SSID & status | Never inferred from phone Wi-Fi |
| **Mobile & Gadget Cloud** | Authenticated Supabase reachability + valid `device_health` heartbeat | Shows `Limited Protection` / `Unconfigured` — never `All Clear` |
| **Notification Permission & Token** | OS `POST_NOTIFICATIONS` + active `ExponentPushToken` | Shows `Limited Protection` warning explaining emergency alerts cannot interrupt phone |
| **Background Service** | `WSGConnectedDeviceService` (`FOREGROUND_SERVICE_CONNECTED_DEVICE`) | Detailed telemetry card reports `Checking...` / OS restriction status honestly |

---

## 4. Push Token Lifecycle & Hygiene (Phase 6C)

`EmergencyPushService.ts` enforces clean token hygiene:
1. **Sign-in / Registration:** saves active token to both `notification_devices` and `device_push_tokens`.
2. **Token Rotation:** when `Notifications.addPushTokenListener` or re-registration yields a new token while an older cached `wsg_current_expo_push_token` exists, `unregisterInvalidOrExpiredToken(oldToken, 'token_rotated')` deactivates the old token via `deactivate_user_push_token` RPC.
3. **Provider Rejection (`DeviceNotRegistered`):** both server-side Expo receipt processing (`process-emergency-escalation`) and client-side `unregisterInvalidOrExpiredToken` deactivate dead tokens so subsequent emergencies do not waste retry budget on obsolete devices.
4. **Logout / Removal:** `deactivateCurrentInstallationToken()` clears the user's current installation token on sign-out so a previous user's phone never leaks alerts to a subsequent sign-in.

---

## 5. Android OS Restrictions Documented Honestly

- **Force-Stop State:** If the user explicitly taps **Force Stop** in Android App Info, Android suspends the entire app, stops `WSGConnectedDeviceService`, and blocks `BOOT_COMPLETED` and FCM background launches until the user opens the app manually again.
- **OEM Aggressive Battery Savers:** Xiaomi MIUI, Samsung One UI sleeping apps, Oppo ColorOS, Vivo FuntouchOS, and OnePlus OxygenOS may freeze background services unless battery optimization is set to **Unrestricted**.
- **Android 14+ Full-Screen Intent (`USE_FULL_SCREEN_INTENT`):** Apps installed outside Play-approved call/alarm exemptions may have full-screen intent revoked by default; `EmergencyAlertActivity` falls back safely to a high-importance (`IMPORTANCE_HIGH`) heads-up notification on `emergency_alerts_v2` without bypassing lock-screen authentication.
- **Do Not Disturb (DND):** Notification delivery respects user DND unless explicitly overridden via OS notification policy permissions or native alarm-usage settings permitted on the device.
