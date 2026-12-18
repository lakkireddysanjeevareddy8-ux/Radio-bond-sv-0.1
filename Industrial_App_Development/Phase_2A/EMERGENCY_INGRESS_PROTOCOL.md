# WSG-01 Phase 2A Emergency Ingress Protocol

**Endpoint:** `POST /functions/v1/device-emergency-ingress`  
**Implementation:** `supabase/functions/device-emergency-ingress/index.ts` (`handleDeviceEmergencyIngress`)

---

## 1. Request Authentication & Payload Limits

- **HTTP Methods:** `POST` and `OPTIONS` (CORS preflight). Any other method returns `405 METHOD_NOT_ALLOWED`.
- **Payload Size Guard:** Maximum `16,384` bytes (`16 KB`), enforced via `Content-Length` pre-check and actual UTF-8 byte length check -> returns `413 PAYLOAD_TOO_LARGE`.
- **JSON Validation:** Must parse as a non-array JSON object -> `400 INVALID_JSON` or `400 MALFORMED_PAYLOAD`.
- **Required Headers / Body Fields:**
  - `x-device-id` (or `body.deviceId`): Must match `/^[A-Za-z0-9_.:-]{4,64}$/` -> `400 INVALID_DEVICE_ID`. No silent fallback to `'WSG-000001'`.
  - `x-device-token` (or `body.token`): Must be `16..256` characters -> `401 AUTH_FAILED`.
- **Database Verification:**
  1. Device must exist in `public.devices` (`401` if absent).
  2. Device must be claimed (`owner_user_id IS NOT NULL`) -> `403 DEVICE_UNCLAIMED` if unowned.
  3. Secret row must exist in `public.device_secrets` with matching `owner_user_id` (`401` / `403` otherwise).
  4. SHA-256 of presented token compared in constant time against `token_sha256` (`401 AUTH_FAILED` on mismatch; NULL secret bypass completely impossible).

---

## 2. Timestamp Normalization & Hardware Uptime Handling

Server UTC receipt time (`serverReceivedAtIso`) is always captured on arrival (`nowFn()` / `new Date().toISOString()`).

| Input `body.timestamp` | Interpretation | Stored `detected_at` | `hardware_uptime_sec` | Failure Condition |
| :--- | :--- | :--- | :--- | :--- |
| Omitted / `null` / `""` | Server time fallback | `serverReceivedAtIso` | `null` | Never fails |
| `0 <= n < 1_000_000_000` | ESP32 `millis()/1000` monotonic uptime | `serverReceivedAtIso` | `Math.floor(n)` | Negative / `NaN` -> `400 INVALID_TIMESTAMP` |
| `1_000_000_000 <= n < 1_577_836_800` | Invalid pre-2020 epoch | Rejected | — | `400 INVALID_TIMESTAMP` |
| Epoch seconds/ms (`>= 2020-01-01`) or ISO string | Hardware UTC clock time | Parsed ISO UTC | `null` | `> now + 5m` -> `400 INVALID_TIMESTAMP`; `< now - 15m` -> `409 REPLAY_REJECTED` |

`hardware_timestamp_raw` always preserves the original raw timestamp value for forensic auditing.

---

## 3. Idempotency, Concurrency, Rate Limiting & Replay Protection

- **Internal UUID vs Hardware ID:** Every accepted emergency is assigned a server-generated `id UUID` (`crypto.randomUUID()`), while the hardware's `body.eventId || body.id || x-idempotency-key` (max `128` chars) is stored in `external_event_id`.
- **Idempotency Scope:** Partial unique index `(device_id, external_event_id)` in Postgres guarantees:
  - Sequential retries return `200 OK` `{ duplicate: true, eventId: existingUuid, pushDispatched: false }`.
  - Concurrent race submissions hitting `SQLSTATE 23505` gracefully look up the winner row and return `200 OK` `{ duplicate: true, pushDispatched: false }` without firing duplicate Expo pushes.
- **Concurrent Distinct Emergencies Preserved:** Requests from the same device with distinct `external_event_id` values insert separate UUID rows and trigger independent pushes.
- **Rate Limits:** `60 req/min` pre-auth per `x-forwarded-for` client IP and `20 req/min` per authenticated `deviceId` (tracked in memory + `public.ingress_rate_limits`), returning `429 RATE_LIMITED`.
- **Nonce Replay Guard:** Optional `body.nonce` is checked against `public.ingress_replay_cache(device_id, event_key)`; duplicates return `409 REPLAY_REJECTED`.

---

## 4. Test Event Isolation & Push Contract

- `isTest` is derived when `body.is_test`, `body.isTest`, `event === 'TEST_EMERGENCY'`, `trigger === 'APP_TEST' | 'TEST'`, or `source === 'test'`.
- When `isTest === true`:
  - `emergency_events.is_test = true`, `source = 'test'`, `event_type = 'test_emergency'`.
  - Caregiver lookup (`emergency_contacts`, `trusted_contact_users`, `trusted_contacts`) is skipped; only owner tokens (when `notify_owner !== false`) receive the test alert.
  - Response returns `caregiverEscalationSuppressed: true`.
- Expo push notifications use `channelId: 'emergency_alerts_v2'` and include both `eventId` (UUID) and `externalEventId`.
