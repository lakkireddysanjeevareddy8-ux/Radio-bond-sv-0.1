# WSG-01 Persistent Emergency Event Outbox Design

**Primary Service:** `app/src/services/PendingEmergencyQueueService.ts`  
**Native Capture Buffer:** `app/src/native-android/WSGNativeConfigStore.kt` + `WSGForegroundServiceModule.kt`  
**Database Synchronizer:** `public.sync_offline_emergency_event(...)` (`docs/migrations/20_phase7_offline_reliability.sql`)

---

## 1. Account-Scoped Persistence & Cross-Tenant Isolation

- Every outbox key (`wsg_pending_emergencies_<userId>` and `wsg_pending_emergencies_wal_<userId>`) is strictly partitioned by `user.id`.
- `getQueue(uid)` filters `item.userId === uid`, preventing User B from inspecting or replaying User A's cached offline emergencies after sign-out/account switching.
- Server-side `sync_offline_emergency_event()` executes with `SECURITY DEFINER`, rejects `anon` (`42501`), and asserts `devices.owner_user_id = auth.uid()` before accepting offline emergencies—blocking unrelated accounts and non-owner caregivers from forging device incidents.
- Sensitive payload fields (`deviceName`, `room`, GPS `locationLat`/`locationLng`, `metadata`) are stored separately via `expo-secure-store` (`wsg_emg_sec_<uid>_<eventId>`, `AFTER_FIRST_UNLOCK`) when available on native hardware, keeping non-sensitive scheduling metadata segregated.

---

## 2. Crash-Safe Transaction-Style Write-Ahead Log (WAL)

1. All mutations for a `userId` execute sequentially through an in-process per-user promise lock (`serializeUserWrite`) so overlapping BLE bursts never overwrite concurrent state updates.
2. `commitQueueWal(userId, items)` persists the full target snapshot to `wsg_pending_emergencies_wal_<userId>` first, writes `wsg_pending_emergencies_<userId>`, and deletes the WAL key afterward.
3. On application startup or any `getQueue()`, `recoverWalIfPresent(userId)` checks whether an uncommitted WAL exists (indicating process death mid-write), merges entries safely preserving higher attempt counts / synced confirmations, commits cleanly, and clears the WAL.

---

## 3. Queue Capacity, Storage Exhaustion & Retention Policy

Defined explicitly in `EMERGENCY_OUTBOX_LIMITS`:
- **Maximum Total Queue Entries:** `100` items
- **Active Emergency Reserve:** `75` slots
- **Synced Audit Retention:** `24 hours` (`86,400,000 ms`)
- **Outage Historical Cutoff:** `15 minutes` (`900,000 ms`)

### Exhaustion & Pruning Order (Never Silently Drops Active Alerts)
1. Evict `SYNCED` entries older than 24 hours (deleting associated `SecureStore` sensitive blobs cleanly).
2. If queue size still exceeds `100`, evict oldest `SYNCED` audit items first.
3. Only if >100 unsynced items accumulate during an extended multi-day outage, trim the oldest **`HISTORICAL_OUTAGE_RECOVERY`** items and increment `droppedHistoricalCount` surfaced in `getQueueHealth()`—**never** dropping recent unsynced active emergencies to make space for old logs.
4. On storage quota `catch`, `storageExhausted` is flagged in `getQueueHealth()` and `SYNCED` history is stripped immediately so unsynced alerts write safely.

---

## 4. Exponential Retry Backoff, Jitter & Active vs Historical Recovery

- **Backoff Formula:** `min(300_000 ms, 2_000 ms * 2^attempts) * random([0.8, 1.0])` (2s -> 4s -> 8s -> ... capped at 5 minutes with up to 20% negative jitter).
- **Idempotent Cloud Sync:** Calls `sync_offline_emergency_event(...)` scoped strictly by `(device_id, external_event_id)`. Retries after HTTP timeouts or partial disconnects return `{ duplicate: true, event_uuid }` cleanly without creating duplicate incidents.
- **Active vs Long-Outage Historical Classification:**
  - `detectedAt` within **15 minutes** of server confirmation -> `ACTIVE_EMERGENCY`: enters active live dispatch, caregiver outbox notification, and server escalation pipeline.
  - `detectedAt` older than **15 minutes** -> `HISTORICAL_OUTAGE_RECOVERY`: persisted into `emergency_events`, `emergencies`, and `emergency_lifecycle_audit` with preserved original `detected_at`, `server_received_at`, `outage_recovery_lag_sec`, and `status = 'resolved'` (zero fake delayed siren/push storm).
