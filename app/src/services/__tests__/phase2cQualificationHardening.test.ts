/**
 * WSG-01 Phase 2C — Atomic Ingress RPC, Strict Monotonic Reboot Retry Guard
 * & Legacy Email Auto-Grant Removal Verification Tests
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

if (!(globalThis as any).crypto?.subtle) {
  (globalThis as any).crypto = crypto.webcrypto;
}

import { handleDeviceEmergencyIngress } from '../../../../supabase/functions/device-emergency-ingress/index';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

describe('Phase 2C Ingress Atomicity, Strict Reboot Disambiguation & Legacy Auth Hardening', () => {
  const VALID_TOKEN = '2c-valid-device-token-0123456789abcd';

  test('1. Retrying an already-resolved event with IDENTICAL uptime (120 == 120) MUST NOT generate a second emergency', async () => {
    const oldReceivedAt = new Date(Date.UTC(2026, 11, 18, 8, 0, 0)).toISOString();
    const retryNow = Date.UTC(2026, 11, 18, 10, 0, 0);
    const events: any[] = [
      {
        id: crypto.randomUUID(),
        device_id: 'WSG-2C-RETRY',
        external_event_id: 'WSG-2C-120000-1',
        status: 'resolved',
        hardware_uptime_sec: 120,
        server_received_at: oldReceivedAt,
        detected_at: oldReceivedAt,
        is_test: false,
      },
    ];

    const stubDb = {
      from: (table: string) => {
        const filters: Record<string, any> = {};
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-2C-RETRY', owner_user_id: 'owner-1', device_name: 'Bath', room: 'Bath' }], error: null };
          if (table === 'device_secrets') return { data: [{ device_id: 'WSG-2C-RETRY', owner_user_id: 'owner-1', token_sha256: sha256Hex(VALID_TOKEN) }], error: null };
          if (table === 'emergency_events' && op === 'select') {
            return { data: events.filter((e) => e.device_id === filters.device_id && e.external_event_id === filters.external_event_id), error: null };
          }
          if (table === 'emergency_events' && op === 'insert') {
            events.push(body);
            return { data: [body], error: null };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          upsert: (d: any) => { op = 'upsert'; body = d; return b; },
          update: () => b,
          eq: (k: string, v: any) => { filters[k] = v; return b; },
          in: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const mockFetch = jest.fn();
    const retryRes = await handleDeviceEmergencyIngress(
      new Request('https://example.supabase.co/functions/v1/device-emergency-ingress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': 'WSG-2C-RETRY', 'x-device-token': VALID_TOKEN },
        body: JSON.stringify({ deviceId: 'WSG-2C-RETRY', eventId: 'WSG-2C-120000-1', timestamp: 120, trigger: 'RADAR_FALL' }),
      }),
      { supabase: stubDb, fetchFn: mockFetch as any, nowFn: () => retryNow, rateLimitMap: new Map() }
    );

    expect(retryRes.status).toBe(200);
    const json = await retryRes.json();
    expect(json.duplicate).toBe(true);
    expect(json.alreadyClosed).toBe(true);
    expect(json.pushDispatched).toBe(false);
    expect(events).toHaveLength(1);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('2. Atomic ingress RPC persists event + durable outbox together and marks outbox sent after push', async () => {
    const outboxUpdates: any[] = [];
    const atomicCalls: any[] = [];
    const eventUuid = crypto.randomUUID();

    const stubDb = {
      rpc: async (fn: string, args: any) => {
        if (fn === 'ingest_emergency_atomic') {
          atomicCalls.push(args);
          return {
            data: {
              duplicate: false,
              event_uuid: eventUuid,
              external_event_id: args.p_external_event_id,
              detected_at: args.p_detected_at,
              outbox_jobs: [
                { outbox_id: 'obx-1', user_id: 'owner-1', push_token: 'ExponentPushToken[ATOMIC_OWNER]' },
              ],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-2C-ATOM', owner_user_id: 'owner-1', device_name: 'Bath', room: 'Bath' }], error: null };
          if (table === 'device_secrets') return { data: [{ device_id: 'WSG-2C-ATOM', owner_user_id: 'owner-1', token_sha256: sha256Hex(VALID_TOKEN) }], error: null };
          if (table === 'emergency_events' && op === 'select') return { data: [], error: null };
          if (table === 'emergency_notification_outbox' && op === 'update') {
            outboxUpdates.push(body);
            return { data: [body], error: null };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          update: (d: any) => { op = 'update'; body = d; return b; },
          eq: () => b,
          in: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const okFetch = jest.fn(async () => new Response(JSON.stringify({ data: [{ id: 'ticket-atomic' }] }), { status: 200 }));
    const res = await handleDeviceEmergencyIngress(
      new Request('https://example.supabase.co/functions/v1/device-emergency-ingress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': 'WSG-2C-ATOM', 'x-device-token': VALID_TOKEN },
        body: JSON.stringify({ deviceId: 'WSG-2C-ATOM', eventId: 'EVT-ATOM-1', timestamp: 10 }),
      }),
      { supabase: stubDb, fetchFn: okFetch as any, rateLimitMap: new Map() }
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.pushDispatched).toBe(true);
    expect(json.eventId).toBe(eventUuid);
    expect(atomicCalls).toHaveLength(1);
    expect(outboxUpdates).toHaveLength(1);
    expect(outboxUpdates[0].status).toBe('sent');
  });

  test('3. Migration 15 (integrating Phase 2C + 3A.1), pgTAP plan(47), SignInScreen no-auto-accept & CI workflow verification', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/15_phase3a1_integrated_qualification.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m15 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/15_phase3a1_integrated_qualification.sql'), 'utf8');
    const m15Rb = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/15_phase3a1_integrated_qualification_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.resolve(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');
    const ciYaml = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/backend-security-ci.yml'), 'utf8');
    const signIn = fs.readFileSync(path.resolve(repoRoot, 'app/src/screens/SignInScreen.tsx'), 'utf8');

    expect(m15).toContain('CREATE OR REPLACE FUNCTION public.ingest_emergency_atomic');
    expect(m15).toContain('tc.contact_user_id IS NOT NULL');
    expect(m15).toContain('p_hardware_uptime_sec < v_existing.hardware_uptime_sec');
    expect(m15Rb).toContain('DROP FUNCTION IF EXISTS public.ingest_emergency_atomic');
    expect(pgtap).toContain('SELECT plan(105);');
    expect(ciYaml).toContain('actions/upload-artifact@v4');
    expect(ciYaml).toContain('v1.46.3');
    // SignInScreen must NOT auto-accept trusted_contacts solely on matching email
    expect(signIn).not.toContain("status: 'accepted'");
  });
});
