# WSG-01 Caregiver Network Phase 1 — Migration Guide

## Migration 24
- **Forward:** `docs/migrations/24_caregiver_network_phase1.sql`
- **Rollback:** `docs/migrations/24_caregiver_network_phase1_rollback.sql`

## Non-Destructive Strategy
- Existing historical migrations (01–23) are untouched.
- Existing `device_caregivers` and `device_caregiver_invitations` rows are preserved.
- `device_caregiver_invitations_status_check` is safely updated to add `'declined'` alongside `'pending'`, `'accepted'`, `'revoked'`, and `'expired'`.
- `public.caregiver_audit_events` is created with `IF NOT EXISTS` and strict tenant-scoped RLS.
- Triggers `trg_audit_dc_invitations` and `trg_audit_device_caregivers` record future lifecycle transitions automatically without modifying historical RPCs.

## Applying to Staging (`nygtmrtanrdczvaponvf`)
```powershell
psql "<STAGING_DB_URL>" -v ON_ERROR_STOP=1 -f docs/migrations/24_caregiver_network_phase1.sql
```
Do **not** apply to production (`xobasrolmpmvrnjcikcq`) without explicit release approval.
