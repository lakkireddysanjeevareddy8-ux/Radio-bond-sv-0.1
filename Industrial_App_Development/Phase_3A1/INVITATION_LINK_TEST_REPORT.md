# Phase 3A.1 — Secure Invitation Link & Android App Links Evaluation Report

**Files Updated:**
- [app/app.json](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/app.json) (`intentFilters` with `autoVerify: true`)
- [CaregiverInvitationService.ts](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/services/CaregiverInvitationService.ts) (`extractInviteTokenFromUrl`)
- [AppNavigator.tsx](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/navigation/AppNavigator.tsx)
- [SignInScreen.tsx](file:///c:/Users/Sanjeeva%20Reddy/Downloads/Radio-bond-sv-0.1/app/src/screens/SignInScreen.tsx)

---

## 1. Security Hardening Applied to Deep Links & Token Handling

1. **Zero HTTP GET Consumption (Email Scanner Immunity):**
   - `accept-caregiver-invitation` rejects `HTTP GET` with `405 METHOD_NOT_ALLOWED` (verified in `phase3a1IntegratedQualification.test.ts` Test 4).
   - Email link prefetchers / antivirus scanners opening an HTTPS invite URL cannot consume single-use invitation tokens.
2. **Strict Scheme & Path Parsing (`extractInviteTokenFromUrl`):**
   - Accepts only `wsg01://invite?token=...` OR HTTPS App Links (`https://<domain>/invite?token=...`) matching `/^[A-Za-z0-9_-]{16,128}$/`.
   - Rejects unencrypted `http://`, arbitrary paths, or short malformed tokens.
3. **Explicit User Acceptance Required (No Silent Consumption):**
   - `AppNavigator.tsx` displays an explicit `Alert.alert('Accept Caregiver Invitation?', ...)` naming the signed-in account email (`user.email`) and requiring the user to tap `Accept Access` (or `Decline`).
   - `SignInScreen.tsx` had the legacy email-match `trusted_contacts.update({ status: 'accepted' })` auto-grant removed and also requires explicit confirmation before consuming any `SecureStore` pending invite token after OTP verification.
   - No raw tokens are written to `logger` or analytics.

---

## 2. Verified HTTPS Android App Links Evaluation (`assetlinks.json`)

Using `wsg01://invite` alone cannot fall back cleanly if the app is not installed and can be intercepted on Android if another app registers `wsg01://`. Phase 3A.1 prepares verified HTTPS Android App Links:
- Added `expo.android.intentFilters` with `autoVerify: true`, `scheme: "https"`, `host: "invites.wsg-safety.example"`, `pathPrefix: "/invite"` in `app/app.json`.
- **Required Domain Setup Before Enabling HTTPS App Links in Production:**
  1. Replace `invites.wsg-safety.example` in `app/app.json` and `WSG_INVITE_DEEP_LINK_BASE` secret with your real domain (e.g., `invites.alerts.wsgsafety.com`).
  2. Host `https://<your-domain>/.well-known/assetlinks.json` returning `Content-Type: application/json` with your EAS/Play App Signing SHA-256 certificate fingerprints for package `com.sanjuamazing.app`.
  3. Serve a lightweight web landing page at `GET /invite` displaying Play Store/App Store install links plus a manual "Open WSG-01 App" button (preserving the token client-side, never calling `accept-caregiver-invitation` on `GET`).

---

## 3. Scenario Coverage Matrix (Verified vs Device-Pending)

| Scenario | Client/Backend Guard Status | Verification State |
|---|---|---|
| HTTP `GET` / email scanner hits URL | Rejected `405` by backend | **PASS** (Jest handler + integration script ready) |
| Signed out -> saves token -> signs up/in -> explicit confirm | Stored in `SecureStore`, confirmed via `Alert` | **PASS** (`CaregiverInvitationService` Jest; SignIn manual UI pending APK) |
| Wrong signed-in account / mismatch | Rejected `403 EMAIL_MISMATCH` | **PASS** (Jest `phase3aEmailInfrastructure.test.ts`) |
| Unverified email user | Rejected `403 EMAIL_NOT_VERIFIED` | **PASS** (Jest) |
| Expired (`>24h`) or Revoked link | Rejected `410 INVITATION_EXPIRED` / `403 INVITATION_REVOKED` | **PASS** (Jest) |
| Cold start / background tap / app not installed (physical Android) | Intent filter & fallback UX configured | **NOT EXECUTED** (Requires domain `assetlinks.json` + APK build on device) |
