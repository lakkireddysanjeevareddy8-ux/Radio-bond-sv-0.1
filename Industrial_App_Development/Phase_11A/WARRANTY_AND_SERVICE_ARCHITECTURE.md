# Phase 11A — Warranty & Service Architecture

- **Tables (`22_phase11a_device_management_and_ota.sql`):**
  - `public.device_warranty_records` (`warranty_tier`, `starts_at`, `expires_at`, `status`: `active` | `expired` | `void`)
  - `public.device_service_history` (`service_type`: `inspection` | `repair` | `replacement` | `calibration`, `summary`, `performed_at`)
- **Security:** Both tables enforce strict owner-only `SELECT` RLS (`owner_user_id = auth.uid()` and matching `devices.owner_user_id`), verified by pgTAP assertions 94–95.
- **Caregiver & Decommissioning Controls:** Caregivers cannot view warranty/service records or decommission owner devices (`DeviceManagementService.decommissionDevice`).
