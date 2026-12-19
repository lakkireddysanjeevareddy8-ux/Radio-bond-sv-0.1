# WSG-01 Phase 5 — Connectivity Architecture Audit

**Branch:** `phase-5-connectivity-reliability`  
**Baseline Commit (Phase 4 Qualified):** `3e229f285be222bf6bb63287ab6fe76817717023`  
**Latest Verified Commit:** `b16750c3abd8c2b2e6c3b1dcc73430575cbd518b`  
**Scope:** Centralized BLE lifecycle (`ConnectionManager` + `NativeBluetoothService`), explicit subsystem state separation, honest stale-data detection, Wi-Fi provisioning guards, account-switch cleanup, and caregiver cloud connectivity monitoring.

---

## 1. Root Findings & Fixes Implemented

### 1.1 Single Authoritative BLE Lifecycle & Race-Condition Elimination
- **Single Coordinator:** `ConnectionManager` (`app/src/services/ConnectionManager.ts`) owns BLE connection establishment, disconnect detection, reconnect scheduling, and active `ConnectedBleSession` lifetime.
- **Epoch & Target Supersession:** `ConnectionManager.connect()` increments a monotonic `connectionEpoch` and records `inFlightDeviceId`. If a second connection attempt supersedes an in-flight connection either before `connectGatt()` or when a slow GATT handshake finishes late (`expectedEpoch !== this.connectionEpoch`), the superseded session is immediately disconnected via `BluetoothService.disconnect(session)` and rejected with `CONNECTION_SUPERSEDED`.
- **Stale Disconnect Isolation:** `ConnectionManager.handleBleDisconnect(deviceId, reason)` verifies the disconnecting device matches the active connected/in-flight target before transitioning away from `CONNECTED`, preventing stale Device A events from dropping active Device B.
- **Strict Reconnect Device Matching:** `NativeBluetoothService.findTargetDevice()` (`app/src/services/nativeBluetoothService.ts`) enforces strict device ID/name matching when `preferredDeviceId` is provided instead of latching onto the first nearby `WSG-*` peripheral. `NativeBluetoothService` also captures live `readRSSI()` into `ConnectionManager` diagnostics.
- **Bounded Jittered Exponential Backoff:** `ConnectionManager.getJitteredBackoffDelayMs(attempt, mode)` adds bounded deterministic/random jitter to prevent synchronized reconnect storms on temporary BLE or adapter interruptions.

### 1.2 Independent Connectivity Sub-States (No False Online Inference)
Defined in `app/src/types/connection.ts` (`ConnectivitySubState`, `MonitoringReadiness`, `ConnectivityDiagnosticsSnapshot`):
- `bleState`: `connecting | connected | reconnecting | disconnected | degraded | unknown`
- `gadgetWifiState`: derived strictly from verified gadget BLE status or non-stale DB health
- `gadgetCloudState`: derived from verified cloud heartbeat timestamp freshness (`<= 90s` -> `connected`, `91s–300s` -> `degraded`, `> 300s` -> `disconnected`, no heartbeat -> `unknown`)
- `phoneInternetState`: mobile app's Supabase/network reachability (never infers gadget online status)
- `monitoringReadiness`: `ready | degraded | offline | unknown`

**Hardened Fake-Status Eliminations:**
- `Esp32Service.verifyDeviceOverNetwork()` (`app/src/services/esp32Service.ts`) now throws `'Unable to reach device'` on HTTP failure rather than returning `{ status: 'ONLINE' }`.
- `WifiService.scanWifiNetworks()` (`app/src/services/wifiService.ts`) no longer injects hardcoded mock SSIDs in `REAL_HARDWARE` mode (returns `[]` when no BLE scan or local bridge succeeds; demo SSIDs remain scoped to `DEMO_SIMULATOR`).
- `HardwareDiagnosticsScreen.tsx` & `AboutDeviceScreen.tsx` replace GATT write-only assumptions with `BluetoothService.pingDevice()`, remove hardcoded `'WSG-01-1.0.1'` firmware strings, and surface `ConnectionManager.getDiagnostics()`.

### 1.3 Account Switching & Caregiver Provisioning Isolation
- `useAppStore.ts` (`signOut` and `onAuthStateChange`) triggers `ConnectionManager.resetForAccountSwitch()`, tearing down active BLE sessions, canceling reconnect timers, clearing `activeSession`/`lastConnectedDeviceId`, and wiping cached device telemetry/health metadata.
- `ConnectionManager.canCurrentUserControlDevice(deviceId)` inspects `useDeviceStore` ownership/shared-role metadata (`isShared`, `userRole`) and blocks caregivers (`SHARED_VIEWER` / `SHARED_RESPONDER`) from calling `DeviceProvisioningService.provisionEsp32()` or `DeviceProvisioningService.forgetWifi()`.
- `DeviceProvisioningService.ts` maintains `inFlightProvisionDevices` per-device locking so duplicate concurrent `PROV_WIFI` clicks reject cleanly with `'Wi-Fi provisioning is already in progress for this device'`.

### 1.4 Remote Family Connectivity Monitoring
- `docs/migrations/18_phase5_connectivity_and_guard_hardening.sql` adds `public.get_device_connectivity_snapshot(p_device_id TEXT)` (`SECURITY DEFINER`) returning honest `cloud_state`, `wifi_state`, `radar_state`, `mic_state`, `heartbeat_age_seconds`, `is_stale`, `active_emergency_count`, and `can_provision` (`true` for owners, `false` for active caregivers, rejected with `42501` for non-members/unauthenticated callers).
- `DeviceCommunicationService.ts` adds `fetchAuthorizedConnectivitySnapshot()` and enforces timestamp freshness in `handleSupabaseHealth(row, fromInitialFetch)` so stale or `null` initial database rows never fabricate `isOnline = true`.

---

## 2. Modified Application Files (Phase 5)
- [app/src/types/connection.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/types/connection.ts)
- [app/src/services/ConnectionManager.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/ConnectionManager.ts)
- [app/src/services/bluetoothService.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/bluetoothService.ts)
- [app/src/services/nativeBluetoothService.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/nativeBluetoothService.ts)
- [app/src/services/deviceProvisioningService.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/deviceProvisioningService.ts)
- [app/src/services/esp32Service.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/esp32Service.ts)
- [app/src/services/wifiService.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/wifiService.ts)
- [app/src/services/DeviceCommunicationService.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/DeviceCommunicationService.ts)
- [app/src/store/useAppStore.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/store/useAppStore.ts)
- [app/src/screens/HardwareDiagnosticsScreen.tsx](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/screens/HardwareDiagnosticsScreen.tsx)
- [app/src/screens/AboutDeviceScreen.tsx](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/screens/AboutDeviceScreen.tsx)
