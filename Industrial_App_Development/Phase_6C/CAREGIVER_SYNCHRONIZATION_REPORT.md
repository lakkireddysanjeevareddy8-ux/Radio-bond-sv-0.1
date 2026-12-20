# WSG-01 Family Caregiver Synchronization & Tenant Security Report

**Phase:** 6C — Live Emergency Notification Integration  
**CI Qualification Run (Backend & DB):** Run `50603934152` (`ec44b65d63aad18a1f53908ccf765052b0c08513`)  
**pgTAP Security Assertions Passed:** `80 / 80` (`supabase/tests/rls_security.pgtap.sql`)

---

## 1. End-to-End Caregiver Workflow Verified Against Live Supabase Stack

All scenarios below executed and passed against isolated PostgreSQL + Deno Edge Functions in CI run `50603934152`:

1. **Invitation Issuance & Access Isolation:**
   - Unrelated `Owner B` attempting `POST /functions/v1/create-caregiver-invitation` for `Owner A`'s device is rejected (`403`).
   - `Owner A` creates a device-scoped responder invitation atomically (`POST /functions/v1/create-caregiver-invitation`).
   - `GET /functions/v1/accept-caregiver-invitation?token=...` returns `405 Method Not Allowed` so link prefetchers and email security scanners cannot accidentally consume invitations.
2. **Bluetooth-Free Remote Acceptance:**
   - Authenticated `Caregiver` (verified email identity, no BLE link or owner credentials) accepts via `POST /functions/v1/accept-caregiver-invitation`.
   - `Caregiver` calling `get_my_shared_devices()` sees `Owner A`'s device immediately (`1` shared row).
   - Matching unlinked email records (`trusted_contacts` with `contact_user_id IS NULL`) yield `0` rows until explicit authenticated verification.
3. **Emergency Fan-Out Isolation (`emergency_notification_outbox`):**
   - Upon authenticated device emergency ingress (`x-device-token`), `ingest_emergency_atomic()` creates durable notification jobs scoped strictly to `Owner A` and the accepted `Caregiver`.
   - Unrelated `Owner B` and previously revoked caregivers receive **0** notification jobs.
4. **Synchronized Cross-Phone Acknowledgement:**
   - `Caregiver` calls `acknowledge_emergency_synchronized(p_event_id, 'responding', 'Phase6C Responder')`.
   - Incident transitions cleanly (`lifecycle_state = 'RESPONDING'`), `Owner A`'s `get_emergency_monitoring_details` immediately displays `responding_actor_name = 'Phase6C Responder'` with all push tokens stripped, server escalation halts (`halted_acknowledged`), **and `physical_alarm_silenced` remains `false`** so physical safety buzzers are never silenced remotely.
5. **Privilege Escalation Prevention & Instant Revocation:**
   - Direct SQL `UPDATE` by caregivers attempting to alter `owner_user_id`, `device_id`, or lifecycle state outside authorized RPCs throws `SQLSTATE 42501` even if `wsg.allow_lifecycle_transition` GUC is forged.
   - `POST /functions/v1/revoke-caregiver-access` immediately revokes active membership; subsequent emergency ingress queues **0** notification jobs for the revoked caregiver.

---

## 2. Email Invitation Note

Verified custom DNS sending (`SPF`/`DKIM`/`DMARC`) + live Resend mail delivery remain intentionally pending external domain configuration so no synthetic or unverified production emails are transmitted. Existing `email_outbox` lease recovery and signed `resend-webhook` (Svix HMAC) pipelines continue to pass inside Deno + HTTP integration tests.
