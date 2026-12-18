# WSG-01 Emergency Notification Delivery, Escalation & Audio Audit

**Audit Date:** 2026-12-18  
**Verified Files:** `EmergencyPushService.ts`, `EmergencySoundService.ts`, `EscalationEngineService.ts`, `DeviceCommunicationService.ts`, `App.tsx`, `EmergencyScreen.tsx`, `EmergencyAlertSettingsScreen.tsx`, `WSGConnectedDeviceService.kt`, `EmergencyAlertActivity.kt`, `WSGAlarmPlayer.kt`, `supabase/functions/*`

---

## 1. Emergency Delivery Matrix (By App & OS State)

| Scenario | Delivery Path | Verified Behavior in Current Code | Classification |
| :--- | :--- | :--- | :---: |
| **App Open (Foreground)** | BLE Event/Status -> `BluetoothService.handleIncomingBleNotification` -> `useAppStore.setActiveEmergency` -> `EmergencyScreen` | Triggers `EmergencyScreen` modal, `expo-audio` siren, `Vibration.vibrate`, and local notification. **Bug:** `WSGForegroundService` is missing in `MainApplication`, so native `USAGE_ALARM` player does not run; audio uses `expo-audio` media/playback session. | **P1** |
| **App Minimized (Background, Recent Apps)** | BLE JS monitor (`react-native-ble-plx`) OR Push Notification | Because `WSGForegroundPackage` is never registered, `BleForegroundService` falls back to a passive `expo-notifications` sticky notification — **NOT a real Android `Service.startForeground()`**. Android Doze / OEM battery savers can suspend JS & timers within minutes, breaking BLE callbacks. Cloud push path (`device-emergency-ingress`) is non-functional (empty ESP32 URL + Edge Function crash). | **P0** |
| **App Swiped from Recents** | Native `WSGConnectedDeviceService` (`stopWithTask="false"`) OR FCM/APNs Push | Neither works reliably today: (1) Native `WSGConnectedDeviceService` is not registered in `installed-wsg` manifest and not bridgeable without `WSGForegroundPackage`, AND even if started, BLE GATT lives in RN JS (`ble-plx`), which terminates when task/JS engine dies; (2) No `googleServicesFile` in `app.json` and `device-emergency-ingress` fails to execute. | **P0** |
| **Phone Screen Locked / Sleeping (Doze)** | `WSGConnectedDeviceService.dispatchFullScreenEmergencyNotification` -> `EmergencyAlertActivity` + `WSGAlarmPlayer` (`USAGE_ALARM`) | **Unwired:** Missing `WSGForegroundPackage` means `launchFullScreenAlert` and `WSGAlarmPlayer` (`USAGE_ALARM` bypassing Silent Switch) never execute in production APK. Standard `expo-notifications` scheduled from JS does NOT set `FullScreenIntent` and does NOT invoke `EmergencyAlertActivity`. | **P0** |
| **App Force-Stopped by User** | Android policy + Cloud Push | By Android OS design, force-stop kills all services, alarms, and even **suppresses FCM broadcast delivery** until user manually reopens the app (though `EscalationEngine` on server should notify caregivers). Documented in `BatteryOptimizationService.ts:79`. | Info / OS Limit |
| **BLE Offline, Wi-Fi Cloud Only** | ESP32 `sendEmergencyToBackend()` -> `device-emergency-ingress` -> Expo Push -> Caregiver/Owner phones | **Completely non-functional [P0]:** `BACKEND_EMERGENCY_URL` is `""` in `WSG01_NimBLE_Connection_Test.ino:52`; `device-emergency-ingress/index.ts` has a syntax error (`lines 313-318`), schema mismatch, and null-token auth bypass. | **P0** |
| **iOS Locked / Silent / Background** | APNs Push (`interruptionLevel: 'time-sensitive'`, Critical Alerts entitlement) | `app.json:12-18` declares `com.apple.developer.usernotifications.critical-alerts` and `UIBackgroundModes`, **but** requires Apple approval before EAS signing succeeds, `emergency-push-dispatch` & `escalate-emergency` omit `_aps.sound.critical` (only `device-emergency-ingress` includes it), and **no iOS build/test has been run [Assumed/Unverified]**. | **P1** |

---

## 2. Verified Critical Defects in Emergency Delivery & Escalation

### 2.1 Notification Channel ID Mismatch (`P0`)
- **Client & Kotlin Channels Created:** `EmergencySoundService.ts:16` (`'emergency_alerts_v2'`), `WSGConnectedDeviceService.kt:31` (`'emergency_alerts_v2'`).
- **Edge Functions & Escalation Send To:**
  - `supabase/functions/emergency-push-dispatch/index.ts:244` sends `channelId: 'emergency_alerts'` (for live) and `'device_maintenance'` (for tests!).
  - `supabase/functions/escalate-emergency/index.ts:231` sends `channelId: 'emergency_alerts'`.
  - `app/src/services/EscalationEngineService.ts:289` sends `channelId: 'emergency_alerts'`.
- **Impact:** On Android 8+, notifications targeting an uncreated `channelId` `'emergency_alerts'` fail to play `emergency_siren.wav` and fail `MAX` heads-up/DND bypass or are silently dropped.

### 2.2 No Background Notification Task Handler (`P0`)
- `app/App.tsx:81-120` only registers `Notifications.addNotificationReceivedListener` and `addNotificationResponseReceivedListener` inside `App` component `useEffect`.
- When the app is **killed or in headless background**, incoming FCM data/push messages do NOT wake `EmergencyPushService.handleIncomingPush` or launch `EmergencyAlertActivity` unless `Notifications.registerTaskAsync` (with `expo-task-manager`) or a custom native `FirebaseMessagingService` handles remote payloads natively!

### 2.3 `getExpoPushTokenAsync()` Missing `projectId` (`P1`)
- `EmergencyPushService.ts:210` calls `await Notifications.getExpoPushTokenAsync()` with no arguments. On Expo SDK 50+ EAS builds, omitting `{ projectId: Constants.expoConfig?.extra?.eas?.projectId }` can throw `No "projectId" found` depending on manifest embedding, silently returning `null` inside the `try/catch` at lines 211-213.

### 2.4 Client-Side Escalation Timer Fragility (`P0`)
- `EscalationEngineService.ts:112-120` runs a JS `setInterval(..., 1000)` on the **owner's mobile phone**.
- If the owner's phone battery is dead, offline, killed, or sleeping in Android Doze mode when an emergency happens, **trusted contacts are never escalated to**! Furthermore, `EmergencyScreen.tsx:90-91` calls `EscalationEngineService.stopEscalation()` inside `useEffect` cleanup — if `activeEmergency.id` changes or component unmounts, escalation is silently cancelled.

### 2.5 Triple Alarm Audio & Duplicate Notification Bug (`P1`)
When `WSGForegroundPackage` IS fixed and registered, `EmergencySoundService.dispatchEmergencyNotification` (`lines 269-325`) currently fires **three concurrent audio sources** and **two notifications**:
1. `this.playEmergencySiren()` (`expo-audio` media stream, line 280).
2. `WSGForegroundService.launchFullScreenAlert(...)` -> launches `EmergencyAlertActivity` (`onCreate` -> `WSGAlarmPlayer.playEmergencyAlarm()` on `USAGE_ALARM`, line 93) AND `WSGConnectedDeviceService` posts notification ID `2000` on `emergency_alerts_v2` (which has channel sound `wsg_siren.wav`!).
3. `this.sendSystemNotification(...)` schedules a second notification via `expo-notifications` on `emergency_alerts_v2` with `sound: 'emergency_siren.wav'` (line 367).

### 2.6 Acknowledgement vs Resolution & Cross-Layer Sync Gaps (`P1`)
- **Native UI Disconnect:** In `EmergencyAlertActivity.kt:276-285`, tapping `SILENCE ALARM / ACKNOWLEDGE` calls `WSGAlarmPlayer.stopAlarm(...)` locally and disables the button. It **does not** emit an event to React Native, **does not** update `emergency_events` (`status = 'acknowledged'`), **does not** stop `EscalationEngineService`, **does not** clear notification ID `2000` (`WSGConnectedDeviceService.kt:274-291` sets `setOngoing(true)` and never cancels it), and **does not** send `ACK_EMERGENCY` to ESP32.
- **BLE ACK Payload & Persistence Mismatch:** `DeviceCommunicationService.acknowledgeEmergency` (`lines 486-493`) queries `.eq('id', eventId)` on `emergency_events` (where `id` is UUID) using BLE-generated string IDs like `"WSG-000001-12345-1"` or `"emg_..."`, causing Postgres `22P02 invalid input syntax for type uuid` failure.
- **No Offline Queue for Acknowledgements or Events:** `DeviceCommunicationService.ts` and `EscalationEngineService.ts` fire-and-forget `supabase` calls with empty `catch {}` blocks; there is no persistent outbox queue (`AsyncStorage`) for offline retries.

### 2.7 Deduplication Audit (`P2`)
- **What Works:** `EmergencyPushService.processedEventIds` (`Set<string>`, bounded to 100 entries) checks `eventId` across push and Realtime (`DeviceCommunicationService.ts:304`), and `bluetoothService.ts:1653-1680` tracks `wsg_last_handled_emergency_marker` for historical event array baseline.
- **What Breaks Deduplication:**
  - `bluetoothService.ts:1753-1757` generates `emg_${devId}_${parsed.timestamp || Date.now()}` if `eventId`/`id` is missing, which differs from `device-emergency-ingress` fallback `emg_${deviceId}_${Date.now()}` (`index.ts:146`), and ESP32 generates `WSG-000001-<millis>-<counter>` (`line 132`) for `eventCharacteristic` while sending **no `id`/`eventId`** on `statusCharacteristic` (`lines 327-330`)! Because `bluetoothService` subscribes to BOTH `EVENT` and `STATUS` characteristics, the same emergency arrives as two payloads with **different IDs** (`WSG-000001-...` vs `emg_24:6F:..._<Date.now()>`), bypassing `processedEventIds`!
  - `WSGAlarmPlayer` deduplicates by `eventId`, **but** `EmergencyPushService.processedEventIds` is in-memory only and resets on app restart.

### 2.8 Cross-User Token Leak in `EscalationEngineService` (`P0` / `P1`)
- `EscalationEngineService.ts:243-253`: When a trusted contact has no active rows in `notification_devices`, the fallback queries `supabase.from('device_push_tokens').select('push_token').eq('active', true)` **with NO `.eq('device_id', ...)` or `.eq('user_id', ...)` filter**, and takes `.slice(0, 1)` — potentially dispatching emergency alerts to an unrelated user's device token if RLS does not block it.
