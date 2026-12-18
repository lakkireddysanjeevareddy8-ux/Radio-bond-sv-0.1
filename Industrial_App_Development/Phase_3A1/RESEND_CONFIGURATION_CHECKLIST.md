# Phase 3A.1 — Resend, Domain DNS, SMTP, Webhook & Outbox Worker Setup Checklist

> **Security Rule:** NEVER paste API keys, SMTP passwords, or `whsec_` secrets into chat or commit them into Git. Execute secret commands directly in your local terminal targeting your **staging** project first.

---

## Prerequisites Needed From Project Owner (Not Present Locally)
1. **An owned sending domain** (e.g., `alerts.wsgsafety.com`).
2. **A Resend account** ([resend.com](https://resend.com)) with domain access.
3. **A dedicated Supabase Staging project** (separate from production).

---

## Step-by-Step Configuration Instructions

### 1. Resend Account & Dedicated Domain
1. Log into Resend Dashboard -> **Domains** -> **Add Domain** (`alerts.<your-domain>`).
2. Add the exact DNS records provided by Resend at your DNS host (Cloudflare proxy MUST be **DNS Only**):
   - **TXT (DKIM):** `resend._domainkey.alerts` -> Resend RSA public key value
   - **MX (Return-Path):** `send.alerts` -> `feedback-smtp.<region>.amazonses.com` (Priority `10`)
   - **TXT (SPF):** `send.alerts` -> `v=spf1 include:amazonses.com ~all`
   - **TXT (DMARC):** `_dmarc.alerts` -> `v=DMARC1; p=quarantine; pct=100; adkim=s; aspf=r; rua=mailto:dmarc@<your-domain>; fo=1`
3. Wait until Resend reports **Verified** on both SPF & DKIM.

### 2. Restricted API Credentials
1. Resend Dashboard -> **API Keys** -> **Create API Key**.
2. Scope **Sending access** ONLY to `alerts.<your-domain>` (separate keys for staging vs production).

### 3. Configure Staging Secrets (Local Shell Only — Zero Git Commits)
Generate a 32-byte AES-GCM key (`[Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))`) and strong worker secret, then run:
```powershell
supabase secrets set --project-ref <STAGING_PROJECT_REF> `
  RESEND_API_KEY="re_..." `
  RESEND_WEBHOOK_SECRET="whsec_..." `
  EMAIL_TOKEN_ENCRYPTION_KEY="<base64-32-byte-aes-key>" `
  OUTBOX_WORKER_SECRET="<random-32-byte-hex>" `
  RESEND_FROM_EMAIL="WSG-01 Alerts <noreply@alerts.<your-domain>>" `
  RESEND_REPLY_TO_EMAIL="support@<your-domain>" `
  WSG_INVITE_DEEP_LINK_BASE="https://invites.<your-domain>/invite"
```

### 4. Supabase Auth Custom SMTP & Templates
1. Supabase Staging Dashboard -> **Authentication -> SMTP Settings -> Enable Custom SMTP**:
   - Host: `smtp.resend.com`, Port: `465`, Username: `resend`, Password: `<STAGING_RESEND_API_KEY>`
   - Sender email: `noreply@alerts.<your-domain>`, Name: `WSG-01 Washroom Safety Guardian`, Min interval: `60s`.
2. Update Auth Templates (OTP, Confirm Signup, Reset Password) using `renderSupabaseAuthEmailTemplate` from `supabase/functions/_shared/email/templates.ts`.

### 5. Signed Resend Webhooks
1. Resend Dashboard -> **Webhooks** -> Endpoint: `https://<STAGING_PROJECT_REF>.supabase.co/functions/v1/resend-webhook`.
2. Subscribe to: `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.failed`.
3. Save the generated `whsec_...` secret as `RESEND_WEBHOOK_SECRET`.

### 6. Schedule `process-email-outbox` Worker (Staging Database)
Enable `pg_cron` and `pg_net` in Supabase Staging Extensions, then schedule every minute using Supabase Vault (never hardcode secrets in migration SQL):
```sql
SELECT cron.schedule(
  'wsg-process-email-outbox',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://<STAGING_PROJECT_REF>.supabase.co/functions/v1/process-email-outbox',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-outbox-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'outbox_worker_secret')
    ),
    body := '{"workerId":"pg-cron-staging","limit":20}'::jsonb
  );
  $$
);
```
