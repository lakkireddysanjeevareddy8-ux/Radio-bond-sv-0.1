jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p7-a', email: 'ownera@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-p7', expires_at: 9999999999 } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({
      data: {
        success: true,
        duplicate: false,
        event_uuid: '11111111-1111-4111-8111-111111111111',
        classification: 'ACTIVE_EMERGENCY',
      },
      error: null,
    })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      update: jest.fn().mockReturnThis(),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import {
  PendingEmergencyQueueService,
  EMERGENCY_OUTBOX_LIMITS,
  computeBackoffDelayMs,
} from '../PendingEmergencyQueueService';
import { PendingAckQueueService } from '../PendingAckQueueService';
import { DeviceCommunicationService } from '../DeviceCommunicationService';
import { useAppStore } from '../../store/useAppStore';
import { supabase } from '../supabaseClient';
import { storage } from '../../utils/storage';

describe('Phase 7: Offline Operation, Persistent Emergency Outbox & Store-and-Forward Recovery', () => {
  beforeEach(async () => {
    jest.restoreAllMocks();
    useAppStore.setState({ user: { id: 'usr-p7-a', email: 'ownera@wsg.test' } as any });
    await PendingEmergencyQueueService.clearForUser('usr-p7-a');
    await PendingEmergencyQueueService.clearForUser('usr-p7-b');
    await PendingAckQueueService.clearForUser('usr-p7-a');
  });

  test('1. Offline emergency survives network failure, backs off with jitter, and confirms sync on reconnect', async () => {
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'usr-p7-a', email: 'ownera@wsg.test' } },
      error: null,
    } as any);

    const rpcSpy = jest
      .spyOn(supabase as any, 'rpc')
      .mockRejectedValueOnce(new Error('Network request timed out'));

    const resOffline = await PendingEmergencyQueueService.recordAndSyncEmergency({
      id: 'EVT-P7-NET-1',
      eventId: 'EVT-P7-NET-1',
      ownerUserId: 'usr-p7-a',
      deviceId: 'WSG-000001',
      deviceName: 'Master Bath',
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: 'RADAR_FALL',
      source: 'fall_or_immobility',
      severity: 'CRITICAL',
      status: 'ACTIVE',
      timestamp: new Date().toISOString(),
    });

    expect(resOffline.syncStatus).toBe('PENDING_SYNC');
    expect(PendingEmergencyQueueService.isEmergencyPriorityActive()).toBe(true);

    // Next immediate non-forced flush respects nextRetryAtMs exponential backoff delay
    const deferredFlush = await PendingEmergencyQueueService.flushPending('usr-p7-a', { forceImmediate: false });
    expect(deferredFlush.syncedCount).toBe(0);
    expect(deferredFlush.remainingCount).toBe(1);

    // Forced/connectivity-restored flush synchronizes and receives server UUID confirmation
    rpcSpy.mockResolvedValueOnce({
      data: {
        success: true,
        duplicate: false,
        event_uuid: '22222222-2222-4222-8222-222222222222',
        classification: 'ACTIVE_EMERGENCY',
      },
      error: null,
    });

    const recoveredFlush = await PendingEmergencyQueueService.flushPending('usr-p7-a', { forceImmediate: true });
    expect(recoveredFlush.syncedCount).toBe(1);
    expect(recoveredFlush.remainingCount).toBe(0);

    const q = await PendingEmergencyQueueService.getQueue('usr-p7-a');
    expect(q[0].syncStatus).toBe('SYNCED');
    expect(q[0].serverEventUuid).toBe('22222222-2222-4222-8222-222222222222');
    expect(q[0].syncedAtIso).toBeTruthy();

    const backoffSample = computeBackoffDelayMs(3);
    expect(backoffSample).toBeGreaterThanOrEqual(500);
    expect(backoffSample).toBeLessThanOrEqual(EMERGENCY_OUTBOX_LIMITS.MAX_BACKOFF_MS);
  });

  test('2. Crash-safe WAL recovery restores uncommitted emergency records without data loss', async () => {
    await storage.setJSON('wsg_pending_emergencies_wal_usr-p7-a', [
      {
        eventId: 'EVT-P7-CRASH-1',
        deviceId: 'WSG-000001',
        deviceName: 'Bath 1',
        userId: 'usr-p7-a',
        trigger: 'BUTTON',
        source: 'manual_device_trigger',
        severity: 'CRITICAL',
        isTest: false,
        detectedAtMs: Date.now() - 30000,
        detectedAtIso: new Date(Date.now() - 30000).toISOString(),
        queuedAtMs: Date.now() - 30000,
        lastAttemptAtMs: null,
        nextRetryAtMs: 0,
        syncedAtIso: null,
        serverEventUuid: null,
        classification: 'ACTIVE_EMERGENCY',
        attempts: 1,
        syncStatus: 'PENDING_SYNC',
        lastError: 'App terminated mid-write',
      },
    ]);

    const recovered = await PendingEmergencyQueueService.getQueue('usr-p7-a');
    expect(recovered.length).toBe(1);
    expect(recovered[0].eventId).toBe('EVT-P7-CRASH-1');
    const leftoverWal = await storage.getJSON('wsg_pending_emergencies_wal_usr-p7-a', null);
    expect(leftoverWal).toBeNull();
  });

  test('3. Long-outage (>15m) events are classified as HISTORICAL_OUTAGE_RECOVERY & account isolation holds', async () => {
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'usr-p7-a', email: 'ownera@wsg.test' } },
      error: null,
    } as any);
    const rpcSpy = jest.spyOn(supabase as any, 'rpc').mockResolvedValue({
      data: {
        success: true,
        duplicate: false,
        event_uuid: '33333333-3333-4333-8333-333333333333',
        classification: 'HISTORICAL_OUTAGE_RECOVERY',
      },
      error: null,
    });

    const oldIso = new Date(Date.now() - 40 * 60 * 1000).toISOString();
    const resHist = await PendingEmergencyQueueService.recordAndSyncEmergency({
      id: 'EVT-P7-OLD-1',
      eventId: 'EVT-P7-OLD-1',
      ownerUserId: 'usr-p7-a',
      deviceId: 'WSG-000001',
      deviceName: 'Washroom',
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: 'RADAR_FALL',
      severity: 'CRITICAL',
      status: 'ACTIVE',
      timestamp: oldIso,
    });

    expect(resHist.syncStatus).toBe('SYNCED');
    expect(resHist.classification).toBe('HISTORICAL_OUTAGE_RECOVERY');
    expect(rpcSpy).toHaveBeenCalled();

    // Account B queue must never observe Account A's records
    const accountBQueue = await PendingEmergencyQueueService.getQueue('usr-p7-b');
    expect(accountBQueue).toEqual([]);
  });

  test('4. Expired credentials pause retries without discarding pending emergencies, then resume on re-auth', async () => {
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'JWT expired' },
    } as any);

    await PendingEmergencyQueueService.recordAndSyncEmergency(
      {
        id: 'EVT-P7-AUTH-1',
        eventId: 'EVT-P7-AUTH-1',
        ownerUserId: 'usr-p7-a',
        deviceId: 'WSG-000001',
        deviceName: 'Washroom',
        type: 'EMERGENCY',
        eventType: 'EMERGENCY',
        trigger: 'BUTTON',
        severity: 'CRITICAL',
        status: 'ACTIVE',
        timestamp: new Date().toISOString(),
      },
      { syncNow: true }
    );

    let q = await PendingEmergencyQueueService.getQueue('usr-p7-a');
    expect(q.length).toBe(1);
    expect(q[0].syncStatus).toBe('AUTH_EXPIRED');

    jest.spyOn(supabase.auth, 'getUser').mockResolvedValueOnce({
      data: { user: { id: 'usr-p7-a', email: 'ownera@wsg.test' } },
      error: null,
    } as any);
    jest.spyOn(supabase as any, 'rpc').mockResolvedValueOnce({
      data: {
        success: true,
        duplicate: false,
        event_uuid: '44444444-4444-4444-8444-444444444444',
        classification: 'ACTIVE_EMERGENCY',
      },
      error: null,
    });

    const resumed = await PendingEmergencyQueueService.flushPending('usr-p7-a', { forceImmediate: true });
    expect(resumed.syncedCount).toBe(1);
    expect(resumed.remainingCount).toBe(0);
  });

  test('5. Emergency outbox prioritizes active emergencies over non-critical telemetry and never drops recent unsynced alerts at capacity', async () => {
    jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'usr-p7-a', email: 'ownera@wsg.test' } },
      error: null,
    } as any);

    // Seed 95 old SYNCED items + 10 HISTORICAL items, then record a fresh ACTIVE_EMERGENCY
    const bulk: any[] = [];
    for (let i = 0; i < 95; i++) {
      bulk.push({
        eventId: `EVT-SYNCED-${i}`,
        deviceId: 'WSG-000001',
        deviceName: 'Washroom',
        userId: 'usr-p7-a',
        trigger: 'OTHER',
        source: 'manual_device_trigger',
        severity: 'CRITICAL',
        isTest: false,
        detectedAtMs: Date.now() - 100000 - i * 1000,
        detectedAtIso: new Date(Date.now() - 100000 - i * 1000).toISOString(),
        queuedAtMs: Date.now() - 100000 - i * 1000,
        lastAttemptAtMs: Date.now() - 50000,
        nextRetryAtMs: 0,
        syncedAtIso: new Date().toISOString(),
        serverEventUuid: null,
        classification: 'ACTIVE_EMERGENCY',
        attempts: 1,
        syncStatus: 'SYNCED',
        lastError: null,
      });
    }
    for (let i = 0; i < 10; i++) {
      bulk.push({
        eventId: `EVT-HIST-UNSYNC-${i}`,
        deviceId: 'WSG-000001',
        deviceName: 'Washroom',
        userId: 'usr-p7-a',
        trigger: 'BUTTON',
        source: 'manual_device_trigger',
        severity: 'CRITICAL',
        isTest: false,
        detectedAtMs: Date.now() - 3600000 - i * 1000,
        detectedAtIso: new Date(Date.now() - 3600000 - i * 1000).toISOString(),
        queuedAtMs: Date.now() - 3600000 - i * 1000,
        lastAttemptAtMs: null,
        nextRetryAtMs: 0,
        syncedAtIso: null,
        serverEventUuid: null,
        classification: 'HISTORICAL_OUTAGE_RECOVERY',
        attempts: 1,
        syncStatus: 'PENDING_SYNC',
        lastError: 'Offline',
      });
    }
    await storage.setJSON('wsg_pending_emergencies_usr-p7-a', bulk);

    jest.spyOn(supabase as any, 'rpc').mockRejectedValue(new Error('Offline'));
    await PendingEmergencyQueueService.recordAndSyncEmergency({
      id: 'EVT-CRITICAL-KEEP',
      eventId: 'EVT-CRITICAL-KEEP',
      ownerUserId: 'usr-p7-a',
      deviceId: 'WSG-000001',
      deviceName: 'Washroom',
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: 'RADAR_FALL',
      severity: 'CRITICAL',
      status: 'ACTIVE',
      timestamp: new Date().toISOString(),
    });

    const finalQueue = await PendingEmergencyQueueService.getQueue('usr-p7-a');
    expect(finalQueue.length).toBeLessThanOrEqual(EMERGENCY_OUTBOX_LIMITS.MAX_QUEUE_ITEMS);
    expect(finalQueue.some((i) => i.eventId === 'EVT-CRITICAL-KEEP')).toBe(true);

    // Telemetry snapshot yields while active emergency awaits sync
    const dcs = new DeviceCommunicationService();
    const snap = await dcs.fetchAuthorizedConnectivitySnapshot('WSG-000001');
    expect(snap).toBeNull();
  });

  test('6. Migration 20 offline sync RPC, pgTAP plan(88), native Android capture & CI parity verification', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/20_phase7_offline_reliability.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m20 = fs.readFileSync(path.join(repoRoot, 'docs/migrations/20_phase7_offline_reliability.sql'), 'utf8');
    const m20Rb = fs.readFileSync(path.join(repoRoot, 'docs/migrations/20_phase7_offline_reliability_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.join(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');
    const ci = fs.readFileSync(path.join(repoRoot, '.github/workflows/backend-security-ci.yml'), 'utf8');
    const ktStore = fs.readFileSync(path.join(repoRoot, 'app/src/native-android/WSGNativeConfigStore.kt'), 'utf8');
    const ktModule = fs.readFileSync(path.join(repoRoot, 'app/src/native-android/WSGForegroundServiceModule.kt'), 'utf8');

    expect(m20).toContain('CREATE OR REPLACE FUNCTION public.sync_offline_emergency_event');
    expect(m20).toContain('HISTORICAL_OUTAGE_RECOVERY');
    expect(m20).toContain('REVOKE ALL ON FUNCTION public.sync_offline_emergency_event');
    expect(m20Rb).toContain('DROP FUNCTION IF EXISTS public.sync_offline_emergency_event');

    expect(pgtap).toContain('SELECT plan(105);');
    expect(pgtap).toContain('ACTIVE_EMERGENCY:true');
    expect(pgtap).toContain('HISTORICAL_OUTAGE_RECOVERY:resolved');

    expect(ci).toContain('20_phase7_offline_reliability_rollback.sql');
    expect(ci).toContain('20_phase7_offline_reliability.sql');

    expect(ktStore).toContain('enqueuePendingEmergency');
    expect(ktModule).toContain('getPendingEmergencyEvents');
  });
});
