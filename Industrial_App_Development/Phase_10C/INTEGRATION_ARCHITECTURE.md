# Phase 10C — End-to-End Integration Architecture

## Complete Safety Notification Pipeline
`ESP32 WSG-01` -> `(1) BLE GATT (4fafc201-... / 26aa) or (2) Wi-Fi HTTPS -> Supabase device-emergency-ingress` -> `emergency_events` + `emergency_notification_outbox` -> `emergency-push-dispatch` / `process-emergency-escalation` -> `Expo / FCM v1` -> `Owner & Caregiver Android Handsets` (`WSGConnectedDeviceService` + `EmergencyPushService` + `EmergencyAlertActivity`)

## Delivery State Separation
1. **Provider Acceptance:** Expo/FCM ticket recorded by backend outbox (`emergency_notification_outbox`).
2. **Handset Receipt:** `EmergencyPushService.recordHandsetDeliveryReceipt()` (`stage: 'handset_received'`) recorded only when `handleIncomingPush()` accepts a non-expired, non-closed alert.
3. **User Acknowledgement:** `acknowledge_emergency_synchronized` RPC (`ACKNOWLEDGED` / `RESPONDING`), never resolving the physical alarm automatically.
