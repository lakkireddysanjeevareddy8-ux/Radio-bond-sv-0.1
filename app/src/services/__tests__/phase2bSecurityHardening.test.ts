/**
 * WSG-01 Phase 2B — Additional Hardening, Invitation Fail-Closed, Rotation,
 * Monotonic Reboot Collision & Durable Outbox Unit/Module Tests
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: null }, error: null })),
    },
    rpc: jest.fn(async () => ({ data: null, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      gt: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      insert: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockResolvedValue({ data: null, error: null }),
      delete: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    channel: jest.fn(() => ({ on: jest.fn().mockReturnThis(), subscribe: jest.fn().mockReturnThis() })),
    removeChannel: jest.fn(),
  },
}));

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

if (!(globalThis as any).crypto?.subtle) {
  (globalThis as any).crypto = crypto.webcrypto;
}

import * as SecureStore from 'expo-secure-store';
import { handleDeviceEmergencyIngress } from '../../../../supabase/functions/device-emergency-ingress/index';
import { handleEmergencyPushDispatch } from '../../../../supabase/functions/emergency-push-dispatch/index';
import { EmergencyContactService } from '../EmergencyContactService';
import { useTrustedContactStore } from '../../store/useTrustedContactStore';
import { SecureTokenStorage } from '../../utils/secureTokenStorage';
import { supabase } from '../supabaseClient';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

describe('Phase 2B Backend Hardening, Invitation Integrity & Outbox Resilience', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('Firmware restart monotonic timer collision does not drop post-reboot emergency', async () => {
    const oldReceivedAt = new Date(Date.UTC(2026, 11, 18, 8, 0, 0)).toISOString();
    const rebootNow = Date.UTC(2026, 11, 18, 10, 0, 0); // 2 hours later
    const token = 'valid-device-token-0123456789abcdef';

    const events: any[] = [
      {
        id: crypto.randomUUID(),
        device_id: 'WSG-REBOOT-1',
        external_event_id: 'WSG-REBOOT-1-5000-1',
        status: 'resolved',
        hardware_uptime_sec: 120,
        server_received_at: oldReceivedAt,
        detected_at: oldReceivedAt,
        is_test: false,
      },
    ];

    const stubSupabase = {
      from: (table: string) => {
        const filters: Record<string, any> = {};
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices') {
            return { data: [{ id: 'WSG-REBOOT-1', owner_user_id: 'owner-r1', device_name: 'Bath', room: 'Bath' }], error: null };
          }
          if (table === 'device_secrets') {
            return { data: [{ device_id: 'WSG-REBOOT-1', owner_user_id: 'owner-r1', token_sha256: sha256Hex(token) }], error: null };
          }
          if (table === 'emergency_events' && op === 'select') {
            return {
              data: events.filter((e) => e.device_id === filters.device_id && e.external_event_id === filters.external_event_id),
              error: null,
            };
          }
          if (table === 'emergency_events' && op === 'insert') {
            events.push(body);
            return { data: [body], error: null };
          }
          if (table === 'notification_devices') {
            return { data: [{ push_token: 'ExponentPushToken[REBOOT_OWNER]', user_id: 'owner-r1' }], error: null };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          upsert: (d: any) => { op = 'upsert'; body = d; return b; },
          update: (d: any) => { op = 'update'; body = d; return b; },
          eq: (k: string, v: any) => { filters[k] = v; return b; },
          in: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const mockFetch = jest.fn(async () => new Response(JSON.stringify({ data: [{ id: 'ok' }] }), { status: 200 }));
    const res = await handleDeviceEmergencyIngress(
      new Request('https://example.supabase.co/functions/v1/device-emergency-ingress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': 'WSG-REBOOT-1', 'x-device-token': token },
        body: JSON.stringify({ deviceId: 'WSG-REBOOT-1', eventId: 'WSG-REBOOT-1-5000-1', timestamp: 5, trigger: 'RADAR_FALL' }),
      }),
      { supabase: stubSupabase, fetchFn: mockFetch as any, nowFn: () => rebootNow, rateLimitMap: new Map() }
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.duplicate).toBe(false);
    expect(json.externalEventId).toContain('#reboot-');
    expect(events).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test('Notification outage preserves emergency DB row and writes failed delivery into durable outbox', async () => {
    const token = 'valid-device-token-0123456789abcdef';
    const events: any[] = [];
    const outbox: any[] = [];

    const stubSupabase = {
      from: (table: string) => {
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-OUT-1', owner_user_id: 'owner-o1', device_name: 'Bath', room: 'Bath' }], error: null };
          if (table === 'device_secrets') return { data: [{ device_id: 'WSG-OUT-1', owner_user_id: 'owner-o1', token_sha256: sha256Hex(token) }], error: null };
          if (table === 'emergency_events' && op === 'select') return { data: [], error: null };
          if (table === 'emergency_events' && op === 'insert') { events.push(body); return { data: [body], error: null }; }
          if (table === 'notification_devices') return { data: [{ push_token: 'ExponentPushToken[OUT_1]', user_id: 'owner-o1' }], error: null };
          if (table === 'emergency_notification_outbox' && (op === 'upsert' || op === 'insert')) { outbox.push(body); return { data: [body], error: null }; }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          upsert: (d: any) => { op = 'upsert'; body = d; return b; },
          update: (d: any) => { op = 'update'; body = d; return b; },
          eq: () => b,
          in: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const failingFetch = jest.fn(async () => { throw new Error('Expo Push outage'); });
    const res = await handleDeviceEmergencyIngress(
      new Request('https://example.supabase.co/functions/v1/device-emergency-ingress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': 'WSG-OUT-1', 'x-device-token': token },
        body: JSON.stringify({ deviceId: 'WSG-OUT-1', eventId: 'EVT-OUTBOX-1', timestamp: 12 }),
      }),
      { supabase: stubSupabase, fetchFn: failingFetch as any, rateLimitMap: new Map() }
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.pushDispatched).toBe(false);
    expect(events).toHaveLength(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].status).toBe('failed');
  });

  test('Temporary DB failure returns structured 500 PERSISTENCE_FAILED without credential leaks', async () => {
    const token = 'secret-device-token-never-echoed-1234';
    const stubSupabase = {
      from: (table: string) => {
        let op = 'select';
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-DBERR-1', owner_user_id: 'owner-1' }], error: null };
          if (table === 'device_secrets') return { data: [{ device_id: 'WSG-DBERR-1', owner_user_id: 'owner-1', token_sha256: sha256Hex(token) }], error: null };
          if (table === 'emergency_events' && op === 'select') return { data: [], error: null };
          if (table === 'emergency_events' && op === 'insert') return { data: null, error: { code: '53300', message: 'too many connections' } };
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: () => { op = 'insert'; return b; },
          upsert: () => { op = 'upsert'; return b; },
          update: () => { op = 'update'; return b; },
          eq: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const res = await handleDeviceEmergencyIngress(
      new Request('https://example.supabase.co/functions/v1/device-emergency-ingress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-device-id': 'WSG-DBERR-1', 'x-device-token': token },
        body: JSON.stringify({ deviceId: 'WSG-DBERR-1', eventId: 'EVT-DB-500' }),
      }),
      { supabase: stubSupabase, rateLimitMap: new Map() }
    );

    expect(res.status).toBe(500);
    const raw = await res.text();
    expect(JSON.parse(raw).error).toBe('PERSISTENCE_FAILED');
    expect(raw).not.toContain(token);
  });

  test('Unified device_caregivers are notified via emergency-push-dispatch for real emergencies', async () => {
    const pushed: any[] = [];
    const stubSupabase = {
      from: (table: string) => {
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-UC-1', owner_user_id: 'owner-u1', device_name: 'Bath' }], error: null };
          if (table === 'device_caregivers') return { data: [{ caregiver_user_id: 'cg-unified-1' }], error: null };
          if (table === 'notification_devices') return { data: [{ user_id: 'cg-unified-1', push_token: 'ExponentPushToken[UNIFIED_CG]' }], error: null };
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: async () => ({ data: [], error: null }),
          eq: () => b,
          in: () => b,
          order: () => b,
          maybeSingle: async () => { const r = await exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const res = await handleEmergencyPushDispatch(
      new Request('https://example.supabase.co/functions/v1/emergency-push-dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'sec-123' },
        body: JSON.stringify({ record: { id: crypto.randomUUID(), device_id: 'WSG-UC-1', status: 'active', is_test: false } }),
      }),
      {
        supabase: stubSupabase,
        webhookSecret: 'sec-123',
        fetchFn: jest.fn(async (_u: string, init?: any) => {
          pushed.push(...JSON.parse(init.body));
          return new Response(JSON.stringify({ data: [{ id: 'msg-1' }] }), { status: 200 });
        }) as any,
      }
    );

    expect(res.status).toBe(200);
    expect(pushed.map((p) => p.to)).toContain('ExponentPushToken[UNIFIED_CG]');
  });

  test('EmergencyContactService & useTrustedContactStore never report success after backend failures', async () => {
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'owner-1', email: 'o@example.com' } } } as any);

    // 1. addContact fails on contact_invitations -> rolls back contact and returns success: false
    const deleteSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) });
    jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
      if (table === 'emergency_contacts') {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'ec-new', name: 'Mom', relationship: 'Parent', email: 'mom@example.com', is_enabled: true, priority: 1 }, error: null }) }) }),
          delete: deleteSpy,
        } as any;
      }
      if (table === 'contact_invitations') {
        return {
          insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: 'RLS denied invitation' } }) }) }),
        } as any;
      }
      return {} as any;
    });

    const addRes = await EmergencyContactService.addContact({ name: 'Mom', relationship: 'Parent', email: 'mom@example.com' });
    expect(addRes.success).toBe(false);
    expect(deleteSpy).toHaveBeenCalled();

    // 2. acceptInvitation fails when atomic RPC rejects expired/used invite
    jest.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: { message: 'INVITATION_EXPIRED' } } as any);
    const accRes = await EmergencyContactService.acceptInvitation('inv-expired', 'ec-1');
    expect(accRes.success).toBe(false);
    expect(accRes.error).toContain('INVITATION_EXPIRED');

    // 3. useTrustedContactStore.inviteContact returns success: false on DB error & requires auth
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({ data: { user: null } } as any);
    const unauthInv = await useTrustedContactStore.getState().inviteContact('WSG-1', 'c@example.com');
    expect(unauthInv.success).toBe(false);

    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'owner-1' } } } as any);
    jest.spyOn(supabase, 'from').mockReturnValue({
      insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: '42501 RLS violation' } }) }) }),
    } as any);
    const errInv = await useTrustedContactStore.getState().inviteContact('WSG-1', 'c@example.com');
    expect(errInv.success).toBe(false);
    expect(useTrustedContactStore.getState().trustedContacts).toHaveLength(0);
  });

  test('SecureTokenStorage handles empty tokens, auth-blocked recovery, and sync failures accurately', async () => {
    await expect(SecureTokenStorage.saveDeviceToken('', 'abc')).resolves.toBeUndefined();
    await expect(SecureTokenStorage.getDeviceToken('')).resolves.toBeNull();

    jest.spyOn(SecureStore, 'isAvailableAsync').mockResolvedValue(false);
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'caregiver-1' } } } as any);
    jest.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: { message: 'FORBIDDEN: Only the verified device owner may access device credentials' } } as any);

    await SecureTokenStorage.removeDeviceToken('WSG-LOCKED');
    await expect(SecureTokenStorage.hasDeviceToken('WSG-LOCKED')).resolves.toBe(false);
    await expect(SecureTokenStorage.syncOwnerDeviceTokens()).resolves.toBe(0);

    // Test SecureStore.isAvailableAsync() == true error fallback & recovery via alias + UNAUTHORIZED branch
    jest.spyOn(SecureStore, 'isAvailableAsync').mockResolvedValue(true);
    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('Keystore locked'));
    jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValueOnce(undefined);
    jest.spyOn(SecureStore, 'deleteItemAsync').mockRejectedValueOnce(new Error('Delete error'));
    await expect(SecureTokenStorage.removeDeviceToken('WSG-LOCKED', ['MAC-1'])).resolves.toBeUndefined();

    // Non-auth RPC error continues to next candidate and recovers on second candidate
    const rpcSpy = jest.spyOn(supabase, 'rpc');
    rpcSpy.mockClear();
    rpcSpy
      .mockResolvedValueOnce({ data: null, error: { message: 'Temporary RPC timeout' } } as any)
      .mockResolvedValueOnce({ data: 'recovered-from-mac-alias-123456', error: null } as any);
    const rec = await SecureTokenStorage.getDeviceToken('WSG-MISS', ['MAC-ALIAS']);
    expect(rec).toBe('recovered-from-mac-alias-123456');
    expect(rpcSpy).toHaveBeenCalledTimes(2);

    // Cloud sync error logs cleanly without crashing
    jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({ data: null, error: { message: 'CLAIM_PROOF_REQUIRED' } } as any);
    await expect(SecureTokenStorage.saveDeviceToken('WSG-NEW', 'valid-token-1234567890abcdef', ['PROOF1'], true)).resolves.toBeUndefined();

    // Exception during getUser cleanly falls back to 0 without throwing
    jest.spyOn(supabase.auth, 'getUser').mockRejectedValueOnce(new Error('Network offline'));
    await expect(SecureTokenStorage.syncOwnerDeviceTokens()).resolves.toBe(0);
  });

  test('Migration 13 SQL, rollback, pgTAP suite, and CI workflow structural verification', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/13_phase2b_security_and_family_sharing_prep.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m13 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/13_phase2b_security_and_family_sharing_prep.sql'), 'utf8');
    const m13Rollback = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/13_phase2b_security_and_family_sharing_prep_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.resolve(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');
    const ciYaml = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/backend-security-ci.yml'), 'utf8');

    expect(m13).toContain('trg_guard_devices_owner_update');
    expect(m13).toContain('trg_guard_emergency_events_caregiver_update');
    expect(m13).toContain('trg_guard_trusted_contacts_invitee_update');
    expect(m13).toContain('trg_guard_contact_invitations_invitee_update');
    expect(m13).toContain('accept_contact_invitation_atomic');
    expect(m13).toContain('rotate_device_secret');
    expect(m13).toContain('CREATE TABLE IF NOT EXISTS public.device_caregivers');
    expect(m13).toContain('CREATE TABLE IF NOT EXISTS public.emergency_notification_outbox');
    expect(m13).toContain('user_id::text = auth.uid()::text');
    expect(m13Rollback).toContain('DROP TRIGGER IF EXISTS trg_guard_devices_owner_update');
    expect(pgtap).toContain('SELECT plan(105);');
    expect(ciYaml).toContain('supabase test db');
    expect(ciYaml).toContain('backendSecurity.integration.mjs');
  });
});
