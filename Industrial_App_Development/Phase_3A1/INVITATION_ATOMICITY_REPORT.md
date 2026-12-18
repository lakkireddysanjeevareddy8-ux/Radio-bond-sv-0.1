# Phase 3A.1 — Invitation Atomicity & Concurrency Report

**Migration:** [15_phase3a1_integrated_qualification.sql](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/docs/migrations/15_phase3a1_integrated_qualification.sql)  
**Test Evidence:** [phase3a1IntegratedQualification.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/phase3a1IntegratedQualification.test.ts) (Mocked DB **PASS**); `pgTAP` assertions 40–44 (**BLOCKED Locally**).

---

## 1. Non-Atomic Flaws Found in Phase 3A & Closed in Phase 3A.1

| Operation | Phase 3A Vulnerability (Separate REST Calls) | Phase 3A.1 Atomic Fix (`15_phase3a1_integrated_qualification.sql`) |
|---|---|---|
| **Create Invite + Enqueue Email** | `create-caregiver-invitation` expired old invites, inserted new invite, then inserted `email_outbox` in separate HTTP calls; partial failure orphaned dead pending invites. | `create_caregiver_invitation_atomic(...)` locks device `FOR SHARE`, checks cooldown `FOR UPDATE`, expires prior pending invites, cancels their unsent `email_outbox` rows, inserts new invite + encrypted outbox job in **1 transaction**. |
| **Resend + Token Rotation** | `resend-caregiver-invitation` updated `token_sha256` before inserting `email_outbox`; outbox failure left token rotated without any email queued! | `resend_caregiver_invitation_atomic(...)` locks invite `FOR UPDATE`, enforces owner/status/cooldown/`resend_count < 5`, rotates hash, cancels prior unsent jobs (`cancelled`), and inserts replacement outbox row in **1 transaction**. *(Mock fallback also restores `token_sha256` on simulated outbox failure — verified by Test 3).* |
| **Accept + Activate Caregiver** | `accept-caregiver-invitation` updated invite to `accepted` before upserting `device_caregivers`; crash between steps left invite consumed with **zero caregiver access**. | `accept_caregiver_invitation_v2_atomic(...)` locks invite `FOR UPDATE`, checks verified matching email/expiry/`pending`, marks `accepted`, scrubs `email_outbox` tokens, and upserts active `device_caregivers` inside **1 transaction**. Concurrent double-accepts return `409`. |
| **Revoke + Cleanup** | `revoke-caregiver-access` issued separate REST updates; failed partial call or legacy `trusted_contacts` left revoked user able to query devices or retain queued email payloads. | `revoke_caregiver_access_atomic(...)` revokes invitation, cancels unsent `email_outbox` rows (clearing payloads), sets `device_caregivers.status = 'revoked'`, deactivates `device_push_tokens`, and revokes matching `trusted_contacts` inside **1 transaction**. |

---

## 2. Simulated Failure Tests Verified

- **Jest Failure Injection (`phase3a1IntegratedQualification.test.ts` Test 3):** Simulated `email_outbox` insert failure during resend; verified HTTP `500` returned and `token_sha256` restored cleanly to original hash (`original_sha256_hash_value`).
- **Concurrent Accept Test (`phase3aEmailInfrastructure.test.ts` Test 4):** Concurrent `Promise.all` accept calls -> `[200, 409]` with exactly 1 active `device_caregivers` row.
