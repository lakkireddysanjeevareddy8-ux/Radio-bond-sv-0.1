-- ============================================================================
-- WSG-01 Phase 2B pgTAP Database & Cross-Tenant RLS Security Qualification Suite
-- Execute against an isolated local Postgres/Supabase instance via:
--   supabase test db   (or pg_prove -d <test_db_url> supabase/tests/rls_security.pgtap.sql)
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;
SELECT plan(28);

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
  $$ UPDATE public.devices SET owner_user_id = '22222222-2222-4222-8222-222222222222' WHERE id = 'WSG-PGTAP-B' $$,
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

SELECT * FROM finish();
ROLLBACK;
