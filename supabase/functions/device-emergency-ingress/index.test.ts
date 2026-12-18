// Real Deno Runtime Integration Test for device-emergency-ingress Edge Function
// Run when Deno is installed via:
//   deno test --allow-env --allow-net supabase/functions/device-emergency-ingress/index.test.ts

import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts';
import { handleDeviceEmergencyIngress } from './index.ts';

function buildStubDb() {
  const events: any[] = [];
  const outbox: any[] = [];
  return {
    events,
    outbox,
    client: {
      from: (table: string) => {
        const filters: Record<string, any> = {};
        let mode = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices' && mode === 'select') {
            return filters.id === 'WSG-DENO-1'
              ? { data: [{ id: 'WSG-DENO-1', owner_user_id: 'owner-1', device_name: 'Deno Bath', room: 'Bath' }], error: null }
              : { data: [], error: null };
          }
          if (table === 'device_secrets' && mode === 'select') {
            const bytes = new TextEncoder().encode('deno-valid-device-token-1234567890');
            const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
            const hex = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
            return filters.device_id === 'WSG-DENO-1'
              ? { data: [{ device_id: 'WSG-DENO-1', owner_user_id: 'owner-1', token_sha256: hex }], error: null }
              : { data: [], error: null };
          }
          if (table === 'emergency_events' && mode === 'select') {
            const hit = events.filter((e) => e.device_id === filters.device_id && e.external_event_id === filters.external_event_id);
            return { data: hit, error: null };
          }
          if (table === 'emergency_events' && mode === 'insert') {
            const exists = events.some((e) => e.device_id === body.device_id && e.external_event_id === body.external_event_id);
            if (exists) return { data: null, error: { code: '23505', message: 'duplicate key' } };
            events.push(body);
            return { data: [body], error: null };
          }
          if (table === 'notification_devices' && mode === 'select') {
            return { data: [{ push_token: 'ExponentPushToken[DENO_OWNER]', user_id: 'owner-1' }], error: null };
          }
          if (table === 'emergency_notification_outbox') {
            outbox.push(body);
            return { data: [body], error: null };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { mode = 'insert'; body = d; return b; },
          upsert: (d: any) => { mode = 'upsert'; body = d; return b; },
          update: (d: any) => { mode = 'update'; body = d; return b; },
          eq: (k: string, v: any) => { filters[k] = v; return b; },
          in: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    },
  };
}

Deno.test('Deno runtime: authenticates device, isolates push failures safely into outbox, and prevents duplicates', async () => {
  const db = buildStubDb();
  const failingFetch = () => Promise.reject(new Error('Simulated network drop'));

  const req = new Request('http://localhost/functions/v1/device-emergency-ingress', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-device-id': 'WSG-DENO-1',
      'x-device-token': 'deno-valid-device-token-1234567890',
    },
    body: JSON.stringify({ deviceId: 'WSG-DENO-1', eventId: 'DENO-EVT-1', timestamp: 25 }),
  });

  const res = await handleDeviceEmergencyIngress(req, {
    supabase: db.client,
    fetchFn: failingFetch as any,
    rateLimitMap: new Map(),
  });

  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.success, true);
  assertEquals(body.pushDispatched, false);
  assertEquals(db.events.length, 1);
  assertEquals(db.outbox.length, 1);

  // Duplicate retry returns duplicate: true with 1 persisted event row
  const retryReq = new Request('http://localhost/functions/v1/device-emergency-ingress', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-device-id': 'WSG-DENO-1',
      'x-device-token': 'deno-valid-device-token-1234567890',
    },
    body: JSON.stringify({ deviceId: 'WSG-DENO-1', eventId: 'DENO-EVT-1', timestamp: 25 }),
  });
  const retryRes = await handleDeviceEmergencyIngress(retryReq, {
    supabase: db.client,
    fetchFn: failingFetch as any,
    rateLimitMap: new Map(),
  });
  const retryBody = await retryRes.json();
  assertEquals(retryRes.status, 200);
  assertEquals(retryBody.duplicate, true);
  assertEquals(db.events.length, 1);
});
