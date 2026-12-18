# Phase 3A.1 — Email Outbox Reliability & Security Report

**Modified Modules:**
- [cryptoTokens.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/supabase/functions/_shared/email/cryptoTokens.ts)
- [outboxProcessor.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/supabase/functions/_shared/email/outboxProcessor.ts)
- [process-email-outbox/index.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/supabase/functions/process-email-outbox/index.ts)
- [15_phase3a1_integrated_qualification.sql](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/docs/migrations/15_phase3a1_integrated_qualification.sql)

---

## 1. Encryption Hardening (Plaintext Fallback Eliminated)

- **Removed Auto-Fallback Bug:** Phase 3A `sealTokenPayload` returned `plain_shortlived:<token>` when `EMAIL_TOKEN_ENCRYPTION_KEY` was missing or `<16` chars. Phase 3A.1 **throws `MISSING_TOKEN_ENCRYPTION_KEY`** on seal without a key and rejects `plain_shortlived:` or unencrypted tokens in `unsealTokenPayload` (`PLAINTEXT_TOKEN_STORAGE_FORBIDDEN` / `UNENCRYPTED_TOKEN_PAYLOAD_REJECTED`).
- **Database Constraint:** Migration 15 adds `CHECK (protected_token_payload IS NULL OR protected_token_payload LIKE 'aesgcm:%')`, verified via `pgTAP` assertion 38 (`23514`) and Jest `phase3a1IntegratedQualification.test.ts` Test 1.
- **Zero Residual Secrets:** `protected_token_payload` is explicitly cleared (`NULL`) on provider accept (`store_outbox_provider_accepted`), expiry, permanent failure, cancellation, or invitation acceptance.

---

## 2. Concurrency, Leases, Timeouts & Cancellations

1. **Worker Claiming (`claim_email_outbox_jobs_v2`):**
   - Uses `FOR UPDATE SKIP LOCKED` across up to 50 jobs per batch so parallel Edge workers never double-claim the same email job.
   - **Lease Expiration (`p_lease_seconds = 300`):** Abandoned `'processing'` rows from crashed workers (`locked_at < now() - 5 minutes`) are automatically reclaimed up to `max_attempts = 5`.
   - **Crashed Worker Post-Send Safety:** If a job already recorded `provider_message_id` prior to worker crash, `outboxProcessor.ts` immediately reconciles status to `'provider_accepted'` & wipes payload **without calling Resend a second time**.
2. **Revoked / Replaced Invitation Cancellation:**
   - Before sending AND during `claim_email_outbox_jobs_v2`, any queued email whose `related_invitation_id` is `revoked`, `accepted`, or `expired` transitions to `'cancelled'` with `protected_token_payload = NULL` and zero provider calls.
3. **Ambiguous Timeout & Provider Idempotency Retention (`86400s`):**
   - Network/timeout aborts record `ambiguous_timeout_at` and preserve the exact same `idempotency_key` across retries (`30s -> 60s -> 120s -> 240s <= 3600s` or `Retry-After`).
   - Once `created_at + idempotencyRetentionSeconds` expires (or next retry would exceed it), the worker halts retries and marks `'failed'` (`IDEMPOTENCY_WINDOW_EXPIRED`) rather than risking duplicate emails outside Resend's idempotency window.
4. **Worker Schedule Verification:**
   - Local `pg_cron` execution is **BLOCKED** locally; Migration 15 includes an exception-safe `cron.schedule('wsg-process-email-outbox', '* * * * *', ...)` hook for Supabase environments with `pg_cron` + `pg_net` enabled, plus documented Edge cron / secret headers (`x-outbox-secret` / `service_role`).
