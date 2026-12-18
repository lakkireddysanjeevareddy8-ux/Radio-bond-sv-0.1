# WSG-01 Phase 3B — Email Infrastructure Compatibility & Honest Delivery Status

## 1. Current Domain & Provider Constraint

- Resend sending domain verification is **pending GitHub Education approval**.
- Consistent with Phase 3B Section 12, **no production Resend API keys**, temporary personal domains, or automated live external emails have been installed or committed.

---

## 2. Reused Phase 3A/3A.1 Infrastructure

All Phase 3B caregiver invitations continue to run through:
- `supabase/functions/create-caregiver-invitation/index.ts`
- `supabase/functions/resend-caregiver-invitation/index.ts`
- `supabase/functions/accept-caregiver-invitation/index.ts`
- `supabase/functions/revoke-caregiver-access/index.ts`
- `supabase/functions/process-email-outbox/index.ts`
- `supabase/functions/resend-webhook/index.ts`

No duplicate email table, outbox worker, or Resend provider wrapper was introduced.

---

## 3. Honest Mobile UI Status Separation (`ManageTrustedContactsScreen.tsx`)

1. **Separate Lifecycle vs Delivery Indicators:**
   - `invitationStatus` tracks **`pending` / `accepted` / `revoked` / `expired`**.
   - `emailDeliveryStatus` tracks **`queued` (`Queued (Pending Domain)`)**, **`provider_accepted`**, **`delivered`**, **`delayed`**, **`bounced`**, **`failed`**, and **`expired`**.
2. **Elimination of False Success Messages:**
   - When `inviteContact()` returns `emailDeliveryStatus === 'queued'` or `simulated === true`, `ManageTrustedContactsScreen.tsx` displays **"Invitation Queued"** explaining that email delivery is queued while domain verification is pending, rather than claiming `"Invitation Sent"`.
   - When the network is unavailable or Edge Function invocation throws/returns non-2xx, `CaregiverInvitationService` and `useTrustedContactStore` return `{ success: false, error }` cleanly without fake optimistic state.

---

## 4. Staging Activation Readiness Checklist (When Verified Domain Arrives)

Once the owned domain receives DNS verification (`SPF`, `DKIM`, `DMARC`) in Resend:
1. Configure Supabase Edge Function secrets (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_WEBHOOK_SECRET`, `EMAIL_TOKEN_ENCRYPTION_KEY`, `OUTBOX_WORKER_SECRET`) in staging first.
2. Enable Resend webhook endpoint pointing to `resend-webhook`.
3. Schedule `process-email-outbox` worker and execute controlled test invitations to approved Gmail/Outlook accounts before any customer rollout.
