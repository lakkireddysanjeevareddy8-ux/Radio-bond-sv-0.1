# Phase 10B — Emergency Queue Persistence Report

- **Service:** `app/src/services/PendingEmergencyQueueService.ts` + `app/src/native-android/WSGNativeConfigStore.kt`
- **Retained Fields per Incident:** `eventId`, `deviceId`, `trigger`, `detectedAtIso` (`detectedAtMs`), `classification` (`ACTIVE_EMERGENCY` vs `HISTORICAL_OUTAGE_RECOVERY` >15m), `syncStatus` (`PENDING_SYNC` | `SYNCED` | `AUTH_EXPIRED` | `UNAUTHORIZED_FORBIDDEN`), `attempts`, `nextRetryAtMs`, `serverEventUuid`, and SecureStore-isolated `sensitiveRefKey`.
- **Crash & Outage Safety:**
  - Every queue mutation writes a `WAL` (`wsg_pending_emergencies_wal_<userId>`) before committing `wsg_pending_emergencies_<userId>`.
  - `startupRecovery.ts` explicitly excludes `wsg_pending_emergencies_*` and `wsg_pending_acks_*` from crash-loop cache resets.
  - Capacity pruning evicts `SYNCED` audit rows first, then oldest `HISTORICAL_OUTAGE_RECOVERY` rows, protecting recent `ACTIVE_EMERGENCY` records.
  - Server-side `sync_offline_emergency_event` deduplicates by `(device_id, external_event_id)` and prevents resolved incidents from reopening.
