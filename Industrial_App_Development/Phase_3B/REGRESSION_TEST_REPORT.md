# WSG-01 Phase 3B — Regression Test Report

## 1. TypeScript Compilation Check

Command executed after final edits:
```powershell
Set-Location app; npx tsc --noEmit
```
- **Result:** Exit code **`0`** (zero errors across mobile screens, stores, services, types, tests, and Edge Functions).

---

## 2. Full Jest Test Suite (`--watchAll=false --coverage`)

Command executed after final edits:
```powershell
Set-Location app; npx tsc --noEmit; if ($LASTEXITCODE -eq 0) { npm test -- --watchAll=false --coverage }
```
- **Test Suites:** **`24 passed, 24 total`**
- **Tests:** **`223 passed, 223 total`** (all 213 baseline tests from Phase 3A.1 + 10 new Phase 3B tests in `phase3bFamilySafetyNetwork.test.ts` pass; 2 plan-count structural checks in `phase2bSecurityHardening.test.ts` and `phase2cQualificationHardening.test.ts` updated from `plan(47)` to `plan(55)` to reflect the 8 added Phase 3B pgTAP assertions).
- **Snapshots:** `0 total`
- **Coverage Summary (Verified Printout):**
  - `All files`: `43.46%` Stmts | `35.75%` Branches | `39.62%` Funcs | `44.13%` Lines
  - `useDeviceStore.ts`: `69.93%` Stmts | `48.57%` Branches | `78.37%` Funcs | `69.79%` Lines
  - `CaregiverInvitationService.ts`: `48.92%` Stmts | `24.69%` Branches | `47.36%` Funcs | `50.78%` Lines
  - `EmergencyPushService.ts`: `44.82%` Stmts | `48.76%` Branches | `53.33%` Funcs | `45.13%` Lines
  - `useAppStore.ts`: `41.17%` Stmts | `17.24%` Branches | `47.05%` Funcs | `41.04%` Lines

---

## 3. Remote CI & Physical Device Status

- **Phase 3A.1 Backend CI Baseline:** GitHub Actions run `50336074358` passed all 3 jobs prior to Phase 3B branching.
- **Phase 3B CI Execution:** Ready in `.github/workflows/backend-security-ci.yml` (includes `send-caregiver-test-alert` Deno check, Migration 16 + rollback parity, 55 pgTAP assertions, and HTTP Phase 3B integration tests); **pending explicit user approval before committing and pushing `phase-3b-family-safety-network`**.
- **Physical Two-Phone Tests:** **Pending** field execution on physical phones and deployed staging Supabase stack.
