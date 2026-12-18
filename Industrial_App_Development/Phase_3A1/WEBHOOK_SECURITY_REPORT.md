# Phase 3A.1 — Resend Webhook Security & Race-Condition Report

**Files Hardened:**
- [resendProvider.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/supabase/functions/_shared/email/resendProvider.ts)
- [resend-webhook/index.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/supabase/functions/resend-webhook/index.ts)
- [15_phase3a1_integrated_qualification.sql](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/docs/migrations/15_phase3a1_integrated_qualification.sql)

---

## 1. Official Resend / Svix Signature Verification Parity

- **Unmodified Raw Payload:** `resend-webhook/index.ts` reads `const rawBody = await req.text()` before `JSON.parse`, guaranteeing HMAC computation runs against the exact wire bytes.
- **Svix Format Verification:** Signed content `${svix-id}.${svix-timestamp}.${rawBody}` verified with HMAC-SHA256 using base64-decoded key after stripping `whsec_` (plus `.trim()` tolerance), checked with constant-time `timingSafeEqual` against space-delimited `v1,<sig>` candidates (safe split at first comma `item.indexOf(',')`).
- **Replay Window:** Enforces 300-second tolerance (`Math.abs(nowSec - tsSec) <= 300`) and validates finite positive timestamp.

---

## 2. Closed Race Condition: Webhook Arriving Before Worker Commits `provider_message_id`

### Problem Found in Phase 3A
If Resend delivered `email.sent` or `email.delivered` before the Edge worker committed `provider_message_id` to `email_outbox`, `apply_resend_webhook_event` recorded `svix_id`, found no matching `email_outbox` row, and discarded the status transition (`applied: false, reason: 'unknown_message_id'`).

### Phase 3A.1 Fix
1. `email_webhook_events` adds `applied BOOLEAN NOT NULL DEFAULT false` and index `idx_email_webhook_unapplied`.
2. When `provider_message_id` is not yet on `email_outbox`, `apply_resend_webhook_event` buffers the verified event (`applied = false`, returns `buffered: true`).
3. `store_outbox_provider_accepted(p_outbox_id, p_provider, p_provider_message_id, p_accepted_at)` atomically commits `provider_message_id`, clears `protected_token_payload`, and immediately replays all buffered (`applied = false`) events for that `provider_message_id` in chronological order (`event_timestamp ASC`), marking them `applied = true`.

---

## 3. Event Deduplication, Out-of-Order & Authorization Isolation

- Duplicate `svix_id` deliveries are rejected idempotently (`UNIQUE(provider, svix_id)`).
- Monotonic ranking (`queued/processing (1) -> provider_accepted (2) -> delayed (3) -> delivered (4) | bounced/failed/expired/cancelled (5)`) ensures delayed webhooks arriving *after* delivery never downgrade `delivered`.
- `apply_resend_webhook_event` and `store_outbox_provider_accepted` update **only** `email_outbox` / `email_webhook_events` and NEVER modify `device_caregivers` or `device_caregiver_invitations` (delivery status remains isolated from caregiver authorization).
- **Execution Note:** Jest mock tests PASS; live Resend webhook delivery to a deployed HTTPS endpoint was **NOT EXECUTED** (no staging project/webhook secret provisioned).
