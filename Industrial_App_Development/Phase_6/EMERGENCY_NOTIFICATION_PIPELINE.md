# WSG-01 Phase 6 — Emergency Notification Pipeline

**Verified Edge Checks:** `deno check` on all 11 Edge Functions & `deno test` passed in CI Run [`50464456760`](https://github.com/lakkireddysanjeevareddy8-ux/Radio-bond-sv-0.1/actions/runs/50464456760)  
**Verified JS Push Tests:** Passing in [phase6AndroidBackgroundReliability.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/phase6AndroidBackgroundReliability.test.ts) & [emergencyReliability.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/emergencyReliability.test.ts)

---

## 1. End-to-End Pipeline

`ESP32 (Wi-Fi HTTPS)` -> `device-emergency-ingress` (atomic insert + recipient fan-out into `emergency_notification_outbox`) -> `process-emergency-escalation` / `emergency-push-dispatch` -> `Expo Push / FCM High-Priority` -> `Android emergency_alerts_v2` -> `EmergencyAlertActivity / Heads-Up Notification + WSGAlarmPlayer`.

### Channel & Payload Consistency
| Layer | Channel ID | Sound | Priority / Importance |
|---|---|---|---|
| Native Service (`WSGConnectedDeviceService.kt`) | `emergency_alerts_v2` | `res/raw/wsg_siren.wav` / `emergency_siren.wav` | `IMPORTANCE_HIGH` / `PRIORITY_MAX` |
| RN Service (`EmergencySoundService.ts`) | `emergency_alerts_v2` | `emergency_siren.wav` | `AndroidImportance.MAX` |
| Monitoring Persistent Channel | `ble_background_monitoring` | Silent (`null`) | `IMPORTANCE_LOW` (`ongoing = true`) |
| Maintenance Offline Channel | `device_maintenance` | Silent (`null`) | `IMPORTANCE_DEFAULT` (no DND bypass) |
| Edge Dispatchers (`channels.ts`, `emergency-push-dispatch`) | `emergency_alerts_v2` | `emergency_siren.wav` (`default` for test) | `priority: 'high'`, `ttl: 900`, `categoryIdentifier: 'emergency'` |

---

## 2. Token Lifecycle & Firebase / Expo Integration Audit

- **Expo Notification Integration Audited:** App already uses `expo-notifications (~57.0.25)` configured in [app.json](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/app.json) and single foreground/tap handler registration in [App.tsx](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/App.tsx). No competing push handler was added (`DeviceEventEmitter` in `App.tsx` synchronizes state only for native BLE-detected emergencies without double-ringing).
- **`projectId` Fix in `EmergencyPushService.ts`:** `registerForPushNotifications()` now explicitly resolves EAS `projectId` (`e138e27e-ca73-416e-a6e8-49f4e1a1ebdf`) via `expo-constants` when calling `Notifications.getExpoPushTokenAsync({ projectId })`, preventing SDK 53+ bare prebuild token retrieval failure.
- **Token Rotation & Logout Cleanup:** `startPushTokenRefreshListener()` subscribes to `Notifications.addPushTokenListener` to refresh `notification_devices` & `device_push_tokens` automatically; logout invokes `deactivateCurrentInstallationToken()` + `stopPushTokenRefreshListener()`.
- **Firebase Client Status (No Secrets Checked In):** Native FCM delivery via Expo Push requires an Android `google-services.json` linked in `app.json` (`android.googleServicesFile` or EAS secret file `GOOGLE_SERVICES_JSON`) and server FCM v1 service-account upload to EAS (`eas credentials`). Neither credential was committed to Git.

---

## 3. Deduplication & Stale / Resolved Event Rejection

1. **Multi-Layer Deduplication:** Shared `eventId` is recorded in both `EmergencyPushService.processedEventIds` and native `WSGNativeConfigStore` (`markEventProcessedNative`), preventing dual siren playback if BLE and Cloud Push both deliver the same emergency.
2. **Closed & Expired Event Suppression:**
   - Events carrying `resolved`, `cancelled`, `safe`, `closed`, or `false_alarm` statuses (`RESOLVED` / `CANCELLED` lifecycle) are rejected by `emergency-push-dispatch`, `WSGConnectedDeviceService`, and `EmergencyPushService.handleIncomingPush()`.
   - Expo pushes include `ttl: 900`, `emergency-push-dispatch` skips wall-clock events > 60 min old, and `EmergencyPushService` ignores wall-clock pushes > 30 min old while safely preserving pre-NTP monotonic ESP32 uptime timestamps (`< 2020-01-01`).
3. **Distinct Delivery Milestones:** Outbox tracking separates `provider_accepted`, `delivery_receipt_ok` (Expo ticket/receipt), client notification presentation, and `acknowledged_at` human response — never equating provider acceptance with human rescue.
