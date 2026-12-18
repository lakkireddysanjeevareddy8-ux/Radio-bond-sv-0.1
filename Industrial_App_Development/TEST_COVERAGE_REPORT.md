# WSG-01 Automated Test Coverage & Build Readiness Report

**Audit Date:** 2026-12-18  
**Environment:** Windows 11, Node `v24.16.0`, `app/` workspace (`npm ci` clean install)

---

## 1. Actual Executed Checks (Never Fabricated)

| Check Command | Execution Context | Exit Code | Exact Observed Result |
| :--- | :--- | :---: | :--- |
| `node --stack-size=8192 ./node_modules/typescript/bin/tsc --noEmit` (in `app/`) | Local PowerShell | `0` | **0 TypeScript errors.** (Note: `tsc` requires `--stack-size=8192`; see `.github/workflows/ci.yml` note below.) |
| `npm test -- --watchAll=false --coverage` (in `app/`) | Local PowerShell (`jest`) | `1` | **17 of 18 test suites passed**; **174 of 175 tests passed**; **1 test failed** (`47.387 s`). Also emitted Jest warning: *"A worker process has failed to exit gracefully and has been force exited"* (open timers/handles leak in tests). |
| `npx expo config --type public` (in `app/`) | Local PowerShell | `1` | Resolved and printed full public `app.json` + plugin config cleanly, then exited `1` in sandbox on CLI telemetry write `EPERM: operation not permitted, open C:\Users\Sanjeeva Reddy\.expo\state.json...`. |
| `npx expo-doctor` (in `app/`) | Sandbox | `1` | Blocked `403 Forbidden - GET https://registry.npmjs.org/expo-doctor` (not installed in `devDependencies` / sandbox network restriction). |
| Gradle Android build / `expo prebuild` | Not run | — | **Not executed** in Phase 1 (investigation only). |
| Physical Android / iOS / ESP32 hardware tests | Not run | — | **Unverified Runtime** on physical devices for this commit `65dfa90`. |

---

## 2. Exact Failing Test Breakdown (`1 / 175`)

- **File:** `app/src/services/__tests__/reliableBleBehavior.test.ts:95-108`
- **Test Case:** `Reliable BLE Behavior across OS & Phone States > BatteryOptimizationService > launches android battery optimization intent with fallback to app settings`
- **Observed Error:**
  - Expected: `sendIntentSpy` to be called with `'android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS'`
  - Received: `'android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', [{"key": "package", "value": "package:com.sanjuamazing.app"}]`
- **Cause:** `BatteryOptimizationService.ts:48` was updated to attempt direct package exemption intent first and fall back to `IGNORE_BATTERY_OPTIMIZATION_SETTINGS`, but the unit test was never updated (and note: direct `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` also carries Play Store policy implications).

---

## 3. Code Coverage Breakdown (Observed Jest `--coverage` Output)

**Overall Measured Coverage:**
- **Statements:** `40.79%`
- **Branches:** `34.26%`
- **Functions:** `35.71%`
- **Lines:** `41.50%`

| Module / Directory | Stmts % | Branch % | Funcs % | Lines % | Critical Uncovered / Risk Areas |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `constants/strings.ts` | 100.00 | 100.00 | 100.00 | 100.00 | — |
| `services/protocol.ts` | 88.17 | 67.52 | 93.75 | 88.17 | Solid parser coverage, missing malformed edge chunks |
| `services/wifiStepLogic.ts` | 87.31 | 77.02 | 76.19 | 87.78 | Well tested |
| `services/BathroomPlacementEngine.ts` | 86.29 | 63.76 | 100.00 | 85.83 | Well tested |
| `services/BleForegroundService.ts` | 78.26 | 55.55 | 100.00 | 80.00 | Native module paths partially mocked |
| `services/BiometricAuthService.ts` | 72.97 | 42.85 | 68.75 | 72.22 | `AppState` lock + `openSecuritySettings` uncovered |
| `services/sentryService.ts` | 72.04 | 53.65 | 78.57 | 75.30 | DSN init path untested |
| `utils/logger.ts` & `secureTokenStorage.ts` | 72.32 / 67.01 | 67.19 / 63.26 | 76.00 / 69.23 | 73.68 / 72.72 | Cloud token recovery branches uncovered (`113-124, 141-149`) |
| `services/ConnectionManager.ts` | 60.36 | 47.88 | 50.94 | 62.44 | `AppState` resume & `BLUETOOTH_OFF` recovery mostly untested (`155-216`) |
| `services/deviceProvisioningService.ts` | 51.57 | 27.45 | 64.28 | 52.38 | Polling & error paths mostly untested (`226-297`) |
| `services/EmergencyPushService.ts` | 40.00 | 50.53 | 45.45 | 40.40 | `registerForPushNotifications` 100% uncovered (`164-333`) |
| `services/EmergencySoundService.ts` | 37.21 | 31.25 | 36.36 | 38.13 | Native audio (`479-492`) & channel init mocks fail in Jest (`expo-notifications`/`expo-audio` ESM parse errors caught via `console.warn`) |
| `store/*` (4 covered stores) | 30.64 | 25.51 | 31.68 | 30.40 | Heavy gaps in `useAppStore` (`33.8%`), `useConnectionStore` (`37.0%`), `useDeviceStore` (`36.7%`), `useEmergencyContactStore` (`9.19%`) |
| `services/FirmwareUpdateService.ts` | 25.30 | 14.10 | 23.52 | 23.87 | `checkForUpdates`, `validatePrerequisites`, `startUpdate` uncovered |
| `services/bluetoothService.ts` | **24.09** | 27.46 | 15.90 | 24.73 | Lines `342-1301` (`triggerTestEmergency`, `cancelTestEmergency`, scan, connect, event monitors) largely uncovered |
| `services/DeviceCommunicationService.ts` | **18.62** | 15.81 | 6.66 | 19.19 | Realtime, `acknowledgeEmergency`, `cancelEmergency`, `resolveEmergency` uncovered |
| `services/PermissionService.ts` | **13.98** | 11.11 | 11.11 | 15.15 | Runtime Android permission paths untested |
| `services/EscalationEngineService.ts` | **9.52** | 0.00 | 9.09 | 10.25 | Core escalation countdown & push dispatch nearly 0% covered |
| `services/nativeBluetoothService.ts` | **6.94** | 1.19 | 6.38 | 6.84 | Nearly 0% coverage |
| `services/EmergencyContactService.ts` | **2.08** | 0.00 | 0.00 | 2.32 | Effectively untested |
| **Screens (`src/screens/*`), Components (`src/components/*`), `App.tsx`, `src/native-android/*`, `supabase/functions/*`** | **0%** | **0%** | **0%** | **0%** | **Zero component/UI tests, zero Kotlin/Android instrumentation tests, zero Deno Edge Function tests.** |

---

## 4. Production Build & CI/CD Pipeline Gaps

1. **CI Pipeline Currently Red (`P1`):**
   - `.github/workflows/ci.yml:33-36` runs `npx tsc --noEmit` (without `--stack-size=8192` — note `app/package.json:51` explicitly needed `--stack-size=8192` on Node 24/TS 6.0.3, risk of OOM/stack overflow in CI!) and `npm test -- --ci`, which fails on `reliableBleBehavior.test.ts:100`.
   - `.github/workflows/release-preview.yml:44` runs `eas build` **only if tests pass**, meaning preview builds are blocked until tests are green.
2. **Prebuild Verification Gap (`P0`):** Neither CI workflow runs `npx expo prebuild --platform android` or `./gradlew assembleDebug` / `test`, which is why the missing `WSGForegroundPackage` in `MainApplication` and potential duplicate `emergency_siren.wav` resource bug went undetected before APK builds.
3. **Jest Mock Blind Spots (`P2`):** `emergencyFullScreenAndAlarm.test.ts` manually injects `NativeModules.WSGForegroundService` mock, masking the fact that `MainApplication` never registers it; `EmergencySoundService` swallows `SyntaxError: Unexpected token 'export'` when requiring `expo-audio` and `expo-notifications` ESM builds inside Jest (`steps/10577/output.txt:4556-4560`).
4. **Heavy Git Repo Bloat (`P2`):** `app/installed-wsg.apk` + `app/installed-wsg.zip` + `app/installed-wsg/` consume ~200+ MB in tracked Git files, slowing CI checkouts and EAS Build uploads (verify `.easignore` excludes them).
5. **Unverified Native Builds (`P0`/`P1`):** No physical Android 13/14/15 APK compilation log or iOS IPA build (`eas build --platform ios`) exists in this workspace verifying `EmergencyAlertActivity`, `WSGAlarmPlayer`, or Apple Critical Alerts signing.
