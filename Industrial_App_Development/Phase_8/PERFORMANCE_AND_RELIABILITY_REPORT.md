# WSG-01 Phase 8 Performance, Throttling & Reliability Report

---

## 1. Database Write Protection & Storage Bounds

To prevent noisy BLE heartbeats or rapid UI re-renders from overloading Supabase:
- **Transition-Only Persistence:** `DeviceHealthService.recordTransitionIfNeeded()` emits `record_device_health_history` RPC writes **only** when `healthState`, opened faults, or recovered faults actually change—never on routine healthy 30-second heartbeats.
- **5-Second Per-Fault Cooldown & Server Throttle:** Both client cooldown (`faultNotifyCooldownMs`) and PostgreSQL `record_device_health_history()` (`created_at >= v_now - interval '5 seconds'`) suppress duplicate rapid fault writes (`throttled: true`).
- **Bounded Cloud Retention:** `record_device_health_history()` prunes rows beyond the newest `200` entries per `device_id`, preventing unbounded table growth on multi-month deployments.
- **Bounded Local Cache:** Offline health history stored per `(userId, deviceId)` caps at `100` entries cleanly.

---

## 2. Emergency Priority & Resilience Under Edge Conditions

- **Zero Interference with Emergencies:** Diagnostic full-suite actions abort before actuator/radar writes whenever `activeEmergency.status === 'ACTIVE'`; offline emergency outbox (`PendingEmergencyQueueService`) remains strictly separated from non-critical diagnostic telemetry.
- **Malformed & Missing Telemetry:** Non-finite numbers (`NaN`, `Infinity`) and omitted fields never coerce to `0` or fake healthy defaults (`Unavailable` / `Not Supported`).
- **Offline History Access:** When Supabase RPC is unavailable, `fetchHealthHistory()` returns cached entries explicitly marked `{ isCachedOnly: true, isCached: true }` so historical diagnostics are clearly labeled as offline cache.
