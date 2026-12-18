# WSG-01 Phase 3A Implementation Report — Transactional Email & Secure Caregiver Invitations

**Branch:** `phase-3a-email-infrastructure` (branched from local Phase 2B checkpoint `abb4ac6`)  
**Status:** **Implemented Locally — Live Resend API, Custom SMTP, DNS Verification & Production Deployment Not Yet Executed**  
**Safety Guarantee:** No Resend API keys, SMTP passwords, or webhook secrets are committed anywhere in the repository; no live emails were sent; no migrations or Edge Functions were deployed.

---

## 1. Summary of Architecture Delivered

1. **Provider-Independent Email Abstraction & Resend Adapter** ([`supabase/functions/_shared/email/`](../../supabase/functions/_shared/email/))
   - `types.ts`: Provider interface (`EmailProvider`, `SendEmailRequest`, `SendEmailResult`) decoupling application logic from Resend.
   - `resendProvider.ts`: Calls `POST https://api.resend.com/emails` with `Idempotency-Key`, `AbortController` timeouts (`ambiguous_timeout`), structured error classification (`quota_exhausted`, `rate_limited`, `provider_outage`, `invalid_request`, `unauthorized_provider`), plus constant-time Svix HMAC-SHA256 webhook signature verification (`verifyResendWebhookSignature`) with 5-minute replay tolerance.
   - `templates.ts`: Escaped (`escapeHtml`), WCAG-accessible responsive HTML and plain-text templates for caregiver invitations (`renderCaregiverInvitationEmail`) and Supabase Auth Custom SMTP emails (`renderSupabaseAuthEmailTemplate`).
   - `cryptoTokens.ts`: Cryptographically random 32-byte URL-safe single-use token generation (`crypto.getRandomValues`), SHA-256 hashing, AES-GCM short-lived outbox payload sealing (`sealTokenPayload`/`unsealTokenPayload`), and PII-safe email masking (`maskEmail`).
   - `outboxProcessor.ts`: Bounded exponential backoff (`30s -> 60s -> 120s -> 240s ... <= 3600s` + `Retry-After` support), expiration enforcement, idempotency-key preservation across retries, and immediate scrubbing (`protected_token_payload = NULL`) once sent, expired, or permanently failed.

2. **Database Schema & Atomic Worker RPCs** ([`14_phase3a_email_outbox_and_caregiver_invites.sql`](../../docs/migrations/14_phase3a_email_outbox_and_caregiver_invites.sql))
   - Extends `device_caregiver_invitations` with 24-hour default expiration, `cooldown_until`, `resend_count`, `last_sent_at`, and `accepted_user_id`.
   - Creates `public.email_outbox`, `public.email_webhook_events` (`UNIQUE(provider, svix_id)`), and `public.email_rate_limits` locked strictly to `service_role`.
   - Adds `claim_email_outbox_jobs` (`FOR UPDATE SKIP LOCKED`), `apply_resend_webhook_event` (deduplication + monotonic out-of-order guard), and sanitized owner RPC `get_owner_device_invitations` (exposes invitation status and email delivery state separately without token hashes or secrets).
   - Includes full transactional rollback script ([`14_phase3a_email_outbox_and_caregiver_invites_rollback.sql`](../../docs/migrations/14_phase3a_email_outbox_and_caregiver_invites_rollback.sql)).

3. **Server-Side Edge Functions** (`supabase/functions/`)
   - `create-caregiver-invitation`: Owner auth check, rate limit + cooldown check, anti-enumeration response, 32-byte token hash generation, outbox enqueue, and immediate dispatch attempt.
   - `resend-caregiver-invitation`: Owner auth check, 60-second cooldown (`429 RESEND_COOLDOWN_ACTIVE`), 5-resend cap, token rotation (superseding prior token immediately), and outbox delivery.
   - `process-email-outbox`: Secured by `service_role` / `OUTBOX_WORKER_SECRET` for scheduled retry processing.
   - `accept-caregiver-invitation`: Requires verified email identity, validates 24h TTL + recipient email match + atomic single-use `status = 'pending'` update (prevents concurrent double-accept `409`), wipes residual outbox payload, and grants `device_caregivers` access without Bluetooth pairing.
   - `revoke-caregiver-access`: Revokes pending invite or active caregiver and deactivates push tokens for `(device_id, caregiver_user_id)`.
   - `resend-webhook`: Verifies Svix HMAC signature, deduplicates events, and applies monotonic out-of-order updates without affecting caregiver access state.

4. **Mobile Integration**
   - `app/app.json` (`scheme: "wsg01"`), `app/src/types/index.ts`, `app/src/services/CaregiverInvitationService.ts`, `app/src/store/useTrustedContactStore.ts`, `app/src/screens/ManageTrustedContactsScreen.tsx` (owner email delivery monitoring + separate invite status + Resend button with cooldown + code redemption), `app/src/navigation/AppNavigator.tsx` (`wsg01://invite?token=...` deep-link handler), and `app/src/screens/SignInScreen.tsx` (auto-redeem pending invitation after sign-in/signup OTP verification).
