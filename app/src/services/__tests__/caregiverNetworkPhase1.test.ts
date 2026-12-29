const fs = require('fs');
const path = require('path');
declare const __dirname: string;

const mockInvoke = jest.fn();
const mockRpc = jest.fn();
const mockGetUser = jest.fn(async () => ({
  data: { user: { id: 'owner-1', email: 'owner@wsg.test' } },
  error: null,
}));

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: { getUser: mockGetUser },
    functions: { invoke: mockInvoke },
    rpc: mockRpc,
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      order: jest.fn(async () => ({ data: [], error: null })),
      in: jest.fn(async () => ({ data: [], error: null })),
    })),
  },
}));

import { useTrustedContactStore } from '../../store/useTrustedContactStore';
import { useDeviceStore } from '../../store/useDeviceStore';

describe('Caregiver Network Phase 1 — Secure Invitations, Received Invites & Shared Sync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useTrustedContactStore.getState().resetStore();
    useDeviceStore.setState({
      devices: [],
      activeDeviceId: null,
      currentAccountUserId: null,
      sharedSyncStatus: 'idle',
      sharedSyncError: null,
      lastSharedSyncAt: null,
    });
  });

  test('1. Owner invitation returns single-use inviteUrl without hardware credentials and never fakes offline success', async () => {
    mockInvoke.mockResolvedValueOnce({
      data: {
        success: true,
        invitationId: 'inv-1',
        emailDeliveryStatus: 'provider_accepted',
        inviteUrl: 'wsg01://invite?token=secureToken1234567890abcdef',
      },
      error: null,
    });
    mockRpc.mockResolvedValueOnce({ data: [], error: null });

    const okRes = await useTrustedContactStore
      .getState()
      .inviteContact('WSG-000001', 'Caregiver@Example.com', 'Alice', {
        relationship: 'Daughter',
        role: 'responder',
      });

    expect(okRes.success).toBe(true);
    expect(okRes.inviteUrl).toBe('wsg01://invite?token=secureToken1234567890abcdef');
    expect(okRes.inviteUrl).not.toContain('device_token');

    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: { message: 'Edge Function unreachable' },
    });
    const failRes = await useTrustedContactStore
      .getState()
      .inviteContact('WSG-000001', 'bob@example.com');
    expect(failRes.success).toBe(false);
    expect(failRes.error).toBeTruthy();
  });

  test('2. Caregiver can list, accept, decline received invitations, and leave shared device', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          invitation_id: 'inv-rx-1',
          device_id: 'WSG-000001',
          device_name: 'Master Bath',
          room: 'Master Bath',
          owner_user_id: 'owner-1',
          owner_email: 'owner@wsg.test',
          owner_name: 'Owner',
          role: 'responder',
          relationship: 'Son',
          can_view_telemetry: true,
          can_acknowledge: true,
          expires_at: '2026-12-31T00:00:00Z',
          created_at: '2026-12-28T00:00:00Z',
        },
      ],
      error: null,
    });

    await useTrustedContactStore.getState().loadReceivedInvitations();
    expect(useTrustedContactStore.getState().receivedInvitations).toHaveLength(1);

    mockInvoke.mockResolvedValueOnce({
      data: { success: true, deviceId: 'WSG-000001', deviceName: 'Master Bath' },
      error: null,
    });
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          device_id: 'WSG-000001',
          owner_user_id: 'owner-1',
          device_name: 'Master Bath',
          room: 'Master Bath',
          role: 'responder',
          can_view_telemetry: true,
          can_acknowledge: true,
          last_seen: new Date().toISOString(),
        },
      ],
      error: null,
    });

    const acc = await useTrustedContactStore.getState().acceptReceivedInvitation('inv-rx-1');
    expect(acc.success).toBe(true);
    expect(useTrustedContactStore.getState().receivedInvitations).toHaveLength(0);
    expect(useDeviceStore.getState().devices.some((d) => d.deviceId === 'WSG-000001' && d.isShared)).toBe(true);

    // Leave shared device prunes shared device from store
    mockRpc
      .mockResolvedValueOnce({ data: { success: true, status: 'revoked' }, error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    const left = await useTrustedContactStore.getState().leaveSharedDevice('WSG-000001');
    expect(left.success).toBe(true);
    expect(useDeviceStore.getState().devices.some((d) => d.deviceId === 'WSG-000001')).toBe(false);
  });

  test('3. Shared device sync flags offline state and clears shared devices on logout/account switch', async () => {
    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'WSG-SHARED-99',
          name: 'Shared Bath',
          model: 'WSG-01 Caregiver Unit',
          room: 'Bath',
          isOnline: true,
          lastSeen: 'Now',
          sensor: 'LD2410C',
          connectionType: 'WIFI',
          userRole: 'SHARED_VIEWER',
          isShared: true,
        },
      ],
      activeDeviceId: 'WSG-SHARED-99',
    });

    useDeviceStore.getState().clearAccountSessionDevices();
    expect(useDeviceStore.getState().devices).toHaveLength(0);
    expect(useDeviceStore.getState().activeDeviceId).toBeNull();

    mockRpc.mockRejectedValueOnce(new Error('Network unavailable'));
    await useDeviceStore.getState().loadSharedDevices();
    expect(useDeviceStore.getState().sharedSyncStatus).toBe('offline');
    expect(useDeviceStore.getState().sharedSyncError).toContain('Network unavailable');
  });

  test('4. Migration 24 SQL and rollback parity exist with Caregiver Network RPCs', () => {
    const m24 = fs.readFileSync(
      path.resolve(__dirname, '../../../../docs/migrations/24_caregiver_network_phase1.sql'),
      'utf8'
    );
    const m24Rb = fs.readFileSync(
      path.resolve(__dirname, '../../../../docs/migrations/24_caregiver_network_phase1_rollback.sql'),
      'utf8'
    );
    expect(m24).toContain('CREATE TABLE IF NOT EXISTS public.caregiver_audit_events');
    expect(m24).toContain('CREATE OR REPLACE FUNCTION public.get_my_received_invitations()');
    expect(m24).toContain('CREATE OR REPLACE FUNCTION public.decline_caregiver_invitation_atomic(');
    expect(m24).toContain('CREATE OR REPLACE FUNCTION public.leave_caregiver_relationship_atomic(');
    expect(m24).toContain('CREATE OR REPLACE FUNCTION public.accept_caregiver_invitation_v2_atomic(');
    expect(m24Rb).toContain('DROP TABLE IF EXISTS public.caregiver_audit_events');
    expect(m24Rb).toContain('DROP FUNCTION IF EXISTS public.leave_caregiver_relationship_atomic(TEXT)');
    expect(m24Rb).toContain("WHERE status = 'declined'");
  });

  test('5. Concurrent account switch discards in-flight loadSharedDevices response', async () => {
    let resolveInFlight!: (val: any) => void;
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: 'account-A', email: 'a@wsg.test' } },
      error: null,
    });
    mockRpc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInFlight = resolve;
        })
    );

    const inflightPromise = useDeviceStore.getState().loadSharedDevices();
    await Promise.resolve();

    // User switches account / logs out before RPC resolves
    useDeviceStore.getState().clearAccountSessionDevices();

    resolveInFlight({
      data: [
        {
          device_id: 'WSG-STALE-A',
          owner_user_id: 'owner-1',
          device_name: 'Stale A',
          room: 'Bath',
          role: 'responder',
        },
      ],
      error: null,
    });
    await inflightPromise;

    expect(useDeviceStore.getState().devices).toHaveLength(0);
  });

  test('6. Duplicate concurrent invites are deduplicated and uncertain timeout reconciles from server', async () => {
    const { CaregiverInvitationService } = require('../CaregiverInvitationService');

    let resolveSlow!: (v: any) => void;
    mockInvoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlow = resolve;
        })
    );

    const p1 = CaregiverInvitationService.sendDeviceInvitation({
      deviceId: 'WSG-000001',
      email: 'dedupe@wsg.test',
    });
    const p2 = CaregiverInvitationService.sendDeviceInvitation({
      deviceId: 'WSG-000001',
      email: 'dedupe@wsg.test',
    });

    await Promise.resolve();
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    resolveSlow({
      data: { success: true, invitationId: 'inv-dedupe-1', emailDeliveryStatus: 'queued' },
      error: null,
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r1.invitationId).toBe('inv-dedupe-1');

    // Uncertain network failure reconciles when server has persisted the pending invite
    mockInvoke.mockResolvedValueOnce({
      data: null,
      error: { message: 'Network timeout while waiting for response' },
    });
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          invitation_id: 'inv-reconciled-1',
          device_id: 'WSG-000001',
          invitee_email: 'reconcile@wsg.test',
          invitation_status: 'pending',
          email_delivery_status: 'queued',
          expires_at: new Date(Date.now() + 86400_000).toISOString(),
          created_at: new Date().toISOString(),
        },
      ],
      error: null,
    });

    const reconciled = await CaregiverInvitationService.sendDeviceInvitation({
      deviceId: 'WSG-000001',
      email: 'reconcile@wsg.test',
    });
    expect(reconciled.success).toBe(true);
    expect(reconciled.reconciled).toBe(true);
    expect(reconciled.invitationId).toBe('inv-reconciled-1');
  });
});
