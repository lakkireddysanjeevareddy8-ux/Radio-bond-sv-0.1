# WSG-01 Connectivity, BLE, Wi-Fi, Heartbeat & Sensor Health Audit

**Audit Date:** 2026-12-18  
**Verified Files:** `ConnectionManager.ts`, `bluetoothService.ts`, `nativeBluetoothService.ts`, `bleScanManager.ts`, `BleForegroundService.ts`, `deviceProvisioningService.ts`, `wifiService.ts`, `wifiStepLogic.ts`, `deviceConnectionService.ts`, `esp32Service.ts`, `DeviceCommunicationService.ts`, `DashboardScreen.tsx`, `DevicesScreen.tsx`, `HardwareDiagnosticsScreen.tsx`, `WSG01_NimBLE_Connection_Test.ino`

---

## 1. BLE Connection Lifecycle & Auto-Reconnection

### Verified Strengths
- Singleton `BleManager` preserved across navigation/minimizing (`NativeBluetoothService.destroy()` intentionally no-op, `line 835`).
- `BleScanManager` enforces single active scan, 12s auto-timeout, and Android's 4-scans-per-30s rolling quota (`bleScanManager.ts:37-61`).
- `ConnectionManager` enforces `inFlightConnectPromise` guard against double connects, `CHECKING` state on resume/startup to avoid flicker, deduplicated `RECONNECTING` transitions, and silent channel updates (`ConnectionManager.ts`, `BleForegroundService.ts`).

### Verified Defects & Edge Cases
1. **Fake Foreground Service in Compiled APKs (`P0`):** Because `WSGForegroundPackage` is missing in `MainApplication`, `ConnectionManager.transitionTo('CONNECTED')` calls `BleForegroundService.startForegroundNotification()`, which catches/skips the missing native module and creates a passive `expo-notifications` sticky notification (`BleForegroundService.ts:68-85`). Android still sees **no active `Service`**, so Doze/background app restrictions suspend or drop the BLE connection when minimized or swiped from recents.
2. **Startup State Clobber (`P1`):** `AppNavigator.tsx:103-105` calls `await ConnectionManager.init()` followed by `await useConnectionStore.getState().initConnectionStore()`. `initConnectionStore()` resets `status: 'disconnected'`, `bluetoothStatus: 'DISCONNECTED'`, and `wifiStatus: 'DISCONNECTED'` **after** `ConnectionManager.init()` already moved to `'CHECKING'` / `'CONNECTING'`.
3. **Max Reconnect Cap Stops Background Recovery (`P1`):** `ConnectionManager.ts:33, 525-529` stops fast auto-reconnect after `MAX_RECONNECT_ATTEMPTS = 10` (~3 minutes total with `[1,2,4,8,16,30...]` backoff — note `getBackoffDelay` defaults to `'standard'` `[1,2,4,8,16,30]` rather than `[2,5,10,30,60]` unless `'progressive'` is explicitly passed), transitions to `'FAILED'`, **calls `BleForegroundService.stopForegroundNotification()`** (`line 869`), and `startSlowRetryTimer()` explicitly returns early if `AppState.currentState !== 'active'` (`line 576`). Thus, **if an ESP32 loses power or goes out of range for >3 minutes while the phone is in the user's pocket (`background`), the app permanently stops retrying until the user opens the app!**
4. **Outbound BLE Writes Have No MTU Chunking / Framing (`P2`):**
   - `BLE_MAX_PAYLOAD = 244` (`protocol.ts:16`) and NimBLE sets MTU `247`.
   - `bluetoothService.ts:1371-1396` buffers fragmented *incoming* BLE JSON notifications (`incomingBufferByChar`), **but** firmware `notifyCharacteristic()` (`WSG01_NimBLE_Connection_Test.ino:164-168`) calls `ch->notify()` once (if a status/log array >244 bytes, NimBLE truncates to negotiated ATT MTU - 3 unless chunked, AND on iOS MTU may be smaller, e.g., 185 bytes!).
   - Outbound `sendCommand` / `provisionEsp32` / `START_OTA` writes raw JSON directly (`bluetoothService.ts:204-208`). A `START_OTA` payload with Supabase URL (~90 chars) + 64-char SHA-256 + 32-char token + JSON keys is **~215–260 bytes**, risking silent failure or rejection if MTU negotiation (`requestMTU(247)`) fails or if SSID/password are long! Note also `bluetoothService.ts:1920` requests `MTU 512` while `nativeBluetoothService.ts:381` requests `MTU 247` — conflicting MTU requests!
5. **Dual Disconnect Listeners & Duplicate Registration Risk (`P2`):** Both `nativeBluetoothService.ts:671` and `ConnectionManager.ts:766` (and `useConnectionStore.ts:145`) attempt to attach `raw.onDisconnected` with `_onDisconnectedAttached`, while `buildSessionFromConnectedDevice` wraps `Device` and `ConnectionManager` attaches after connect. If `reconnectOrScan` succeeds via direct connect (`nativeBluetoothService.ts:732`), `raw.onDisconnected` is NOT attached inside `nativeBluetoothService` (only in `connectGatt` line 671), relying solely on `ConnectionManager.attachDisconnectListener` — safe when going through `ConnectionManager`, unsafe if called via `BluetoothService.ensureActiveSession()`.

---

## 2. Wi-Fi Provisioning & Connectivity State Management

### Verified Strengths
- Intelligent Wi-Fi reconnection (`WSG01_NimBLE_Connection_Test.ino:264-279, 889-930`): preserves valid `savedSSID`/`savedPassword` in NVS until new pending credentials connect cleanly (`isProvisioningAttempt`); non-blocking `SCAN_WIFI` (`WiFi.scanNetworks(true, false)`) with 35ms notification pacing; `wifiStepLogic.ts` handles `ALREADY_CONNECTED`, `RECONNECTING`, `FORGET_WIFI`, and `FORM` states cleanly.
- Passwords are never echoed back from ESP32 (`saved` boolean + `saved_ssid` only) and masked in `logger.ts` and `nativeBluetoothService.ts`.

### Verified Defects
1. **LAN HTTP Fallback Fabricates Online Status (`P1`):** `esp32Service.ts:58-74` catches LAN `http://${ip}/api/device/info` fetch failures and returns `{ status: 'ONLINE', firmware: 'v1.1.0-esp32', ... }`. And `WSG01_NimBLE_Connection_Test.ino` does NOT even run an HTTP server on port 80 (`WebServer` only exists in the unused `WashroomSafety_ESP32.ino`), meaning any `WIFI`-typed connection polling `DeviceConnectionService.startPolling(ip)` gets `null` telemetry on port 80 yet `verifyDeviceOverNetwork` pretends it succeeded!
2. **Stale Wi-Fi Recovery Confusion (`P2`):** `DeviceCommunicationService.ts:173-185` skips Supabase telemetry/health watchdog checks whenever `bleSession` exists, which is good for BLE priority, **but** when BLE disconnects and the app has NO cloud heartbeat (because `WSG01_NimBLE_Connection_Test.ino` doesn't send cloud telemetry), `esp32CloudStatus` stays `'DISCONNECTED'` permanently (correctly), while `DashboardScreen.tsx:222` & `DevicesScreen.tsx:174` evaluate `hasFreshTelemetry` within 10s, fixing the stale Wi-Fi problem — **however**, `useAppStore.ts:271` initializes `radarStatus: 'OK'` on cold boot before any device connects!

---

## 3. Heartbeat, Freshness Watchdog & Sensor/Battery Health

### Verified Findings
1. **Firmware Never Sets `radarHealthy = false` After First Frame (`P1`):**
   - `WSG01_NimBLE_Connection_Test.ino:698`: When a single valid LD2410C frame is parsed, `radarHealthy = true;` is set, and **never cleared** if UART frames cease (e.g., loose jumper wire on GPIO16/17 or radar power brownout). A failed radar will continue reporting `"radar_status":"OK"` until ESP32 reboot.
2. **Immobility Does Not Trigger Emergency in Active Firmware (`P0`):**
   - `WSG01_NimBLE_Connection_Test.ino:708-719`: `handlePresenceCheck()` plays a two-tone check-in beep after `INACTIVITY_CHECK_MS` (default 30s) and sets `promptIssued = true`. There is **no second timer** (`responseTimeout`) escalating to `publishEmergency(false, "STILLNESS", "RADAR")`! Additionally, `INACTIVITY_CHECK_MS` is only reset on `moving` (`line 691`), and no voice keyword recognition runs (`line 943`: diagnostic build disabled).
3. **Battery Monitoring (`P2` / Hardware Gap):**
   - `WSG01_NimBLE_Connection_Test.ino:722-741` does NOT measure or include `battery` / `power_source` in `HEARTBEAT` (only `free_heap`, `uptime`, `rssi`).
   - Mobile app (`bluetoothService.ts:1427`, `DeviceHealthBar.tsx`) correctly displays `null`/`'—'` without faking percentages, **except** `DeviceCommunicationService.ts:262` defaults Supabase `device_health` missing `battery_pct` to `100` (`Number(row.battery_pct ?? 100)`), which will falsely show 100% battery if `device_health` rows omit it!
4. **Watchdog Interval Mismatch (`P1`):**
   - `WSG01_NimBLE_Connection_Test.ino:56` sets `HEARTBEAT_INTERVAL_MS = 15000UL` (**15 seconds** default!).
   - Meanwhile, `DeviceCommunicationService.ts:15-16` sets `FRESH_HEARTBEAT_MS = 6000` (6s) and `STALE_HEARTBEAT_MS = 10000` (10s), and `DashboardScreen.tsx:216` & `DevicesScreen.tsx:175` use a **10s freshness window** (`< 10000`)!
   - **Impact:** Under the default 15s ESP32 heartbeat interval (`line 56`), telemetry is flagged stale/offline between seconds 10 and 15 of **every normal cycle** if BLE isn't holding `isBleConnected = true`! (And the comment in `ConnectionLifecycleAndOffline` assumed a 2s interval, which does not match line 56 of the `.ino`!)
5. **Initial Store State `radarStatus: 'OK'` (`P2`):** `useAppStore.ts:271` initializes `radarStatus` to `'OK'` instead of `'UNKNOWN'` / `null` before first device connection.
6. **Hardware Diagnostics Tests Simulated (`P1`):** As noted in `APPLICATION_AUDIT.md`, `HardwareDiagnosticsScreen.tsx` reports success on Ping and Speaker tests based purely on GATT write completion, never verifying a `PONG` reply or PAM8403 output.
