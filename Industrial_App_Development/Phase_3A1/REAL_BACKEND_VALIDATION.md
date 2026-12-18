# Phase 3A.1 — Real Backend & Database Validation Report

**Live Execution Status:** **BLOCKED Locally (WSL2, Docker Desktop, `psql`, and Deno Not Installed)**

---

## 1. Local Toolchain Availability Check

| Tool | Command Run | Result |
|---|---|---|
| WSL2 | `wsl --status` | Not installed (`The Windows Subsystem for Linux is not installed.`) |
| Docker | Command check | Missing — required by `supabase start` |
| PostgreSQL (`psql`) | Command check | Missing locally |
| Deno CLI | Command check | Missing locally |
| Supabase CLI | Present (`npm\supabase.ps1`) | Cannot launch containers without Docker |
| Node.js | `v24.16.0` | Runs Jest (`23/23` suites mocked) and `backendSecurity.integration.mjs` (exits `[BLOCKED]`) |

---

## 2. Prepared Live Validation Assets (Ready for Approved CI or Local Docker)

1. **`pgTAP` Suite (`44` Assertions):** [supabase/tests/rls_security.pgtap.sql](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/supabase/tests/rls_security.pgtap.sql)
   - Assertions 1–28: Core cross-tenant RLS, secret vault isolation, field tamper triggers, single-use invites, rotation.
   - Assertions 29–34: Phase 2C unlinked `trusted_contacts` block, `ingest_emergency_atomic` privilege check & reboot collision disambiguation.
   - Assertions 35–44 (New in Phase 3A.1): `email_outbox` & `email_webhook_events` RLS blocks for `anon`/`authenticated`, DB `email_outbox_no_plaintext_token_check` CHECK rejection (`23514`), `create_caregiver_invitation_atomic`, `resend_caregiver_invitation_atomic` + stale job cancellation, pre-commit buffered webhook replay (`store_outbox_provider_accepted`), and `accept_caregiver_invitation_v2_atomic`.
2. **Real HTTP API Integration Harness:** [tests/integration/backendSecurity.integration.mjs](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/tests/integration/backendSecurity.integration.mjs)
   - Enforces non-prod safety guard (`127.0.0.1` / `localhost`).
   - Added checks: `GET /accept-caregiver-invitation` -> `405`; Owner B `POST /create-caregiver-invitation` on Owner A's device -> `403`.
   - Local run verified fail-closed non-zero exit when `TEST_SUPABASE_*` env vars are unset.
3. **CI Pipeline (`backend-security-ci.yml`):** [.github/workflows/backend-security-ci.yml](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/.github/workflows/backend-security-ci.yml)
   - Pinned `node-version: 22.11.0`, `deno-version: v1.46.3`, `supabase/setup-cli` `v2.20.12`.
   - Runs `deno check` on all 9 Edge functions, applies bootstrap + migrations `01..15`, executes `supabase test db` (44 checks), verifies rollback/re-apply on Migrations `14` & `15`, serves Edge Functions with ephemeral CI-only secrets, runs `backendSecurity.integration.mjs`, and uploads `phase3a1-supabase-qualification-logs`.
   - **Workflow Trigger Safety:** Existing [.github/workflows/release-preview.yml](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/.github/workflows/release-preview.yml) triggers only on `tags: ['v*']` and [.github/workflows/ci.yml](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/.github/workflows/ci.yml) triggers only on `main`. Pushing `phase-3a1-integrated-qualification` after user approval triggers only isolated tests.

---

## 3. Approval Needed Before Execution

No branch has been pushed and nothing has been installed silently. To execute live Postgres, `pgTAP`, Deno, and HTTP tests, approve **either**:
- **Path A:** Commit & push `phase-3a1-integrated-qualification` to run `backend-security-ci.yml` in GitHub Actions, OR
- **Path B:** Install WSL2 (`wsl --install` as Windows Administrator + reboot), Docker Desktop, and Deno locally, then run `supabase start` and `supabase test db`.
