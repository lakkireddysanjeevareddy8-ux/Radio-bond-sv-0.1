# WSG-01 Phase 6 — Synchronized Acknowledgement & Offline Queue Report

**Native Module:** `app/src/native-android/WSGNativeAckSync.kt` + `app/src/native-android/WSGNotificationActionReceiver.kt`  
**JavaScript Coordinator:** `app/src/services/PendingAckQueueService.ts` + `app/src/services/DeviceCommunicationService.ts`  
**Backend RPC:** `public.acknowledge_emergency_synchronized(p_event_id, p_action, p_actor_name)` (Phase 4/5 hardened)

---

## 1. Security Invariants Verified

1. **Zero Embedded `service_role` Credentials:** Neither Kotlin nor TypeScript contains any Supabase `service_role` secret. Native `WSGNativeAckSync` authenticates strictly with the signed-in user's Supabase JWT + `EXPO_PUBLIC_SUPABASE_ANON_KEY`, verified automatically in Jest test 4 of [phase6AndroidBackgroundReliability.test.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/__tests__/phase6AndroidBackgroundReliability.test.ts).
2. **Backend Authorization & State Isolation:** Submitting an acknowledgement calls `acknowledge_emergency_synchronized`, which verifies active device ownership or `device_caregivers.can_acknowledge = true` in PostgreSQL via `wsg_internal.authorized_lifecycle_updates`, updates `emergency_events.lifecycle_state` to `RESPONDING`/`ACKNOWLEDGED`, halts unattended server escalation cleanly, and sets `physical_alarm_silenced: false`.
3. **Revoked / Expired Account Blocking:**
   - **HTTP `401` / expired JWT (`AUTH_EXPIRED`):** Marks submission `AUTH_EXPIRED` and asks the user to re-authenticate; never spoofs acknowledgement.
   - **HTTP `403` / PostgreSQL `42501` (`UNAUTHORIZED_FORBIDDEN`):** Immediately purges the item from the pending queue so a revoked caregiver cannot keep retrying an unauthorized write.
4. **Cross-User Isolation:** Pending offline queues in both Android `SharedPreferences` (`userId` check on every queue item) and AsyncStorage (`wsg_pending_acks_<userId>`) are wiped cleanly on logout/account switch (`clearSessionAndArmedState` / `clearForUser`).

---

## 2. Offline Persistence & Family Synchronization Flow

- **When Online:** Tapping **ACKNOWLEDGE** on `EmergencyAlertActivity` or on the heads-up/lock-screen notification executes `acknowledge_emergency_synchronized` directly over HTTPS -> displays `"ACKNOWLEDGED & SYNCED"` -> updates other family phones via Supabase Realtime / Phase 4 monitoring queries.
- **When Offline / Network Error (`PENDING_SYNC`):** Persists the `PendingAckEntry` natively (`WSGNativeConfigStore`) or in JS (`PendingAckQueueService`) and displays explicit `"QUEUED OFFLINE (PENDING SYNC)"` status without claiming server confirmation.
- **Automatic Retry:** Both `WSGConnectedDeviceService.recoverMonitoring` and `ConnectionManager` (`AppState === 'active'`) + `App.tsx` startup flush queued pending entries once authenticated network connectivity returns.
- **UUID Lookup:** If BLE delivered a hardware `external_event_id` (`emg_...`) rather than a Supabase UUID, both `WSGNativeAckSync` and `PendingAckQueueService` query `emergency_events?external_event_id=eq...` first before invoking the UUID RPC.
