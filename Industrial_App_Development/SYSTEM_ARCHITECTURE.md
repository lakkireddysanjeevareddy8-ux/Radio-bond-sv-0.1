# WSG-01 System Architecture (As-Built vs Target Commercial Grade)

**Audit Date:** 2026-12-18  
**Verified Against:** `app/src/`, `app/src/native-android/`, `supabase/functions/`, `docs/migrations/`, `firmware/WashroomSafety_ESP32/`

---

## 1. End-to-End Topology (As-Built)

```mermaid
flowchart LR
    subgraph Hardware ["WSG-01 Hardware (WSG01_NimBLE_Connection_Test.ino)"]
        RADAR["LD2410C Radar<br/>UART2 GPIO16/17"]
        MIC["INMP441 Mic<br/>GPIO32/33/34 (Disabled)"]
        BUZZ["Active Buzzer GPIO4<br/>+ PAM8403 GPIO25"]
        NVS["ESP32 NVS<br/>ssid, pass, token"]
        NIMBLE["NimBLE 2.6.0 Server<br/>MTU 247"]
        WIFI["ESP32 Wi-Fi STA<br/>BACKEND_EMERGENCY_URL = ''"]
    end

    subgraph Mobile ["React Native App (Expo SDK 57 / RN 0.86.3)"]
        UI["Screens & Zustand Stores<br/>(6 stores)"]
        CM["ConnectionManager<br/>+ BleScanManager"]
        BLEJS["BluetoothService<br/>+ NativeBluetoothService (ble-plx)"]
        SEC["SecureTokenStorage<br/>(expo-secure-store)"]
        EMGS["EmergencyPushService<br/>+ EmergencySoundService<br/>+ EscalationEngineService"]
        FGJS["BleForegroundService.ts<br/>(NativeModules.WSGForegroundService)"]
    end

    subgraph NativeAndroid ["Native Android Kotlin (NOT WIRED in MainApplication!)"]
        FGMOD["WSGForegroundServiceModule"]
        FGSVC["WSGConnectedDeviceService<br/>(connectedDevice FGS)"]
        ACT["EmergencyAlertActivity"]
        ALM["WSGAlarmPlayer<br/>(USAGE_ALARM)"]
    end

    subgraph Cloud ["Supabase Cloud & Push"]
        DB[("Postgres + Realtime<br/>devices, emergencies, emergency_events,<br/>device_health, notification_devices")]
        ING["Edge: device-emergency-ingress<br/>(Syntax Crash + Schema Mismatch)"]
        DISP["Edge: emergency-push-dispatch"]
        ESC["Edge: escalate-emergency"]
        EXPO["Expo Push API -> FCM/APNs"]
    end

    RADAR --> NIMBLE
    NVS --> NIMBLE
    NIMBLE <-->|"GATT 4fafc201 / beb5483e-*"| BLEJS
    BLEJS --> CM
    CM --> UI
    CM --> FGJS
    FGJS -. "MISSING WSGForegroundPackage<br/>in MainApplication!" .-> FGMOD
    FGMOD --> FGSVC
    FGSVC --> ACT
    ACT --> ALM

    WIFI -. "Disconnected: empty URL<br/>& missing CA/apikey" .-> ING
    ING -. "Broken upsert" .-> DB
    DB -->|"Realtime (MAC ID mismatch)"| UI
    UI -->|"Client-side JS timer"| ESC
    DISP --> EXPO
    ESC --> EXPO
    EXPO -->|"FCM / APNs"| EMGS
```

---

## 2. State & Store Architecture

| Store | Purpose | Persistence | Current Architectural Issues |
| :--- | :--- | :--- | :--- |
| `useAppStore` (`app/src/store/useAppStore.ts`) | Holds `hardwareMode`, `deviceConfig`, live `telemetry`, `deviceHealth`, independent connection statuses (`bluetoothStatus`, `wifiStatus`, `supabaseStatus`, `esp32CloudStatus`, `cloudStatus`, `radarStatus`, `micStatus`, `voiceInferenceStatus`), `activeEmergency`, `user`/`session`. | AsyncStorage/localStorage for config, onboarding, mode | `setDeviceConfig` does not push config to ESP32 over BLE; `setActiveEmergency` suppresses events within 10s by timestamp even with distinct triggers; `deviceConfig.deviceId` defaults to `'WSG-000001'`. |
| `useConnectionStore` (`app/src/store/useConnectionStore.ts`) | Tracks `status`, `connectionManagerState`, `connectedDevice`, `lastConnectedDeviceId`. | `wsg_last_connected_device_id`, `wsg_last_connected_device_meta` | `initConnectionStore()` runs after `ConnectionManager.init()` in `AppNavigator.tsx`, clobbering `CHECKING`/`CONNECTING` state back to `'disconnected'`. |
| `useDeviceStore` (`app/src/store/useDeviceStore.ts`) | List of owned & shared devices (`SavedDevice[]`), `activeDeviceId`. | `washroom_safeguard_devices_v1` | `loadOwnedDevices()` and `loadSharedDevices()` hardcode `isOnline: true`; `transferOwnership()` inserts invalid row into `contact_invitations` and ignores `transfer_device_ownership` RPC. |
| `useContactStore` (`app/src/store/useContactStore.ts`) | **Legacy** phone-number emergency contacts. | `washroom_safeguard_contacts_v1` | Ships fake `Jane Doe` / `John Smith` contacts; still used by `EmergencyScreen.tsx` for `tel:` dialing while app moved to app-only caregivers. |
| `useTrustedContactStore` (`app/src/store/useTrustedContactStore.ts`) | **Legacy v1** email caregiver invitations (`trusted_contacts`). | Per-device storage cache | Coexists with `useEmergencyContactStore`; uses `'00000000-...'` fallback owner UUID when signed out (`line 72`). |
| `useEmergencyContactStore` (`app/src/store/useEmergencyContactStore.ts`) | **App-only** emergency contacts & escalation settings (`emergency_contacts`, `emergency_settings`, `contact_invitations`). | `wsg_emergency_contacts_cache` | Active escalation engine uses this store, creating split-brain with `ContactsScreen` / `trusted_contacts` table used in SQL `is_device_caregiver()`. |

---

## 3. Data & Control Flows

### 3.1 BLE Control & Telemetry Plane
1. `BleScanManager` enforces single active scan, 12s timeout, and 4-scans-per-30s Android throttle.
2. `NativeBluetoothService` owns the singleton `BleManager` (`react-native-ble-plx`), negotiates `MTU 247`, discovers service `4fafc201-1fb5-459e-8fcc-c5c9c331914b` and 4 characteristics (`COMMAND`, `STATUS`, `EVENT`, `CONFIG`).
3. `BluetoothService` maintains the `activeSession`, characteristic monitors (`startDeviceEventMonitoring`), JSON fragment buffer (`incomingBufferByChar` with 3s expiry), token injection for protected commands, and event parsing via `protocol.ts`.
4. `ConnectionManager` acts as state machine coordinator (`IDLE`, `CHECKING`, `SCANNING`, `CONNECTING`, `CONNECTED`, `RECONNECTING`, `DISCONNECTED`, `FAILED`, `BLUETOOTH_OFF`), manages `AppState` resume verification, backoff timers, and calls `BleForegroundService`.

### 3.2 Cloud Telemetry & Emergency Plane
1. **Intended Cloud Path:** ESP32 HTTP POST over TLS -> `device-emergency-ingress` Edge Function -> insert `emergency_events` -> query `notification_devices` + `device_push_tokens` -> Expo Push API -> FCM/APNs -> Mobile App & Caregivers.
2. **Actual Current State [Verified]:** Broken at 4 consecutive hops (empty `BACKEND_EMERGENCY_URL` on ESP32 -> Deno syntax error in `device-emergency-ingress` -> invalid UUID/column upsert against `emergency_events` -> wrong `channelId` `'emergency_alerts'` vs `'emergency_alerts_v2'`).
3. **Secondary App Relay Path:** Mobile receives BLE emergency -> `DeviceCommunicationService` / `EscalationEngineService` starts local JS countdown -> posts to `emergency_events` / `emergencies` and calls Expo Push directly from client JS (`EscalationEngineService.ts:306`). Fails whenever mobile app is offline, closed, or killed.

---

## 4. Target Commercial Architecture Recommendations

1. **Single Authoritative Contact & Sharing Graph:** Unify `trusted_contacts` (device-scoped RBAC `is_device_caregiver`) and `emergency_contacts` / `trusted_contact_users` (user-scoped push escalation) into one canonical schema and one Zustand store; retire `useContactStore` mock contacts.
2. **Single Source of Truth for Hardware Identity:** Key all cloud tables, tokens, and Realtime subscriptions exclusively on immutable `logicalDeviceId` (`WSG-XXXXXX`), storing `macAddress` strictly as a transport handle on `SavedDevice`.
3. **Server-Side Authoritative Escalation:** Move escalation delay timers from the owner's RN JS `setInterval` to a Supabase scheduled job / pg_cron / Edge workflow so caregiver alerts still fire even if the owner's phone is destroyed, offline, or force-stopped.
4. **Genuine Native Android Foreground & Alarm Wiring:** Register `WSGForegroundPackage` via `withMainApplication` in `withWSGForegroundService.js`, ensure single notification + `USAGE_ALARM` playback authority, and unify native `EmergencyAlertActivity` acknowledgement back to RN + Supabase + BLE.
