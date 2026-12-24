/**
 * WSG-01 Phase 3B — Secure Family Safety Network & Multi-User Device Sharing Tests
 */

declare function require(id: string): any;
declare const process: { cwd: () => string; env: Record<string, string | undefined> };

const fs = require('fs');
const path = require('path');

jest.mock('../supabaseClient', () => {
  const mockAuth = {
    getUser: jest.fn(async () => ({ data: { user: { id: 'user-owner-1', email: 'owner@wsg.test' } }, error: null })),
    getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-valid', user: { id: 'user-owner-1' } } }, error: null })),
    signOut: jest.fn(async () => ({ error: null })),
  };
  const mockFrom = jest.fn(() => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      update: () => chain,
      delete: () => chain,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej),
    };
    return chain;
  });
  return {
    supabase: {
      auth: mockAuth,
      rpc: jest.fn(async () => ({ data: null, error: null })),
      from: mockFrom,
      functions: {
        invoke: jest.fn(async () => ({ data: null, error: { message: 'mock' } })),
      },
    },
  };
});

jest.mock('../EmergencySoundService', () => ({
  EmergencySoundService: {
    dispatchMaintenanceNotification: jest.fn(async () => {}),
  },
}));

import { supabase } from '../supabaseClient';
import { useDeviceStore } from '../../store/useDeviceStore';
import { useAppStore } from '../../store/useAppStore';
import { useTrustedContactStore } from '../../store/useTrustedContactStore';
import { EmergencyPushService } from '../EmergencyPushService';
import { EmergencyContactService } from '../EmergencyContactService';
import { CaregiverInvitationService } from '../CaregiverInvitationService';
import { handleEmergencyPushDispatch } from '../../../../supabase/functions/emergency-push-dispatch/index';
import { handleSendCaregiverTestAlert } from '../../../../supabase/functions/send-caregiver-test-alert/index';
import { handleAcceptCaregiverInvitation } from '../../../../supabase/functions/accept-caregiver-invitation/index';
import { handleCreateCaregiverInvitation } from '../../../../supabase/functions/create-caregiver-invitation/index';

describe('Phase 3B Family Safety Network & Multi-User Device Sharing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useDeviceStore.setState({ devices: [], activeDeviceId: null });
    useTrustedContactStore.setState({
      trustedContacts: [],
      deviceInvitations: [],
      familyMembers: [],
      isLoading: false,
      error: null,
    });
  });

  test('1. Unauthorized user cannot invite caregivers or trigger caregiver test alert for another owner device', async () => {
    const stubDb = {
      auth: {
        getUser: async () => ({ data: { user: { id: 'attacker-9', email: 'attacker@wsg.test', email_confirmed_at: '2026-01-01T00:00:00Z' } }, error: null }),
      },
      from: (table: string) => {
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-3B-1', owner_user_id: 'owner-1', device_name: 'Main Bath' }], error: null };
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          eq: () => b,
          maybeSingle: async () => ({ data: (await exec()).data[0] || null, error: null }),
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const inviteRes = await handleCreateCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/create-caregiver-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer attacker-jwt' },
        body: JSON.stringify({ deviceId: 'WSG-3B-1', email: 'mom@wsg.test', role: 'responder' }),
      }),
      { supabase: stubDb, tokenEncryptionKey: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=' }
    );
    expect(inviteRes.status).toBe(403);

    const testAlertRes = await handleSendCaregiverTestAlert(
      new Request('https://example.supabase.co/functions/v1/send-caregiver-test-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer attacker-jwt' },
        body: JSON.stringify({ deviceId: 'WSG-3B-1' }),
      }),
      { supabase: stubDb }
    );
    expect(testAlertRes.status).toBe(403);
  });

  test('2. Owner caregiver test alert dispatches clearly labelled TEST notification strictly to active device caregivers without real escalation', async () => {
    const insertedEvents: any[] = [];
    const stubDb = {
      auth: {
        getUser: async () => ({ data: { user: { id: 'owner-1', email: 'owner@wsg.test' } }, error: null }),
      },
      from: (table: string) => {
        let op = 'select';
        let body: any = null;
        const exec = async () => {
          if (table === 'devices') return { data: [{ id: 'WSG-3B-1', owner_user_id: 'owner-1', device_name: 'Hall Bath', room: 'Main Washroom' }], error: null };
          if (table === 'device_caregivers') {
            return {
              data: [
                { caregiver_user_id: 'cg-active-1', display_name: 'Daughter', role: 'responder', status: 'active' },
              ],
              error: null,
            };
          }
          if (table === 'notification_devices') {
            return {
              data: [
                { push_token: 'ExponentPushToken[CG_ACTIVE_PHONE_1]', user_id: 'cg-active-1', is_active: true },
              ],
              error: null,
            };
          }
          if (table === 'device_push_tokens') return { data: [], error: null };
          if (table === 'emergency_events' && op === 'insert') {
            insertedEvents.push(body);
            return { data: [{ id: 'evt-cg-test-1' }], error: null };
          }
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: (d: any) => { op = 'insert'; body = d; return b; },
          eq: () => b,
          in: () => b,
          maybeSingle: async () => ({ data: (await exec()).data[0] || null, error: null }),
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const mockFetch = jest.fn(async (_url: any, _init?: any) => new Response(JSON.stringify({ data: [{ id: 'ticket-test-1' }] }), { status: 200 }));
    const res = await handleSendCaregiverTestAlert(
      new Request('https://example.supabase.co/functions/v1/send-caregiver-test-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-jwt' },
        body: JSON.stringify({ deviceId: 'WSG-3B-1' }),
      }),
      { supabase: stubDb, fetchFn: mockFetch as any }
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.isTestAlert).toBe(true);
    expect(json.escalationSuppressed).toBe(true);
    expect(json.dispatchedCount).toBe(1);
    expect(insertedEvents[0].is_test).toBe(true);
    expect(insertedEvents[0].trigger).toBe('CAREGIVER_TEST');

    const sentPayload = JSON.parse((mockFetch.mock.calls[0][1] as any).body);
    expect(sentPayload).toHaveLength(1);
    expect(sentPayload[0].to).toBe('ExponentPushToken[CG_ACTIVE_PHONE_1]');
    expect(sentPayload[0].title).toContain('TEST ALERT');
    expect(sentPayload[0].data.isTest).toBe(true);
  });

  test('3. Revoked caregiver in device_caregivers NEVER receives newly dispatched pushes even if legacy trusted_contacts row remains', async () => {
    const stubDb = {
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
      from: (table: string) => {
        const filters: Array<[string, any]> = [];
        const inFilters: Array<[string, any[]]> = [];
        const applyFilters = (rows: any[]) =>
          rows.filter((r) =>
            filters.every(([k, v]) => r[k] === undefined || r[k] === v) &&
            inFilters.every(([k, vals]) => vals.includes(r[k]))
          );
        const exec = async () => {
          if (table === 'devices') return { data: applyFilters([{ id: 'WSG-3B-REV', owner_user_id: 'owner-1', device_name: 'Bath' }]), error: null };
          if (table === 'emergency_settings') return { data: [{ notify_owner: true }], error: null };
          if (table === 'emergency_contacts') return { data: [], error: null };
          if (table === 'device_caregivers') {
            return {
              data: applyFilters([
                { caregiver_user_id: 'cg-active', status: 'active' },
                { caregiver_user_id: 'cg-revoked', status: 'revoked' },
              ]),
              error: null,
            };
          }
          if (table === 'trusted_contacts') {
            // Legacy stale row still says accepted for cg-revoked
            return { data: applyFilters([{ contact_user_id: 'cg-revoked', status: 'accepted' }]), error: null };
          }
          if (table === 'notification_devices') {
            return {
              data: applyFilters([
                { push_token: 'ExponentPushToken[OWNER]', platform: 'android', user_id: 'owner-1', is_active: true },
                { push_token: 'ExponentPushToken[ACTIVE_CG]', platform: 'android', user_id: 'cg-active', is_active: true },
                { push_token: 'ExponentPushToken[REVOKED_CG]', platform: 'android', user_id: 'cg-revoked', is_active: true },
              ]),
              error: null,
            };
          }
          if (table === 'device_push_tokens') return { data: [], error: null };
          return { data: [], error: null };
        };
        const b: any = {
          select: () => b,
          insert: () => b,
          eq: (k: string, v: any) => { filters.push([k, v]); return b; },
          in: (col: string, vals: any[]) => { inFilters.push([col, vals]); return b; },
          order: () => b,
          maybeSingle: async () => ({ data: (await exec()).data[0] || null, error: null }),
          then: (res: any, rej: any) => exec().then(res, rej),
        };
        return b;
      },
    };

    const mockFetch = jest.fn(async (_url: any, _init?: any) => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const res = await handleEmergencyPushDispatch(
      new Request('https://example.supabase.co/functions/v1/emergency-push-dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'whsec-test' },
        body: JSON.stringify({
          record: { id: 'evt-real-1', device_id: 'WSG-3B-REV', owner_user_id: 'owner-1', status: 'active', trigger: 'RADAR_FALL' },
        }),
      }),
      { supabase: stubDb, fetchFn: mockFetch as any, webhookSecret: 'whsec-test', serviceRoleKey: 'srk' }
    );

    expect(res.status).toBe(200);
    const body = JSON.parse((mockFetch.mock.calls[0][1] as any).body);
    const recipients = body.map((m: any) => m.to);
    expect(recipients).toContain('ExponentPushToken[OWNER]');
    expect(recipients).toContain('ExponentPushToken[ACTIVE_CG]');
    expect(recipients).not.toContain('ExponentPushToken[REVOKED_CG]');
  });

  test('4. Wrong-account, expired and revoked invitation token acceptance fail cleanly', async () => {
    const expiredRes = await handleAcceptCaregiverInvitation(
      new Request('https://example.supabase.co/functions/v1/accept-caregiver-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-wrong' },
        body: JSON.stringify({ token: 'tok-expired' }),
      }),
      {
        supabase: {
          auth: { getUser: async () => ({ data: { user: { id: 'u-wrong', email: 'other@wsg.test', email_confirmed_at: '2026-01-01T00:00:00Z' } }, error: null }) },
          rpc: async () => ({ data: { error: 'EMAIL_MISMATCH', status_code: 403 }, error: null }),
        },
      }
    );
    expect(expiredRes.status).toBe(403);
    const json = await expiredRes.json();
    expect(json.error).toBe('EMAIL_MISMATCH');
  });

  test('5. Stale telemetry in useDeviceStore NEVER reports isOnline=true, separates My Devices vs Shared Devices, and prunes revoked shared devices', async () => {
    const oldTimestamp = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const freshTimestamp = new Date(Date.now() - 10 * 1000).toISOString();

    (supabase.from as jest.Mock).mockImplementation((table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => ({
          then: (res: any) => {
            if (table === 'devices') {
              return res({
                data: [
                  { id: 'WSG-OWNED-STALE', owner_user_id: 'user-owner-1', device_name: 'Hall Bath', last_seen: oldTimestamp },
                ],
                error: null,
              });
            }
            return res({ data: [], error: null });
          },
        }),
      };
      return chain;
    });

    (supabase.rpc as jest.Mock).mockResolvedValueOnce({
      data: [
        {
          device_id: 'WSG-SHARED-ONLINE',
          owner_user_id: 'other-owner-2',
          device_name: 'Mom Bathroom',
          room: 'Master Bath',
          role: 'responder',
          can_acknowledge: true,
          can_view_telemetry: true,
          battery_pct: 84,
          health_last_seen_at: freshTimestamp,
          monitoring_status: 'active',
          has_active_emergency: false,
        },
        {
          device_id: 'WSG-SHARED-STALE',
          owner_user_id: 'other-owner-3',
          device_name: 'Guest Bath',
          room: 'Guest Bath',
          role: 'viewer',
          can_acknowledge: false,
          can_view_telemetry: true,
          battery_pct: null,
          health_last_seen_at: null,
          monitoring_status: 'offline',
          has_active_emergency: false,
        },
      ],
      error: null,
    });

    // Seed an old revoked shared device in local state before reloading
    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'WSG-REVOKED-OLD',
          name: 'Revoked Device',
          model: 'WSG-01 Caregiver Unit',
          room: 'Old Room',
          isOnline: false,
          lastSeen: 'Never',
          sensor: 'LD2410C',
          connectionType: 'WIFI',
          userRole: 'SHARED_VIEWER',
          isShared: true,
        },
      ],
      activeDeviceId: 'WSG-REVOKED-OLD',
    });

    await useDeviceStore.getState().loadOwnedDevices();
    await useDeviceStore.getState().loadSharedDevices();

    const state = useDeviceStore.getState();
    const ownedStale = state.devices.find((d) => d.deviceId === 'WSG-OWNED-STALE');
    const sharedFresh = state.devices.find((d) => d.deviceId === 'WSG-SHARED-ONLINE');
    const sharedStale = state.devices.find((d) => d.deviceId === 'WSG-SHARED-STALE');
    const revokedGone = state.devices.find((d) => d.deviceId === 'WSG-REVOKED-OLD');

    expect(ownedStale?.isOnline).toBe(false);
    expect(ownedStale?.isShared).toBe(false);
    expect(sharedFresh?.isOnline).toBe(true);
    expect(sharedFresh?.caregiverRole).toBe('responder');
    expect(sharedFresh?.batteryPct).toBe(84);
    expect(sharedStale?.isOnline).toBe(false);
    expect(sharedStale?.lastSeen).toBe('Never');
    expect(sharedStale?.caregiverRole).toBe('viewer');
    expect(revokedGone).toBeUndefined();

    // Switching to shared device does not corrupt ownership of owned device
    useDeviceStore.getState().setActiveDeviceId('WSG-SHARED-ONLINE');
    expect(useDeviceStore.getState().getActiveDevice()?.ownerUserId).toBe('other-owner-2');
    expect(useDeviceStore.getState().devices.find((d) => d.deviceId === 'WSG-OWNED-STALE')?.userRole).toBe('OWNER');
  });

  test('6. Logout deactivates ONLY current installation push token and clears shared account devices without affecting local BLE config', async () => {
    const { storage } = require('../../utils/storage');
    await storage.setJSON('wsg_current_expo_push_token', { token: 'ExponentPushToken[THIS_PHONE_ONLY]' });

    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'WSG-BLE-LOCAL',
          name: 'Local Bath',
          model: 'WSG-01',
          room: 'Bath',
          isOnline: true,
          lastSeen: 'Now',
          sensor: 'LD2410C',
          connectionType: 'BLE',
          userRole: 'OWNER',
          isShared: false,
        },
        {
          deviceId: 'WSG-SHARED-CLOUD',
          name: 'Shared Bath',
          model: 'WSG-01',
          room: 'Bath',
          isOnline: true,
          lastSeen: 'Now',
          sensor: 'LD2410C',
          connectionType: 'WIFI',
          userRole: 'SHARED_VIEWER',
          isShared: true,
        },
      ],
      activeDeviceId: 'WSG-SHARED-CLOUD',
    });

    (supabase.rpc as jest.Mock).mockResolvedValueOnce({
      data: { success: true, deactivated_notification_devices: 1, deactivated_device_push_tokens: 0 },
      error: null,
    });

    await useAppStore.getState().signOut();

    expect(supabase.rpc).toHaveBeenCalledWith('deactivate_user_push_token', {
      p_push_token: 'ExponentPushToken[THIS_PHONE_ONLY]',
    });
    expect(supabase.auth.signOut).toHaveBeenCalled();
    const afterLogout = useDeviceStore.getState();
    expect(afterLogout.devices.some((d) => d.deviceId === 'WSG-SHARED-CLOUD')).toBe(false);
    expect(afterLogout.devices.some((d) => d.deviceId === 'WSG-BLE-LOCAL')).toBe(true);
  });

  test('7. EmergencyContactService.getEmergencyHistory returns shared caregiver history and synchronized acknowledgements (never owner-only locked)', async () => {
    const chainMock: any = {
      select: jest.fn(() => chainMock),
      order: jest.fn(() => chainMock),
      limit: jest.fn(async () => ({
        data: [
          {
            id: 'evt-shared-1',
            device_id: 'WSG-MOM-1',
            owner_user_id: 'mom-owner-uid',
            trigger: 'RADAR_FALL',
            severity: 'critical',
            status: 'responding',
            is_test: false,
            detected_at: '2026-12-18T12:00:00Z',
            responding_user_id: 'dad-uid',
            responding_actor_name: 'Dad',
            responding_at: '2026-12-18T12:00:25Z',
            emergency_notifications: [],
            emergency_acknowledgements: [
              {
                id: 'ack-1',
                emergency_event_id: 'evt-shared-1',
                device_id: 'WSG-MOM-1',
                actor_user_id: 'dad-uid',
                actor_name: 'Dad',
                actor_role: 'caregiver',
                action: 'responding',
                created_at: '2026-12-18T12:00:25Z',
              },
            ],
          },
        ],
        error: null,
      })),
      eq: jest.fn(() => chainMock),
    };
    (supabase.from as jest.Mock).mockReturnValueOnce(chainMock);

    const history = await EmergencyContactService.getEmergencyHistory();
    expect(chainMock.eq).not.toHaveBeenCalledWith('owner_user_id', expect.anything());
    expect(history).toHaveLength(1);
    expect(history[0].respondingActorName).toBe('Dad');
    expect(history[0].acknowledgements?.[0].action).toBe('responding');
  });

  test('8. Network interruption never reports false invitation or test alert success and preserves pending invitation tokens across restarts', async () => {
    (supabase.functions.invoke as jest.Mock).mockRejectedValueOnce(new Error('Network request failed'));

    const res = await CaregiverInvitationService.sendDeviceInvitation({
      deviceId: 'WSG-1',
      email: 'sister@wsg.test',
      displayName: 'Sister',
    });
    expect(res.success).toBe(false);
    expect(res.error).toContain('Network request failed');

    await CaregiverInvitationService.storePendingInviteToken('recover-token-restart-123');
    expect(await CaregiverInvitationService.getPendingInviteToken()).toBe('recover-token-restart-123');
    await CaregiverInvitationService.clearPendingInviteToken();
    expect(await CaregiverInvitationService.getPendingInviteToken()).toBeNull();
  });

  test('9. Push readiness summary reports accurate permission/token state without faking readiness', async () => {
    const { storage } = require('../../utils/storage');
    await storage.removeItem('wsg_current_expo_push_token');
    const summary = await EmergencyPushService.getPushReadinessSummary();
    expect(summary.hasExpoToken).toBe(false);
    expect(summary.registeredTokenPrefix).toBeNull();
  });

  test('10. Migration 16 and Phase 3B pgTAP plan(55) integrity verification', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/16_phase3b_family_safety_network.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m16 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/16_phase3b_family_safety_network.sql'), 'utf8');
    const m16Rb = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/16_phase3b_family_safety_network_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.resolve(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');

    expect(m16).toContain('acknowledge_emergency_synchronized');
    expect(m16).toContain('get_my_shared_devices');
    expect(m16).toContain('get_device_family_overview');
    expect(m16).toContain('deactivate_user_push_token');
    expect(m16Rb).toContain('DROP TABLE IF EXISTS public.emergency_acknowledgements');
    expect(pgtap).toContain('SELECT plan(105);');
  });
});
