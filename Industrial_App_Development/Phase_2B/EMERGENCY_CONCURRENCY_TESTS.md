# WSG-01 Phase 2B Emergency Consistency, Concurrency & Outbox Evaluation

## 1. Concurrency & Reliability Verification Matrix

| Test / Mechanism | Verified Implementation Behavior | Residual Risk / Status |
| :--- | :--- | :--- |
| **Concurrent Duplicate Submissions (`Promise.all`)** | Partial unique index `idx_emergency_events_device_external_id (device_id, external_event_id)` causes losing writer to receive `23505`, fetch winning UUID row, and return `200 { duplicate: true, pushDispatched: false }`. | Verified in Jest; live Postgres test script ready in `backendSecurity.integration.mjs` |
| **Simultaneous Distinct Emergencies** | Requests with unique `external_event_id`s (e.g. voice + radar within same ms) bypass duplicate collapse and create separate UUID rows + push notifications. | Verified in Jest |
| **Firmware Restart Monotonic Collision** | Phase 2B ingress checks whether colliding `external_event_id` belongs to a `resolved`/`cancelled` event >60s old with reset `hardware_uptime_sec`; if so, namespaces `#reboot-<nowMs>` so post-reboot alarm is persisted. | Verified in Jest (`phase2bSecurityHardening.test.ts`); firmware should still add NVS `boot_count` in future revision |
| **Push Failure Resiliency** | Emergency row in `emergency_events` is committed before push fetch. Push exceptions are caught so DB state survives (`status = 'active'`), audit row marks `'failed'`, and failed recipient payloads upsert into `emergency_notification_outbox`. | Verified in Jest (`phase2bSecurityHardening.test.ts` & Deno `index.test.ts`) |
| **Server-Authoritative Timestamps** | Hardware uptime (`< 1e9`) stored separately in `hardware_uptime_sec` + `hardware_timestamp_raw`; `detected_at` and `server_received_at` use authoritative UTC server clock. | Verified in Jest |

---

## 2. Architecture Recommendation: Transaction-Based Outbox Worker (Phase 3 Delivery)

Currently, `device-emergency-ingress` persists `emergency_events`, dispatches directly to Expo Push for immediate sub-second latency, and inserts failures into `public.emergency_notification_outbox` (`Migration 13`).

To achieve **strict at-least-once durable delivery** when an Edge Function crashes mid-flight between committing Postgres and calling Expo/FCM:
1. Insert both `emergency_events` and initial `emergency_notification_outbox` (`status = 'pending'`) inside a single PostgreSQL `SECURITY DEFINER` RPC / transaction (`record_emergency_and_enqueue_notifications(...)`).
2. Keep an immediate opportunistic dispatch right after transaction commit (marking outbox rows `'sent'` on `200 OK`), PLUS a scheduled Edge/pg_cron sweep every 15–30 seconds claiming stalled `'pending'` / `'failed'` rows using `FOR UPDATE SKIP LOCKED` with exponential backoff (`next_attempt_at`) up to dead-letter escalation (`dead_letter`).
3. Maintain `UNIQUE(emergency_event_id, recipient_user_id, push_token)` (already enforced in Migration `13`) so concurrent worker sweeps never send duplicate notifications.
