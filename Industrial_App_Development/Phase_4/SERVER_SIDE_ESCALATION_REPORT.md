# WSG-01 Phase 4 — Server-Side Escalation Architecture Report

## 1. Eliminating Mobile JavaScript Timer Dependency

Previously, `EscalationEngineService.ts` relied on a client-side `setInterval` inside React Native to wait `escalationDelaySeconds` and fire push requests from the owner's phone. If Android Doze suspended JS, the user swiped the app away, or the owner's phone lost cellular/Wi-Fi connectivity, caregiver escalation could never fire.

Phase 4 transfers escalation scheduling and execution to **PostgreSQL (`public.emergency_escalations`) + Edge Function worker (`process-emergency-escalation`)**:

1. **Scheduled Atomically at Ingress:**
   - Inside `ingest_emergency_atomic(...)`, `public.emergency_escalations` is inserted in the same DB transaction using owner `emergency_settings` (`automatic_escalation_enabled`, `escalation_delay_seconds` bounded `10..300s`, `escalation_strategy`).
   - Test emergencies (`is_test = true`) are isolated (`status = 'isolated_test'`).
2. **Server Worker Execution (`process-emergency-escalation/index.ts`):**
   - Protected by `OUTBOX_WORKER_SECRET` / `SERVICE_ROLE_KEY`.
   - Calls `claim_due_emergency_escalations(...)` (`FOR UPDATE SKIP LOCKED` + crash-recoverable `45s` lease).
   - Verifies live incident state (halts cleanly if `ACKNOWLEDGED`, `RESPONDING`, `RESOLVED`, or `CANCELLED`) and owner settings (`disabled` if owner disabled auto-escalation).
   - Advances `lifecycle_state` to `ESCALATING`, queries **active** `device_caregivers`, enqueues escalation outbox notifications, and advances `current_step` / `next_escalation_at` up to `max_steps` (`3`).
3. **Caregiver Acknowledgement Halt:**
   - `acknowledge_emergency_synchronized(...)` immediately transitions matching `'scheduled'` / `'escalating'` rows to `'halted_acknowledged'` so no further unattended escalation steps fire while safety response is underway.
4. **Mobile Foreground Client (`EscalationEngineService.ts`):**
   - For all server-backed UUID emergencies, `startEscalation()` polls `get_emergency_monitoring_details` to display true server `next_escalation_at` countdown cleanly and **never** attempts client-only caregiver push fan-out when backed by PostgreSQL.
