# WSG-01 Phase 4 — Push Delivery Tracking & Receipt Validation

## 1. Honest Delivery Status Separation (Requirement 8)

Migration 17 and `EmergencyContactService.formatDeliveryStatusLabel()` strictly enforce honest state differentiation so mobile UI and logs never confuse transport ticket acceptance with human awareness:

| Backend Status | Mobile Display Label | Meaning |
|---|---|---|
| `queued` / `pending` | `Queued on Server` | Job persisted atomically in `emergency_notification_outbox` |
| `dispatching` | `Dispatching...` | Claimed under worker lease for transmission |
| `provider_accepted` | `Provider Accepted (Awaiting Receipt)` | Expo Push HTTP 200 returned a ticket ID; **delivery to handset NOT yet confirmed** |
| `provider_rejected` | `Rejected by Provider (Token Invalid)` | Expo ticket or receipt returned `DeviceNotRegistered` / invalid token |
| `delivery_receipt_ok` | `Push Receipt Verified` | Expo `/--/api/v2/push/getReceipts` returned `{ status: 'ok' }` from APNs/FCM |
| `device_acknowledged` | `Device Notification Received` | Mobile app received and handled notification hook |
| `human_acknowledged` / `opened` | `Human Acknowledged` | Authorized user explicitly tapped/acknowledged incident |
| `retrying` | `Retrying (Transient Failure)` | Scheduled exponential backoff retry (`10s`..`300s`) |
| `failed` / `dead_letter` | `Delivery Failed` | Exhausted `max_attempts` (`6`) or permanent error |

---

## 2. Sanitized Monitoring Interface (`EmergencyScreen.tsx`)

`EmergencyScreen.tsx` polls `EmergencyContactService.getEmergencyMonitoringDetails(eventId)` every 5 seconds while active and renders:
- Detected timestamp & authoritative `lifecycleState`
- Server-side `escalation` progress (`status`, `currentStep/maxSteps`, `haltReason`)
- Authorized recipient names/roles (`Owner`, `responder`, `viewer`)
- Per-attempt delivery status & latency (`ms`)
- Prominent red **Communication Notice** banner whenever attempts enter `retrying`, `failed`, `dead_letter`, `provider_rejected`, or `expired`
- Append-only lifecycle & resolution audit trail

Zero raw push tokens (`ExponentPushToken[...]`), device secrets, or service credentials ever leave PostgreSQL through `get_emergency_monitoring_details`.
