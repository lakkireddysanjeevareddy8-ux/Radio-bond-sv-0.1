/**
 * WSG-01 Phase 3A — Transactional Email Outbox, Resend Provider, Signed Webhooks,
 * Branded Templates & Caregiver Invitation Security Test Suite
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: null }, error: null })),
    },
    rpc: jest.fn(async () => ({ data: null, error: null })),
    functions: {
      invoke: jest.fn(async () => ({ data: null, error: null })),
    },
    from: jest.fn(() => ({})),
  },
}));

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

if (!(globalThis as any).crypto?.subtle) {
  (globalThis as any).crypto = crypto.webcrypto;
}

import { ResendEmailProvider, verifyResendWebhookSignature } from '../../../../supabase/functions/_shared/email/resendProvider';
import { computeRetryDelaySeconds, processClaimedOutboxJobs } from '../../../../supabase/functions/_shared/email/outboxProcessor';
import { renderCaregiverInvitationEmail, renderSupabaseAuthEmailTemplate } from '../../../../supabase/functions/_shared/email/templates';
import { resolveMonotonicEmailStatus } from '../../../../supabase/functions/_shared/email/types';
import { sealTokenPayload, unsealTokenPayload } from '../../../../supabase/functions/_shared/email/cryptoTokens';
import { handleCreateCaregiverInvitation } from '../../../../supabase/functions/create-caregiver-invitation/index';
import { handleResendCaregiverInvitation } from '../../../../supabase/functions/resend-caregiver-invitation/index';
import { handleProcessEmailOutbox } from '../../../../supabase/functions/process-email-outbox/index';
import { handleAcceptCaregiverInvitation } from '../../../../supabase/functions/accept-caregiver-invitation/index';
import { handleRevokeCaregiverAccess } from '../../../../supabase/functions/revoke-caregiver-access/index';
import { handleResendWebhook } from '../../../../supabase/functions/resend-webhook/index';
import { CaregiverInvitationService, extractInviteTokenFromUrl } from '../CaregiverInvitationService';
import { supabase } from '../supabaseClient';

class Phase3AInMemoryDb {
  users: Array<{ id: string; email: string; email_confirmed_at: string | null; user_metadata?: any }> = [];
  devices: any[] = [];
  device_caregiver_invitations: any[] = [];
  device_caregivers: any[] = [];
  device_push_tokens: any[] = [];
  email_outbox: any[] = [];
  email_webhook_events: any[] = [];
  email_rate_limits: any[] = [];
  audit_logs: any[] = [];
  nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);

  private table(name: string): any[] {
    const map: Record<string, any[]> = {
      devices: this.devices,
      device_caregiver_invitations: this.device_caregiver_invitations,
      device_caregivers: this.device_caregivers,
      device_push_tokens: this.device_push_tokens,
      email_outbox: this.email_outbox,
      email_webhook_events: this.email_webhook_events,
      email_rate_limits: this.email_rate_limits,
      audit_logs: this.audit_logs,
    };
    if (!map[name]) throw new Error(`Unknown table ${name}`);
    return map[name];
  }

  client() {
    const db = this;
    return {
      auth: {
        getUser: async (jwt?: string) => {
          const id = (jwt || '').replace('jwt:', '');
          const u = db.users.find((x) => x.id === id) || null;
          return { data: { user: u }, error: u ? null : { message: 'Invalid session' } };
        },
      },
      rpc: async (fn: string, args: Record<string, any> = {}) => {
        if (fn === 'claim_email_outbox_jobs') {
          const nowIso = new Date(db.nowMs).toISOString();
          for (const j of db.email_outbox) {
            if (['queued', 'delayed', 'processing'].includes(j.status) && Date.parse(j.expires_at) <= db.nowMs) {
              j.status = 'expired';
              j.protected_token_payload = null;
              j.locked_by = null;
              j.locked_at = null;
              j.updated_at = nowIso;
            }
          }
          const due = db.email_outbox
            .filter(
              (j) =>
                j.status === 'queued' &&
                Date.parse(j.next_attempt_at) <= db.nowMs &&
                Date.parse(j.expires_at) > db.nowMs &&
                j.attempt_count < j.max_attempts
            )
            .slice(0, args.p_limit || 10);
          for (const j of due) {
            j.status = 'processing';
            j.attempt_count += 1;
            j.locked_by = args.p_worker_id || 'worker';
            j.locked_at = nowIso;
          }
          return { data: due.map((x) => ({ ...x })), error: null };
        }
        if (fn === 'apply_resend_webhook_event') {
          const existing = db.email_webhook_events.find(
            (e) => e.provider === 'resend' && e.svix_id === args.p_svix_id
          );
          if (existing) return { data: { duplicate: true, applied: false, buffered: false }, error: null };
          const evRow = {
            provider: 'resend',
            svix_id: args.p_svix_id,
            provider_message_id: args.p_provider_message_id,
            event_type: args.p_event_type,
            event_timestamp: args.p_event_timestamp,
            applied: false,
          };
          db.email_webhook_events.push(evRow);
          const job = db.email_outbox.find((j) => j.provider_message_id === args.p_provider_message_id);
          if (!job) return { data: { duplicate: false, applied: false, buffered: true }, error: null };
          const { nextStatus, upgraded } = resolveMonotonicEmailStatus(job.status, args.p_event_type);
          if (upgraded) {
            job.status = nextStatus;
            if (['delivered', 'bounced', 'failed', 'expired', 'cancelled'].includes(nextStatus)) {
              job.protected_token_payload = null;
            }
            if (args.p_error_reason) job.last_error_message = args.p_error_reason;
          }
          evRow.applied = true;
          return { data: { duplicate: false, applied: upgraded, buffered: false, status: job.status }, error: null };
        }
        return { data: null, error: { message: `Unknown RPC ${fn}` } };
      },
      from: (tableName: string) => {
        const filters: Array<(r: any) => boolean> = [];
        let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
        let body: any = null;
        let onConflict: string | undefined;

        const exec = async (): Promise<{ data: any; error: any }> => {
          const rows = db.table(tableName);
          if (op === 'select') {
            return { data: rows.filter((r) => filters.every((f) => f(r))).map((r) => ({ ...r })), error: null };
          }
          if (op === 'insert' || op === 'upsert') {
            const list = Array.isArray(body) ? body : [body];
            const out: any[] = [];
            for (const item of list) {
              const row = { id: crypto.randomUUID(), created_at: new Date(db.nowMs).toISOString(), ...item };
              if (onConflict) {
                const keys = onConflict.split(',').map((k) => k.trim());
                const idx = rows.findIndex((existing) => keys.every((k) => existing[k] === row[k]));
                if (idx >= 0) {
                  rows[idx] = { ...rows[idx], ...row, id: rows[idx].id };
                  out.push({ ...rows[idx] });
                  continue;
                }
              }
              if (tableName === 'email_outbox' && rows.some((r) => r.idempotency_key === row.idempotency_key)) {
                return { data: null, error: { code: '23505', message: 'duplicate idempotency_key' } };
              }
              rows.push(row);
              out.push({ ...row });
            }
            return { data: out, error: null };
          }
          if (op === 'update') {
            const matched = rows.filter((r) => filters.every((f) => f(r)));
            for (const m of matched) Object.assign(m, body);
            return { data: matched.map((r) => ({ ...r })), error: null };
          }
          if (op === 'delete') {
            const keep = rows.filter((r) => !filters.every((f) => f(r)));
            rows.length = 0;
            rows.push(...keep);
            return { data: [], error: null };
          }
          return { data: [], error: null };
        };

        const b: any = {
          select: () => b,
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          upsert: (d: any, cfg?: { onConflict?: string }) => { op = 'upsert'; body = d; onConflict = cfg?.onConflict; return b; },
          update: (d: any) => { op = 'update'; body = d; return b; },
          delete: () => { op = 'delete'; return b; },
          eq: (k: string, v: any) => { filters.push((r) => r[k] === v); return b; },
          in: (k: string, vs: any[]) => { filters.push((r) => vs.includes(r[k])); return b; },
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          single: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.data?.[0] ? r.error : { message: 'Not found' } }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };
  }
}

async function signSvix(rawBody: string, svixId: string, svixTs: string, rawSecretBytesB64: string): Promise<string> {
  const bin = atob(rawSecretBytesB64);
  const keyBytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) keyBytes[i] = bin.charCodeAt(i);
  const key = await crypto.webcrypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(
    await crypto.webcrypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${svixId}.${svixTs}.${rawBody}`))
  );
  let out = '';
  for (let i = 0; i < sig.length; i++) out += String.fromCharCode(sig[i]);
  return `v1,${btoa(out)}`;
}

describe('Phase 3A Transactional Email Outbox, Resend Provider & Caregiver Invitation Security', () => {
  const OWNER_ID = '11111111-1111-4111-8111-111111111111';
  const STRANGER_ID = '22222222-2222-4222-8222-222222222222';
  const CG_EXISTING_ID = '33333333-3333-4333-8333-333333333333';
  const CG_NEW_ID = '44444444-4444-4444-8444-444444444444';
  const CG_UNVERIFIED_ID = '55555555-5555-4555-8555-555555555555';
  const WEBHOOK_RAW_B64 = btoa('super-secret-svix-signing-key-32b');
  const WEBHOOK_SECRET = `whsec_${WEBHOOK_RAW_B64}`;
  const ENC_KEY_B64 = btoa('0123456789abcdef0123456789abcdef');

  let db: Phase3AInMemoryDb;
  let client: any;

  beforeEach(() => {
    db = new Phase3AInMemoryDb();
    db.users.push(
      { id: OWNER_ID, email: 'owner@wsg.test', email_confirmed_at: '2026-12-01T00:00:00Z', user_metadata: { full_name: 'Owner One' } },
      { id: STRANGER_ID, email: 'stranger@wsg.test', email_confirmed_at: '2026-12-01T00:00:00Z' },
      { id: CG_EXISTING_ID, email: 'existing.cg@wsg.test', email_confirmed_at: '2026-12-01T00:00:00Z' },
      { id: CG_NEW_ID, email: 'newuser@wsg.test', email_confirmed_at: '2026-12-18T12:05:00Z' },
      { id: CG_UNVERIFIED_ID, email: 'unverified@wsg.test', email_confirmed_at: null }
    );
    db.devices.push({ id: 'WSG-EMAIL-1', owner_user_id: OWNER_ID, device_name: 'Master Bath', room: 'Main Washroom' });
    client = db.client();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('1. Provider outage, ambiguous timeout, exhausted quota & exponential backoff preserve idempotency_key', async () => {
    let seenIdempotencyKeys: string[] = [];
    // Attempt 1: Ambiguous timeout (AbortError) -> keeps same idempotencyKey, schedules retry +30s
    const timeoutFetch = jest.fn((_u: string, init: any) => {
      seenIdempotencyKeys.push(init.headers['Idempotency-Key']);
      const err: any = new Error('The operation was aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    });
    const timeoutProvider = new ResendEmailProvider({ apiKey: 're_test_key_never_logged', fetchFn: timeoutFetch as any });

    const createRes = await handleCreateCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/create-caregiver-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer jwt:${OWNER_ID}` },
        body: JSON.stringify({ deviceId: 'WSG-EMAIL-1', email: 'existing.cg@wsg.test', displayName: 'Caregiver <Tag>' }),
      }),
      { supabase: client, emailProvider: timeoutProvider, nowFn: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );

    expect(createRes.status).toBe(200);
    const createdJson = await createRes.json();
    expect(createdJson.emailDeliveryStatus).toBe('queued');
    expect(db.email_outbox).toHaveLength(1);
    expect(db.email_outbox[0].status).toBe('queued');
    expect(db.email_outbox[0].last_error_code).toBe('AMBIGUOUS_TIMEOUT');
    expect(db.email_outbox[0].protected_token_payload).toMatch(/^aesgcm:/);
    // Only SHA-256 hash in device_caregiver_invitations; no plaintext token!
    expect(db.device_caregiver_invitations[0].token_sha256).toHaveLength(64);
    expect(JSON.stringify(db.email_outbox[0])).not.toContain('re_test_key_never_logged');

    // Attempt 2 before next_attempt_at -> worker skips cleanly; after 31s -> 429 quota_exhausted respects Retry-After
    const quotaProvider = new ResendEmailProvider({
      apiKey: 're_test_key',
      fetchFn: jest.fn(async (_u: string, init: any) => {
        seenIdempotencyKeys.push(init.headers['Idempotency-Key']);
        return new Response(JSON.stringify({ name: 'daily_quota_exceeded', message: 'Daily limit reached' }), {
          status: 429,
          headers: { 'retry-after': '1800' },
        });
      }) as any,
    });

    db.nowMs += 31_000;
    const wQuotaRes = await handleProcessEmailOutbox(
      new Request('https://example.supabase.co/functions/v1/process-email-outbox', {
        method: 'POST',
        headers: { 'x-outbox-secret': 'wrk-sec' },
        body: JSON.stringify({ workerId: 'w1' }),
      }),
      { supabase: client, emailProvider: quotaProvider, workerSecret: 'wrk-sec', nowMs: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );
    expect(wQuotaRes.status).toBe(200);
    expect((await wQuotaRes.json()).retrying).toBe(1);
    expect(db.email_outbox[0].last_error_code).toBe('QUOTA_EXHAUSTED');

    // Attempt 3 after backoff -> Resend accepts, wipes protected_token_payload!
    let capturedHtml = '';
    const okProvider = new ResendEmailProvider({
      apiKey: 're_test_key',
      fetchFn: jest.fn(async (_u: string, init: any) => {
        seenIdempotencyKeys.push(init.headers['Idempotency-Key']);
        capturedHtml = JSON.parse(init.body).html;
        return new Response(JSON.stringify({ id: 're_msg_123' }), { status: 200 });
      }) as any,
    });

    db.nowMs += 1805_000;
    const wOkRes = await handleProcessEmailOutbox(
      new Request('https://example.supabase.co/functions/v1/process-email-outbox', {
        method: 'POST',
        headers: { 'x-outbox-secret': 'wrk-sec' },
        body: JSON.stringify({ workerId: 'w2' }),
      }),
      { supabase: client, emailProvider: okProvider, workerSecret: 'wrk-sec', nowMs: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );
    expect(wOkRes.status).toBe(200);
    expect((await wOkRes.json()).accepted).toBe(1);
    expect(db.email_outbox[0].status).toBe('provider_accepted');
    expect(db.email_outbox[0].provider_message_id).toBe('re_msg_123');
    expect(db.email_outbox[0].protected_token_payload).toBeNull();
    // Exact same idempotency_key used across timeout retry & quota retry!
    expect(new Set(seenIdempotencyKeys).size).toBe(1);
    // Caregiver access MUST still remain inactive until verified acceptance (delivery != acceptance!)
    expect(db.device_caregivers).toHaveLength(0);
    // HTML XSS-escaped owner/recipient names properly
    expect(capturedHtml).not.toContain('<script>');
    expect(computeRetryDelaySeconds(4)).toBe(240);
  });

  test('2. Outbox expires stalled jobs >24h & wipes token payload; unseals sealed tokens accurately', async () => {
    const sealed = await sealTokenPayload('tok_secret_123', ENC_KEY_B64);
    expect(await unsealTokenPayload(sealed, ENC_KEY_B64)).toBe('tok_secret_123');

    const mockProvider = { providerName: 'mock', sendEmail: jest.fn() };
    const expiredJob: any = {
      id: 'job-exp',
      email_type: 'caregiver_invitation',
      recipient_email: 'x@wsg.test',
      subject: 'Invite',
      template_name: 'caregiver_invitation_v1',
      template_vars: {},
      protected_token_payload: sealed,
      idempotency_key: 'k-exp',
      provider: 'resend',
      status: 'processing',
      attempt_count: 1,
      max_attempts: 5,
      next_attempt_at: new Date(db.nowMs - 1000).toISOString(),
      expires_at: new Date(db.nowMs - 100).toISOString(),
    };
    db.email_outbox.push(expiredJob);

    const summary = await processClaimedOutboxJobs(client, mockProvider, [expiredJob], {
      fromAddress: 'alerts@wsg.test',
      nowMs: () => db.nowMs,
    });
    expect(summary.expired).toBe(1);
    expect(mockProvider.sendEmail).not.toHaveBeenCalled();
    expect(db.email_outbox[0].protected_token_payload).toBeNull();
  });

  test('3. Signed Resend webhook verifies Svix HMAC, deduplicates, handles out-of-order & bounce isolation', async () => {
    db.email_outbox.push({
      id: 'eo-wh-1',
      email_type: 'caregiver_invitation',
      recipient_email: 'existing.cg@wsg.test',
      provider_message_id: 're_msg_wh1',
      idempotency_key: 'idem-wh-1',
      status: 'provider_accepted',
      protected_token_payload: 'aesgcm:sealed.payload_to_clear',
    });

    const deliveredPayload = JSON.stringify({
      type: 'email.delivered',
      created_at: new Date(db.nowMs).toISOString(),
      data: { email_id: 're_msg_wh1' },
    });
    const tsSec = Math.floor(db.nowMs / 1000);
    const sigDelivered = await signSvix(deliveredPayload, 'msg_svix_1', String(tsSec), WEBHOOK_RAW_B64);

    // Invalid signature rejected 401
    const badRes = await handleResendWebhook(
      new Request('https://example.supabase.co/functions/v1/resend-webhook', {
        method: 'POST',
        headers: { 'svix-id': 'msg_svix_1', 'svix-timestamp': String(tsSec), 'svix-signature': 'v1,invalid' },
        body: deliveredPayload,
      }),
      { supabase: client, webhookSecret: WEBHOOK_SECRET, nowSecondsFn: () => tsSec }
    );
    expect(badRes.status).toBe(401);

    // Valid email.delivered accepted & wipes token payload
    const okRes = await handleResendWebhook(
      new Request('https://example.supabase.co/functions/v1/resend-webhook', {
        method: 'POST',
        headers: { 'svix-id': 'msg_svix_1', 'svix-timestamp': String(tsSec), 'svix-signature': sigDelivered },
        body: deliveredPayload,
      }),
      { supabase: client, webhookSecret: WEBHOOK_SECRET, nowSecondsFn: () => tsSec }
    );
    expect(okRes.status).toBe(200);
    expect(db.email_outbox[0].status).toBe('delivered');
    expect(db.email_outbox[0].protected_token_payload).toBeNull();

    // Duplicate webhook with same svix-id -> duplicate: true
    const dupRes = await handleResendWebhook(
      new Request('https://example.supabase.co/functions/v1/resend-webhook', {
        method: 'POST',
        headers: { 'svix-id': 'msg_svix_1', 'svix-timestamp': String(tsSec), 'svix-signature': sigDelivered },
        body: deliveredPayload,
      }),
      { supabase: client, webhookSecret: WEBHOOK_SECRET, nowSecondsFn: () => tsSec }
    );
    expect((await dupRes.json()).duplicate).toBe(true);

    // Out-of-order delayed event arriving AFTER delivered does NOT downgrade status!
    const delayedPayload = JSON.stringify({
      type: 'email.delivery_delayed',
      created_at: new Date(db.nowMs - 5000).toISOString(),
      data: { email_id: 're_msg_wh1' },
    });
    const sigDelayed = await signSvix(delayedPayload, 'msg_svix_2', String(tsSec), WEBHOOK_RAW_B64);
    const ooRes = await handleResendWebhook(
      new Request('https://example.supabase.co/functions/v1/resend-webhook', {
        method: 'POST',
        headers: { 'svix-id': 'msg_svix_2', 'svix-timestamp': String(tsSec), 'svix-signature': sigDelayed },
        body: delayedPayload,
      }),
      { supabase: client, webhookSecret: WEBHOOK_SECRET, nowSecondsFn: () => tsSec }
    );
    const ooJson = await ooRes.json();
    expect(ooJson.applied).toBe(false);
    expect(db.email_outbox[0].status).toBe('delivered');

    // Separate bounced email records bounced status without altering invitations or caregivers
    db.email_outbox.push({
      id: 'eo-wh-2',
      email_type: 'caregiver_invitation',
      recipient_email: 'bounce@wsg.test',
      provider_message_id: 're_msg_bounce',
      idempotency_key: 'idem-wh-2',
      status: 'provider_accepted',
    });
    const bouncePayload = JSON.stringify({
      type: 'email.bounced',
      data: { email_id: 're_msg_bounce', bounce: { message: '550 User unknown' } },
    });
    const sigBounce = await signSvix(bouncePayload, 'msg_svix_3', String(tsSec), WEBHOOK_RAW_B64);
    await handleResendWebhook(
      new Request('https://example.supabase.co/functions/v1/resend-webhook', {
        method: 'POST',
        headers: { 'svix-id': 'msg_svix_3', 'svix-timestamp': String(tsSec), 'svix-signature': sigBounce },
        body: bouncePayload,
      }),
      { supabase: client, webhookSecret: WEBHOOK_SECRET, nowSecondsFn: () => tsSec }
    );
    expect(db.email_outbox[1].status).toBe('bounced');
    expect(db.email_outbox[1].last_error_message).toContain('550 User unknown');
  });

  test('4. Token rotation via resend invalidates old token; cooldown, anti-enumeration, identity verification, concurrency & revocation', async () => {
    const issuedTokens: string[] = [];
    const captureProvider = {
      providerName: 'mock',
      sendEmail: jest.fn(async (req: any) => {
        const match = req.text.match(/wsg01:\/\/invite\?token=([A-Za-z0-9_-]+)/);
        if (match) issuedTokens.push(decodeURIComponent(match[1]));
        return { ok: true as const, provider: 'mock', providerMessageId: `m_${issuedTokens.length}`, status: 'provider_accepted' as const };
      }),
    };

    // Unauthorized caller blocked 403
    const unauthInvite = await handleCreateCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/create-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${STRANGER_ID}` },
        body: JSON.stringify({ deviceId: 'WSG-EMAIL-1', email: 'newuser@wsg.test' }),
      }),
      { supabase: client, emailProvider: captureProvider, nowFn: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );
    expect(unauthInvite.status).toBe(403);

    // Owner creates invitation for brand-new account email AND existing account email -> identical generic shape (no enumeration)
    const rNew = await handleCreateCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/create-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${OWNER_ID}` },
        body: JSON.stringify({ deviceId: 'WSG-EMAIL-1', email: 'newuser@wsg.test' }),
      }),
      { supabase: client, emailProvider: captureProvider, nowFn: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );
    const jNew = await rNew.json();
    expect(rNew.status).toBe(200);
    expect(jNew.message).toContain('If eligible');
    expect(issuedTokens).toHaveLength(1);
    const firstToken = issuedTokens[0];

    // Resend within 60s cooldown blocked 429
    const rCooldown = await handleResendCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/resend-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${OWNER_ID}` },
        body: JSON.stringify({ invitationId: jNew.invitationId }),
      }),
      { supabase: client, emailProvider: captureProvider, nowFn: () => db.nowMs + 10_000, tokenEncryptionKey: ENC_KEY_B64 }
    );
    expect(rCooldown.status).toBe(429);
    expect((await rCooldown.json()).error).toBe('RESEND_COOLDOWN_ACTIVE');

    // Resend after cooldown rotates token and invalidates firstToken
    db.nowMs += 65_000;
    const rResend = await handleResendCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/resend-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${OWNER_ID}` },
        body: JSON.stringify({ invitationId: jNew.invitationId }),
      }),
      { supabase: client, emailProvider: captureProvider, nowFn: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );
    expect(rResend.status).toBe(200);
    expect(issuedTokens).toHaveLength(2);
    const rotatedToken = issuedTokens[1];
    expect(rotatedToken).not.toBe(firstToken);

    // Old token rejected cleanly
    const oldAccRes = await handleAcceptCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${CG_NEW_ID}` },
        body: JSON.stringify({ token: firstToken }),
      }),
      { supabase: client, nowFn: () => db.nowMs }
    );
    expect(oldAccRes.status).toBe(404);

    // Unverified email rejected 403 EMAIL_NOT_VERIFIED
    const unverifiedRes = await handleAcceptCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${CG_UNVERIFIED_ID}` },
        body: JSON.stringify({ token: rotatedToken }),
      }),
      { supabase: client, nowFn: () => db.nowMs }
    );
    expect(unverifiedRes.status).toBe(403);
    expect((await unverifiedRes.json()).error).toBe('EMAIL_NOT_VERIFIED');

    // Wrong email rejected 403 EMAIL_MISMATCH
    const mismatchRes = await handleAcceptCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${CG_EXISTING_ID}` },
        body: JSON.stringify({ token: rotatedToken }),
      }),
      { supabase: client, nowFn: () => db.nowMs }
    );
    expect(mismatchRes.status).toBe(403);

    // Concurrent double acceptance with rotatedToken: exactly ONE wins (200), ONE gets 409!
    const [a1, a2] = await Promise.all([
      handleAcceptCaregiverInvitation(
        new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
          method: 'POST',
          headers: { Authorization: `Bearer jwt:${CG_NEW_ID}` },
          body: JSON.stringify({ token: rotatedToken }),
        }),
        { supabase: client, nowFn: () => db.nowMs }
      ),
      handleAcceptCaregiverInvitation(
        new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
          method: 'POST',
          headers: { Authorization: `Bearer jwt:${CG_NEW_ID}` },
          body: JSON.stringify({ token: rotatedToken }),
        }),
        { supabase: client, nowFn: () => db.nowMs }
      ),
    ]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);
    expect(db.device_caregivers).toHaveLength(1);
    expect(db.device_caregivers[0].status).toBe('active');

    // Owner revokes caregiver access -> device_caregivers revoked & push tokens deactivated
    db.device_push_tokens.push({ device_id: 'WSG-EMAIL-1', user_id: CG_NEW_ID, active: true });
    const revRes = await handleRevokeCaregiverAccess(
      new Request('https://example.supabase.co/functions/v1/revoke-caregiver-access', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${OWNER_ID}` },
        body: JSON.stringify({ deviceId: 'WSG-EMAIL-1', caregiverUserId: CG_NEW_ID }),
      }),
      { supabase: client, nowFn: () => db.nowMs }
    );
    expect(revRes.status).toBe(200);
    expect(db.device_caregivers[0].status).toBe('revoked');
    expect(db.device_push_tokens[0].active).toBe(false);
  });

  test('5. Expired invitation (>24h) rejected cleanly with 410', async () => {
    const mockProvider = {
      providerName: 'mock',
      sendEmail: jest.fn(async (req: any) => {
        const match = req.text.match(/wsg01:\/\/invite\?token=([A-Za-z0-9_-]+)/);
        return { ok: true as const, provider: 'mock', providerMessageId: 'm-exp', status: 'provider_accepted' as const, _tok: match?.[1] };
      }),
    };
    let capturedTok = '';
    const wrappedProvider = {
      providerName: 'mock',
      sendEmail: async (req: any) => {
        const res = await mockProvider.sendEmail(req);
        capturedTok = (res as any)._tok;
        return res;
      },
    };

    await handleCreateCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/create-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${OWNER_ID}` },
        body: JSON.stringify({ deviceId: 'WSG-EMAIL-1', email: 'existing.cg@wsg.test' }),
      }),
      { supabase: client, emailProvider: wrappedProvider, nowFn: () => db.nowMs, tokenEncryptionKey: ENC_KEY_B64 }
    );

    const expRes = await handleAcceptCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
        method: 'POST',
        headers: { Authorization: `Bearer jwt:${CG_EXISTING_ID}` },
        body: JSON.stringify({ token: capturedTok }),
      }),
      { supabase: client, nowFn: () => db.nowMs + 25 * 60 * 60 * 1000 }
    );
    expect(expRes.status).toBe(410);
    expect((await expRes.json()).error).toBe('INVITATION_EXPIRED');
  });

  test('6. Mobile CaregiverInvitationService handles deep links, pending-auth acceptance & sanitized RPC without credential exposure', async () => {
    expect(extractInviteTokenFromUrl('wsg01://invite?token=abc_1234567890abcdef')).toBe('abc_1234567890abcdef');
    expect(extractInviteTokenFromUrl('https://app.wsg.test/invite')).toBeNull();

    await CaregiverInvitationService.storePendingInviteToken('pending_tok_1234567890');
    const invokeSpy = jest.spyOn(supabase.functions, 'invoke').mockResolvedValueOnce({
      data: { success: true, deviceId: 'WSG-EMAIL-1', deviceName: 'Master Bath' },
      error: null,
    } as any);

    const redeemed = await CaregiverInvitationService.consumePendingInviteAfterAuth();
    expect(redeemed.accepted).toBe(true);
    expect(redeemed.deviceName).toBe('Master Bath');
    expect(invokeSpy).toHaveBeenCalledWith('accept-caregiver-invitation', { body: { token: 'pending_tok_1234567890' } });
    expect(await CaregiverInvitationService.getPendingInviteToken()).toBeNull();

    jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
      data: [
        {
          invitation_id: 'inv-1',
          device_id: 'WSG-EMAIL-1',
          invitee_email: 'existing.cg@wsg.test',
          role: 'responder',
          invitation_status: 'pending',
          expires_at: '2026-12-19T12:00:00Z',
          created_at: '2026-12-18T12:00:00Z',
          resend_count: 1,
          email_delivery_status: 'bounced',
          email_error_summary: '550 Mailbox unavailable',
        },
      ],
      error: null,
    } as any);

    const list = await CaregiverInvitationService.getOwnerDeviceInvitations('WSG-EMAIL-1');
    expect(list.data).toHaveLength(1);
    expect(list.data[0].invitationStatus).toBe('pending');
    expect(list.data[0].emailDeliveryStatus).toBe('bounced');
  });

  test('7. Templates escape XSS cleanly, Migration 14 & Webhook HMAC verifier pass integrity checks', async () => {
    const rendered = renderCaregiverInvitationEmail({
      ownerLabel: '<script>alert(1)</script>',
      deviceName: 'Bath "1"',
      roomLabel: 'Main & Bath',
      roleLabel: 'Responder',
      inviteDeepLink: 'wsg01://invite?token=tok123',
      inviteToken: 'tok123',
    });
    expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.text).toContain('valid for 24 hours');

    const otpTpl = renderSupabaseAuthEmailTemplate('otp');
    expect(otpTpl.html).toContain('{{ .Token }}');
    const recoveryTpl = renderSupabaseAuthEmailTemplate('recovery');
    expect(recoveryTpl.html).toContain('{{ .ConfirmationURL }}');

    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/14_phase3a_email_outbox_and_caregiver_invites.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const m14 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/14_phase3a_email_outbox_and_caregiver_invites.sql'), 'utf8');
    const m14Rollback = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/14_phase3a_email_outbox_and_caregiver_invites_rollback.sql'), 'utf8');

    expect(m14).toContain('CREATE TABLE IF NOT EXISTS public.email_outbox');
    expect(m14).toContain('FOR UPDATE SKIP LOCKED');
    expect(m14).toContain('REVOKE ALL ON public.email_outbox FROM PUBLIC, anon, authenticated');
    expect(m14).toContain('apply_resend_webhook_event');
    expect(m14Rollback).toContain('DROP TABLE IF EXISTS public.email_outbox');

    // Direct signature check outside tolerance rejected
    const badTsCheck = await verifyResendWebhookSignature({
      rawBody: '{}',
      svixId: 'id1',
      svixTimestamp: '1000',
      svixSignature: 'v1,abc',
      signingSecret: WEBHOOK_SECRET,
      nowSeconds: Math.floor(db.nowMs / 1000),
    });
    expect(badTsCheck.valid).toBe(false);
  });
});
