# WSG-01 Phase 4 — Durable Notification Outbox & Multi-Channel Architecture

## 1. Outbox Table Extensions (`emergency_notification_outbox`)

Building on Phase 2B/3A (`docs/migrations/13_*.sql`), Migration 17 adds durable worker coordination and multi-channel support:
- **`channel`:** `'expo_push'`, `'android_native'`, `'email_fallback'`, `'sms'`, `'voice_call'`.
- **`escalation_step`:** Integer tier (`0` for initial ingress, `1..N` for escalated dispatches).
- **`lease_owner` & `lease_expires_at`:** Lease-based crash recovery (`45s` default lease).
- **`failure_classification`:** `'transient'`, `'permanent'`, `'invalid_token'`, `'unauthorized'`, `'timeout'`, `'expired'`.
- **`provider_ticket_id` & `provider_receipt_status` & `receipt_checked_at`:** Tracks Expo Push ticket IDs and asynchronous Expo Push Receipt lookups separately from user receipt.
- **`max_attempts` (default `6`), `dead_letter_at`, `expires_at` (6h safety TTL).**

---

## 2. Crash Recovery, Locking & Backoff Retries

1. **Atomic Enqueueing (`ingest_emergency_atomic`):**
   - Persists `emergency_events`, `emergencies`, `emergency_notification_outbox` (`status = 'queued'`), `emergency_escalations`, and `emergency_lifecycle_audit` inside one PostgreSQL transaction. Provider failure or worker downtime cannot lose an emergency event.
2. **Concurrent Claim & Stale Lease Reclamation (`claim_emergency_outbox_jobs`):**
   - Marks overdue jobs (`expires_at < p_now`) as `'expired'`.
   - Claims eligible jobs (`queued`, `pending`, `retrying`, `failed`, `provider_accepted`, OR crashed `'processing'`/`'dispatching'` rows where `lease_expires_at < p_now`) using `FOR UPDATE OF o SKIP LOCKED`.
3. **Bounded Retry Policy & Dead-Letter Handling (`reconcile_emergency_outbox_attempt`):**
   - `'transient_error'` or `'timeout'`: exponential backoff `min(300s, 10s * 2^(attempt-1))` (`10s, 20s, 40s, 80s, 160s, 300s`), status `'retrying'`.
   - After `attempts >= max_attempts` or `'permanent_error'`: moves to `'dead_letter'` with `dead_letter_at` recorded.
   - `'invalid_token'` (`DeviceNotRegistered`, malformed token): moves directly to `'dead_letter'` AND immediately sets `is_active = false` / `active = false` on matching rows in `notification_devices` and `device_push_tokens`.

---

## 3. Multi-Channel Abstraction (`supabase/functions/_shared/emergency/channels.ts`)

- **`ExpoPushNotificationChannel`:** Implemented & verified (`dispatch` + `checkReceipts` with `AbortController` `8000ms` timeout).
- **`UnconfiguredEscalationChannel` (`email_fallback`, `sms`, `voice_call`):** Strongly typed `EmergencyDeliveryChannel` adapter interface ensuring future SMS/voice or verified-domain Resend fallback can plug in cleanly without triggering unconfigured external billing or side effects.
