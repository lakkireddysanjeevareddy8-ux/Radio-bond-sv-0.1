# WSG-01 Phase 3 Implementation Specification: Family Sharing & Durable Delivery

This specification builds on the Phase 2B foundation (`device_caregivers`, `device_caregiver_invitations`, `accept_contact_invitation_atomic`, and `emergency_notification_outbox` in Migration `13`).

---

## 1. Objectives for Phase 3

1. **Unify Caregiver Authorization onto `device_caregivers`:** Deprecate dual owner-wide (`emergency_contacts`) + device-wide (`trusted_contacts`) models in favor of explicit per-device grants (`device_id`, `role IN ('viewer','responder')`, `can_view_telemetry`, `can_acknowledge`).
2. **Secure Single-Use Email Invitation Flow:**
   - Add Edge Function `send-caregiver-invitation` (generates cryptographic 32-byte invite token, stores ONLY `token_sha256` in `device_caregiver_invitations`, emails one-time deep link via verified email provider instead of exposing tokens in client queries).
   - Caregiver signs into their **own** WSG-01 account and redeems token via atomic `accept_device_caregiver_invitation_atomic(p_token)` checking `auth.jwt() ->> 'email'`, `status = 'pending'`, and `expires_at > now()`.
   - Remove plaintext auto-acceptance solely by unverified email match in `SignInScreen.tsx`.
3. **Immediate Revocation & Token Cleanup:**
   - Add `revoke_device_caregiver(p_device_id, p_caregiver_user_id)` RPC marking `device_caregivers.status = 'revoked'`, deleting stale `device_push_tokens` rows for that revoked caregiver+device, and logging `CAREGIVER_REVOKED` in `audit_logs`.
   - Update caregiver UI (`ManageTrustedContactsScreen`, `ContactsScreen`, `useDeviceStore`) to manage `device_caregivers` cleanly without ever transmitting BLE pairing tokens to caregiver accounts.
4. **Durable Outbox Worker & Transaction Ingress:**
   - Wrap ingress persistence + `emergency_notification_outbox` enqueue in a single atomic DB RPC (`record_emergency_and_enqueue`).
   - Add scheduled worker (`process-notification-outbox`) triggered by webhook / `pg_cron` (`FOR UPDATE SKIP LOCKED`) with exponential retries + FCM/APNs delivery status updates.
   - Remove remaining client-side direct Expo Push dispatch (`EscalationEngineService.ts` direct `exp.host` fetch) once server worker + `escalate-emergency` are verified end-to-end in real staging Supabase.
5. **Real Verification Gates Before Closing Phase 3:**
   - Execute full `.github/workflows/backend-security-ci.yml` (`supabase start`, migrations `00..13+`, `pgTAP`, Deno tests, and live multi-user GoTrue API tests) plus physical multi-phone Android + iOS notification testing before claiming remote delivery readiness.
