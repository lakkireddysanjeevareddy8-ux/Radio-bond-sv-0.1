# WSG-01 Phase 2A Remaining Blockers & Pre-Deployment Prerequisites

Even after all Phase 2A code, migration SQL, and local automated checks have passed, **production emergency backend delivery is NOT yet physically validated** until the following environment and deployment blockers are resolved:

1. **No Live PostgreSQL / Docker / Deno Validation on Workstation**
   - `docker`, `psql`, and `deno` are missing on this machine, so `docs/migrations/12_phase2a_security_and_ingress.sql` and Deno bundling of `supabase/functions/*` were verified statically and through the stateful TypeScript/Jest RLS simulator (`phase2aBackendSecurity.test.ts`) rather than against a live PostgreSQL 15+ container.
   - **Action Required:** Apply Migration 12 to an isolated Supabase staging project/branch first and execute the post-migration RLS smoke checks via `authenticated` & `anon` JWTs before staging Edge Function deployment.

2. **Edge Functions Not Yet Deployed to Supabase**
   - Updated `device-emergency-ingress`, `emergency-push-dispatch`, and `escalate-emergency` exist only on local branch `phase-2a-backend-security`.
   - **Action Required (Post-Approval):** Deploy functions with `supabase functions deploy` (configuring `--no-verify-jwt` ONLY on `device-emergency-ingress` if firmware does not send `Authorization: Bearer <anon>` JWT — while keeping `x-device-id` + `x-device-token` vault verification mandatory inside `handleDeviceEmergencyIngress`) and set `WEBHOOK_SECRET`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`.

3. **Existing Legacy Client Versions**
   - Older installed APKs prior to Phase 2A call `.from('devices').select('id, device_token')`. Once Migration 12 drops `devices.device_token`, fresh cloud token recovery requires the updated mobile client (`SecureTokenStorage.ts` using `get_owner_device_secret` / `get_owner_device_secrets` RPCs). Already-paired phones with tokens cached in `expo-secure-store` keep local BLE authentication working.

4. **ESP32 Firmware Phase Coordination**
   - `WSG01_NimBLE_Connection_Test.ino` was intentionally untouched. End-to-end Wi-Fi cloud ingress over TLS from physical ESP32 hardware remains unverified until firmware points to the deployed `device-emergency-ingress` URL (with CA cert / SNTP / `apikey` verified) and a physical emergency & duplicate/race test is run.

5. **Client-Side Expo Push Fallback Remaining**
   - While `EscalationEngineService.ts` no longer queries across tenants, it still contains a client-side `fetch('https://exp.host/...')` path for offline-fallback compatibility with existing local tests. Long-term commercial hardening (Phase 2B/3) should route 100% of caregiver escalation calls exclusively through the `escalate-emergency` Edge Function when online and remove client direct Expo Push calls cleanly.
