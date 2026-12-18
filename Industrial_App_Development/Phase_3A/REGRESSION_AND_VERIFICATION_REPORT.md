# WSG-01 Phase 3A Regression & Verification Report

## 1. Automated Verification Executed (Real Local Runs vs Mocked External Services)

| Check / Suite | Scope & Nature | Result | Observed Output |
| :--- | :--- | :--- | :--- |
| **`tsc --noEmit` (strict)** | Real TypeScript compiler check across mobile app, mocks, and all Phase 2A/2B/3A Edge Functions & `_shared/email` modules (`app/tsconfig.json`) | **PASSED (`0` errors)** | `TSC-Exit:0` |
| **`phase3aEmailInfrastructure.test.ts`** | **Real logic** executed in Jest (Resend HTTP parsing, Svix HMAC-SHA256 signatures, AES-GCM token sealing, XSS template escaping, backoff math, Edge Function handlers) backed by **mocked `fetch` & `Phase3AInMemoryDb`** | **PASSED (`7/7` tests)** | `Test Suites: 1 passed` (`7 passed, 7 total`) |
| **Complete Jest Suite (`npm test -- --watchAll=false --coverage`)** | All `21` suites across existing WSG-01 features + Phase 2A + Phase 2B + Phase 3A | **PASSED (`21/21` suites, `205/205` tests)** | `42.32% Stmts | 35.22% Branch | 36.95% Funcs | 43.09% Lines` (`CaregiverInvitationService.ts`: `54.71% Stmts / 57.89% Lines`) |
| **Live Resend API & Custom SMTP Delivery** | Sending real emails via `api.resend.com` / `smtp.resend.com` & receiving live signed webhooks | **NOT EXECUTED (Credentials & Domain Pending Approval)** | Awaiting domain verification, API keys, and deployment approval |
| **Live Supabase DB Migration 14 & Deno Runtime** | Applying `14_*.sql` to Postgres 15 and running `deno check` / `deno test` | **BLOCKED Locally (Docker/Postgres/Deno Missing)** | Ready in CI `.github/workflows/backend-security-ci.yml` |

---

## 2. Explicit Scope & Non-Claim Disclosure

- Provider outage (`503`), ambiguous timeout (`AbortError`), quota exhaustion (`429 Retry-After`), permanent bounce/validation (`422`/`email.bounced`), duplicate Svix webhooks, out-of-order delivery webhooks, expired invitations (`>24h`), cooldown (`<60s`), token rotation, and concurrent acceptance races were **verified via deterministic automated test harnesses** against the real TypeScript handlers (`phase3aEmailInfrastructure.test.ts`).
- End-to-end delivery to real inbox providers (Gmail/Outlook/iCloud) and live Supabase Auth OTP/SMTP relay behavior **must still be physically tested in staging** once DNS records (`SPF`, `DKIM`, `DMARC`), Resend keys, and Supabase Custom SMTP are configured by the project owner.
