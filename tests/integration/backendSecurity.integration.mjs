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

    // Verify direct client ownership-registration bypasses are blocked
    const bypassRpcRes = await ownerA.client.rpc('upsert_device_secret', {
      p_device_id: testDeviceId,
      p_raw_token: initialSecret,
      p_claim_proof: 'AA:BB:CC:11:22:33',
    });
    assert.ok(bypassRpcRes.error, 'Authenticated users must not call upsert_device_secret directly');

    const bypassInsertRes = await ownerA.client.from('devices').insert({
      id: `WSG-BYPASS-${suffix}`,
      owner_user_id: ownerA.id,
      name: 'Bypass Unit',
    });
    assert.ok(bypassInsertRes.error, 'Authenticated users must not directly insert into public.devices');

    const unregRes = await ownerA.client.rpc('register_paired_device_atomic', {
      p_device_id: `WSG-UNREG-${suffix}`,
      p_raw_token: initialSecret,
      p_claim_proof: `ble:AA:BB:CC:11:22:33:${initialSecret.slice(0, 8)}`,
    });
    assert.ok(unregRes.error, 'Unregistered hardware must be rejected by register_paired_device_atomic');

    // Seed server-verified manufacturing registry credential (service_role only) and claim via register_paired_device_atomic
    const tokenSha256 = crypto.createHash('sha256').update(initialSecret).digest('hex');
    const mfgInsert = await admin.from('manufacturing_device_registry').insert({
      serial_number: `SN-INT-${suffix}`,
      hardware_revision: 'WSG-01-REV1',
      production_batch: 'BATCH-INT-01',
      device_id: testDeviceId,
      provisioned_token_sha256: tokenSha256,
    });
    assert.ifError(mfgInsert.error);

    const claimRes = await ownerA.client.rpc('register_paired_device_atomic', {
      p_device_id: testDeviceId,
      p_raw_token: initialSecret,
      p_claim_proof: `ble:AA:BB:CC:11:22:33:${initialSecret.slice(0, 8)}`,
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
    const postValidWithSecret = (tokenSecret, evtId, ts = 42, extra = {}) =>
      fetch(ingressUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': testDeviceId, 'x-device-token': tokenSecret },
        body: JSON.stringify({ deviceId: testDeviceId, eventId: evtId, timestamp: ts, trigger: 'RADAR_FALL', ...extra }),
      });
    const postValid = (evtId, ts = 42, extra = {}) => postValidWithSecret(initialSecret, evtId, ts, extra);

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

    const cgTamperOwnerErr = await activeCg.client
      .from('emergency_events')
      .update({ status: 'acknowledged', owner_user_id: activeCg.id })
      .eq('id', realEvtId);
    assert.ok(cgTamperOwnerErr.error, 'Caregiver must be blocked from tampering owner_user_id during acknowledgement');

    const cgTamperLifecycleErr = await activeCg.client
      .from('emergency_events')
      .update({ status: 'responding', lifecycle_state: 'RESPONDING' })
      .eq('id', realEvtId);
    assert.ok(cgTamperLifecycleErr.error, 'Caregiver must be blocked from direct lifecycle transitions without authorized RPC');

    const { data: unchangedEvt } = await admin
      .from('emergency_events')
      .select('owner_user_id, device_id, status')
      .eq('id', realEvtId)
      .single();
    assert.equal(unchangedEvt.owner_user_id, ownerA.id, 'Rejected caregiver update must leave owner_user_id intact');
    assert.equal(unchangedEvt.device_id, testDeviceId, 'Rejected caregiver update must leave device_id intact');
    assert.equal(unchangedEvt.status, 'active', 'Rejected caregiver update must leave emergency status intact');

    await ownerA.client.from('emergency_contacts').update({ is_enabled: false }).eq('id', ec.id);
    const revokedRead = await activeCg.client.from('emergency_events').select('*').eq('id', realEvtId);
    assert.equal(revokedRead.data?.length ?? 0, 0, 'Disabled/revoked caregiver must lose read access immediately');

    // 5. Phase 2C: Identical-uptime retry of resolved emergency MUST NOT create second event;
    // unlinked trusted_contacts matching email MUST NOT grant access without verified acceptance
    await admin.from('emergency_events').update({ status: 'resolved' }).eq('id', realEvtId);
    const retryResolved = await fetch(ingressUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-device-id': testDeviceId, 'x-device-token': rotatedSecret },
      body: JSON.stringify({ deviceId: testDeviceId, eventId: dupEventId, timestamp: 42, trigger: 'RADAR_FALL' }),
    });
    assert.equal(retryResolved.status, 200);
    const retryJson = await retryResolved.json();
    assert.equal(retryJson.duplicate, true, 'Retrying old resolved event with identical uptime must be deduplicated');

    await admin.from('trusted_contacts').insert({
      device_id: testDeviceId,
      owner_user_id: ownerA.id,
      contact_user_id: null,
      contact_email: pendingCg.email,
      status: 'accepted',
    });
    const unlinkedDevs = await pendingCg.client.from('devices').select('id').eq('id', testDeviceId);
    assert.equal(unlinkedDevs.data?.length ?? 0, 0, 'Unlinked matching email row must not grant device access');

    // Phase 3A.1 HTTP Integration: GET on accept-caregiver-invitation must return 405 (no scanner GET consumption)
    const acceptUrl = `${SUPABASE_URL}/functions/v1/accept-caregiver-invitation`;
    const rGetAccept = await fetch(`${acceptUrl}?token=testtoken1234567890`);
    assert.equal(rGetAccept.status, 405, 'HTTP GET must never consume caregiver invitation tokens');

    // Unauthorized owner B cannot create caregiver invitation for Owner A device
    const createInviteUrl = `${SUPABASE_URL}/functions/v1/create-caregiver-invitation`;
    const rUnauthCreate = await fetch(createInviteUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerB.jwt}` },
      body: JSON.stringify({ deviceId: testDeviceId, email: pendingCg.email }),
    });
    assert.equal(rUnauthCreate.status, 403, 'Owner B cannot invite caregivers to Owner A device');

    // Authorized Owner A creates caregiver invitation -> atomic outbox enqueue + owner RPC shows pending
    const rAuthCreate = await fetch(createInviteUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.jwt}` },
      body: JSON.stringify({ deviceId: testDeviceId, email: activeCg.email, displayName: 'Active CG', role: 'responder' }),
    });
    assert.equal(rAuthCreate.status, 200, 'Owner A can invite caregiver via atomic RPC');
    const jAuthCreate = await rAuthCreate.json();
    assert.ok(jAuthCreate.invitationId, 'Expected invitationId from atomic create RPC');

    const { data: ownerInvList, error: ownerInvErr } = await ownerA.client.rpc('get_owner_device_invitations', { p_device_id: testDeviceId });
    assert.ifError(ownerInvErr);
    assert.equal(ownerInvList.length, 1);
    assert.equal(ownerInvList[0].invitation_status, 'pending');

    // Immediate resend hits 60s cooldown (429)
    const rCooldownResend = await fetch(`${SUPABASE_URL}/functions/v1/resend-caregiver-invitation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.jwt}` },
      body: JSON.stringify({ invitationId: jAuthCreate.invitationId }),
    });
    assert.equal(rCooldownResend.status, 429, 'Immediate resend must enforce 60s cooldown');

    // Signed Resend webhook invalid signature -> 401
    const rBadWebhook = await fetch(`${SUPABASE_URL}/functions/v1/resend-webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': `svix-bad-${suffix}`,
        'svix-timestamp': String(Math.floor(Date.now() / 1000)),
        'svix-signature': 'v1,invalidsig',
      },
      body: JSON.stringify({ type: 'email.delivered', data: { email_id: `re_int_${suffix}` } }),
    });
    assert.equal(rBadWebhook.status, 401, 'Invalid Svix webhook signature must be rejected 401');

    // Valid Svix HMAC webhook for pre-commit message buffers cleanly (applied: false)
    const whBody = JSON.stringify({ type: 'email.delivered', data: { email_id: `re_int_${suffix}` } });
    const whTs = String(Math.floor(Date.now() / 1000));
    const whId = `svix-ok-${suffix}`;
    const whKeyBytes = Buffer.from('c3VwZXItc2VjcmV0LXN2aXgtc2lnbmluZy1rZXktMzJi', 'base64');
    const whSig = crypto.createHmac('sha256', whKeyBytes).update(`${whId}.${whTs}.${whBody}`).digest('base64');
    const rOkWebhook = await fetch(`${SUPABASE_URL}/functions/v1/resend-webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': whId,
        'svix-timestamp': whTs,
        'svix-signature': `v1,${whSig}`,
      },
      body: whBody,
    });
    assert.equal(rOkWebhook.status, 200, 'Valid signed Svix webhook must succeed');

    // Owner revokes pending invitation -> cancels outbox job cleanly
    const rRevoke = await fetch(`${SUPABASE_URL}/functions/v1/revoke-caregiver-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.jwt}` },
      body: JSON.stringify({ invitationId: jAuthCreate.invitationId }),
    });
    assert.equal(rRevoke.status, 200, 'Owner A can revoke invitation atomically');

    // Phase 3B HTTP & RPC Checks: unauthorized caregiver test alert rejected 403; active owner gets structured 400/200; overview RPC owner-only
    const cgTestUrl = `${SUPABASE_URL}/functions/v1/send-caregiver-test-alert`;
    const rUnauthCgTest = await fetch(cgTestUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerB.jwt}` },
      body: JSON.stringify({ deviceId: testDeviceId }),
    });
    assert.equal(rUnauthCgTest.status, 403, 'Owner B cannot send caregiver test alert on Owner A device');

    const rNoCgTest = await fetch(cgTestUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.jwt}` },
      body: JSON.stringify({ deviceId: testDeviceId }),
    });
    assert.equal(rNoCgTest.status, 400, 'Owner receives NO_ACTIVE_CAREGIVERS when zero active caregivers exist');

    const { error: unauthFamErr } = await ownerB.client.rpc('get_device_family_overview', { p_device_id: testDeviceId });
    assert.ok(unauthFamErr, 'Non-owner cannot execute get_device_family_overview');

    const { data: emptyShared, error: emptySharedErr } = await pendingCg.client.rpc('get_my_shared_devices');
    assert.ifError(emptySharedErr);
    assert.equal(emptyShared.length, 0, 'Pending unaccepted caregiver has zero shared devices');

    // Phase 4 Live Runtime Checks: worker auth enforcement + sanitized monitoring RPC + performance timing
    const escWorkerUrl = `${SUPABASE_URL}/functions/v1/process-emergency-escalation`;
    const rUnauthWorker = await fetch(escWorkerUrl, { method: 'POST' });
    assert.equal(rUnauthWorker.status, 401, 'process-emergency-escalation must reject unauthenticated invocations');

    const rAuthWorker = await fetch(escWorkerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-outbox-secret': 'wsg-ci-local-outbox-worker-secret' },
    });
    assert.equal(rAuthWorker.status, 200, 'process-emergency-escalation executes cleanly with worker secret');
    const jWorker = await rAuthWorker.json();
    assert.equal(jWorker.success, true);

    const { data: monOwner, error: monOwnerErr } = await ownerA.client.rpc('get_emergency_monitoring_details', { p_event_id: realEvtId });
    assert.ifError(monOwnerErr);
    assert.equal(monOwner.event_id, realEvtId);
    assert.ok(!JSON.stringify(monOwner).includes('ExponentPushToken['), 'Monitoring details must never expose push tokens');

    const { error: monUnauthErr } = await ownerB.client.rpc('get_emergency_monitoring_details', { p_event_id: realEvtId });
    assert.ok(monUnauthErr, 'Owner B must be blocked from get_emergency_monitoring_details');

    // Phase 6C Live Multi-User Caregiver Onboarding, Outbox Isolation, Escalation Halt & Revocation
    const rP6cInvite = await fetch(createInviteUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.jwt}` },
      body: JSON.stringify({
        deviceId: testDeviceId,
        email: pendingCg.email,
        displayName: 'Phase6C Responder',
        role: 'responder',
      }),
    });
    assert.equal(rP6cInvite.status, 200, 'Owner A can invite responder caregiver for Phase 6C E2E check');
    const jP6cInvite = await rP6cInvite.json();
    assert.ok(jP6cInvite.invitationId);

    // Caregiver accepts without Bluetooth pairing using verified email session
    const rP6cAccept = await fetch(acceptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pendingCg.jwt}` },
      body: JSON.stringify({ invitationId: jP6cInvite.invitationId }),
    });
    assert.equal(rP6cAccept.status, 200, 'Verified caregiver accepts invitation remotely without BLE');

    const { data: cgSharedList, error: cgSharedErr } = await pendingCg.client.rpc('get_my_shared_devices');
    assert.ifError(cgSharedErr);
    assert.equal(
      cgSharedList.filter((d) => d.device_id === testDeviceId).length,
      1,
      'Accepted caregiver immediately sees shared device without owner credentials'
    );

    // Register isolated Expo push tokens for Owner A, Caregiver, and unrelated Owner B
    const ownerPushToken = `ExponentPushToken[p6c-owner-${suffix}]`;
    const cgPushToken = `ExponentPushToken[p6c-cg-${suffix}]`;
    const unrelatedPushToken = `ExponentPushToken[p6c-ownerb-${suffix}]`;
    const { error: ndUpsertErr } = await admin.from('notification_devices').upsert(
      [
        { user_id: ownerA.id, platform: 'android', push_token: ownerPushToken, device_name: 'Owner Phone', is_active: true },
        { user_id: pendingCg.id, platform: 'android', push_token: cgPushToken, device_name: 'Caregiver Phone', is_active: true },
        { user_id: ownerB.id, platform: 'android', push_token: unrelatedPushToken, device_name: 'Unrelated Phone', is_active: true },
      ],
      { onConflict: 'user_id,push_token' }
    );
    assert.ifError(ndUpsertErr);

    const p6cEvtId = `evt-p6c-live-${suffix}`;
    const rP6cIngress = await postValidWithSecret(rotatedSecret, p6cEvtId, 321);
    assert.equal(rP6cIngress.status, 200, 'Authenticated device emergency ingress succeeds for Phase 6C E2E');

    const { data: p6cEvRow, error: p6cEvErr } = await admin
      .from('emergency_events')
      .select('id, status, lifecycle_state')
      .eq('device_id', testDeviceId)
      .eq('external_event_id', p6cEvtId)
      .single();
    assert.ifError(p6cEvErr);

    const { data: outboxJobs, error: outboxErr } = await admin
      .from('emergency_notification_outbox')
      .select('recipient_user_id, push_token')
      .eq('emergency_event_id', p6cEvRow.id);
    assert.ifError(outboxErr);
    const outboxRecipients = new Set((outboxJobs || []).map((j) => j.recipient_user_id));
    assert.ok(outboxRecipients.has(ownerA.id), 'Owner A receives queued remote notification job');
    assert.ok(outboxRecipients.has(pendingCg.id), 'Authorized caregiver receives queued remote notification job');
    assert.ok(!outboxRecipients.has(ownerB.id), 'Unrelated Owner B must never receive emergency push job');
    assert.ok(!outboxRecipients.has(revokedCg.id), 'Revoked caregiver must never receive emergency push job');

    // Backdate escalation schedule deadline to qualify server-side unattended escalation claim
    const { error: escUpdateErr } = await admin
      .from('emergency_escalations')
      .update({ next_escalation_at: new Date(Date.now() - 60000).toISOString() })
      .eq('emergency_event_id', p6cEvRow.id);
    assert.ifError(escUpdateErr);

    const rEscRun1 = await fetch(escWorkerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-outbox-secret': 'wsg-ci-local-outbox-worker-secret' },
    });
    assert.equal(rEscRun1.status, 200);
    const jEscRun1 = await rEscRun1.json();
    assert.ok((jEscRun1.summary?.escalationsClaimed ?? 0) >= 1, 'Server escalation worker claims overdue escalation without mobile app');

    // Caregiver acknowledges remotely -> synchronizes state & halts server escalation cleanly (without silencing physical siren)
    const { data: ackRes, error: ackErr } = await pendingCg.client.rpc('acknowledge_emergency_synchronized', {
      p_event_id: p6cEvRow.id,
      p_action: 'responding',
      p_actor_name: 'Phase6C Responder',
    });
    assert.ifError(ackErr);
    assert.equal(ackRes.physical_alarm_silenced, false, 'Mobile acknowledgement must never silence physical gadget alarm');
    assert.equal(ackRes.lifecycle_state, 'RESPONDING');

    const { data: monOwnerSynced, error: monSyncErr } = await ownerA.client.rpc('get_emergency_monitoring_details', {
      p_event_id: p6cEvRow.id,
    });
    assert.ifError(monSyncErr);
    assert.equal(monOwnerSynced.responding_actor_name, 'Phase6C Responder');

    const { data: escAfterAck } = await admin
      .from('emergency_escalations')
      .select('status')
      .eq('emergency_event_id', p6cEvRow.id)
      .single();
    assert.equal(escAfterAck.status, 'halted_acknowledged', 'Caregiver acknowledgement must halt server escalation');

    // Revoke caregiver -> subsequent emergency ingress must completely exclude revoked caregiver
    const rRevokeActive = await fetch(`${SUPABASE_URL}/functions/v1/revoke-caregiver-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerA.jwt}` },
      body: JSON.stringify({ deviceId: testDeviceId, caregiverUserId: pendingCg.id }),
    });
    assert.equal(rRevokeActive.status, 200, 'Owner A can revoke active caregiver cleanly');

    const p6cAfterRevokeEvt = `evt-p6c-revoked-${suffix}`;
    const rAfterRevokeIng = await postValidWithSecret(rotatedSecret, p6cAfterRevokeEvt, 322);
    assert.equal(rAfterRevokeIng.status, 200);
    const { data: revokedEvRow } = await admin
      .from('emergency_events')
      .select('id')
      .eq('device_id', testDeviceId)
      .eq('external_event_id', p6cAfterRevokeEvt)
      .single();
    const { data: jobsAfterRevoke } = await admin
      .from('emergency_notification_outbox')
      .select('recipient_user_id')
      .eq('emergency_event_id', revokedEvRow.id);
    assert.ok(
      !(jobsAfterRevoke || []).some((j) => j.recipient_user_id === pendingCg.id),
      'Revoked caregiver must receive zero outbox jobs on subsequent emergencies'
    );

    // Phase 6C Scheduler status RPC privilege isolation check
    const { data: schedStatus, error: schedAdminErr } = await admin.rpc('get_staging_scheduler_status');
    assert.ifError(schedAdminErr);
    assert.equal(typeof schedStatus.pg_cron_installed, 'boolean');
    const { error: schedUserErr } = await ownerB.client.rpc('get_staging_scheduler_status');
    assert.ok(schedUserErr, 'Regular authenticated user must be denied get_staging_scheduler_status');

    // Phase 7 Store-and-Forward Offline Emergency Sync Checks
    const { error: p7UnauthErr } = await ownerB.client.rpc('sync_offline_emergency_event', {
      p_device_id: testDeviceId,
      p_external_event_id: `evt-p7-forged-${suffix}`,
      p_trigger: 'RADAR_FALL',
    });
    assert.ok(p7UnauthErr, 'Unrelated Owner B must be blocked from offline store-and-forward sync on Owner A device');

    const activeOfflineExtId = `evt-p7-active-${suffix}`;
    const { data: p7Active1, error: p7ActErr1 } = await ownerA.client.rpc('sync_offline_emergency_event', {
      p_device_id: testDeviceId,
      p_external_event_id: activeOfflineExtId,
      p_trigger: 'RADAR_FALL',
      p_detected_at: new Date(Date.now() - 120 * 1000).toISOString(),
    });
    assert.ifError(p7ActErr1);
    assert.equal(p7Active1.classification, 'ACTIVE_EMERGENCY');
    assert.equal(p7Active1.duplicate, false);

    // Retry / duplicate store-and-forward sync returns idempotent duplicate=true
    const { data: p7ActiveDup, error: p7ActErrDup } = await ownerA.client.rpc('sync_offline_emergency_event', {
      p_device_id: testDeviceId,
      p_external_event_id: activeOfflineExtId,
      p_trigger: 'RADAR_FALL',
      p_detected_at: new Date(Date.now() - 120 * 1000).toISOString(),
    });
    assert.ifError(p7ActErrDup);
    assert.equal(p7ActiveDup.duplicate, true);
    assert.equal(p7ActiveDup.event_uuid, p7Active1.event_uuid);

    // Prolonged outage recovery (>15m) preserved cleanly as HISTORICAL_OUTAGE_RECOVERY without delayed alarm cascade
    const histOfflineExtId = `evt-p7-hist-${suffix}`;
    const { data: p7Hist, error: p7HistErr } = await ownerA.client.rpc('sync_offline_emergency_event', {
      p_device_id: testDeviceId,
      p_external_event_id: histOfflineExtId,
      p_trigger: 'BUTTON',
      p_detected_at: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    });
    assert.ifError(p7HistErr);
    assert.equal(p7Hist.classification, 'HISTORICAL_OUTAGE_RECOVERY');
    assert.equal(p7Hist.status, 'resolved');

    const { data: histEscRows } = await admin
      .from('emergency_escalations')
      .select('id')
      .eq('emergency_event_id', p7Hist.event_uuid);
    assert.equal(histEscRows?.length ?? 0, 0, 'Historical outage recovery must not spawn active escalation cascades');

    // Phase 8 Authenticated Device Health History & Secret Scrubbing Checks
    const { error: p8OwnerBFaultErr } = await ownerB.client.rpc('record_device_health_history', {
      p_device_id: testDeviceId,
      p_event_kind: 'fault_opened',
      p_health_state: 'CRITICAL_FAULT',
      p_severity: 'critical',
      p_diagnostic_source: 'mobile_app',
      p_summary: 'Forged cross-tenant fault',
      p_fault_code: 'RADAR_COMM_FAILURE',
    });
    assert.ok(p8OwnerBFaultErr, 'Owner B must be blocked from recording health history on Owner A device');

    const { data: p8OpenRes, error: p8OpenErr } = await ownerA.client.rpc('record_device_health_history', {
      p_device_id: testDeviceId,
      p_event_kind: 'fault_opened',
      p_health_state: 'CRITICAL_FAULT',
      p_severity: 'critical',
      p_diagnostic_source: 'ble_diagnostic',
      p_summary: 'Radar fault during Phase 8 test',
      p_fault_code: 'RADAR_COMM_FAILURE',
      p_metrics_snapshot: { free_heap: 120000, token: 'secret-must-be-scrubbed' },
    });
    assert.ifError(p8OpenErr);
    assert.equal(p8OpenRes.success, true);

    const { data: p8HistOwner, error: p8HistErr } = await ownerA.client.rpc('get_device_health_history', {
      p_device_id: testDeviceId,
      p_limit: 10,
    });
    assert.ifError(p8HistErr);
    assert.ok(p8HistOwner.entries.length >= 1);
    assert.ok(!JSON.stringify(p8HistOwner).includes('secret-must-be-scrubbed'), 'Health history must scrub secret keys');

    const { error: p8RevokedReadErr } = await pendingCg.client.rpc('get_device_health_history', {
      p_device_id: testDeviceId,
      p_limit: 10,
    });
    assert.ok(p8RevokedReadErr, 'Revoked caregiver must be denied get_device_health_history');

    // Performance measurement sample across 10 real ingress calls on local stack (using rotated device secret)
    const latencies = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const rPerf = await postValidWithSecret(rotatedSecret, `evt-perf-${suffix}-${i}`, 100 + i);
      const t1 = performance.now();
      assert.equal(rPerf.status, 200, `Expected 200 for perf ingress iteration ${i}, got ${rPerf.status}`);
      latencies.push(t1 - t0);
    }
    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)].toFixed(2);
    const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))].toFixed(2);
    const maxL = latencies[latencies.length - 1].toFixed(2);
    console.log(`[PERF] Real local ingress N=10 p50=${p50}ms p95=${p95}ms max=${maxL}ms`);

    console.log('[PASS] Real Supabase database & Edge Function security suite succeeded.');
  } finally {
    await admin.from('manufacturing_device_registry').delete().eq('device_id', testDeviceId);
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
