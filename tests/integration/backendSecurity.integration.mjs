/**
 * WSG-01 Phase 2B — Real Live Supabase Database & Edge Function API Integration Tests
 *
 * Requires an isolated local or staging Supabase test stack (NEVER production!):
 *   TEST_SUPABASE_URL=http://127.0.0.1:54321
 *   TEST_SUPABASE_ANON_KEY=<local_anon_key>
 *   TEST_SUPABASE_SERVICE_ROLE_KEY=<local_service_role_key>
 *
 * Run via:
 *   node tests/integration/backendSecurity.integration.mjs
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient } from '../../app/node_modules/@supabase/supabase-js/dist/index.mjs';

const SUPABASE_URL = process.env.TEST_SUPABASE_URL;
const ANON_KEY = process.env.TEST_SUPABASE_ANON_KEY;
const SERVICE_KEY = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) {
  console.error(
    '[BLOCKED] Real Supabase integration test requires TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY, and TEST_SUPABASE_SERVICE_ROLE_KEY pointing to a disposable test instance.'
  );
  process.exit(2);
}

if (!SUPABASE_URL.includes('127.0.0.1') && !SUPABASE_URL.includes('localhost') && process.env.ALLOW_REMOTE_TEST_DB !== 'true') {
  console.error('[SAFETY BLOCK] Refusing to execute destructive test harness against non-local URL without ALLOW_REMOTE_TEST_DB=true.');
  process.exit(3);
}

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const suffix = crypto.randomBytes(4).toString('hex');

async function createAuthUser(label) {
  const email = `${label}.${suffix}@wsg-test.local`;
  const password = `TestPass!${suffix}99`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.ifError(error);
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
  const sign = await client.auth.signInWithPassword({ email, password });
  assert.ifError(sign.error);
  return { id: data.user.id, email, client, jwt: sign.data.session.access_token };
}

async function run() {
  const createdUserIds = [];
  const testDeviceId = `WSG-INT-${suffix}`;
  const unclaimedDeviceId = `WSG-UNCL-${suffix}`;
  const initialSecret = `token-${suffix}-000011112222333344445555`;
  const rotatedSecret = `rotated-${suffix}-999988887777666655554444`;

  try {
    const ownerA = await createAuthUser('ownera');
    const ownerB = await createAuthUser('ownerb');
    const activeCg = await createAuthUser('cg_active');
    const revokedCg = await createAuthUser('cg_revoked');
    const pendingCg = await createAuthUser('cg_pending');
    createdUserIds.push(ownerA.id, ownerB.id, activeCg.id, revokedCg.id, pendingCg.id);

    // Provision Owner A's device via owner RPC and insert unclaimed device via admin
    const claimRes = await ownerA.client.rpc('upsert_device_secret', {
      p_device_id: testDeviceId,
      p_raw_token: initialSecret,
      p_claim_proof: 'AA:BB:CC:11:22:33',
    });
    assert.ifError(claimRes.error);

    await admin.from('devices').insert({ id: unclaimedDeviceId, owner_user_id: null, name: 'Factory Unit' });

    // Anon and Owner B isolation checks
    const anonClient = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    const anonDevs = await anonClient.from('devices').select('*');
    assert.ok(anonDevs.error || (anonDevs.data?.length ?? 0) === 0, 'Anon must not read devices');

    const ownerBDevs = await ownerB.client.from('devices').select('*').in('id', [testDeviceId, unclaimedDeviceId]);
    assert.equal(ownerBDevs.data?.length ?? 0, 0, 'Owner B must not see Owner A or unclaimed devices');

    // Device secrets table direct read denied
    const directSecretRead = await ownerA.client.from('device_secrets').select('*');
    assert.ok(directSecretRead.error, 'Direct REST read on device_secrets must be blocked');

    // Real Edge Function HTTP Ingress Tests
    const ingressUrl = `${SUPABASE_URL}/functions/v1/device-emergency-ingress`;

    // 1. Missing token -> 401
    const rMissing = await fetch(ingressUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-device-id': testDeviceId },
      body: JSON.stringify({ deviceId: testDeviceId, eventId: `evt-miss-${suffix}` }),
    });
    assert.equal(rMissing.status, 401);

    // 2. Concurrent duplicate race submissions -> 1 persisted row
    const dupEventId = `evt-conc-${suffix}`;
    const postValid = (evtId, ts = 42, extra = {}) =>
      fetch(ingressUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': testDeviceId, 'x-device-token': initialSecret },
        body: JSON.stringify({ deviceId: testDeviceId, eventId: evtId, timestamp: ts, trigger: 'RADAR_FALL', ...extra }),
      });

    const [c1, c2] = await Promise.all([postValid(dupEventId), postValid(dupEventId)]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    const { data: persisted } = await admin
      .from('emergency_events')
      .select('id, hardware_uptime_sec')
      .eq('device_id', testDeviceId)
      .eq('external_event_id', dupEventId);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].hardware_uptime_sec, 42);

    // 3. Secret rotation immediately rejects old credential
    const rotRes = await ownerA.client.rpc('rotate_device_secret', {
      p_device_id: testDeviceId,
      p_new_token: rotatedSecret,
    });
    assert.ifError(rotRes.error);
    const rOld = await postValid(`evt-old-${suffix}`);
    assert.equal(rOld.status, 401);

    // 4. Atomic invite & caregiver revocation check
    const { data: ec } = await ownerA.client
      .from('emergency_contacts')
      .insert({ owner_user_id: ownerA.id, name: 'CG', relationship: 'Family', email: activeCg.email, is_enabled: true })
      .select()
      .single();
    const { data: inv } = await ownerA.client
      .from('contact_invitations')
      .insert({ owner_user_id: ownerA.id, contact_id: ec.id, invite_token: `tok-${suffix}`, status: 'pending' })
      .select()
      .single();

    const accRes = await activeCg.client.rpc('accept_contact_invitation_atomic', { p_invitation_id: inv.id });
    assert.ifError(accRes.error);

    // Replay single-use invite must fail
    const replayAcc = await activeCg.client.rpc('accept_contact_invitation_atomic', { p_invitation_id: inv.id });
    assert.ok(replayAcc.error, 'Single-use invitation cannot be replayed');

    // Pending caregiver sees 0 emergencies; active caregiver cannot cancel; revoked caregiver sees 0 emergencies
    const pendingEvents = await pendingCg.client.from('emergency_events').select('*').eq('device_id', testDeviceId);
    assert.equal(pendingEvents.data?.length ?? 0, 0, 'Pending caregiver must not read emergencies');

    const realEvtId = persisted[0].id;
    const cgCancelErr = await activeCg.client.from('emergency_events').update({ status: 'cancelled' }).eq('id', realEvtId);
    assert.ok(cgCancelErr.error, 'Caregiver must be blocked from cancelling emergency');

    await ownerA.client.from('emergency_contacts').update({ is_enabled: false }).eq('id', ec.id);
    const revokedRead = await activeCg.client.from('emergency_events').select('*').eq('id', realEvtId);
    assert.equal(revokedRead.data?.length ?? 0, 0, 'Disabled/revoked caregiver must lose read access immediately');

    console.log('[PASS] Real Supabase database & Edge Function security suite succeeded.');
  } finally {
    await admin.from('devices').delete().in('id', [testDeviceId, unclaimedDeviceId]);
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }
}

run().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
