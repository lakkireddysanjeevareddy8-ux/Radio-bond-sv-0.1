# WSG-01 Phase 2A Regression & Verification Report

## 1. TypeScript Compilation

- **Command:** `cd app; node --stack-size=8192 ./node_modules/typescript/bin/tsc --noEmit`
- **Result:** Exit code `0` (`TSC: PASSED`, `0` errors across strict app code, exported Edge Function handlers, and test suites).
- *Note:* Node.js 24 requires `--stack-size=8192` due to TypeScript `~6.0.3` AST recursion depth on project dependencies (`app/package.json` already passes `--stack-size=8192`).

---

## 2. Baseline Battery-Optimization Failure Investigation

- **Observation Before Changes:** `app/src/services/__tests__/reliableBleBehavior.test.ts:100` failed with expected `'android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS'` vs received `'android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'`.
- **Root Cause (`git show 070548a`):** `BatteryOptimizationService.ts:48` had been switched from `IGNORE_BATTERY_OPTIMIZATION_SETTINGS` to `Linking.sendIntent('android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', [{ key: 'package', value: 'package:com.sanjuamazing.app' }])`. On real Android, `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` requires an Intent `data` URI (`Intent.setData(Uri.parse(...))`) rather than a string extra, causing `ActivityNotFoundException` via `Linking.sendIntent`, and carries Google Play policy exemption restrictions.
- **Resolution:** Updated `BatteryOptimizationService.openBatterySettings()` to launch `android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS` directly with `Linking.openSettings()` fallback — restoring Play compliance, fixing the real Android Intent bug, and passing the unmodified `reliableBleBehavior.test.ts:100` assertion.

---

## 3. Jest Suite & Coverage Comparison

| Metric | Phase 1 Baseline (`65dfa90`) | Post-Phase 2A (`phase-2a-backend-security`) | Delta |
| :--- | :--- | :--- | :--- |
| **Test Suites** | 17 passed, 1 failed (`18` total) | **19 passed, 0 failed (`19` total)** | `+2` passing suites |
| **Test Cases** | 174 passed, 1 failed (`175` total) | **191 passed, 0 failed (`191` total)** | `+17` passing tests (`+16` new Phase 2A + `1` fixed) |
| **Statements** | 40.79% | **41.64%** | `+0.85%` |
| **Branches** | 34.26% | **34.76%** | `+0.50%` |
| **Functions** | 35.71% | **36.70%** | `+0.99%` |
| **Lines** | 41.50% | **42.39%** | `+0.89%` |
| `utils/secureTokenStorage.ts` Stmts / Lines | 60.55% / 65.34% | **75.22% / 81.18%** | `+14.67% / +15.84%` |

- **Note on Existing Test Update (`emergencyReliability.test.ts:202`):** A single mock expectation asserting `.eq('id', 'emg_A482_125400_3a8f')` was updated to `.eq('external_event_id', testEventId)` because Phase 2A strictly separates internal PostgreSQL UUID primary keys (`id`) from non-UUID hardware event IDs (`external_event_id`) to eliminate Postgres `22P02` query failures.
- **Note on `npx supabase` & Live Database Checks:** Not executed locally (`docker`, `psql`, and `deno` are unavailable on this Windows workstation). All Edge Function TypeScript was checked by `tsc --noEmit` (`strict: true`) and exercised in Jest via virtual Deno/Supabase shims backed by our stateful Migration 12 simulator.
