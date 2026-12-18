# WSG-01 Phase 3B — Caregiver Onboarding & Invitation Recovery Report

## 1. End-to-End Caregiver Onboarding Workflow

1. **Owner Sends Invitation:**
   - Owner opens **Family Safety Network** (`ManageTrustedContactsScreen.tsx`), picks an owned device via the device selector, opens **Add Family Member**, enters Name, Relationship (`Daughter`, `Son`, `Spouse`, etc.), Role (`Responder` or `Viewer`), and Email Address.
   - `create-caregiver-invitation` Edge Function verifies owner JWT, validates email format, applies rate limits, hashes a 32-byte cryptographically random token (SHA-256), seals a short-lived AES-GCM payload, and atomically creates the `device_caregiver_invitations` row + `email_outbox` job.
   - **Honest Status Feedback:** UI alerts clearly indicate `"Invitation Queued"` whenever `emailDeliveryStatus === 'queued'` (including while the verified Resend sending domain awaits GitHub Education approval), never claiming email delivery succeeded prematurely.

2. **Recipient Opens Invitation Link or Enters Code:**
   - Deep links (`wsg01://invite?...` or HTTPS app link) and manual token paste in `ManageTrustedContactsScreen.tsx` pass the token through `CaregiverInvitationService`.
   - If the recipient is not signed in yet, `CaregiverInvitationService.storePendingInviteToken(token)` persists the token across app restart / sign-up.
   - HTTP GET requests to `accept-caregiver-invitation` return `405` so automated mail scanners cannot consume tokens.

3. **Verified Account Sign-In & Explicit Acceptance:**
   - Recipient signs into their own WSG-01 account with a verified email matching the invited email.
   - Wrong-account sign-ins are rejected (`403 EMAIL_MISMATCH`); expired/revoked invitations fail cleanly (`INVITATION_EXPIRED`, `INVITATION_REVOKED`).
   - Matching emails NEVER auto-grant access without explicit user acceptance (`SignInScreen.tsx` verified against auto-accept).

4. **Shared Device Activation & Notification Readiness (Zero Bluetooth Pairing):**
   - Upon explicit acceptance via `accept_caregiver_invitation_v2_atomic`, `device_caregivers` becomes `'active'`.
   - `useDeviceStore.loadSharedDevices()` loads the unit via `get_my_shared_devices()`.
   - Caregiver can inspect their phone's permission & Expo push token state and run **Verify & Test Phone Alerts** (`EmergencyPushService.triggerCaregiverReadinessTestNotification()`), followed by an owner-triggered `send-caregiver-test-alert` across live backend connectivity.

---

## 2. Failure & Edge-Case Handling

- **App Terminated Mid-Onboarding:** Pending token recovery via `CaregiverInvitationService.getPendingInviteToken()`.
- **Network Outage During Invite:** Returns `{ success: false, error }` without fake optimistic confirmation.
- **Account Switching on Same Phone:** `useAppStore.signOut()` invokes `EmergencyPushService.deactivateCurrentInstallationToken()` BEFORE `supabase.auth.signOut()`, then calls `useDeviceStore.getState().clearAccountSessionDevices()` and `useTrustedContactStore.getState().resetStore()`.
