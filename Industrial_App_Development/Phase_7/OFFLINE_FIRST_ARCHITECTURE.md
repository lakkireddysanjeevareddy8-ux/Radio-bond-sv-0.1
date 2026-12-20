# WSG-01 Offline-First Reliability & Connectivity Separation Architecture

**Phase:** 7 — Industrial-Grade Offline Operation & Failure Recovery  
**Baseline Commit:** `39a6a5dc682e932368ad229cd5f282be7c4570d0`  
**Branch:** `phase-7-offline-reliability`  

---

## 1. Offline-First Fault Isolation Principles

WSG-01 separates **on-site hardware safety protection** from **phone proximity monitoring** and **remote cloud family alerts**:

| Layer | Can Function Without Internet? | Can Function Without Bluetooth? | Primary Responsibility |
| :--- | :--- | :--- | :--- |
| **WSG-01 Hardware Unit** (`ESP32`) | **Yes (100% local)** | **Yes (100% local)** | LD2410 radar fall/stillness detection, physical emergency button (GPIO 14), local GPIO 18 buzzer + GPIO 2 LED siren |
| **Phone BLE + Native Background Service** (`WSGConnectedDeviceService`) | **Yes** (direct BLE GATT) | No | Receives live gadget events & heartbeats over BLE even during router/ISP blackouts; captures emergencies durably into native & JS outbox |
| **Phone Cloud Backend & Multi-Phone Push** (`Supabase + FCM/Expo`) | No | **Yes** (remote family monitors via cloud) | Synchronizes outbox records idempotently when internet returns; escalates active unattended alerts across caregiver devices |

---

## 2. Explicit Distinction: Local Protection vs Remote Readiness

`DashboardScreen.tsx` + `MonitoringReadinessService.ts` enforce strict, honest status reporting:

- **Full Protection (`SAFE`):** Shown **only** when device sensors are healthy, telemetry is fresh, local Notification permission + active Push Token + Cloud Backend + Gadget Cloud Ingress are verified, **and** `PendingEmergencyQueueService` & `PendingAckQueueService` have **zero** pending unsynced items (`All Synchronized`).
- **Degraded / Limited Protection (`LIMITED_PROTECTION`):** Shown whenever local BLE is protecting the room **but** remote notifications, push registration, cloud ingress, or pending offline emergency/acknowledgement store-and-forward items await synchronization or session re-authentication.
- **No Cloud Telemetry Masking:** Never turns green based solely on the mobile phone having cellular/Wi-Fi internet access.

---

## 3. Store-and-Forward Synchronization Loops & Recovery Triggers

Both emergency alerts (**Priority 1:** `PendingEmergencyQueueService`) and responder acknowledgements (**Priority 2:** `PendingAckQueueService`) automatically flush in exact chronological order when any of the following recovery transitions fire:

1. **Cold Startup / Process Restart (`App.tsx`):** Reconciles uncommitted crash Write-Ahead Log (`WAL`) entries + drains any events captured natively by `WSGForegroundServiceModule.getPendingEmergencyEvents()`, then flushes Emergencies before Acknowledgements.
2. **Phone Reboot / Package Replace / Bluetooth Adapter ON (`WSGBootReceiver.kt` -> `WSGConnectedDeviceService`):** Restores armed BLE monitoring (`connectedDevice` foreground service where Android permissions allow) and triggers `WSGNativeAckSync.flushPendingAsync()`.
3. **Cloud Connectivity Restoration (`useAppStore.refreshCloudConnectivity()`):** Whenever Supabase reachability recovers (`cloudStatus` transitions to `CONNECTED`), immediately flushes `PendingEmergencyQueueService` followed by `PendingAckQueueService`.
4. **Session Re-Authentication (`useAppStore.onAuthStateChange`):** On `SIGNED_IN` or `TOKEN_REFRESHED`, wakes paused `AUTH_EXPIRED` queue items cleanly for the newly authenticated `user.id` without leaking across different accounts.

---

## 4. Emergency Priority Over Ordinary Telemetry

During active incident capture (`PendingEmergencyQueueService.isEmergencyPriorityActive() === true`):
- `DeviceCommunicationService.fetchAuthorizedConnectivitySnapshot()` yields immediately so non-critical background polling does not compete with critical emergency persistence.
- `PendingEmergencyQueueService.flushPending()` always drains **before** `PendingAckQueueService.flushPending()`.
