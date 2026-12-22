# Phase 10A — Remote Emergency Notification Architecture

## End-to-End Pipeline
`WSG-01 Gadget -> Wi-Fi HTTPS -> Supabase device-emergency-ingress -> emergency_events + emergency_notification_outbox -> emergency-push-dispatch / process-emergency-escalation -> Expo/FCM -> Owner & Caregiver Phones`

## Reliability & Protocol Distinctions
1. **Device Authentication & Idempotency:** `device-emergency-ingress` validates per-device token hash against `device_secrets` and enforces `(device_id, external_event_id)` idempotency.
2. **Outbox & Escalation:** Atomic persistence into `emergency_events` + `emergency_notification_outbox`, worker lease recovery, transient/permanent error classification, and server-side escalation via `process-emergency-escalation`.
3. **Delivery Stages Separated:** Provider acceptance (Expo/FCM ticket), device receipt, notification presentation, and user acknowledgement (`acknowledge_emergency_synchronized`) are tracked separately.
4. **ESP32 Firmware Compatibility Note:** Existing BLE firmware (`WSG-01`) was **not** modified. Full autonomous Wi-Fi cloud delivery from ESP32 requires firmware HTTPS POST integration to `/functions/v1/device-emergency-ingress` with the provisioned device secret header and unique `external_event_id`.
