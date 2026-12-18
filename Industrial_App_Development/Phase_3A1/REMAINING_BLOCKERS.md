# Phase 3A.1 — Remaining Blockers & Next Approvals Required

**Qualification Verdict:** **Implementation & Mocked Verification Complete — Live Backend & Email Qualification BLOCKED Pending Tooling & Staging Credentials**

---

## 1. Local & Staging Blockers

1. **No Local Docker / WSL2 / `psql` / `deno` Runtime:**
   - `wsl --status` reports WSL2 is not installed (`docker`, `psql`, and `deno` are absent).
   - Live execution of Migrations `01..15`, rollback parity (`15` & `14`), all `44` `pgTAP` assertions, `deno check` x9 Edge functions, and live HTTP API tests against local `supabase start` did **not** run locally.
2. **No Resend Sending Domain, Staging Supabase Project, or Test Credentials Configured:**
   - Controlled live email & Svix webhook tests against Gmail/Outlook could not execute because no owned domain DNS zone, Resend API key, webhook secret, or staging project exists in the workspace.
3. **Android App Links (`assetlinks.json`) Hosting Domain Pending:**
   - `app/app.json` configures `intentFilters` with placeholder host `invites.wsg-safety.example`; physical Android App Link verification requires your verified production/staging domain hosting `/.well-known/assetlinks.json` plus an EAS build.

---

## 2. How to Unblock Each Stage (Approval Required)

- **To Run Live PostgreSQL + `pgTAP` + `Deno` + HTTP Integration Now:**
  - **Option A (Recommended CI Run):** Approve committing `phase-3a1-integrated-qualification` and pushing `git push -u origin phase-3a1-integrated-qualification` to run `.github/workflows/backend-security-ci.yml` against an ephemeral GitHub Actions Docker Supabase stack (does **not** trigger `release-preview.yml` or `ci.yml`).
  - **Option B (Local Workstation):** Run PowerShell **as Administrator**: `wsl --install`, reboot Windows, install Docker Desktop (WSL2 backend) and Deno (`irm https://deno.land/install.ps1 | iex`), then run `supabase start` + `supabase test db` + `node tests/integration/backendSecurity.integration.mjs`.
- **To Run Controlled Live Email Tests:**
  - Follow [RESEND_CONFIGURATION_CHECKLIST.md](./RESEND_CONFIGURATION_CHECKLIST.md) using a staging project + approved test email addresses.
