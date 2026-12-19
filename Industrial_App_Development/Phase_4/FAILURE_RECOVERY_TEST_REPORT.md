# WSG-01 Phase 4 — Failure Recovery Test Report

## 1. Verified Automated Failure-Recovery Matrix (`phase4EmergencyDeliveryEscalation.test.ts` & `rls_security.pgtap.sql`)

| Scenario | Enforcement Mechanism | Verification Layer | Outcome |
|---|---|---|---|
| Duplicate emergency events | `(device_id, external_event_id)` DB unique index + `FOR UPDATE` check in `ingest_emergency_atomic` | pgTAP + Phase 2C/4 Jest | PASS |
| Concurrent distinct emergencies | Non-blocking per-event UUID + batch concurrency verified (`N=50`, 0 failures) | Phase 4 Jest + Live HTTP | PASS |
| Duplicate dispatch / concurrent workers | `FOR UPDATE OF o SKIP LOCKED` in `claim_emergency_outbox_jobs` & `claim_due_emergency_escalations` | pgTAP Assertions 60–61 | PASS |
| Worker crash / abandoned lease | `lease_expires_at < p_now` reclaims stalled `'processing'`/`'dispatching'` jobs (`recovered_from_crash = true`) | pgTAP Assertion 61 + Phase 4 Test #1 | PASS |
| Push provider outage (HTTP 503) | Classified `transient_error`, backoff `10s * 2^(n-1)` capped at `300s`, up to `max_attempts=6`, then `dead_letter` | `reconcile_emergency_outbox_attempt` + Test #2 | PASS |
| Invalid push token (`DeviceNotRegistered`) | Immediate `dead_letter` + deactivates token across `notification_devices` & `device_push_tokens` | pgTAP Assertion 62 + Test #1 | PASS |
| Ambiguous network timeout | `AbortController` `8000ms` timeout -> `timeout` classification + retry | `ExpoPushNotificationChannel` Test #2 | PASS |
| Delayed push receipt (`getReceipts`) | `provider_accepted` tickets re-checked; `'ok'` -> `delivery_receipt_ok`; `'error'` -> `invalid_token`/`retrying` | Phase 4 Test #1 | PASS |
| Multiple caregiver / synchronized ACKs | Serialized under `FOR UPDATE` in `acknowledge_emergency_synchronized`; halts escalation without silencing physical siren | Migration 17 + pgTAP Assertion 63 | PASS |
| Caregiver revocation or logout mid-incident | Dispatch-time `authorization_valid` check in `claim_emergency_outbox_jobs` cancels job cleanly | Migration 17 + Test #1 | PASS |
| Owner phone offline / app closed | `ingest_emergency_atomic` schedules `emergency_escalations` atomically in PostgreSQL; `EscalationEngineService` syncs via RPC | Migration 17 + Test #4 | PASS |
| Expired jobs (`>6h` TTL) | `claim_emergency_outbox_jobs` moves past-TTL rows to `'expired'` | Migration 17 | PASS |
| Test-event escalation isolation | `status = 'isolated_test'` + worker halt guard prevents caregiver alerts | Test #1 + Migration 17 | PASS |
| Invalid/stale state transitions | `transition_emergency_lifecycle` rejects `RESOLVED -> ESCALATING` (`INVALID_STATE_TRANSITION`) | pgTAP Assertion 65 + Migration 17 | PASS |
