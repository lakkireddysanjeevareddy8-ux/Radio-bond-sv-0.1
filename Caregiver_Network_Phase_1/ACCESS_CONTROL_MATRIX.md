# WSG-01 Caregiver Network Phase 1 — Access Control Matrix

| Capability | OWNER | CAREGIVER (Responder) | CAREGIVER (Viewer) | Unrelated User |
|---|---|---|---|---|
| View device status & health | Yes | Yes (shared only) | Yes (shared only) | Denied (RLS) |
| View emergency history | Yes | Yes (shared only) | Yes (shared only) | Denied (RLS) |
| Acknowledge emergencies | Yes | Yes | No | Denied (RLS) |
| Change hardware / Wi-Fi / thresholds | Yes | Denied | Denied | Denied |
| Read `device_secrets` / pairing token | Yes (RPC) | Denied | Denied | Denied |
| Invite / revoke caregivers | Yes | Denied | Denied | Denied |
| Transfer or delete device | Yes | Denied | Denied | Denied |
| Accept / decline own pending invite | N/A | Yes (verified email) | Yes (verified email) | Denied (`FORBIDDEN`) |
| Leave caregiver relationship | N/A | Yes (`leave_caregiver_relationship_atomic`) | Yes (`leave_caregiver_relationship_atomic`) | Denied |

All permissions are enforced at PostgreSQL RLS and `SECURITY DEFINER` RPC / Edge Function boundaries, never solely by UI state.
