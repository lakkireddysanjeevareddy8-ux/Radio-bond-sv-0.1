# WSG-01 Manual Setup Guide — Supabase Custom SMTP, Secrets & Worker Cron

---

## Step 1: Configure Custom SMTP in Supabase Auth Dashboard

Using Resend's authenticated SMTP relay prevents Supabase's default 2-emails/hour sandbox limit and delivers branded authentication emails from your verified domain:

1. Open **Supabase Dashboard -> Project Settings -> Authentication -> SMTP Settings**.
2. Toggle **Enable Custom SMTP** ON and configure:
   - **Sender email:** `noreply@alerts.wsgsafety.com`
   - **Sender name:** `WSG-01 Washroom Safety Guardian`
   - **Host:** `smtp.resend.com`
   - **Port:** `465` (SSL/TLS) — or `587` (STARTTLS)
   - **Username:** `resend` (literal username `resend`)
   - **Password:** `<RESEND_API_KEY>` (the Sending-scoped `re_...` key created in Resend)
   - **Minimum interval per user:** `60` seconds
3. Also under **Authentication -> URL Configuration**:
   - **Site URL:** `wsg01://invite` (or your HTTPS Universal Link landing URL)
   - **Redirect URLs:** Add `wsg01://*` cleanly for mobile OTP/confirmation/recovery handoff.

---

## Step 2: Branded Supabase Auth Email Templates (Dashboard -> Auth -> Email Templates)

Canonical HTML/text generators are maintained in [`supabase/functions/_shared/email/templates.ts`](../../supabase/functions/_shared/email/templates.ts) (`renderSupabaseAuthEmailTemplate`).

### A. Magic Link / OTP Sign-In (`Magic Link`)
- **Subject:** `Your WSG-01 Verification Code`
- **HTML Body:** (Use `{{ .Token }}` when using 6-digit OTP login in `SignInScreen.tsx`)
```html
<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:12px;border:1px solid #CBD5E1;overflow:hidden;">
    <tr><td style="background:#0F172A;padding:22px 26px;color:#FFFFFF;"><div style="font-size:12px;color:#38BDF8;font-weight:700;">WSG-01 SAFETY GUARDIAN</div><h1 style="margin:6px 0 0 0;font-size:20px;">One-Time Sign-In Code</h1></td></tr>
    <tr><td style="padding:26px;"><p style="margin:0 0 12px 0;font-size:15px;line-height:22px;">Enter this 6-digit code in your WSG-01 Washroom Safety Guardian app to sign in securely.</p><p style="margin:20px 0;font-size:28px;letter-spacing:6px;font-weight:800;color:#0F172A;background:#F8FAFC;padding:14px 20px;border:1px solid #CBD5E1;border-radius:8px;display:inline-block;">{{ .Token }}</p><p style="margin:18px 0 0 0;font-size:12px;color:#64748B;">If you did not initiate this request, secure your email account and ignore this message.</p></td></tr>
  </table>
</body>
</html>
```

### B. Email Verification (`Confirm Signup`)
- **Subject:** `Confirm Your WSG-01 Account Email`
- **Body:** Include `{{ .ConfirmationURL }}` CTA button and `{{ .Token }}` fallback if OTP verification is enabled.

### C. Password Recovery (`Reset Password`)
- **Subject:** `Reset Your WSG-01 Password`
- **Body:** Use `renderSupabaseAuthEmailTemplate('recovery')` linking `{{ .ConfirmationURL }}`.

---

## Step 3: Set Supabase Edge Function Secrets (After Explicit Approval)

```bash
supabase secrets set \
  RESEND_API_KEY="re_..." \
  RESEND_WEBHOOK_SECRET="whsec_..." \
  OUTBOX_WORKER_SECRET="<random-32-byte-secret>" \
  EMAIL_TOKEN_ENCRYPTION_KEY="<base64-32-byte-aes-key>" \
  RESEND_FROM_EMAIL="WSG-01 Safety Alerts <noreply@alerts.wsgsafety.com>" \
  RESEND_REPLY_TO_EMAIL="support@wsgsafety.com" \
  WSG_INVITE_DEEP_LINK_BASE="wsg01://invite"
```

---

## Step 4: Deploy Migration 14, Edge Functions & Scheduled Worker Cron

1. Apply [`14_phase3a_email_outbox_and_caregiver_invites.sql`](../../docs/migrations/14_phase3a_email_outbox_and_caregiver_invites.sql) to staging first.
2. Deploy Edge Functions cleanly:
   - `supabase functions deploy create-caregiver-invitation`
   - `supabase functions deploy resend-caregiver-invitation`
   - `supabase functions deploy accept-caregiver-invitation`
   - `supabase functions deploy revoke-caregiver-access`
   - `supabase functions deploy process-email-outbox --no-verify-jwt` *(enforces `x-outbox-secret` / `service_role` in code)*
   - `supabase functions deploy resend-webhook --no-verify-jwt` *(enforces Svix HMAC-SHA256 in code)*
3. Schedule `process-email-outbox` every minute via `pg_cron` + `pg_net` calling `https://<PROJECT_REF>.supabase.co/functions/v1/process-email-outbox` with header `x-outbox-secret: <OUTBOX_WORKER_SECRET>` stored in Supabase Vault (NOT hardcoded in SQL!).
