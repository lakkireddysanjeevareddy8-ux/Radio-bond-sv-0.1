# WSG-01 Phase 3B — Physical Two-Phone Validation Procedure

**Status:** **PENDING** (Not yet executed on two physical phones; do not claim remote delivery as field-verified until every row below passes on live hardware against a deployed/staging Supabase stack.)

---

## Test Setup

- **Phone A (Owner):** Android device signed into verified Email A (`owner@example.com`), paired with physical WSG-01 unit over BLE/Wi-Fi.
- **Phone B (Caregiver):** Separate Android or iOS phone on a **different mobile network (cellular 4G/5G)** signed into verified Email B (`caregiver@example.com`) — **no Bluetooth pairing** to WSG-01.
- **Phone B2 (Optional Second Caregiver Phone):** Additional logged-in device for Phone B user or second caregiver to validate multi-phone & account-switch isolation.

---

## Validation Checklist

| # | Scenario | Expected Result | Status |
|---|---|---|---|
| 1 | Owner invites Email B from Family Safety screen (`Responder` role) | Invitation status shows `PENDING`, delivery status shown accurately without fake `Delivered` | Pending |
| 2 | Email B opens invitation on Phone B while signed out, then signs in | Pending token persists, explicit acceptance prompt shown, shared device appears under `Shared Devices` | Pending |
| 3 | Wrong account (Email C) attempts token acceptance | Rejected with mismatch notice; zero device access granted | Pending |
| 4 | Expired or revoked invitation token opened | Rejected cleanly; resend generates new valid token | Pending |
| 5 | Owner triggers **Send Test Alert to Caregivers** | Phone B receives `[TEST ALERT]` notification; no real emergency escalation triggered | Pending |
| 6 | Owner disconnects / turns off WSG-01 (`> 90s` without heartbeat) | Phone B shows `Offline / Stale` and true `Last` time — never `ONLINE` | Pending |
| 7 | Real hardware emergency triggered on WSG-01 while Phone B screen is **locked & app closed** | Phone B receives high-priority push notification via cellular network | Pending |
| 8 | Phone B taps **I'm Responding (Acknowledge)** | Phone A & Phone B History/Emergency screens update to `<Caregiver Name> acknowledged • Responding`; WSG-01 physical siren continues | Pending |
| 9 | Notification permission denied on Phone B | Family Safety readiness card warns setup is pending; owner overview reflects token state | Pending |
| 10 | User logs out on Phone B and logs in as Email D on Phone B | `deactivate_user_push_token` disables Phone B token for Email B without disabling Phone B2/other phones; Email B notifications stop on Phone B | Pending |
| 11 | Owner removes Caregiver B in Family Safety screen | Caregiver B loses shared device view on refresh and receives zero new emergency pushes | Pending |
| 12 | Repeated pushes / BLE+cloud duplicate `eventId` | Single notification/popup per distinct emergency event | Pending |
