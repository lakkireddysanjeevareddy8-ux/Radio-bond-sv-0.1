# WSG-01 Phase 2B Continuous Integration Pipeline Report

**Workflow File:** [`.github/workflows/backend-security-ci.yml`](../../.github/workflows/backend-security-ci.yml)  
**Local CI Execution Status:** Not triggered remotely (branch not pushed per Phase 2A/2B rules); static structure verified in `phase2bSecurityHardening.test.ts`.

---

## 1. Pipeline Architecture (Three Automated Qualification Jobs)

1. **`mobile-unit-and-typecheck`** (`ubuntu-latest`, Node 22)
   - Installs dependencies with `npm ci`.
   - Runs `node --stack-size=8192 ./node_modules/typescript/bin/tsc --noEmit` (`strict: true`).
   - Runs complete Jest test suite with `--watchAll=false --coverage`.
2. **`deno-edge-functions`** (`ubuntu-latest`, Deno `v1.46.x`)
   - Type-checks all three Edge Functions (`deno check supabase/functions/{device-emergency-ingress,emergency-push-dispatch,escalate-emergency}/index.ts`).
   - Executes real Deno integration unit tests (`deno test --allow-env --allow-net supabase/functions/device-emergency-ingress/index.test.ts`).
3. **`real-supabase-db-and-integration`** (`ubuntu-latest`, Supabase CLI + PostgreSQL 15 + pgTAP)
   - Starts isolated disposable Supabase stack (`supabase start`).
   - Runs `supabase/migrations/20260101000000_base_schema_bootstrap.sql` followed sequentially by every migration `docs/migrations/01..13` (excluding `*_rollback.sql`) with `ON_ERROR_STOP=1`.
   - Executes real PostgreSQL pgTAP tests (`supabase test db` -> `supabase/tests/rls_security.pgtap.sql`).
   - Serves Edge Functions locally (`supabase functions serve --no-verify-jwt`) and executes live GoTrue + PostgREST + HTTP tests (`node tests/integration/backendSecurity.integration.mjs`).
   - Tears down stack (`supabase stop --no-backup`) unconditionally via `if: always()`.

Any failure in TypeScript, Jest, Deno type-check, PostgreSQL migration application, pgTAP assertions, or live HTTP security integration causes immediate pipeline failure.
