# WSG-01 Phase 3A Caregiver Invitation Security Model

## 1. Threat Mitigations Verified

| Threat Vector | Mitigation Implemented | Verification Location |
| :--- | :--- | :--- |
| **Token Extraction From Database** | Only `token_sha256` is stored in `device_caregiver_invitations`. Short-lived `protected_token_payload` in server-only `email_outbox` (`REVOKE ALL FROM PUBLIC, anon, authenticated`) is AES-GCM sealed (`EMAIL_TOKEN_ENCRYPTION_KEY`) and set to `NULL` immediately upon provider acceptance, expiry, acceptance, or permanent failure. | `Migration 14`, `cryptoTokens.ts`, `outboxProcessor.ts`, `phase3aEmailInfrastructure.test.ts` |
| **Brute-Force / Guessable Tokens** | `generateSingleUseToken(32)` generates 256 bits (`crypto.getRandomValues`) compared via `SHA-256` hash lookup. | `cryptoTokens.ts`, `accept-caregiver-invitation` |
| **Expired / Replayed / Concurrent Double-Accept** | Default 24h TTL (`expires_at`); atomic `UPDATE ... WHERE status = 'pending'` in `accept-caregiver-invitation` guarantees concurrent acceptance fails closed with `409 INVITATION_ALREADY_CONSUMED`. | `accept-caregiver-invitation/index.ts`, Test 4 & Test 5 |
| **Account / Email Substitution** | Requires valid JWT with confirmed email (`email_confirmed_at` / verified email) strictly matching `lower(invitee_email) === lower(caller.email)` (`403 EMAIL_MISMATCH` otherwise). | `accept-caregiver-invitation/index.ts`, Test 4 |
| **Email Enumeration** | `create-caregiver-invitation` never queries or reveals whether `invitee_email` exists in `auth.users`; returns identical neutral response for existing and brand-new accounts. | `create-caregiver-invitation/index.ts`, Test 4 |
| **Spam / Invite Abuse / Resend Floods** | `email_rate_limits` enforces `10/min` and `30/day` per owner; per-invitation `60s` resend cooldown (`429 RESEND_COOLDOWN_ACTIVE`) + max `5` resends; resend rotates `token_sha256` so old tokens immediately stop working. | `create-caregiver-invitation`, `resend-caregiver-invitation`, Test 4 |
| **Cross-Tenant / Caregiver Escalation** | Both `create-caregiver-invitation`, `resend-caregiver-invitation`, `revoke-caregiver-access`, and `get_owner_device_invitations` verify `devices.owner_user_id === auth.uid()`. Caregivers never gain Bluetooth pairing tokens or owner credentials. | Edge Functions + `Migration 14` RPC |
| **Mobile Credential Leakage** | Mobile app contains ZERO `RESEND_API_KEY`, SMTP passwords, or outbox secrets; deep link `wsg01://invite?token=...` passes raw token strictly once to `accept-caregiver-invitation` without logging it. | `CaregiverInvitationService.ts`, `AppNavigator.tsx` |
