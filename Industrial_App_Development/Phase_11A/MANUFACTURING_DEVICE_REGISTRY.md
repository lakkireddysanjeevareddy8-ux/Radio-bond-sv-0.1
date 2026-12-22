# Phase 11A — Manufacturing Device Registry

- **Migration:** `docs/migrations/22_phase11a_device_management_and_ota.sql`
- **Table:** `public.manufacturing_device_registry` (`serial_number`, `hardware_revision`, `production_batch`, `factory_qualified_at`, `claimed_device_id`, `activated_at`).
- **Access Control:** `REVOKE ALL` from `PUBLIC`, `anon`, and `authenticated`; strictly accessible to `service_role` factory provisioning workflows (verified by pgTAP assertion 93).
