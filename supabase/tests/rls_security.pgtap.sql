-- ============================================================================
-- WSG-01 Phase 2B pgTAP Database & Cross-Tenant RLS Security Qualification Suite
-- Execute against an isolated local Postgres/Supabase instance via:
--   supabase test db   (or pg_prove -d <test_db_url> supabase/tests/rls_security.pgtap.sql)
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;
SELECT plan(113);

-- 1. Schema, Secret Isolation & Constraint Verification
SELECT has_table('public', 'device_secrets', 'Isolated device_secrets vault table exists');
SELECT has_table('public', 'device_caregivers', 'Unified device_caregivers table exists');
SELECT has_table('public', 'device_caregiver_invitations', 'Unified device_caregiver_invitations table exists');
SELECT has_table('public', 'emergency_notification_outbox', 'Durable notification outbox exists');
SELECT hasnt_column('public', 'devices', 'device_token', 'Public devices table must not contain plaintext device_token column');
SELECT has_index('public', 'emergency_events', 'idx_emergency_events_device_external_id', 'DB-level (device_id, external_event_id) idempotency index exists');

-- 2. Seed Isolated Test Identities (wrapped inside rollback transaction)
INSERT INTO auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
VALUES
  ('11111111-1111-4111-8111-111111111111', '00000000-0000-0000-0000-000000000000', 'ownera@wsg.test', 'hash', now(), '{}', '{}', 'authenticated', 'authenticated', now(), now()),
  ('22222222-2222-4222-8222-222222222222', '00000000-0000-0000-0000-000000000000', 'ownerb@wsg.test', 'hash', now(), '{}', '{}', 'authenticated', 'authenticated', now(), now()),
  ('33333333-3333-4333-8333-333333333333', '00000000-0000-0000-0000-000000000000', 'caregiver.active@wsg.test', 'hash', now(), '{}', '{}', 'authenticated', 'authenticated', now(), now()),
  ('44444444-4444-4444-8444-444444444444', '00000000-0000-0000-0000-000000000000', 'caregiver.pending@wsg.test', 'hash', now(), '{}', '{}', 'authenticated', 'authenticated', now(), now()),
  ('55555555-5555-4555-8555-555555555555', '00000000-0000-0000-0000-000000000000', 'caregiver.revoked@wsg.test', 'hash', now(), '{}', '{}', 'authenticated', 'authenticated', now(), now()),
  ('66666666-6666-4666-8666-666666666666', '00000000-0000-0000-0000-000000000000', 'unrelated@wsg.test', 'hash', now(), '{}', '{}', 'authenticated', 'authenticated', now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.devices (id, owner_user_id, name, device_name)
VALUES
  ('WSG-PGTAP-A', '11111111-1111-4111-8111-111111111111', 'Bath A', 'WSG-PGTAP-A'),
  ('WSG-PGTAP-B', '22222222-2222-4222-8222-222222222222', 'Bath B', 'WSG-PGTAP-B'),
  ('WSG-PGTAP-UNCLAIMED', NULL, 'Unclaimed', 'WSG-PGTAP-UNCLAIMED');

INSERT INTO public.device_secrets (device_id, owner_user_id, token_sha256, device_token)
VALUES (
  'WSG-PGTAP-A',
  '11111111-1111-4111-8111-111111111111',
  encode(sha256(convert_to('secret-token-pgtap-000000000001', 'UTF8')), 'hex'),
  'secret-token-pgtap-000000000001'
);

INSERT INTO public.telemetry (device_id, presence, state) VALUES ('WSG-PGTAP-A', true, 'OCCUPIED');

INSERT INTO public.emergency_events (id, owner_user_id, device_id, external_event_id, event_type, severity, status, source, is_test)
VALUES
  ('99999999-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'WSG-PGTAP-A', 'EXT-REAL-1', 'emergency', 'critical', 'active', 'fall_or_immobility', false),
  ('99999999-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'WSG-PGTAP-A', 'EXT-TEST-1', 'test_emergency', 'critical', 'active', 'test', true);

INSERT INTO public.emergency_contacts (id, owner_user_id, name, relationship, email, is_enabled)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', 'Active Caregiver', 'Family', 'caregiver.active@wsg.test', true),
  ('aaaaaaaa-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'Pending Caregiver', 'Family', 'caregiver.pending@wsg.test', true),
  ('aaaaaaaa-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'Revoked Caregiver', 'Family', 'caregiver.revoked@wsg.test', false);

INSERT INTO public.contact_invitations (id, owner_user_id, contact_id, invite_token, status, expires_at)
VALUES
  ('bbbbbbbb-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-2222-4222-8222-222222222222', 'inv-pending', 'pending', now() + interval '1 day'),
  ('bbbbbbbb-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-3333-4333-8333-333333333333', 'inv-expired', 'pending', now() - interval '1 hour');

INSERT INTO public.trusted_contact_users (contact_id, contact_user_id, status)
VALUES
  ('aaaaaaaa-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'active'),
  ('aaaaaaaa-3333-4333-8333-333333333333', '55555555-5555-4555-8555-555555555555', 'revoked');

-- 3. SECURITY DEFINER Function Privilege Audit
SELECT ok(
  NOT has_function_privilege('anon', 'public.get_owner_device_secret(text)', 'EXECUTE'),
  'anon cannot execute get_owner_device_secret'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.transfer_device_ownership(text, text)', 'EXECUTE'),
  'anon cannot execute transfer_device_ownership'
);

-- 4. Anonymous User Rejection
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$ SELECT count(*) FROM public.devices $$,
  '42501', NULL, 'anon is denied table access to devices'
);
SELECT throws_ok(
  $$ SELECT count(*) FROM public.device_secrets $$,
  '42501', NULL, 'anon is denied table access to device_secrets'
);

-- 5. Owner B Cross-Account Isolation
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.devices WHERE id IN ('WSG-PGTAP-A', 'WSG-PGTAP-UNCLAIMED')),
  0,
  'Owner B cannot see Owner A device or unclaimed device'
);
SELECT is(
  (SELECT count(*)::int FROM public.telemetry WHERE device_id = 'WSG-PGTAP-A'),
  0,
  'Owner B cannot read Owner A telemetry'
);
SELECT is(
  (SELECT count(*)::int FROM public.emergency_events WHERE owner_user_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'Owner B cannot read Owner A emergency history'
);
SELECT throws_ok(
  $$ SELECT public.get_owner_device_secret('WSG-PGTAP-A') $$,
  'P0001', NULL, 'Owner B cannot extract Owner A device secret via RPC'
);
SELECT throws_ok(
  $$ INSERT INTO public.device_push_tokens (user_id, device_id, platform, push_token) VALUES ('22222222-2222-4222-8222-222222222222', 'WSG-PGTAP-A', 'android', 'ExponentPushToken[ATK]') $$,
  '42501', NULL, 'Owner B cannot register push token for Owner A device'
);
SELECT throws_ok(
  $$ SELECT public.transfer_device_ownership('WSG-PGTAP-A', 'ownerb@wsg.test') $$,
  'P0001', NULL, 'Owner B cannot transfer Owner A device ownership'
);
SELECT throws_ok(
  $$ UPDATE public.devices SET owner_user_id = '11111111-1111-4111-8111-111111111111' WHERE id = 'WSG-PGTAP-B' $$,
  '42501', NULL, 'Direct REST owner_user_id column update blocked by trigger outside authorized RPC'
);

-- 6. Active Caregiver Permissions, Credential Block, Test Isolation & Field-Tamper Guard
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","email":"caregiver.active@wsg.test","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.emergency_events WHERE device_id = 'WSG-PGTAP-A'),
  1,
  'Active caregiver sees real emergency but NOT isolated test emergency'
);
SELECT throws_ok(
  $$ SELECT public.get_owner_device_secret('WSG-PGTAP-A') $$,
  'P0001', NULL, 'Active caregiver cannot extract device secret'
);
SELECT throws_ok(
  $$ UPDATE public.emergency_events SET status = 'cancelled' WHERE id = '99999999-1111-4111-8111-111111111111' $$,
  '42501', NULL, 'Caregiver cannot cancel/resolve emergency'
);
SELECT throws_ok(
  $$ UPDATE public.emergency_events SET status = 'acknowledged', owner_user_id = '33333333-3333-4333-8333-333333333333' WHERE id = '99999999-1111-4111-8111-111111111111' $$,
  '42501', NULL, 'Caregiver cannot tamper with owner_user_id during acknowledgement'
);
SELECT throws_ok(
  $$ UPDATE public.emergency_events SET status = 'acknowledged', device_id = 'WSG-PGTAP-B' WHERE id = '99999999-1111-4111-8111-111111111111' $$,
  '42501', NULL, 'Caregiver cannot tamper with device_id during acknowledgement'
);
SELECT throws_ok(
  $$ SELECT set_config('wsg.allow_lifecycle_transition', 'on', true); UPDATE public.emergency_events SET status = 'acknowledged', owner_user_id = '33333333-3333-4333-8333-333333333333' WHERE id = '99999999-1111-4111-8111-111111111111' $$,
  '42501', NULL, 'Caregiver cannot alter owner_user_id even if lifecycle transition GUC is set'
);
SELECT is(
  (SELECT owner_user_id::text FROM public.emergency_events WHERE id = '99999999-1111-4111-8111-111111111111'),
  '11111111-1111-4111-8111-111111111111',
  'Unauthorized caregiver updates leave emergency owner_user_id unchanged'
);
SELECT is(
  (SELECT device_id || ':' || status || ':' || is_test::text FROM public.emergency_events WHERE id = '99999999-1111-4111-8111-111111111111'),
  'WSG-PGTAP-A:active:false',
  'Unauthorized caregiver updates leave emergency device_id, status, and is_test unchanged'
);
SELECT lives_ok(
  $$ UPDATE public.emergency_events SET status = 'acknowledged' WHERE id = '99999999-1111-4111-8111-111111111111' $$,
  'Active caregiver CAN validly acknowledge real emergency'
);

-- 7. Pending & Revoked Caregiver Rejection
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', true);
SELECT set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-8444-444444444444","email":"caregiver.pending@wsg.test","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.emergency_events WHERE device_id = 'WSG-PGTAP-A'),
  0,
  'Pending caregiver cannot read active emergencies before acceptance'
);

SELECT set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
SELECT set_config('request.jwt.claims', '{"sub":"55555555-5555-4555-8555-555555555555","email":"caregiver.revoked@wsg.test","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.emergency_events WHERE device_id = 'WSG-PGTAP-A'),
  0,
  'Revoked/disabled caregiver cannot read emergencies'
);
SELECT throws_ok(
  $$ INSERT INTO public.trusted_contact_users (contact_id, contact_user_id, status) VALUES ('aaaaaaaa-3333-4333-8333-333333333333', '55555555-5555-4555-8555-555555555555', 'active') $$,
  '42501', NULL, 'Revoked caregiver cannot self-re-insert into trusted_contact_users'
);

-- 8. Secret Rotation & Ownership Transfer Verification as Owner A
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","email":"ownera@wsg.test","role":"authenticated"}', true);

SELECT is(
  public.get_owner_device_secret('WSG-PGTAP-A'),
  'secret-token-pgtap-000000000001',
  'Verified Owner A can retrieve own device secret'
);
SELECT lives_ok(
  $$ SELECT public.rotate_device_secret('WSG-PGTAP-A', 'rotated-secret-token-pgtap-0000000002') $$,
  'Owner A can rotate device secret'
);
SELECT is(
  public.get_owner_device_secret('WSG-PGTAP-A'),
  'rotated-secret-token-pgtap-0000000002',
  'Owner A retrieves rotated secret after rotation'
);
SELECT lives_ok(
  $$ SELECT public.transfer_device_ownership('WSG-PGTAP-A', 'ownerb@wsg.test') $$,
  'Owner A can transfer ownership to Owner B'
);
SELECT throws_ok(
  $$ SELECT public.get_owner_device_secret('WSG-PGTAP-A') $$,
  'P0001', NULL, 'Former Owner A immediately loses secret access after ownership transfer'
);

-- 9. Phase 2C: Unlinked Email Fallback Rejection & Atomic Ingress + Outbox + Strict Reboot Guard
RESET ROLE;

INSERT INTO public.devices (id, owner_user_id, name, device_name)
VALUES ('WSG-PGTAP-2C', '11111111-1111-4111-8111-111111111111', 'Bath 2C', 'WSG-PGTAP-2C');

INSERT INTO public.trusted_contacts (device_id, owner_user_id, contact_user_id, contact_email, status)
VALUES ('WSG-PGTAP-2C', '11111111-1111-4111-8111-111111111111', NULL, 'unrelated@wsg.test', 'accepted');

INSERT INTO public.notification_devices (user_id, platform, push_token, is_active)
VALUES ('11111111-1111-4111-8111-111111111111', 'android', 'ExponentPushToken[PGTAP_OWNER_A]', true)
ON CONFLICT (user_id, push_token) DO NOTHING;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  public.is_device_caregiver('WSG-PGTAP-2C'),
  false,
  'Unlinked trusted_contacts row (contact_user_id IS NULL) MUST NOT grant access by matching email alone'
);

RESET ROLE;
SELECT ok(
  NOT has_function_privilege('authenticated', 'public.ingest_emergency_atomic(uuid, text, uuid, text, text, text, text, text, boolean, timestamptz, timestamptz, text, bigint, double precision, double precision, boolean, jsonb, text, text)', 'EXECUTE'),
  'authenticated clients cannot call internal ingest_emergency_atomic RPC directly'
);

SELECT is(
  (public.ingest_emergency_atomic(
    '88888888-1111-4111-8111-111111111111'::uuid,
    'WSG-PGTAP-2C',
    '11111111-1111-4111-8111-111111111111'::uuid,
    'EVT-ATOMIC-1',
    'emergency',
    'critical',
    'fall_or_immobility',
    'RADAR_FALL',
    false,
    '2026-12-18T10:00:00Z'::timestamptz,
    '2026-12-18T10:00:00Z'::timestamptz,
    '120',
    120,
    NULL, NULL, false, '{}'::jsonb, 'Emergency', 'Body'
  ) ->> 'duplicate')::boolean,
  false,
  'ingest_emergency_atomic creates new emergency cleanly'
);

SELECT is(
  (SELECT count(*)::int FROM public.emergency_notification_outbox WHERE emergency_event_id = '88888888-1111-4111-8111-111111111111'::uuid),
  1,
  'ingest_emergency_atomic atomically enqueues durable outbox job inside the same transaction'
);

SET LOCAL ROLE service_role;
UPDATE public.emergency_events SET status = 'resolved' WHERE id = '88888888-1111-4111-8111-111111111111'::uuid;
RESET ROLE;

SELECT is(
  (public.ingest_emergency_atomic(
    '88888888-2222-4222-8222-222222222222'::uuid,
    'WSG-PGTAP-2C',
    '11111111-1111-4111-8111-111111111111'::uuid,
    'EVT-ATOMIC-1',
    'emergency',
    'critical',
    'fall_or_immobility',
    'RADAR_FALL',
    false,
    '2026-12-18T11:00:00Z'::timestamptz,
    '2026-12-18T11:00:00Z'::timestamptz,
    '120',
    120,
    NULL, NULL, false, '{}'::jsonb, 'Emergency', 'Body'
  ) ->> 'duplicate')::boolean,
  true,
  'Retrying an already-resolved event with identical uptime (120 == 120) MUST NOT generate a new emergency'
);

SELECT is(
  (public.ingest_emergency_atomic(
    '88888888-3333-4333-8333-333333333333'::uuid,
    'WSG-PGTAP-2C',
    '11111111-1111-4111-8111-111111111111'::uuid,
    'EVT-ATOMIC-1',
    'emergency',
    'critical',
    'fall_or_immobility',
    'RADAR_FALL',
    false,
    '2026-12-18T11:05:00Z'::timestamptz,
    '2026-12-18T11:05:00Z'::timestamptz,
    '5',
    5,
    NULL, NULL, false, '{}'::jsonb, 'Emergency', 'Body'
  ) ->> 'reboot_disambiguated')::boolean,
  true,
  'True ESP32 reboot monotonic wrap (5 < 120 after >60s) disambiguates cleanly and persists new alarm'
);

-- 8. Phase 3A & 3A.1 Email Outbox, Atomic Invitations & Buffered Webhooks (Assertions 35-44)
SET LOCAL ROLE anon;
SELECT throws_ok(
  $$ SELECT count(*) FROM public.email_outbox $$,
  '42501', NULL, 'anon is denied table access to email_outbox'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","email":"ownera@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT count(*) FROM public.email_outbox $$,
  '42501', NULL, 'authenticated owner is denied direct REST access to email_outbox'
);
SELECT throws_ok(
  $$ SELECT count(*) FROM public.email_webhook_events $$,
  '42501', NULL, 'authenticated users cannot query raw email_webhook_events'
);

RESET ROLE;

SELECT throws_ok(
  $$ INSERT INTO public.email_outbox (email_type, recipient_email, subject, template_name, protected_token_payload, idempotency_key)
     VALUES ('caregiver_invitation', 'x@wsg.test', 'Test', 'caregiver_invitation_v1', 'plain_shortlived:raw', 'bad-plain-1') $$,
  '23514', NULL, 'DB CHECK constraint forbids unencrypted plain_shortlived tokens in email_outbox'
);

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.create_caregiver_invitation_atomic(uuid, text, text, text, text, text, text, text, text, jsonb, timestamptz, timestamptz, timestamptz)', 'EXECUTE'),
  'authenticated role cannot bypass create-caregiver-invitation Edge Function to call atomic RPC directly'
);

-- Atomic invite creation + resend token rotation cancels old outbox job cleanly
WITH created AS (
  SELECT public.create_caregiver_invitation_atomic(
    '11111111-1111-4111-8111-111111111111'::uuid,
    'WSG-PGTAP-2C',
    'unrelated@wsg.test',
    encode(sha256('pgtap-tok-1'::bytea), 'hex'),
    'aesgcm:iv1.ct1',
    'responder',
    'Unrelated',
    'Family',
    'Invite',
    '{}'::jsonb,
    now() + interval '24 hours',
    now() - interval '1 minute',
    now()
  ) AS res
)
SELECT is(
  (SELECT (res -> 'outbox_job' ->> 'id') IS NOT NULL FROM created),
  true,
  'create_caregiver_invitation_atomic creates invitation and encrypted outbox job atomically'
);

SELECT is(
  (
    SELECT (public.resend_caregiver_invitation_atomic(
      '11111111-1111-4111-8111-111111111111'::uuid,
      (SELECT id FROM public.device_caregiver_invitations WHERE device_id = 'WSG-PGTAP-2C' AND invitee_email = 'unrelated@wsg.test' LIMIT 1),
      encode(sha256('pgtap-tok-2'::bytea), 'hex'),
      'aesgcm:iv2.ct2',
      'Resend',
      '{}'::jsonb,
      now() + interval '24 hours',
      now() + interval '60 seconds',
      now()
    ) ->> 'resend_count')::int
  ),
  1,
  'resend_caregiver_invitation_atomic rotates token hash and enqueues replacement outbox row atomically'
);

SELECT is(
  (SELECT count(*)::int FROM public.email_outbox WHERE device_id = 'WSG-PGTAP-2C' AND status = 'cancelled' AND protected_token_payload IS NULL),
  1,
  'Superseded outbox job from resend is cancelled with protected_token_payload wiped to NULL'
);

-- Pre-commit buffered webhook is replayed cleanly when worker stores provider_message_id
SELECT is(
  (public.apply_resend_webhook_event(
    'svix-precommit-1',
    're_precommit_msg_1',
    'email.delivered',
    now(),
    NULL,
    '{"type":"email.delivered"}'::jsonb
  ) ->> 'buffered')::boolean,
  true,
  'Signed webhook arriving BEFORE worker commits provider_message_id is buffered cleanly'
);

SELECT is(
  (
    SELECT (public.store_outbox_provider_accepted(
      (SELECT id FROM public.email_outbox WHERE device_id = 'WSG-PGTAP-2C' AND status = 'processing' LIMIT 1),
      'resend',
      're_precommit_msg_1',
      now()
    ) ->> 'status')
  ),
  'delivered',
  'store_outbox_provider_accepted commits provider_message_id and replays buffered webhook to delivered'
);

-- Atomic invite acceptance activates device_caregivers AND revocation removes access cleanly
SELECT is(
  (public.accept_caregiver_invitation_v2_atomic(
    '66666666-6666-4666-8666-666666666666'::uuid,
    'unrelated@wsg.test',
    'Unrelated User',
    encode(sha256('pgtap-tok-2'::bytea), 'hex'),
    NULL,
    now()
  ) ->> 'device_id'),
  'WSG-PGTAP-2C',
  'accept_caregiver_invitation_v2_atomic consumes token and grants device_caregivers access atomically'
);

-- 9. Phase 3B Family Safety Network, Shared Devices, Synchronized Ack & Token Deactivation (Assertions 48-55)
SELECT has_table('public', 'emergency_acknowledgements', 'Phase 3B emergency_acknowledgements table exists');

SELECT throws_ok(
  $$ INSERT INTO public.device_caregivers (device_id, owner_user_id, caregiver_user_id, caregiver_email, status)
     VALUES ('WSG-PGTAP-2C', '11111111-1111-4111-8111-111111111111'::uuid, '11111111-1111-4111-8111-111111111111'::uuid, 'ownera@wsg.test', 'active') $$,
  '23514', NULL, 'DB constraint device_caregivers_not_self_check blocks adding owner as own caregiver'
);

INSERT INTO public.emergency_events (id, owner_user_id, device_id, external_event_id, event_type, severity, status, source, is_test)
VALUES ('99999999-3333-4333-8333-333333333333'::uuid, '11111111-1111-4111-8111-111111111111'::uuid, 'WSG-PGTAP-2C', 'EXT-3B-REAL-1', 'emergency', 'critical', 'active', 'fall_or_immobility', false);

INSERT INTO public.notification_devices (user_id, platform, push_token, device_name, is_active)
VALUES
  ('66666666-6666-4666-8666-666666666666'::uuid, 'android', 'ExponentPushToken[PGTAP_CG_PHONE_1]', 'Caregiver Phone', true),
  ('11111111-1111-4111-8111-111111111111'::uuid, 'android', 'ExponentPushToken[PGTAP_OWNER_PHONE_1]', 'Owner Phone', true)
ON CONFLICT (user_id, push_token) DO NOTHING;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.get_my_shared_devices() WHERE device_id = 'WSG-PGTAP-2C'),
  1,
  'Accepted caregiver sees shared device WSG-PGTAP-2C via get_my_shared_devices without Bluetooth pairing'
);

SELECT throws_ok(
  $$ SELECT * FROM public.get_device_family_overview('WSG-PGTAP-2C') $$,
  'P0001', NULL, 'Caregiver cannot invoke owner-only get_device_family_overview'
);

SELECT is(
  (public.acknowledge_emergency_synchronized(
    '99999999-3333-4333-8333-333333333333'::uuid,
    'responding',
    'Unrelated Responder'
  ) ->> 'physical_alarm_silenced')::boolean,
  false,
  'Caregiver synchronized acknowledgement marks responding without silencing physical alarm'
);

SELECT throws_ok(
  $$ SELECT public.acknowledge_emergency_synchronized('99999999-3333-4333-8333-333333333333'::uuid, 'resolved', 'Unrelated Responder') $$,
  'P0001', NULL, 'Caregiver cannot resolve or cancel emergency via acknowledge_emergency_synchronized'
);

SELECT is(
  (public.deactivate_user_push_token('ExponentPushToken[PGTAP_CG_PHONE_1]') ->> 'deactivated_notification_devices')::int,
  1,
  'deactivate_user_push_token deactivates calling user token only'
);

RESET ROLE;

SELECT is(
  (SELECT is_active FROM public.notification_devices WHERE push_token = 'ExponentPushToken[PGTAP_OWNER_PHONE_1]' LIMIT 1),
  true,
  'Logging out caregiver phone leaves owner phone push token active'
);

-- 10. Phase 4 Emergency Lifecycle State Machine, Outbox Receipts, Crash Recovery & Server Escalation (Assertions 56-65)
SELECT has_table('public', 'emergency_escalations', 'Phase 4 emergency_escalations table exists');

SELECT is(
  (public.ingest_emergency_atomic(
    '77777777-4444-4444-8444-444444444444'::uuid,
    'WSG-PGTAP-2C',
    '11111111-1111-4111-8111-111111111111'::uuid,
    'EVT-PHASE4-1',
    'emergency',
    'critical',
    'fall_or_immobility',
    'RADAR_FALL',
    false,
    now(),
    now(),
    '500',
    500,
    NULL, NULL, false, '{}'::jsonb, 'Emergency', 'Phase 4 body'
  ) ->> 'escalation_status'),
  'scheduled',
  'ingest_emergency_atomic schedules server-side escalation atomically in PostgreSQL'
);

SELECT is(
  (SELECT (public.transition_emergency_lifecycle(
    '77777777-4444-4444-8444-444444444444'::uuid,
    'DISPATCHING',
    NULL, 'worker', 'Worker started dispatch', '{}'::jsonb
  ) ->> 'to_state')),
  'DISPATCHING',
  'transition_emergency_lifecycle advances NOTIFICATION_QUEUED to DISPATCHING'
);

-- Claim due escalation with past deadline, verify second concurrent claim yields zero duplicates
UPDATE public.emergency_escalations
SET next_escalation_at = now() - interval '5 seconds'
WHERE emergency_event_id = '77777777-4444-4444-8444-444444444444'::uuid;

SELECT is(
  (SELECT count(*)::int FROM public.claim_due_emergency_escalations('worker-p4-1', 10, 45, now())
   WHERE emergency_event_id = '77777777-4444-4444-8444-444444444444'::uuid),
  1,
  'claim_due_emergency_escalations claims due escalation job exclusively'
);

SELECT is(
  (SELECT count(*)::int FROM public.claim_due_emergency_escalations('worker-p4-2', 10, 45, now())
   WHERE emergency_event_id = '77777777-4444-4444-8444-444444444444'::uuid),
  0,
  'Concurrent claim_due_emergency_escalations skips already leased job'
);

-- Simulate worker crash on outbox job -> claim_emergency_outbox_jobs recovers stale lease cleanly
INSERT INTO public.emergency_notification_outbox (
  emergency_event_id, device_id, recipient_user_id, push_token, channel,
  payload, status, attempts, lease_owner, lease_expires_at, next_attempt_at
) VALUES (
  '77777777-4444-4444-8444-444444444444'::uuid, 'WSG-PGTAP-2C', '11111111-1111-4111-8111-111111111111'::uuid,
  'ExponentPushToken[CRASHED_LEASE_TOK]', 'expo_push', '{}'::jsonb,
  'processing', 1, 'dead-worker', now() - interval '2 minutes', now() - interval '2 minutes'
) ON CONFLICT (emergency_event_id, recipient_user_id, push_token) DO NOTHING;

SELECT is(
  (SELECT recovered_from_crash FROM public.claim_emergency_outbox_jobs('worker-recovery-1', 20, 45, now())
   WHERE push_token = 'ExponentPushToken[CRASHED_LEASE_TOK]' LIMIT 1),
  true,
  'claim_emergency_outbox_jobs reclaims abandoned job after worker lease expiry'
);

-- Invalid token reconciliation writes dead_letter & deactivates bad push token
SELECT is(
  (public.reconcile_emergency_outbox_attempt(
    (SELECT id FROM public.emergency_notification_outbox WHERE push_token = 'ExponentPushToken[PGTAP_OWNER_PHONE_1]' AND emergency_event_id = '77777777-4444-4444-8444-444444444444'::uuid LIMIT 1),
    'invalid_token', NULL, 'DeviceNotRegistered', 'Token expired at APNs/FCM', 42, now()
  ) ->> 'status'),
  'dead_letter',
  'reconcile_emergency_outbox_attempt marks DeviceNotRegistered as dead_letter'
);

-- Active caregiver synchronized acknowledgement halts unattended server escalation
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.acknowledge_emergency_synchronized(
    '77777777-4444-4444-8444-444444444444'::uuid, 'responding', 'Phase4 Caregiver'
  ) ->> 'escalation_halted')::boolean,
  true,
  'Caregiver acknowledgement halts pending unattended server escalation cleanly'
);

SELECT is(
  ((public.get_emergency_monitoring_details('77777777-4444-4444-8444-444444444444'::uuid)::text) NOT LIKE '%ExponentPushToken[%'),
  true,
  'get_emergency_monitoring_details strips raw ExponentPushToken credentials from client payload'
);

RESET ROLE;

-- Terminal state RESOLVED rejects transition back to ESCALATING
SELECT is(
  (SELECT (public.transition_emergency_lifecycle(
    '77777777-4444-4444-8444-444444444444'::uuid, 'RESOLVED', '11111111-1111-4111-8111-111111111111'::uuid, 'owner', 'Verified safe', '{}'::jsonb
  ) ->> 'to_state')),
  'RESOLVED',
  'Owner transition to RESOLVED succeeds'
);

SELECT is(
  (SELECT (public.transition_emergency_lifecycle(
    '77777777-4444-4444-8444-444444444444'::uuid, 'ESCALATING', NULL, 'worker', 'Stale worker replay', '{}'::jsonb
  ) ->> 'error')),
  'INVALID_STATE_TRANSITION',
  'Terminal state RESOLVED safely rejects stale/invalid transition to ESCALATING'
);

-- 11. Phase 5 Unforgeable Lifecycle Authorization & Remote Connectivity Snapshot (Assertions 71-78)
INSERT INTO public.emergency_events (id, owner_user_id, device_id, external_event_id, event_type, severity, status, lifecycle_state, source, is_test)
VALUES (
  '99999999-5555-4555-8555-555555555555'::uuid,
  '11111111-1111-4111-8111-111111111111'::uuid,
  'WSG-PGTAP-2C',
  'EVT-PHASE5-GUARD-1',
  'emergency',
  'critical',
  'active',
  'AWAITING_ACKNOWLEDGEMENT',
  'fall_or_immobility',
  false
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","email":"caregiver.active@wsg.test","role":"authenticated"}', true);

-- Direct lifecycle transition WITHOUT changing owner_user_id must fail (SQLSTATE 42501)
SELECT throws_ok(
  $$ UPDATE public.emergency_events SET status = 'responding', lifecycle_state = 'RESPONDING' WHERE id = '99999999-5555-4555-8555-555555555555' $$,
  '42501', NULL, 'Caregiver cannot directly transition emergency to responding without authorized RPC'
);

-- Caller-controlled session GUC MUST NOT bypass lifecycle transition authorization (even without ownership edit)
SELECT set_config('wsg.allow_lifecycle_transition', 'on', true);
SELECT throws_ok(
  $$ UPDATE public.emergency_events SET status = 'acknowledged', lifecycle_state = 'RESPONDING' WHERE id = '99999999-5555-4555-8555-555555555555' $$,
  '42501', NULL, 'Caller-controlled wsg.allow_lifecycle_transition GUC cannot grant caregiver lifecycle privilege'
);

SELECT throws_ok(
  $$ UPDATE public.emergency_events SET status = 'resolved', lifecycle_state = 'RESOLVED' WHERE id = '99999999-5555-4555-8555-555555555555' $$,
  '42501', NULL, 'Caller-controlled GUC cannot let caregiver resolve emergency directly'
);
SELECT set_config('wsg.allow_lifecycle_transition', 'off', true);

SELECT throws_ok(
  $$ INSERT INTO wsg_internal.authorized_lifecycle_updates (txid, event_id, granted_by) VALUES (txid_current(), '99999999-5555-4555-8555-555555555555'::uuid, 'forged') $$,
  '42501', NULL, 'Authenticated user cannot write into wsg_internal.authorized_lifecycle_updates'
);

SELECT is(
  (SELECT owner_user_id::text || ':' || status || ':' || lifecycle_state FROM public.emergency_events WHERE id = '99999999-5555-4555-8555-555555555555'),
  '11111111-1111-4111-8111-111111111111:active:AWAITING_ACKNOWLEDGEMENT',
  'Unauthorized lifecycle transition attempts leave owner_user_id, status, and lifecycle_state unchanged'
);

-- Active device_caregiver ('6666...') can inspect connectivity snapshot ('unknown' before telemetry) and acknowledge via RPC
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.get_device_connectivity_snapshot('WSG-PGTAP-2C') ->> 'cloud_state') || ':' ||
  (public.get_device_connectivity_snapshot('WSG-PGTAP-2C') ->> 'can_provision'),
  'unknown:false',
  'Caregiver connectivity snapshot reports unknown cloud_state before any device_health heartbeat and denies provisioning'
);

RESET ROLE;
INSERT INTO public.device_health (device_id, radar_status, mic_level, speaker_status, wifi_status, ble_status, battery_pct, rssi, last_seen_at, updated_at)
VALUES ('WSG-PGTAP-2C', 'OK', 12, 'OK', 'CONNECTED', 'CONNECTED', 92, -55, now(), now())
ON CONFLICT (device_id) DO UPDATE SET last_seen_at = now(), updated_at = now(), wifi_status = 'CONNECTED', radar_status = 'OK';

INSERT INTO public.emergency_escalations (emergency_event_id, device_id, owner_user_id, status, delay_seconds, strategy, next_escalation_at)
VALUES (
  '99999999-5555-4555-8555-555555555555'::uuid,
  'WSG-PGTAP-2C',
  '11111111-1111-4111-8111-111111111111'::uuid,
  'scheduled',
  30,
  'all',
  now() - interval '5 seconds'
)
ON CONFLICT (emergency_event_id) DO UPDATE SET status = 'scheduled', next_escalation_at = now() - interval '5 seconds';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.get_device_connectivity_snapshot('WSG-PGTAP-2C') ->> 'cloud_state') || ':' ||
  (public.acknowledge_emergency_synchronized('99999999-5555-4555-8555-555555555555'::uuid, 'responding', 'Phase5 Responder') ->> 'lifecycle_state'),
  'connected:RESPONDING',
  'Authorized caregiver receives live connected snapshot and updates lifecycle_state strictly via wsg_internal RPC'
);

-- 12. Phase 6C Scheduler Privilege Isolation & Escalation Halt Assertions (Assertions 79-80)
SELECT throws_ok(
  $$ SELECT public.get_staging_scheduler_status() $$,
  '42501', NULL, 'Authenticated user cannot query service-only get_staging_scheduler_status()'
);

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.get_device_connectivity_snapshot('WSG-PGTAP-2C') $$,
  '42501', NULL, 'Unrelated Owner B is blocked from reading WSG-PGTAP-2C connectivity snapshot'
);

RESET ROLE;

SELECT is(
  (SELECT status FROM public.emergency_escalations WHERE emergency_event_id = '99999999-5555-4555-8555-555555555555'::uuid) || ':' ||
  (SELECT count(*)::text FROM public.claim_due_emergency_escalations('pgtap-worker-6c', 20, 45, now()) WHERE emergency_event_id = '99999999-5555-4555-8555-555555555555'::uuid),
  'halted_acknowledged:0',
  'Caregiver synchronized acknowledgement halts escalation row and prevents subsequent due escalation claims'
);

-- 13. Phase 7 Offline Store-and-Forward Emergency Synchronization Assertions (Assertions 81-84)
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.sync_offline_emergency_event('WSG-PGTAP-2C', 'EVT-P7-FORGED-1', 'RADAR_FALL') $$,
  '42501', NULL, 'Owner B cannot synchronize offline emergencies onto Owner A device'
);

SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","email":"ownera@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.sync_offline_emergency_event('WSG-PGTAP-2C', 'EVT-P7-ACTIVE-1', 'RADAR_FALL', 'fall_or_immobility', 'critical', false, now() - interval '2 minutes') ->> 'classification') || ':' ||
  (public.sync_offline_emergency_event('WSG-PGTAP-2C', 'EVT-P7-ACTIVE-1', 'RADAR_FALL', 'fall_or_immobility', 'critical', false, now() - interval '2 minutes') ->> 'duplicate'),
  'ACTIVE_EMERGENCY:true',
  'Owner offline active emergency sync classifies ACTIVE_EMERGENCY and deduplicates subsequent retries idempotently'
);

SELECT is(
  (public.sync_offline_emergency_event('WSG-PGTAP-2C', 'EVT-P7-HIST-1', 'BUTTON', 'manual_device_trigger', 'critical', false, now() - interval '45 minutes') ->> 'classification') || ':' ||
  (public.sync_offline_emergency_event('WSG-PGTAP-2C', 'EVT-P7-HIST-1', 'BUTTON', 'manual_device_trigger', 'critical', false, now() - interval '45 minutes') ->> 'status'),
  'HISTORICAL_OUTAGE_RECOVERY:resolved',
  'Long-outage emergency (>15m) is recovered cleanly as HISTORICAL_OUTAGE_RECOVERY without false active alarm'
);

SET LOCAL ROLE anon;
SELECT throws_ok(
  $$ SELECT public.sync_offline_emergency_event('WSG-PGTAP-2C', 'EVT-P7-ANON-1', 'BUTTON') $$,
  '42501', NULL, 'Anonymous role cannot invoke sync_offline_emergency_event'
);

RESET ROLE;

-- 14. Phase 8 Device Health History & Caregiver Isolation Assertions (Assertions 85-88)
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.record_device_health_history('WSG-PGTAP-2C', 'fault_opened', 'CRITICAL_FAULT', 'critical', 'mobile_app', 'Spoofed caregiver fault', 'RADAR_COMM_FAILURE') $$,
  '42501', NULL, 'Caregiver cannot record owner device health transitions'
);

SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","email":"ownera@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.record_device_health_history('WSG-PGTAP-2C', 'fault_opened', 'CRITICAL_FAULT', 'critical', 'ble_diagnostic', 'Radar UART framing fault', 'RADAR_COMM_FAILURE', 'OPERATIONAL', '{"token":"secret123","free_heap":120000}'::jsonb) ->> 'throttled') || ':' ||
  (public.record_device_health_history('WSG-PGTAP-2C', 'fault_recovered', 'OPERATIONAL', 'info', 'ble_diagnostic', 'Radar recovered', 'RADAR_COMM_FAILURE', 'CRITICAL_FAULT', '{}'::jsonb) ->> 'success'),
  'false:true',
  'Owner records device health fault and recovery cleanly'
);

SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.get_device_health_history('WSG-PGTAP-2C', 10) ->> 'can_record') || ':' ||
  ((public.get_device_health_history('WSG-PGTAP-2C', 10) -> 'entries' -> 0 -> 'metrics_snapshot') ? 'token')::text,
  'false:false',
  'Active caregiver reads sanitized health history with can_record=false and secret fields stripped'
);

RESET ROLE;
UPDATE public.device_caregivers SET status = 'revoked', revoked_at = now() WHERE device_id = 'WSG-PGTAP-2C' AND caregiver_user_id = '66666666-6666-4666-8666-666666666666';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.get_device_health_history('WSG-PGTAP-2C', 10) $$,
  '42501', NULL, 'Revoked caregiver immediately loses device health history access'
);

-- 15. Phase 10A Notification Registration, Revocation, Cross-Tenant & Token Replay Assertions (Assertions 89-92)
SELECT throws_ok(
  $$ INSERT INTO public.device_push_tokens (device_id, push_token, platform, provider, user_id, active)
     VALUES ('WSG-PGTAP-2C', 'ExponentPushToken[forged-owner-token]', 'android', 'expo', '11111111-1111-4111-8111-111111111111', true) $$,
  '42501', NULL, 'Revoked/unrelated user cannot register device_push_tokens under Owner A user_id'
);

SELECT is(
  (SELECT count(*)::int FROM public.emergency_events WHERE device_id = 'WSG-PGTAP-2C'),
  0,
  'Revoked caregiver cannot read emergency_events for previously shared device'
);

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.device_caregiver_invitations WHERE device_id IN ('WSG-PGTAP-A', 'WSG-PGTAP-2C')),
  0,
  'Owner B cannot view Owner A caregiver invitations across tenants'
);

RESET ROLE;

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.accept_caregiver_invitation_v2_atomic(uuid, text, text, text, uuid, timestamptz)', 'EXECUTE'),
  'Authenticated users cannot bypass Edge Function token verification by calling accept_caregiver_invitation_v2_atomic directly'
);

-- 16. Phase 11A Manufacturing Registry, Warranty, Service History & OTA Manifest Security (Assertions 93-96)
INSERT INTO public.manufacturing_device_registry (serial_number, hardware_revision, production_batch, claimed_device_id)
VALUES ('SN-WSG-P11A-001', 'WSG-01-REV1', 'BATCH-2026-01', 'WSG-PGTAP-A');

INSERT INTO public.device_warranty_records (device_id, owner_user_id, warranty_tier, expires_at)
VALUES ('WSG-PGTAP-A', '11111111-1111-4111-8111-111111111111', 'STANDARD_12M', now() + interval '365 days');

INSERT INTO public.device_service_history (device_id, owner_user_id, service_type, summary)
VALUES ('WSG-PGTAP-A', '11111111-1111-4111-8111-111111111111', 'inspection', 'Factory QA pass');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT count(*) FROM public.manufacturing_device_registry $$,
  '42501', NULL, 'Authenticated users cannot read manufacturing_device_registry'
);

SELECT is(
  (SELECT count(*)::int FROM public.device_warranty_records WHERE device_id = 'WSG-PGTAP-A'),
  0,
  'Owner B cannot read Owner A device_warranty_records'
);

SELECT is(
  (SELECT count(*)::int FROM public.device_service_history WHERE device_id = 'WSG-PGTAP-A'),
  0,
  'Owner B cannot read Owner A device_service_history'
);

SELECT throws_ok(
  $$ INSERT INTO public.firmware_releases (version, fw, url, sha256) VALUES ('9.9.9', 'v9.9.9-rogue', 'https://evil.example/fw.bin', repeat('a', 64)) $$,
  '42501', NULL, 'Authenticated users cannot insert or tamper firmware_releases manifests'
);

RESET ROLE;

-- 17. Phase 12 Atomic Hardware Claim Proof & Direct Registration Bypass Prevention (Assertions 97-105)
SELECT has_column('public', 'manufacturing_device_registry', 'device_id', 'manufacturing_device_registry has device_id column');
SELECT has_column('public', 'manufacturing_device_registry', 'provisioned_token_sha256', 'manufacturing_device_registry has provisioned_token_sha256 column');

SELECT ok(
  NOT has_function_privilege('authenticated', 'public.upsert_device_secret(text, text, text)', 'EXECUTE'),
  'Authenticated users cannot call upsert_device_secret directly to bypass hardware claim proof'
);

INSERT INTO public.manufacturing_device_registry (serial_number, hardware_revision, production_batch, device_id, provisioned_token_sha256)
VALUES (
  'SN-WSG-P12-001',
  'WSG-01-REV1',
  'BATCH-2026-P12',
  'WSG-PGTAP-P12',
  encode(sha256(convert_to('9f8e7d6c5b4a39281726354453627180', 'UTF8')), 'hex')
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","email":"ownera@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ INSERT INTO public.devices (id, owner_user_id, name, device_name) VALUES ('WSG-DIRECT-BYPASS', '11111111-1111-4111-8111-111111111111', 'Bypass', 'Bypass') $$,
  '42501', NULL, 'Authenticated users cannot directly insert into public.devices'
);

SELECT throws_ok(
  $$ SELECT public.register_paired_device_atomic('WSG-UNREGISTERED-99', '9f8e7d6c5b4a39281726354453627180', 'ble:WSG-UNREGISTERED-99:9f8e7d6c') $$,
  'P0001', 'UNREGISTERED_HARDWARE: Device is not registered in the manufacturing registry',
  'register_paired_device_atomic rejects unregistered hardware'
);

SELECT throws_ok(
  $$ SELECT public.register_paired_device_atomic('WSG-PGTAP-P12', '0123456789abcdef0123456789abcdef', 'ble:WSG-PGTAP-P12:01234567') $$,
  'P0001', 'FABRICATED_TOKEN_REJECTED: Fabricated or low-entropy pairing token rejected',
  'register_paired_device_atomic rejects fabricated tokens'
);

SELECT throws_ok(
  $$ SELECT public.register_paired_device_atomic('WSG-PGTAP-P12', 'wrongtokenvalue1234567890abcdef12', 'ble:WSG-PGTAP-P12:wrongtok') $$,
  'P0001', 'CLAIM_PROOF_MISMATCH: Hardware token does not match manufacturing registry',
  'register_paired_device_atomic rejects mismatched hardware credentials'
);

SELECT is(
  (public.register_paired_device_atomic('WSG-PGTAP-P12', '9f8e7d6c5b4a39281726354453627180', 'ble:WSG-PGTAP-P12:9f8e7d6c')->>'success')::boolean,
  true,
  'register_paired_device_atomic succeeds with valid manufacturing registry credential and BLE claim proof'
);

SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.register_paired_device_atomic('WSG-PGTAP-P12', '9f8e7d6c5b4a39281726354453627180', 'ble:WSG-PGTAP-P12:9f8e7d6c') $$,
  'P0001', 'FORBIDDEN: Device is already owned by another account',
  'Another account cannot claim an already-owned device even with valid hardware token'
);

RESET ROLE;

-- 18. Caregiver Network Phase 1: Audit Events, Received Invitations, Decline & Leave (Assertions 106-113)
SELECT has_table('public', 'caregiver_audit_events', 'caregiver_audit_events table exists');

INSERT INTO public.device_caregivers (
  device_id, owner_user_id, caregiver_user_id, caregiver_email, display_name, relationship, role, status
) VALUES (
  'WSG-PGTAP-2C',
  '11111111-1111-4111-8111-111111111111',
  '33333333-3333-4333-8333-333333333333',
  'caregiver.active@wsg.test',
  'Active Caregiver',
  'Family',
  'responder',
  'active'
) ON CONFLICT (device_id, caregiver_user_id) DO UPDATE SET status = 'active';

INSERT INTO public.device_caregiver_invitations (
  id, device_id, owner_user_id, invitee_email, token_sha256, role, relationship, status, expires_at
) VALUES (
  '99999999-9999-4999-8999-999999999991',
  'WSG-PGTAP-2C',
  '11111111-1111-4111-8111-111111111111',
  'unrelated@wsg.test',
  encode(sha256(convert_to('phase1-pgtap-invite-token-1234567890', 'UTF8')), 'hex'),
  'responder',
  'Daughter',
  'pending',
  now() + interval '24 hours'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","email":"ownerb@wsg.test","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.get_my_received_invitations() WHERE invitation_id = '99999999-9999-4999-8999-999999999991'),
  0,
  'Owner B cannot see invitation addressed to unrelated@wsg.test'
);

SELECT throws_ok(
  $$ SELECT public.decline_caregiver_invitation_atomic('99999999-9999-4999-8999-999999999991') $$,
  'P0001', 'FORBIDDEN: Invitation belongs to a different account',
  'Wrong user cannot decline another user invitation'
);

SELECT set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
SELECT set_config('request.jwt.claims', '{"sub":"66666666-6666-4666-8666-666666666666","email":"unrelated@wsg.test","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.get_my_received_invitations() WHERE invitation_id = '99999999-9999-4999-8999-999999999991'),
  1,
  'Verified recipient sees pending invitation via get_my_received_invitations'
);

SELECT is(
  (public.decline_caregiver_invitation_atomic('99999999-9999-4999-8999-999999999991')->>'status'),
  'declined',
  'Verified recipient can explicitly decline invitation atomically'
);

SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","email":"caregiver.active@wsg.test","role":"authenticated"}', true);

SELECT is(
  (public.leave_caregiver_relationship_atomic('WSG-PGTAP-2C')->>'status'),
  'revoked',
  'Active caregiver can leave shared device relationship atomically'
);

RESET ROLE;

SELECT ok(
  EXISTS (
    SELECT 1 FROM public.caregiver_audit_events
    WHERE device_id = 'WSG-PGTAP-2C' AND event_type = 'caregiver_left'
  ),
  'caregiver_audit_events records caregiver_left lifecycle event'
);

-- Assertion 113: Unverified email (email_confirmed_at IS NULL) is rejected by accept_caregiver_invitation_v2_atomic
INSERT INTO auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
VALUES (
  '77777777-7777-4777-8777-777777777777',
  '00000000-0000-0000-0000-000000000000',
  'unverified.cg@wsg.test',
  'hash',
  NULL,
  '{}',
  '{"email_verified":true}',
  'authenticated',
  'authenticated',
  now(),
  now()
) ON CONFLICT (id) DO NOTHING;

SELECT is(
  (public.accept_caregiver_invitation_v2_atomic(
    '77777777-7777-4777-8777-777777777777'::uuid,
    'unverified.cg@wsg.test',
    'Unverified CG',
    encode(sha256(convert_to('phase1-pgtap-invite-token-1234567890', 'UTF8')), 'hex'),
    NULL,
    now()
  )->>'error'),
  'EMAIL_NOT_VERIFIED',
  'accept_caregiver_invitation_v2_atomic rejects unverified email_confirmed_at even if user_metadata.email_verified is true'
);

SELECT * FROM finish();
ROLLBACK;
