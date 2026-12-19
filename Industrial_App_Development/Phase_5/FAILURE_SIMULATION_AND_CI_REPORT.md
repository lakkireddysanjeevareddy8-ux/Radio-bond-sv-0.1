# WSG-01 Phase 5 — Failure Simulation & CI Qualification Report

**Branch:** `phase-5-connectivity-reliability`  
**Verified CI Commit:** `b16750c3abd8c2b2e6c3b1dcc73430575cbd518b`  
**GitHub Actions Run ID:** `50456843297`  
**GitHub Actions Run URL:** https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50456843297

---

## 1. Automated CI Qualification Results (Isolated Environment)

All three jobs in `.github/workflows/backend-security-ci.yml` completed with **`success`**:

| CI Job | Job ID | Status / Conclusion | Verified Scope |
|---|---|---|---|
| **Isolated Supabase Migrations, pgTAP & API Integration Tests** | `155687223159` | `completed / success` | Local Supabase stack startup, Migrations 01–18, Rollback parity (`18_rb..14_rb` -> reapply `14..18`), `78/78` pgTAP assertions, local Edge Function runtime (`supabase functions serve`), live authenticated HTTP integration suite (`backendSecurity.integration.mjs`) |
| **TypeScript & Jest Security Suite** | `155687223371` | `completed / success` | `tsc --noEmit` (`0` errors), full Jest regression + Phase 5 suite (`26/26` test suites, `237/237` tests passed) |
| **Deno Edge Function Checks & Unit Tests** | `155687223369` | `completed / success` | All 11 Edge Functions (`deno check`), plus `deno test --allow-env --allow-net supabase/functions/device-emergency-ingress/index.test.ts` |

---

## 2. Phase 5 Failure Simulation Suite (`app/src/services/__tests__/phase5ConnectivityReliability.test.ts`)

1. **Jittered Exponential Backoff & Strict Reconnect Device Matching:** Verifies bounded backoff calculation and strict `preferredDeviceId` matching in `NativeBluetoothService.findTargetDevice()`.
2. **Concurrent Connect Supersession & Stale Disconnect Filtering:** Verifies slow Device A GATT handshake is cleanly disconnected (`BluetoothService.disconnect`) and rejected (`CONNECTION_SUPERSEDED`) when Device B wins; stale disconnect for Device A leaves Device B `CONNECTED`.
3. **Account-Switch Session & Store Teardown:** Verifies `ConnectionManager.resetForAccountSwitch()` disconnects BLE, clears `activeSession` and `lastConnectedDeviceId`, and resets state to `IDLE`.
4. **Honest Status Separation & Zero Fake Network Fallback:** Verifies active phone Supabase connection does not mark `bleState` or `monitoringReadiness` ready, `Esp32Service.verifyDeviceOverNetwork` rejects unreachable IPs, and `WifiService.scanWifiNetworks` returns `[]` rather than fake SSIDs.
5. **Fragmented/Malformed BLE Packets, Emergency Priority Queue, and `PONG` Latency Verification:** Verifies `TEST_EMERGENCY` preempts queued `PING`, fragmented/corrupted chunks recover cleanly, `pingDevice` fails cleanly on missing `PONG`, and RTT is recorded on valid `PONG`.
6. **Caregiver Read-Only Provisioning Block & Concurrent Provision Lock:** Verifies `SHARED_VIEWER` cannot invoke `provisionEsp32` or `forgetWifi`, and duplicate concurrent `PROV_WIFI` attempts throw `'already in progress'`.
7. **Cloud Heartbeat Staleness Classification:** Verifies `null` heartbeat yields `unknown`, stale >300s yields `disconnected` (`isOnline: false`), and fresh 10s heartbeat yields `connected` (`isOnline: true`).
8. **Expo Config Plugin & Unforgeable Guard Verification:** Verifies idempotent `registerWSGForegroundPackage` in both Kotlin and Java and presence of `wsg_internal.authorized_lifecycle_updates` and `get_device_connectivity_snapshot` in Migration 18 with `plan(78)`.

---

## 3. Physical Hardware Validation Remaining (Blocked on Device Lab / Phase 6)

Simulated Jest and local Supabase CI tests do **not** substitute for physical ESP32-WROOM + Android hardware qualification. Before release, execute these tests on physical hardware:
- [ ] Real ESP32-WROOM NimBLE power loss & restart recovery while mobile is foreground/backgrounded.
- [ ] Real phone Bluetooth toggle off/on and out-of-range walk-away / walk-back reconnection.
- [ ] Physical Wi-Fi router restart & wrong-passphrase (`AUTH_FAILED`) provisioning flow on WSG-01.
- [ ] Verified caregiver remote dashboard (`get_device_connectivity_snapshot`) over cellular while ESP32 runs on separate Wi-Fi.
- [ ] Physical `expo prebuild --clean` Android APK build verifying `WSGForegroundPackage` native bridge and Phase 6 foreground/lock-screen/killed-app testing.
