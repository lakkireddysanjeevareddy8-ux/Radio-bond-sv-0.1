# Phase 10C — Fault-Injection Simulation Report

All 7 deterministic fault-injection scenarios are implemented in `app/src/services/__tests__/phase10cFaultInjection.test.ts` (and `phase10bOfflineResilience.test.ts`):
1. **Simultaneous BLE + Internet Outage:** Multiple emergencies retained in `PendingEmergencyQueueService` WAL; `isEmergencyPriorityActive()` activated.
2. **Multiple Rapid Emergencies:** Distinct `eventId`s preserved without silent overwrite.
3. **Duplicate / Expired / Resolved Pushes:** Deduplicated by `eventId`; expired (>30m) and resolved alerts suppressed; `handset_received` receipt recorded only for valid alerts.
4. **Mid-Write App Crash:** Orphaned `wsg_pending_emergencies_wal_<uid>` recovered cleanly on `getQueue()`.
5. **Database & API Outages (429 / 503 / Timeout):** Preserved as `PENDING_SYNC` with bounded jittered backoff.
6. **Corrupted / Stale Cache:** `CORRUPTED_CACHE` recovery sanitizes malformed state while keeping outbox intact.
7. **Account Switching During Emergency Processing:** `SystemRecoveryEngine.resetForAccountSwitch()` + per-user queue isolation prevent cross-account leakage.

*Note:* Executed with mocked Supabase RPC and `expo-notifications` in Jest; physical RF/power tests remain `NOT TESTED`.
