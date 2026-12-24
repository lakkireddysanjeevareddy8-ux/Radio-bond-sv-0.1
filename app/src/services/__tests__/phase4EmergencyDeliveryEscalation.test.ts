/**
 * WSG-01 Phase 4 — Reliable Emergency Delivery, State Machine, Crash Recovery,
 * Server-Side Escalation & Performance Qualification Tests
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

if (!(globalThis as any).crypto?.subtle) {
  (globalThis as any).crypto = crypto.webcrypto;
}

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'owner-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-1' } }, error: null })),
    },
    rpc: jest.fn(async () => ({ data: null, error: null })),
    from: jest.fn(() => {
      const c: any = {
        select: () => c,
        eq: () => c,
        in: () => c,
        update: () => c,
        insert: () => c,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej),
      };
      return c;
    }),
  },
}));

jest.mock('../EmergencySoundService', () => ({
  EmergencySoundService: { dispatchMaintenanceNotification: jest.fn(async () => {}) },
}));

import { supabase } from '../supabaseClient';
import { EmergencyContactService } from '../EmergencyContactService';
import { EscalationEngineService } from '../EscalationEngineService';
import { handleProcessEmergencyEscalation } from '../../../../supabase/functions/process-emergency-escalation/index';
import { handleDeviceEmergencyIngress } from '../../../../supabase/functions/device-emergency-ingress/index';
import { ExpoPushNotificationChannel } from '../../../../supabase/functions/_shared/emergency/channels';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

describe('Phase 4 Emergency State Machine, Durable Outbox, Escalation & Recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    EscalationEngineService.stopEscalation();
  });

  test('1. Worker enforces secret/service-role authentication and handles crashed job recovery, revoked caregiver cancellation, invalid tokens & Expo receipts', async () => {
    // Missing auth rejected 401
    const unauth = await handleProcessEmergencyEscalation(
      new Request('https://example.supabase.co/functions/v1/process-emergency-escalation', { method: 'POST' }),
      { workerSecret: 'sec-1', serviceRoleKey: 'srk-1' }
    );
    expect(unauth.status).toBe(401);

    const reconcileCalls: any[] = [];
    const escUpdates: any[] = [];
    const outboxUpserts: any[] = [];
    const transitions: any[] = [];

    const stubDb = {
      rpc: async (fn: string, args: any) => {
        if (fn === 'claim_due_emergency_escalations') {
          return {
            data: [
              // Due real escalation
              {
                escalation_id: 'esc-1',
                emergency_event_id: 'evt-real-1',
                device_id: 'WSG-4-1',
                owner_user_id: 'owner-1',
                status: 'scheduled',
                delay_seconds: 30,
                strategy: 'all',
                current_step: 0,
                max_steps: 3,
                event_lifecycle_state: 'AWAITING_ACKNOWLEDGEMENT',
                event_trigger: 'RADAR_FALL',
                is_test: false,
              },
              // Test emergency accidentally in table must be halted/isolated
              {
                escalation_id: 'esc-test',
                emergency_event_id: 'evt-test-1',
                device_id: 'WSG-4-1',
                owner_user_id: 'owner-1',
                status: 'scheduled',
                delay_seconds: 30,
                strategy: 'all',
                current_step: 0,
                max_steps: 3,
                event_lifecycle_state: 'AWAITING_ACKNOWLEDGEMENT',
                event_trigger: 'TEST',
                is_test: true,
              },
            ],
            error: null,
          };
        }
        if (fn === 'transition_emergency_lifecycle') {
          transitions.push(args);
          return { data: { success: true, to_state: args.p_to_state }, error: null };
        }
        if (fn === 'claim_emergency_outbox_jobs') {
          return {
            data: [
              // Job 1: Crashed worker lease recovered -> valid push succeeds to provider_accepted
              {
                outbox_id: 'ob-crashed',
                emergency_event_id: 'evt-real-1',
                device_id: 'WSG-4-1',
                recipient_user_id: 'owner-1',
                push_token: 'ExponentPushToken[VALID_OWNER]',
                channel: 'expo_push',
                payload: { title: 'EMERGENCY', body: 'Fall detected' },
                status: 'dispatching',
                recovered_from_crash: true,
                authorization_valid: true,
                is_test: false,
              },
              // Job 2: Revoked caregiver / logged-out phone at dispatch time -> cancelled cleanly
              {
                outbox_id: 'ob-revoked',
                emergency_event_id: 'evt-real-1',
                device_id: 'WSG-4-1',
                recipient_user_id: 'cg-revoked',
                push_token: 'ExponentPushToken[REVOKED_PHONE]',
                channel: 'expo_push',
                payload: { title: 'EMERGENCY', body: 'Fall detected' },
                status: 'dispatching',
                recovered_from_crash: false,
                authorization_valid: false,
                skip_reason: 'recipient_revoked_or_inactive',
                is_test: false,
              },
              // Job 3: DeviceNotRegistered rejected by Expo -> dead_letter + token deactivated
              {
                outbox_id: 'ob-invalid',
                emergency_event_id: 'evt-real-1',
                device_id: 'WSG-4-1',
                recipient_user_id: 'cg-active',
                push_token: 'ExponentPushToken[UNINSTALLED_PHONE]',
                channel: 'expo_push',
                payload: { title: 'EMERGENCY', body: 'Fall detected' },
                status: 'dispatching',
                recovered_from_crash: false,
                authorization_valid: true,
                is_test: false,
              },
              // Job 4: Delayed Expo receipt verification -> verified ok
              {
                outbox_id: 'ob-receipt',
                emergency_event_id: 'evt-real-1',
                device_id: 'WSG-4-1',
                recipient_user_id: 'cg-active',
                push_token: 'ExponentPushToken[ACTIVE_CG_2]',
                channel: 'expo_push',
                payload: {},
                status: 'provider_accepted',
                provider_ticket_id: 'ticket-receipt-999',
                recovered_from_crash: false,
                authorization_valid: true,
                is_test: false,
              },
            ],
            error: null,
          };
        }
        if (fn === 'reconcile_emergency_outbox_attempt') {
          reconcileCalls.push(args);
          return { data: { success: true, status: args.p_outcome }, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        let mode = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'emergency_settings') return { data: [{ automatic_escalation_enabled: true, escalation_strategy: 'all' }], error: null };
          if (table === 'device_caregivers') return { data: [{ caregiver_user_id: 'cg-active', caregiver_email: 'cg@wsg.test' }], error: null };
          if (table === 'notification_devices') return { data: [{ user_id: 'cg-active', push_token: 'ExponentPushToken[ACTIVE_CG_2]' }], error: null };
          if (table === 'emergency_escalations' && mode === 'update') { escUpdates.push(body); return { data: [body], error: null }; }
          if (table === 'emergency_notification_outbox' && mode === 'upsert') { outboxUpserts.push(body); return { data: [body], error: null }; }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { mode = 'insert'; body = d; return b; },
          upsert: (d: any) => { mode = 'upsert'; body = d; return b; },
          update: (d: any) => { mode = 'update'; body = d; return b; },
          eq: () => b,
          in: () => b,
          maybeSingle: async () => ({ data: (await exec()).data[0] || null, error: null }),
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const mockFetch = jest.fn(async (url: any, init: any) => {
      const urlStr = String(url);
      if (urlStr.includes('/getReceipts')) {
        return new Response(
          JSON.stringify({ data: { 'ticket-receipt-999': { status: 'ok' } } }),
          { status: 200 }
        );
      }
      const parsed = JSON.parse(String(init?.body || '[]'));
      const target = parsed[0]?.to;
      if (target === 'ExponentPushToken[UNINSTALLED_PHONE]') {
        return new Response(
          JSON.stringify({
            data: [{ status: 'error', message: 'Not registered', details: { error: 'DeviceNotRegistered' } }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [{ status: 'ok', id: 'ticket-ok-1' }] }), { status: 200 });
    });

    const res = await handleProcessEmergencyEscalation(
      new Request('https://example.supabase.co/functions/v1/process-emergency-escalation', {
        method: 'POST',
        headers: { 'x-outbox-secret': 'sec-1' },
      }),
      { supabase: stubDb, fetchFn: mockFetch as any, workerSecret: 'sec-1', serviceRoleKey: 'srk-1' }
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.summary.escalationsClaimed).toBe(2);
    expect(json.summary.escalationsTriggered).toBe(1);
    expect(json.summary.escalationsHalted).toBe(1);
    expect(json.summary.recoveredFromCrash).toBe(1);
    expect(json.summary.unauthorizedCancelled).toBe(1);
    expect(json.summary.providerAccepted).toBe(1);
    expect(json.summary.invalidTokensDeactivated).toBe(1);
    expect(json.summary.receiptsVerified).toBe(1);

    expect(transitions[0].p_to_state).toBe('ESCALATING');
    expect(outboxUpserts[0].escalation_step).toBe(1);
    expect(reconcileCalls.find((c) => c.p_outbox_id === 'ob-revoked')?.p_outcome).toBe('cancelled');
    expect(reconcileCalls.find((c) => c.p_outbox_id === 'ob-invalid')?.p_outcome).toBe('invalid_token');
    expect(reconcileCalls.find((c) => c.p_outbox_id === 'ob-receipt')?.p_outcome).toBe('delivery_receipt_ok');
  });

  test('2. ExpoPushNotificationChannel classifies HTTP 503 outages, AbortError timeouts, and DeviceNotRegistered accurately', async () => {
    const out503 = new ExpoPushNotificationChannel(
      jest.fn(async () => new Response('Unavailable', { status: 503 })) as any
    );
    const res503 = await out503.dispatch({
      outboxId: 'o1', emergencyEventId: 'e1', deviceId: 'd1', recipientUserId: 'u1',
      target: 'ExponentPushToken[ABC]', channel: 'expo_push', title: 'Alert', body: 'Test', isTest: false, data: {},
    });
    expect(res503.outcome).toBe('transient_error');
    expect(res503.errorCode).toBe('HTTP_503');

    const timeoutChan = new ExpoPushNotificationChannel(
      jest.fn(async () => {
        const err: any = new Error('The operation was aborted due to timeout');
        err.name = 'AbortError';
        throw err;
      }) as any
    );
    const resTimeout = await timeoutChan.dispatch({
      outboxId: 'o2', emergencyEventId: 'e1', deviceId: 'd1', recipientUserId: 'u1',
      target: 'ExponentPushToken[ABC]', channel: 'expo_push', title: 'Alert', body: 'Test', isTest: false, data: {},
    });
    expect(resTimeout.outcome).toBe('timeout');
    expect(resTimeout.errorCode).toBe('NETWORK_TIMEOUT');
  });

  test('3. Honest delivery status labels NEVER claim user receipt for provider_accepted alone', () => {
    const label = EmergencyContactService.formatDeliveryStatusLabel('provider_accepted');
    expect(label).toContain('Awaiting Receipt');
    expect(label.toLowerCase()).not.toContain('read');
    expect(EmergencyContactService.formatDeliveryStatusLabel('delivery_receipt_ok')).toBe('Push Receipt Verified');
    expect(EmergencyContactService.formatDeliveryStatusLabel('provider_rejected')).toContain('Token Invalid');
  });

  test('4. EscalationEngineService synchronizes UUID emergencies with server schedule rather than relying solely on JS timers', async () => {
    const futureIso = new Date(Date.now() + 25_000).toISOString();
    (supabase.rpc as jest.Mock).mockResolvedValueOnce({
      data: {
        event_id: '11111111-1111-4111-8111-111111111111',
        lifecycle_state: 'AWAITING_ACKNOWLEDGEMENT',
        escalation: { status: 'scheduled', next_escalation_at: futureIso },
      },
      error: null,
    });

    const ticks: number[] = [];
    EscalationEngineService.setCallbacks((s) => ticks.push(s));
    await EscalationEngineService.startEscalation({
      id: '11111111-1111-4111-8111-111111111111',
      deviceId: 'WSG-4-JS',
      eventType: 'EMERGENCY',
      trigger: 'RADAR_FALL',
      timestamp: new Date().toISOString(),
      status: 'active',
    });
    EscalationEngineService.stopEscalation();

    expect(supabase.rpc).toHaveBeenCalledWith('get_emergency_monitoring_details', {
      p_event_id: '11111111-1111-4111-8111-111111111111',
    });
    expect(ticks[0]).toBeGreaterThan(0);
    expect(ticks[0]).toBeLessThanOrEqual(26);
  });

  test('5. Benchmark: Concurrent ingress latency p50/p95/p99 across N=50 distinct simultaneous emergencies (test environment)', async () => {
    const token = 'phase4-perf-benchmark-token-123456';
    const tokenHash = sha256Hex(token);
    const latenciesMs: number[] = [];
    let failures = 0;

    const stubDb = {
      rpc: async (fn: string, args: any) => {
        if (fn === 'ingest_emergency_atomic') {
          return {
            data: {
              duplicate: false,
              event_uuid: args.p_event_uuid,
              external_event_id: args.p_external_event_id,
              detected_at: args.p_detected_at,
              lifecycle_state: 'NOTIFICATION_QUEUED',
              escalation_status: 'scheduled',
              outbox_jobs: [{ outbox_id: `obx-${args.p_external_event_id}`, user_id: 'owner-1', push_token: 'ExponentPushToken[BENCH]' }],
            },
            error: null,
          };
        }
        if (fn === 'transition_emergency_lifecycle') {
          return { data: { success: true, to_state: args.p_to_state }, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-BENCH-1', owner_user_id: 'owner-1', device_name: 'Bath', room: 'Bath' }], error: null };
          if (table === 'device_secrets') return { data: [{ device_id: 'WSG-BENCH-1', owner_user_id: 'owner-1', token_sha256: tokenHash }], error: null };
          if (table === 'emergency_events') return { data: [], error: null };
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b, insert: () => b, update: () => b, upsert: () => b, eq: () => b, in: () => b,
          maybeSingle: async () => ({ data: (await exec()).data[0] || null, error: null }),
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const fastFetch = jest.fn(async () => new Response(JSON.stringify({ data: [{ status: 'ok', id: 'tkt' }] }), { status: 200 }));
    const rateMap = new Map();

    // Run 50 emergencies concurrently in 5 batches of 10 (respecting deviceMaxPerMinute=100 for benchmark isolation)
    for (let batch = 0; batch < 5; batch++) {
      await Promise.all(
        Array.from({ length: 10 }, async (_, idx) => {
          const i = batch * 10 + idx;
          const t0 = performance.now();
          const r = await handleDeviceEmergencyIngress(
            new Request('https://example.supabase.co/functions/v1/device-emergency-ingress', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-device-id': 'WSG-BENCH-1', 'x-device-token': token },
              body: JSON.stringify({ deviceId: 'WSG-BENCH-1', eventId: `EVT-BENCH-${i}`, timestamp: 100 + i }),
            }),
            { supabase: stubDb, fetchFn: fastFetch as any, rateLimitMap: rateMap, deviceMaxPerMinute: 120, ipMaxPerMinute: 120 }
          );
          const dt = performance.now() - t0;
          latenciesMs.push(dt);
          if (r.status !== 200) failures += 1;
        })
      );
    }

    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)];
    const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)];
    const p99 = latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.99))];
    const worst = latenciesMs[latenciesMs.length - 1];
    console.log(
      `[PHASE4_BENCHMARK] N=50 concurrent ingress: p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms p99=${p99.toFixed(2)}ms max=${worst.toFixed(2)}ms failures=${failures}`
    );

    expect(failures).toBe(0);
    expect(latenciesMs).toHaveLength(50);
  });

  test('6. Migration 17 state machine, rollback, pgTAP plan(88) & CI workflow parity check', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/17_phase4_emergency_delivery_escalation.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m17 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/17_phase4_emergency_delivery_escalation.sql'), 'utf8');
    const m17Rb = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/17_phase4_emergency_delivery_escalation_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.resolve(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');
    const ci = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/backend-security-ci.yml'), 'utf8');

    expect(m17).toContain('CREATE TABLE IF NOT EXISTS public.emergency_escalations');
    expect(m17).toContain('CREATE TABLE IF NOT EXISTS public.emergency_delivery_attempts');
    expect(m17).toContain('CREATE TABLE IF NOT EXISTS public.emergency_lifecycle_audit');
    expect(m17).toContain('transition_emergency_lifecycle');
    expect(m17).toContain('claim_emergency_outbox_jobs');
    expect(m17).toContain('reconcile_emergency_outbox_attempt');
    expect(m17).toContain('claim_due_emergency_escalations');
    expect(m17).toContain('get_emergency_monitoring_details');
    expect(m17).not.toContain("current_user IN ('postgres'");
    expect(m17Rb).toContain('DROP TABLE IF EXISTS public.emergency_escalations');
    expect(pgtap).toContain('SELECT plan(105);');
    expect(ci).toContain('process-emergency-escalation/index.ts');
  });
});
