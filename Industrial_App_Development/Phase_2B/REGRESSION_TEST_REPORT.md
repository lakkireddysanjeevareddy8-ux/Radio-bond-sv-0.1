# WSG-01 Phase 2B Regression & Test Coverage Report

## 1. Command Execution Log (Observed Outputs)

1. **Live API Integration Safety Gate:**
   - Command: `node tests/integration/backendSecurity.integration.mjs`
   - Output: `[BLOCKED] Real Supabase integration test requires TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY, and TEST_SUPABASE_SERVICE_ROLE_KEY pointing to a disposable test instance.`
   - Exit Code: `2` (confirms fail-closed behavior and valid Node ESM module resolution; live execution blocked without local Supabase/Docker).
2. **TypeScript Compilation (`app/`):**
   - Command: `cd app; node --stack-size=8192 ./node_modules/typescript/bin/tsc --noEmit`
   - Output: `TSC-Exit:0` (`0` errors across mobile source, test shims, and all 3 Edge Functions).
3. **Complete Jest Test Suite & Coverage (`app/`):**
   - Command: `cd app; npm test -- --watchAll=false --coverage`
   - Output: **`Test Suites: 20 passed, 20 total` | `Tests: 198 passed, 198 total` | `Snapshots: 0 total`** (`Time: 23.762 s`).

---

## 2. Coverage Progression & Critical Security Module Analysis

| Scope | Phase 1 Baseline (`65dfa90`) | Phase 2A (`5a8b24c`) | Phase 2B (`phase-2b-backend-validation`) |
| :--- | :--- | :--- | :--- |
| **Suites / Tests Passed** | 17/18 suites (174/175) | 19/19 suites (191/191) | **20/20 suites (198/198)** |
| **All Files — Statements** | 40.79% | 41.64% | **42.21%** |
| **All Files — Branches** | 34.26% | 34.76% | **35.21%** |
| **All Files — Functions** | 35.71% | 36.70% | **36.75%** |
| **All Files — Lines** | 41.50% | 42.39% | **42.94%** |
| **`utils/secureTokenStorage.ts`** | 60.55% Stmts / 65.34% Lines | 75.22% / 81.18% | **88.99% Stmts / 82.53% Branch / 94.05% Lines** |
| **`services/EmergencyContactService.ts`** | 2.08% Stmts / 2.32% Lines | 2.08% / 2.32% | **16.25% Stmts / 11.11% Branch / 18.03% Lines** |
| **`store/useTrustedContactStore.ts`** | — | — | **26.47% Stmts / 22.85% Branch / 27.41% Lines** |

**Coverage Gap Transparency (Section 10):**
- While `utils/secureTokenStorage.ts` reached `94.05%` line / `82.53%` branch coverage (and Edge Function handlers are exercised directly in `phase2aBackendSecurity.test.ts` + `phase2bSecurityHardening.test.ts`, though Jest does not include files outside `app/src/` in Istanbul instrumentation tables), broader UI-coupled store/service files such as `EmergencyContactService.ts` (`18.03%` lines), `DeviceCommunicationService.ts`, and `EscalationEngineService.ts` remain below 90% branch coverage in Jest and require further dedicated unit/integration suites in Phase 3.
- Live PostgreSQL (`pgTAP`) and Deno Edge runtime tests did **not** execute locally due to missing `docker`, `psql`, and `deno`.
