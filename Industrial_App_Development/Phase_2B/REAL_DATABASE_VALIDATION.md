# WSG-01 Phase 2B Real Database Validation Report

**Execution Status:** **BLOCKED Locally — Docker / PostgreSQL / pgTAP Unavailable**

---

## 1. Local Environment Audit Results (Observed)

| Dependency | Check Command / Path | Observed Status | Version / Path |
| :--- | :--- | :--- | :--- |
| Node.js | `Get-Command node` / `node -v` | **FOUND** | `v24.16.0` (`C:\Program Files\nodejs\node.exe`) |
| npm / npx | `Get-Command npm, npx` | **FOUND** | `C:\Program Files\nodejs\` |
| Supabase CLI | `Get-Command supabase` | **FOUND** | `C:\Users\Sanjeeva Reddy\AppData\Roaming\npm\supabase.ps1` (sandbox blocks `~/.supabase/telemetry.json` writes; requires Docker for local stack) |
| WinGet | `Get-Command winget` | **FOUND** | `C:\Users\Sanjeeva Reddy\AppData\Local\Microsoft\WindowsApps\winget.exe` |
| **Docker** | `Get-Command docker` & `C:\Program Files\Docker\...` | **MISSING** | Required by `supabase start` / `supabase db reset` / `supabase test db` |
| **PostgreSQL (`psql`/`pg_ctl`)** | `Get-Command psql, pg_ctl` & `C:\Program Files\PostgreSQL` | **MISSING** | Required for direct PostgreSQL schema/RLS execution |
| **Deno** | `Get-Command deno` & `%USERPROFILE%\.deno\bin\deno.exe` | **MISSING** | Required for `supabase functions serve` and `deno test` |
| **pgTAP (`pg_prove`)** | `Get-Command pg_prove` | **MISSING** | Required for direct TAP harness outside `supabase test db` |

---

## 2. Prepared Real Database Validation Assets

All required infrastructure files are prepared and checked into `phase-2b-backend-validation`:
1. `supabase/config.toml` — Disposable local Supabase configuration (`db.major_version = 15`, ports `54321`/`54322`, `verify_jwt` rules).
2. `supabase/migrations/20260101000000_base_schema_bootstrap.sql` — Fresh-install bootstrap resolving missing historical manual columns.
3. `supabase/tests/rls_security.pgtap.sql` — 28-assertion pgTAP security suite executing under real PostgreSQL roles (`anon`, `authenticated`, `service_role`).
4. `tests/integration/backendSecurity.integration.mjs` — Real GoTrue + PostgREST + Edge Function HTTP test runner. Verified locally that without `TEST_SUPABASE_URL` / keys it exits fail-closed with code `2` (`[BLOCKED]`).

---

## 3. Exact Installation & Execution Commands (Windows / CI)

To unblock real local PostgreSQL + Edge runtime validation on Windows:
```powershell
winget install Docker.DockerDesktop
winget install PostgreSQL.PostgreSQL.15
winget install DenoLand.Deno
```
After starting Docker Desktop:
```powershell
supabase start
supabase test db
node tests/integration/backendSecurity.integration.mjs
deno test --allow-env --allow-net supabase/functions/device-emergency-ingress/index.test.ts
supabase stop --no-backup
```
Alternatively, pushing branch `phase-2b-backend-validation` (once approved) triggers `.github/workflows/backend-security-ci.yml` on `ubuntu-latest` where Docker, Supabase CLI, PostgreSQL 15 + pgTAP, Node, and Deno run cleanly end-to-end.
