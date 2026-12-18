# WSG-01 Phase 2B Remaining Blockers

**Overall Phase 2B Gate Determination:** **Implementation Complete — Real Database & Edge Runtime Validation BLOCKED Locally**

The following blockers MUST be cleared in a real Docker/PostgreSQL/Deno environment or CI runner before declaring Phase 2B fully qualified or deploying to staging:

1. **Missing Local Container & Database Tooling (`docker`, `psql`, `pg_prove`)**
   - Unable to execute `supabase start`, run fresh vs Phase 1->2A->2B upgrade migrations `00..13` against PostgreSQL 15, verify rollback scripts inside real Postgres transactions, or execute `supabase/tests/rls_security.pgtap.sql`.
   - **Clearance Criterion:** Run `.github/workflows/backend-security-ci.yml` or install Docker Desktop + PostgreSQL locally and capture green exit output from `supabase test db`.

2. **Missing Local Deno Runtime (`deno`)**
   - Unable to run `deno check` or `supabase functions serve` + `deno test supabase/functions/device-emergency-ingress/index.test.ts` or execute `tests/integration/backendSecurity.integration.mjs` over HTTP against live Deno + GoTrue + PostgREST.
   - **Clearance Criterion:** Execute `deno check`, `deno test`, and `node tests/integration/backendSecurity.integration.mjs` against a disposable local Supabase stack with zero failures.

3. **Fresh-Install Divergence in Historical Files (`docs/supabase_schema.sql` vs `10_harden_rls_security.sql`)**
   - Audited `docs/supabase_schema.sql` lacks `devices.owner_user_id` and defines `device_push_tokens.user_id` as `TEXT`, causing `10_harden_rls_security.sql` to error on a completely blank DB unless `supabase/migrations/20260101000000_base_schema_bootstrap.sql` (or an equivalent manual column prerequisite) runs first. Historical files `01`–`11` were intentionally kept unchanged per prompt constraints.

4. **Coordinated Mobile Build, Edge Function Deployment & Physical Firmware Updates Pending**
   - Production Supabase has NOT received Migrations `12` or `13` nor updated Edge Functions.
   - Legacy `WSG01_NimBLE_Connection_Test.ino` has NOT been updated with NVS persistent `boot_count`, CA cert verification, SNTP time sync, or production ingress URL configuration; physical Wi-Fi cloud emergency delivery has NOT yet been hardware-tested.
