# WSG-01 Phase 12 — Guided Staging Database Migration Procedure

**Target Staging Project:** `nygtmrtanrdczvaponvf` (`eu-west-1`, Postgres `17`)  
**Production Project (`xobasrolmpmvrnjcikcq`):** **UNTOUCHED**

## 1. Verified Dependency Order (23 Files)
Execute strictly in order with `ON_ERROR_STOP=1`:
1. `supabase/migrations/20260101000000_base_schema_bootstrap.sql` (base `devices`, `telemetry`, `emergencies`, `device_push_tokens` + RLS)
2. `docs/migrations/01_trusted_contacts.sql` through `22_phase11a_device_management_and_ota.sql` (skipping `*_rollback.sql`).

## 2. Secure Local Execution
- **With `psql` installed:** Run `.\scripts\run_staging_migrations.ps1` (prompts with `Read-Host -AsSecureString`, URL-encodes the password in memory only, stops on the first SQL error, and verifies `relrowsecurity = true` on all 11 core tables).
- **Without `psql` (Supabase Dashboard SQL Editor):** Open `https://supabase.com/dashboard/project/nygtmrtanrdczvaponvf/sql/new` and run `20260101000000_base_schema_bootstrap.sql` followed by `01`..`22` in numeric order.

## 3. Post-Migration Verification Query
```sql
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY c.relname;
```
Also verify policies via `SELECT tablename, policyname, cmd FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;`.
