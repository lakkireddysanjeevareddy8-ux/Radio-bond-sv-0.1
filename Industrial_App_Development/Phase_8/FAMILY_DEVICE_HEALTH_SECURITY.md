# WSG-01 Family Device Health Security & Tenant Isolation Report

**Database Migration:** `docs/migrations/21_phase8_device_health_history.sql`  
**Table & RPCs:** `public.device_health_history`, `record_device_health_history(...)`, `get_device_health_history(...)`

---

## 1. Access Control Model (Owners vs. Caregivers vs. Revoked/Unrelated)

| Capability | Device Owner | Active Caregiver (`can_view_telemetry = true`) | Revoked / Unrelated / `anon` |
| :--- | :--- | :--- | :--- |
| **Remote Cloud Health Snapshot** (`get_device_connectivity_snapshot`) | Allowed (`can_provision: true`) | Allowed (`can_provision: false`) | Denied (`SQLSTATE 42501`) |
| **Record Device Health Transitions** (`record_device_health_history`) | Allowed (owner-only) | Denied (`SQLSTATE 42501`) | Denied (`SQLSTATE 42501`) |
| **Read Device Health History** (`get_device_health_history`) | Allowed (`can_record: true`) | Allowed (`can_record: false`, sanitized) | Denied (`SQLSTATE 42501`) |
| **Direct SQL INSERT/UPDATE on `device_health_history`** | Revoked from `PUBLIC`, `anon`, `authenticated` | Revoked | Revoked |

---

## 2. Freshness & Secret Scrubbing Guarantees

- Both `get_device_connectivity_snapshot` (`is_stale`, `heartbeat_age_seconds`) and `DeviceHealthService.fetchHealthHistory` (`isCachedOnly`, `freshnessAt`, `isCached`) distinguish live cloud records from offline local cache.
- `record_device_health_history()` strips sensitive keys (`token`, `device_token`, `password`, `wifi_password`, `push_token`, `jwt`, `access_token`) at the PostgreSQL layer using `-` JSONB operator before insertion.
- Caregiver revocation immediately terminates both `device_health_history` RLS `SELECT` access and `get_device_connectivity_snapshot` RPC authorization.
