# WSG-01 Phase 6B — Two-Phone Physical Qualification Report

**Hardware / ADB Status Observed:** `adb devices -l` returned **0 attached Android devices**; ESP32-WROOM prototype was not connected locally. Therefore, physical hardware tests `1–14` below are **NOT YET EXECUTED** and must be run manually using the internal APK artifact (`wsg-01-internal-demo-apk`, Run [`50473550318`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50473550318)). **Zero physical results are fabricated.**

---

## 1. Pre-Test Setup Instructions for Owner

1. Download **`wsg-01-internal-demo-apk`** (`app-debug.apk`, standalone offline JS bundle — no laptop or Metro required) from CI Run [`50473550318`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50473550318).
2. Install `app-debug.apk` on **Phone 1 (Owner)** and **Phone 2 (Caregiver)**.
3. Sign in on Phone 1 with Owner account and Phone 2 with a separate Caregiver account.
4. On Phone 1, invite Phone 2's email via Family Safety; accept the invitation on Phone 2 (no BLE pairing on Phone 2).
5. Open **Emergency Alert Settings** on both phones -> grant Notifications, Nearby Devices/Bluetooth, Full-Screen Intent (if Android 14+ prompts), and set Battery usage to **Unrestricted**.
   - **Important Push Limitation Before Test:** Because `google-services.json` and EAS FCM v1 credentials are not yet attached to this build, **remote closed/background push from Supabase to Phone 2 requires Firebase FCM credentials** OR verifying Supabase Realtime + BLE when open until Firebase is configured (see `REMAINING_BLOCKERS.md`).

---

## 2. Two-Phone Execution Ledger (14 Tests — Fill During Hardware Run)

| # | Test Scenario | Procedure | Actual Model & Android Version | Measured Delivery / Recovery Latency | Observed Outcome |
|---|---|---|---|---|---|
| 1 | **APK Install (Both Phones)** | Install standalone `app-debug.apk`; verify app launches without Metro/laptop | Owner: _____ / Caregiver: _____ | N/A | Pending |
| 2 | **Owner BLE Pairing** | Connect Phone 1 to `WSG-01`; provision isolated test Wi-Fi | Owner: _____ | Conn time: ___ s | Pending |
| 3 | **Caregiver Shared Access (No BLE)** | Verify `Shared Devices` shows WSG-01 health on Phone 2 with Caregiver BT off | Caregiver: _____ | Refresh: ___ s | Pending |
| 4 | **Foreground Test Emergency** | Press **Test Emergency** on Phone 1 (labelled `TEST EMERGENCY`); observe Phone 1 & Phone 2 | Both active | Owner: ___ ms / CG: ___ ms | Pending |
| 5 | **Both Screens Locked** | Lock both screens (`keyguard` locked); trigger test emergency | Both locked | Owner: ___ s / CG: ___ s | Pending |
| 6 | **Both Apps Minimized** | Press Home on both phones; wait 60s; trigger test emergency | Backgrounded | Owner: ___ s / CG: ___ s | Pending |
| 7 | **Caregiver Acknowledgement** | Tap **ACKNOWLEDGE** on Phone 2 `EmergencyAlertActivity` / notification | Caregiver lock screen | RPC sync: ___ ms | Pending |
| 8 | **Owner-Side Sync Check** | Inspect Phone 1 emergency details for Caregiver responding status & badge | Owner phone | Sync lag: ___ s | Pending |
| 9 | **Bluetooth Off / Restore** | Disable Phone 1 Bluetooth 15s -> re-enable; verify `WSGBootReceiver` / `ConnectionManager` recovery | Owner phone | Reconnect: ___ s | Pending |
| 10 | **Wi-Fi Off / Restore** | Unplug router -> test BLE local alert -> reconnect router -> confirm Cloud `connected` recovery | ESP32 + Router | Recovery: ___ s | Pending |
| 11 | **Gadget Power Restart** | Power-cycle ESP32 -> verify automatic NVS Wi-Fi + BLE reconnection without re-entering password | ESP32-WROOM | Recovery: ___ s | Pending |
| 12 | **Phone Reboot Recovery** | Reboot Owner phone -> unlock -> verify `WSGBootReceiver` (`boot_completed`) restores FGS monitoring | Owner phone | Boot restore: ___ s | Pending |
| 13 | **Recents Removal vs Force Stop** | Test (a) swipe from Recents (`onTaskRemoved` persists FGS) vs (b) Settings -> **Force Stop** (confirmed hard OS stop until manual open) | Owner phone | (a) ___ / (b) Expected stop | Pending |
| 14 | **No Internet (Offline Ack + Local BLE)** | Airplane mode on Phone 2 -> tap Acknowledge (`QUEUED OFFLINE`) -> restore internet (`PendingAckQueueService` sync); test Owner offline BLE local siren | Both phones | Flush time: ___ s | Pending |
