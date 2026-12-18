# WSG-01 Phase 2B Family Sharing & Caregiver Authorization Architecture

## 1. Audit of Conflicting / Duplicated Legacy Models

| Table / Service | Scope Model | Verified Issues Found in Phase 2B Audit | Phase 2B Remediation |
| :--- | :--- | :--- | :--- |
| `trusted_contacts` + `useTrustedContactStore.ts` | Per-device (`device_id`) | Owner insert did not verify caller owned `device_id`; invitee update allowed altering `device_id`/`owner_user_id`/`contact_email` and re-accepting rejected invites; `inviteContact` fell back to `'00000000-...'` and returned `success: true` on DB failure; `removeContact`/`acceptInvite` ignored errors. | Fixed RLS + `trg_guard_trusted_contacts_invitee_update` in Migration `13`; fixed `useTrustedContactStore.ts` to require auth and fail closed on DB errors. |
| `emergency_contacts` + `contact_invitations` + `trusted_contact_users` + `EmergencyContactService.ts` | Per-owner (`owner_user_id` -> grants access to ALL owner's devices) | `contact_invitations` update lacked `status = 'pending' AND expires_at > now()` (replayable!); `trusted_contact_users` allowed self-re-insertion without checking invitation status/expiry or `is_enabled`; `addContact` returned `success: true` when invite failed; `acceptInvitation` returned `success: true` when link insert failed. | Added expiry + single-use RLS, `trg_guard_contact_invitations_invitee_update`, `accept_contact_invitation_atomic(UUID)` RPC; fixed `EmergencyContactService.ts` rollback & fail-closed checks; hardened `SignInScreen.tsx` auto-link to `pending` only. |
| `device_push_tokens` vs `notification_devices` | Dual push token stores | `device_push_tokens.user_id` was `TEXT` vs `UUID` (`10` vs `supabase_schema.sql`), plus stale tokens risked targeting revoked caregivers. | Unified `user_id::text = auth.uid()::text` in Migration `13`; all Edge Functions filter legacy tokens strictly against currently active authorized users. |

---

## 2. Unified Device-Scoped Model Created for Phase 3 (`Migration 13`)

Created two clean, device-scoped foundation tables without altering existing UI flows:
1. **`public.device_caregivers`**
   - Unique per `(device_id, caregiver_user_id)`.
   - Supports per-device roles (`'viewer' | 'responder'`), fine-grained capabilities (`can_view_telemetry`, `can_acknowledge`), instant revocation (`status = 'revoked'`, `revoked_at`, `revoked_by`), and separate caregiver accounts (no Bluetooth pairing or device secrets shared).
2. **`public.device_caregiver_invitations`**
   - Stores SHA-256 `token_sha256` (never raw invite tokens), `invitee_email`, `device_id`, `role`, single-use `status ('pending' | 'accepted' | 'revoked' | 'expired')`, `expires_at`, `consumed_at`, and `consumed_by`.
   - `is_device_caregiver(p_device_id)` in Migration `13` and push dispatch functions already recognize active `device_caregivers` cleanly alongside migrated legacy links.
