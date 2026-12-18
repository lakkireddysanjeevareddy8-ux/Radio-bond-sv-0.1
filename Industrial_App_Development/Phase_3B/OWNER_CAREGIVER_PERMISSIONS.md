# WSG-01 Phase 3B — Owner & Caregiver Permissions Matrix

## 1. Permission Model Overview

Permissions are strictly device-scoped and enforced at the PostgreSQL, Edge Function, and mobile UI levels.

| Capability | Verified Owner (`devices.owner_user_id`) | Caregiver — `responder` | Caregiver — `viewer` | Unrelated / Revoked User |
|---|---|---|---|---|
| View owned devices (`My Devices`) | Yes | No | No | No |
| View authorized `Shared Devices` telemetry & battery | N/A (Owner tab) | Yes (`can_view_telemetry`) | Yes (`can_view_telemetry`) | Denied |
| View `emergency_events` history (`is_test = false`) | Yes (All incl. test) | Yes (`is_test = false` only) | Yes (`is_test = false` only) | Denied |
| Receive real emergency push alerts | Yes | Yes | Yes | Denied |
| Receive owner's local BLE / test emergencies (`is_test = true`) | Yes | No | No | Denied |
| Receive explicit Owner-sent Caregiver Test Alert (`send-caregiver-test-alert`) | Owner-triggered | Yes (Labelled `[TEST]`) | Yes (Labelled `[TEST]`) | Denied |
| Acknowledge emergency / mark `responding` | Yes | Yes (`can_acknowledge = true`) | Denied (UI & RPC enforced) | Denied |
| Resolve / Cancel / Silence physical alarm | Yes | **Denied (Owner / Physical Device Only)** | **Denied** | **Denied** |
| Invite / Resend / Revoke caregivers (`ManageTrustedContactsScreen`) | Yes | **Denied** | **Denied** | **Denied** |
| Send Caregiver Test Alert (`send-caregiver-test-alert`) | Yes | **Denied (`403`)** | **Denied (`403`)** | **Denied (`403`)** |
| Access `device_secrets`, change Wi-Fi, change thresholds, transfer/delete device | Yes (`device_secrets` via owner RPC only) | **Denied** | **Denied** | **Denied** |

---

## 2. Backend Safety Guards Enforced in Migration 16

1. **RLS on `emergency_acknowledgements`:**
   - Caregivers may only `INSERT` when `actor_user_id = auth.uid()`, `ee.is_test = false`, `action IN ('acknowledged', 'responding')`, `dc.status = 'active'`, and `dc.can_acknowledge = true`.
   - Caregivers can never insert `'resolved'` or `'cancelled'`.
2. **Synchronized RPC (`acknowledge_emergency_synchronized`):**
   - Explicitly raises `FORBIDDEN` if a caregiver attempts `'resolved'` or `'cancelled'`, or lacks `can_acknowledge = true`.
   - Explicitly returns `physical_alarm_silenced: false` to reflect that caregiver acknowledgements update mobile/cloud responder status without muting physical ESP32 audio.
3. **Owner-Only Family Overview (`get_device_family_overview`):**
   - Explicitly verifies `EXISTS (SELECT 1 FROM public.devices d WHERE d.id = v_clean_id AND d.owner_user_id = auth.uid())` and raises `FORBIDDEN` for non-owners.
4. **UI Restrictions (`DevicesScreen.tsx`, `EmergencyScreen.tsx`, `ManageTrustedContactsScreen.tsx`):**
   - When `activeDevice.isShared` is true, Bluetooth configuration actions (`Configure`, `Rename`, `Disconnect`, `Retry`) are hidden in `DevicesScreen.tsx`, invite/test-alert controls are hidden in `ManageTrustedContactsScreen.tsx`, and `EmergencyScreen.tsx` renders only caregiver-safe actions (`I'M RESPONDING (ACKNOWLEDGE)`, `CALL OWNER`, and `VIEW LOCATION ON MAP` if shared).
