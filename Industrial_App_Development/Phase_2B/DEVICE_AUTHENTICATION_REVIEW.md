# WSG-01 Phase 2B Device Authentication Review

## 1. Architecture & Secret Lifecycle Audit

- **Secret Generation & Storage:** Mobile client generates a 32-byte cryptographically random hex pairing token, writes it over BLE to ESP32 NVS, stores it locally in `expo-secure-store`, and syncs it via `upsert_device_secret(p_device_id, p_raw_token, p_claim_proof)`.
- **Device-Specific Isolation:** `public.device_secrets` is keyed by `device_id` (`PK`) with `owner_user_id NOT NULL` and `REVOKE ALL ON public.device_secrets FROM anon, authenticated`. `public.devices` has NO `device_token` column (`DROP COLUMN IF EXISTS device_token`).
- **Mandatory Device Auth:** `device-emergency-ingress` validates `devices.owner_user_id IS NOT NULL` (`403 DEVICE_UNCLAIMED`), checks `device_secrets.owner_user_id === devices.owner_user_id`, hashes the presented token with WebCrypto `SHA-256`, and compares against `device_secrets.token_sha256` in constant time (`timingSafeEqual`).
- **Credential Rotation & Revocation (`rotate_device_secret`):** Added in Migration `13`. Calling `rotate_device_secret(p_device_id, p_new_token)` as verified owner requires `>= 32` chars, increments `token_version`, overwrites `token_sha256` & `device_token`, logs `DEVICE_SECRET_ROTATED` in `audit_logs`, and **immediately invalidates the old credential** on `device-emergency-ingress` (`401 AUTH_FAILED`).
- **Ownership Transfer Cut-off:** `transfer_device_ownership` updates `device_secrets.owner_user_id` atomically inside `SECURITY DEFINER`, revoking the former owner's access immediately.
- **Zero Log/Response Secret Exposure:** Verified `device-emergency-ingress`, `SecureTokenStorage`, and `EmergencyPushService` never echo tokens, hashes, or `Authorization` headers in logs or responses.

---

## 2. Is Plaintext Vault Recovery Necessary? Architectural Assessment

In Phase 2A/2B, `device_secrets` stores both `token_sha256` (used for ingress verification) AND vaulted `device_token` (returned ONLY via `get_owner_device_secret` / `get_owner_device_secrets` after strict `devices.owner_user_id = auth.uid()` verification).

**Why it exists right now:**
- The current ESP32 firmware checks the exact 32-byte pairing token locally in BLE GATT commands (`GET_STATUS`, `TEST_EMERGENCY`, `CANCEL_TEST`, `ACK_EMERGENCY`). If the verified device owner reinstalls the app or signs in on a second personal phone (without factory-resetting/re-pairing via physical button), the new phone needs the existing BLE pairing token so Bluetooth commands still authenticate.
- Caregivers NEVER need BLE admin/pairing tokens and are strictly blocked (`FORBIDDEN`) from `get_owner_device_secret` — they interact via cloud emergencies and acknowledgments only.

**Recommended Harder Alternatives for Future Manufacturing Firmware (Phase 3+):**
1. **Hash-Only Cloud + Explicit Re-Pair / BLE ECDH Session Key Derivation (Strongest):** Do not store plaintext BLE secrets in the cloud at all. Keep only `token_sha256` in `device_secrets` for HTTP ingress, and allow new owner devices to either tap a physical button on WSG-01 (2-second press) to issue a per-phone sub-token or exchange an asymmetric ECDSA/ECDH certificate signed via short-lived Supabase session proof.
2. **Envelope Encryption with KMS/Vault Key (Interim Hardening):** If multi-device silent recovery without re-pairing remains a product UX requirement, encrypt `device_token` at rest inside PostgreSQL using `pgsodium` / Supabase Vault (`AES-GCM` with server-managed key ID not stored in `public` tables) so even a raw DB dump of `public.device_secrets` reveals only ciphertext and `token_sha256`.
