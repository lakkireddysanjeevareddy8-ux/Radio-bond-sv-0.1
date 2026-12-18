# WSG-01 Phase 2B Rollback Plan

**Phase 2B Rollback SQL:** [`docs/migrations/13_phase2b_security_and_family_sharing_prep_rollback.sql`](../../docs/migrations/13_phase2b_security_and_family_sharing_prep_rollback.sql)  
**Full Phase 2A+2B Rollback SQL:** Run Migration `13` rollback first, then [`docs/migrations/12_phase2a_security_and_ingress_rollback.sql`](../../docs/migrations/12_phase2a_security_and_ingress_rollback.sql).  
**Git Branch Isolation:** `phase-2b-backend-validation` can revert cleanly to Phase 2A checkpoint `5a8b24c` (`phase-2a-backend-security`) or baseline `65dfa90` (`main`).

---

## 1. Rollback Scope & Limitations (Honest Disclosure)

- **Migration 13 Rollback (`13_phase2b_security_and_family_sharing_prep_rollback.sql`):**
  - Drops the 5 `BEFORE UPDATE` column-guard triggers, trigger functions, `rotate_device_secret`, `accept_contact_invitation_atomic`, `emergency_notification_outbox`, `device_caregiver_invitations`, and `device_caregivers`.
  - **Preserves** all historical `devices`, `emergencies`, `emergency_events`, `trusted_contacts`, `emergency_contacts`, `contact_invitations`, `audit_logs`, and `device_secrets` rows (and leaves `devices.owner_user_id/room/updated_at` safely in place).
  - **Rollback Limitation #1 (Unclaimed Quarantined Tokens in Migration 12):** If reverting all the way back past Migration `12` (`12_..._rollback.sql`), `public.devices.device_token` is restored for **claimed owned devices** from `public.device_secrets`; any unowned/orphaned tokens that had only SHA-256 hashes moved to `device_secrets_quarantine` cannot regenerate plaintext tokens (devices must re-pair if orphaned prior to Phase 2A).
  - **Rollback Limitation #2 (New Phase 2B Data Loss on Table Drop):** If Phase 3/staging users already created unified invitations in `device_caregiver_invitations` or queued retries in `emergency_notification_outbox`, dropping those Phase 2B tables discards rows in those two new tables specifically. Take a `pg_dump` before rolling back if staging already contains active retry queue data.
  - **Rollback Limitation #3 (RLS Policy Parity):** Reverting triggers in `13` removes `BEFORE UPDATE` field immutability checks; ensure Edge Functions & RLS policies match the reverted schema revision so no window exists where old triggers are absent while newer client expectations assume them.
