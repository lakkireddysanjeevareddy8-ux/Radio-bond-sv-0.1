# WSG-01 Phase 6 — Android Background Architecture

**Branch:** `phase-6-android-background-reliability`  
**Phase 5 Verified Baseline:** `cbf6e978ae67c8d4825ae0f652a095e466ab8e2e` (built on `b16750c3abd8c2b2e6c3b1dcc73430575cbd518b`)  
**Phase 6 Qualified Code Commit:** `a3344b122a477f1a257273a1e23b10eab24d3a69`  
**CI Qualification Run:** [`50464456760`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50464456760) (`completed / success`)

---

## 1. Dual-Path Delivery & Native/JS Single-Owner BLE Handover

WSG-01 separates real-time local hardware monitoring from remote cloud alerts so neither depends solely on the React Native JavaScript UI remaining open:

```
                         +-----------------------------+
                         |        WSG-01 ESP32         |
                         +--------------+--------------+
                                        |
              +-------------------------+-------------------------+
              | BLE GATT (Local)                                  | HTTPS (Remote Wi-Fi)
              v                                                   v
+-------------+--------------+                        +-----------+---------------+
| Foreground: RN ConnManager |                        | Supabase Ingress + Outbox |
| (AppState === 'active')    |                        | -> Expo/FCM High-Priority |
+-------------+--------------+                        +-----------+---------------+
              | App backgrounded / removed                        |
              | setJsBleActive(false)                             v
              v                                       +-----------+---------------+
+-------------+--------------+                        | Android Notification/FSI  |
| WSGConnectedDeviceService  +----------------------->+ EmergencyAlertActivity    |
| (connectedDevice Native)   | Dedup via eventId     | WSGAlarmPlayer USAGE_ALARM|
+----------------------------+ in WSGNativeConfigStore+---------------------------+
```

### Single-Owner BLE Coordination
- `ConnectionManager.ts` owns BLE (`react-native-ble-plx`) while `AppState === 'active'` and signals `WSGForegroundServiceModule.setJsBleActive(true)` after configuring armed state (`configureMonitoring(...)`).
- When the app moves to background (`AppState !== 'active'`), `ConnectionManager` sets `setJsBleActive(false)`, or when `onTaskRemoved` fires on recents removal / `START_STICKY` OS restart, `WSGConnectedDeviceService.kt` takes ownership of ONE native `BluetoothGatt` connection without competing with JavaScript.
- Upon app resume (`active`), `setJsBleActive(true)` cleanly closes any native `BluetoothGatt` socket before JS re-attaches monitors.

---

## 2. CompanionDeviceManager Evaluation

- **`CompanionDeviceManager` (`CDM`) Assessment:** Android 12–16 grants `REQUEST_COMPANION_RUN_IN_BACKGROUND` and `connectedDevice` foreground-service start exemptions to apps formally associated via `CompanionDeviceManager.associate(AssociationRequest)` + `CompanionDeviceService`.
- **Decision for Phase 6:** Keep `connectedDevice` FGS (`WSGConnectedDeviceService`) + runtime `BLUETOOTH_CONNECT` / `POST_NOTIFICATIONS` + lawful `WSGBootReceiver` restoration + independent high-priority Expo/FCM cloud push as the primary verified production architecture, because `CDM` introduces a platform pairing modal during onboarding and requires Android 8+/13+ API branching. `CDM` association remains an optional additive enhancement for a future Android-only background hardening release rather than replacing cloud push.

---

## 3. Process Survival & Force-Stop Boundary

| Scenario | Recovery Mechanism | Expected Behavior |
|---|---|---|
| **App minimized** | `WSGConnectedDeviceService` (`connectedDevice`) | Native GATT monitors `beb5483e-...-26aa` & `26a9` if `jsBleActive == false` |
| **Swiped from recents** | `android:stopWithTask="false"` + `onTaskRemoved()` + `START_STICKY` | Service stays running; native GATT reconnects and rings `EmergencyAlertActivity` independently of RN |
| **Ordinary background / LMK kill** | `START_STICKY` OS restart (`null` intent handler in `onStartCommand`) | Service restores monitoring ONLY if `armedEnabled && userId != null` |
| **Phone reboot / App upgrade** | `WSGBootReceiver` (`BOOT_COMPLETED`, `QUICKBOOT_POWERON`, `MY_PACKAGE_REPLACED`) | Checks `hasConnectedDeviceRuntimePermissions` before FGS launch (prevents Android 14+ `SecurityException`) |
| **User Force Stop** | **Platform Hard Boundary** | Android enters `stopped` state; NO broadcasts or services run until manual user reopen. Disclosed honestly in UI & docs. |
