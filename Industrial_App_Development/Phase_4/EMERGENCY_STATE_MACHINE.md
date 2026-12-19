# WSG-01 Phase 4 — Server-Authoritative Emergency State Machine

## 1. Incident Lifecycle States (`emergency_events.lifecycle_state`)

Migration 17 (`docs/migrations/17_phase4_emergency_delivery_escalation.sql`) enforces a 10-state incident lifecycle stored authoritatively in PostgreSQL and tracked via append-only rows in `public.emergency_lifecycle_audit`:

| State | Meaning | Backward-Compatible `status` Mapping |
|---|---|---|
| `DETECTED` | Hardware or voice trigger originated | `detected` |
| `PERSISTED` | Authenticated & persisted atomically to PostgreSQL | `active` |
| `NOTIFICATION_QUEUED` | One or more recipient jobs enqueued into `emergency_notification_outbox` | `active` |
| `DISPATCHING` | Edge worker actively attempting notification transport | `active` |
| `AWAITING_ACKNOWLEDGEMENT` | Initial push attempt dispatched/queued; waiting for authorized responder | `active` |
| `ACKNOWLEDGED` | Owner or authorized responder confirmed awareness | `acknowledged` |
| `RESPONDING` | Caregiver/owner actively attending incident; unattended escalation halted | `responding` (owner) / `acknowledged` (trigger-safe) |
| `ESCALATING` | Escalation timer elapsed without acknowledgement; escalation tier triggered | `escalating` |
| `RESOLVED` | Verified safe / closed by authorized owner (`terminal`) | `resolved` |
| `CANCELLED` | False alarm / cancelled by authorized owner (`terminal`) | `cancelled` |

---

## 2. Enforced Transition Rules (`transition_emergency_lifecycle`)

All server workers transition state using `public.transition_emergency_lifecycle(...)` under a `FOR UPDATE` row lock:
- Forward progression (`DETECTED -> PERSISTED -> NOTIFICATION_QUEUED -> DISPATCHING -> AWAITING_ACKNOWLEDGEMENT -> ESCALATING / ACKNOWLEDGED / RESPONDING -> RESOLVED / CANCELLED`) is allowed.
- Same-state re-application is idempotent (`idempotent: true`).
- **Terminal Guard:** Once `lifecycle_state IN ('RESOLVED', 'CANCELLED')`, stale workers, delayed retries, or replays requesting `ESCALATING`, `DISPATCHING`, or `ACKNOWLEDGED` are rejected with `INVALID_STATE_TRANSITION`.
- **Caregiver Separation:** In `acknowledge_emergency_synchronized(...)`, caregiver actions are restricted strictly to `'acknowledged'` or `'responding'`, advancing `lifecycle_state` to `ACKNOWLEDGED` / `RESPONDING` and halting unattended escalation without allowing `'resolved'`/`'cancelled'` and always returning `physical_alarm_silenced: false`.
