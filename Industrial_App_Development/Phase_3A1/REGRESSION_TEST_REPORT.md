# Phase 3A.1 — Regression & Verification Test Report

**Branch:** `phase-3a1-integrated-qualification`  
**Verified Against Latest Edits:** Yes (`git diff` checked prior to reporting)

---

## 1. Local Command Outputs Observed After Final Code Edits

| Check | Exact Command | Outcome | Notes |
|---|---|---|---|
| TypeScript Check | `cd app; node --stack-size=8192 ./node_modules/typescript/bin/tsc --noEmit` | **PASS (`0` errors, exit `0`)** | Verified `app/` + imported `supabase/functions/` modules |
| Full Jest Suite + Coverage | `cd app; npm test -- --watchAll=false --coverage` | **PASS (`23/23` suites, `213/213` tests, `0` skipped, `17.686s`)** | Uses mocked Supabase/Expo/Resend clients (`42.38%` stmts / `35.34%` branch) |
| API Integration Guard | `node tests/integration/backendSecurity.integration.mjs` | **BLOCKED Locally (exit `1`)** | Correctly fails closed when `TEST_SUPABASE_*` unset |
| Live PostgreSQL / `pgTAP` (44) / `Deno` | `supabase start`, `supabase test db`, `deno check` | **BLOCKED Locally** | Missing WSL2, Docker Desktop, `psql`, `deno` |

---

## 2. Jest Suite Coverage Highlight Summary

- **Repository Totals (`All files`):** `42.38%` Stmts | `35.34%` Branch | `36.95%` Funcs | `43.14%` Lines
- **Security & Protocol Modules:**
  - `utils/secureTokenStorage.ts`: `88.99%` Stmts | `82.53%` Branch | `94.05%` Lines
  - `services/protocol.ts`: `88.17%` Stmts | `67.52%` Branch | `88.17%` Lines
  - `services/BleForegroundService.ts`: `78.26%` Stmts | `55.55%` Branch | `80.00%` Lines
  - `services/BiometricAuthService.ts`: `72.97%` Stmts | `42.85%` Branch | `72.22%` Lines
  - `services/CaregiverInvitationService.ts`: `56.75%` Stmts | `44.44%` Branch | `60.00%` Lines

*(Note: Jest unit/integration tests pass against mocked Supabase/Resend layers; they verify application logic and negative guards but do NOT substitute for live PostgreSQL or live Resend execution.)*
