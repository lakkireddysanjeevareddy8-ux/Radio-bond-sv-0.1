# WSG-01 Phase 3A Email Outbox & Signed Webhook Architecture

## 1. Outbox Lifecycle & Crash Safety (`public.email_outbox`)

```
queued --> processing --(provider 200)--> provider_accepted --> delivered
   ^           |                                    \
   |           +--(retryable timeout/429/5xx)         +--> delayed --> delivered
   |           +-------------------------------------+
   |           +--(attempts exhausted / 4xx) -----------> failed   (payload cleared)
   +--(expires_at <= now()) ----------------------------> expired  (payload cleared)
                                                     +--> bounced  (payload cleared)
```

1. **Concurrent Worker Claiming (`claim_email_outbox_jobs`):**
   - Marks overdue `expires_at <= now()` jobs as `'expired'` and clears `protected_token_payload = NULL`.
   - Reclaims stalled `'processing'` leases older than 5 minutes (crashed worker recovery).
   - Claims eligible `'queued'` rows (`next_attempt_at <= now()`, `attempt_count < max_attempts`) with PostgreSQL **`FOR UPDATE SKIP LOCKED`**, guaranteeing multiple concurrent workers never double-send the same job.
2. **Idempotency Keys Across Ambiguous Timeouts:**
   - Every outbox job has a permanent unique `idempotency_key` (e.g., `invite:<uuid>:attempt:<ts>`).
   - When `ResendEmailProvider.sendEmail()` hits an `AbortError` network timeout (`AMBIGUOUS_TIMEOUT`), the worker retries later using the **same `Idempotency-Key` header**, allowing Resend's idempotency layer to return the original message ID instead of sending duplicate emails if the first call actually succeeded at Resend.
3. **Bounded Exponential Backoff & Quota Protection:**
   - Default backoff: `30s`, `60s`, `120s`, `240s` capped at `3600s` (`computeRetryDelaySeconds`).
   - HTTP `429` quota exhaustion honors provider `Retry-After` (clamped `[15s, 3600s]`).
   - Permanent `4xx` responses (`400`/`422`/`401`/`403`) transition straight to `'failed'` without retry storms.
4. **Separation From Caregiver Invitation State:**
   - `email_outbox.status` tracks email transport ONLY (`queued`, `provider_accepted`, `delivered`, `delayed`, `bounced`, `failed`, `expired`).
   - `device_caregiver_invitations.status` tracks caregiver authorization ONLY (`pending`, `accepted`, `revoked`, `expired`). Email delivery or bounce **never** mutates caregiver grants or acceptance state.

---

## 2. Webhook Verification & Out-of-Order Resilience (`resend-webhook`)

- Verifies Svix `HMAC-SHA256` over `"${svix-id}.${svix-timestamp}.${rawBody}"` with constant-time comparison against `whsec_...` and a `300`-second clock replay tolerance.
- Deduplicates events cleanly via `UNIQUE(provider, svix_id)` in `public.email_webhook_events`.
- Enforces monotonic rank ordering in `apply_resend_webhook_event`:
  - `queued(1) -> provider_accepted(2) -> delayed(3) -> delivered(4) -> bounced/failed(5)`.
  - Late `email.sent` or `email.delivery_delayed` events arriving after `email.delivered` record audit timestamps (`delayed_at`, `provider_accepted_at`) but NEVER regress `email_outbox.status` away from `'delivered'`.
  - Terminal `'delivered'`, `'bounced'`, `'failed'`, or `'expired'` states immediately scrub `protected_token_payload = NULL`.
