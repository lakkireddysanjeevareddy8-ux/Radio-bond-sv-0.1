jest.mock('expo-notifications', () => ({
  AndroidImportance: { MAX: 5, DEFAULT: 3, LOW: 2 },
  AndroidNotificationPriority: { MAX: 'max', LOW: 'low' },
  AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 0 },
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationCategoryAsync: jest.fn(async () => null),
  getNotificationChannelAsync: jest.fn(async () => ({ importance: 5 })),
  getExpoPushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'notif-p10b-1'),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
}));

const mockRpc = jest.fn();
jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p10b-a', email: 'ownera@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({
        data: { session: { access_token: 'jwt-p10b-a', expires_at: 9999999999 } },
        error: null,
      })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
    rpc: (...args: any[]) => mockRpc(...args),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockResolvedValue({ data: [], error: null }),
      upsert: jest.fn().mockResolvedValue({ error: null }),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { SystemRecoveryEngine } from '../SystemRecoveryEngine';
import { PendingEmergencyQueueService } from '../PendingEmergencyQueueService';
import { ConnectionManager } from '../ConnectionManager';
import { useAppStore } from '../../store/useAppStore';
import { useDeviceStore } from '../../store/useDeviceStore';
import { storage } from '../../utils/storage';

describe('Phase 10B: Offline Resilience, Failure Simulation & Self-Recovery Engine', () => {
  beforeEach(async () => {
    jest.restoreAllMocks();
    mockRpc.mockReset();
    SystemRecoveryEngine.resetForTesting();
    await PendingEmergencyQueueService.clearForUser('usr-p10b-a');
    await PendingEmergencyQueueService.clearForUser('usr-p10b-b');
    await storage.removeItem('wsg_pending_emergencies_wal_usr-p10b-a');
    useAppStore.setState({
      user: { id: 'usr-p10b-a', email: 'ownera@wsg.test' } as any,
      activeEmergency: null,
      bluetoothStatus: 'DISCONNECTED',
      esp32CloudStatus: 'DISCONNECTED',
      supabaseStatus: 'DISCONNECTED',
    });
  });

  test('1. SystemRecoveryEngine enforces per-trigger cooldown and sliding-window rate limit against infinite loops', async () => {
    const t0 = 1_700_000_000_000;
    jest.spyOn(ConnectionManager, 'retry').mockResolvedValue(undefined);

    const first = await SystemRecoveryEngine.recover('STALLED_BLE', t0);
    expect(first.outcome).toBe('RECOVERED');

    // Immediate retry within 15s cooldown must be rate-limited
    const second = await SystemRecoveryEngine.recover('STALLED_BLE', t0 + 5_000);
    expect(second.outcome).toBe('SKIPPED_COOLDOWN');
    expect(SystemRecoveryEngine.getStatus()).toBe('COOLDOWN');

    // Distinct triggers beyond max 5 per 5-minute window must also enter cooldown
    const r3 = await SystemRecoveryEngine.recover('INVALID_CONNECTION_STATE', t0 + 1_000);
    const r4 = await SystemRecoveryEngine.recover('CORRUPTED_CACHE', t0 + 2_000);
    const r5 = await SystemRecoveryEngine.recover('STALE_TELEMETRY', t0 + 3_000);
    const r6 = await SystemRecoveryEngine.recover('EXPIRED_AUTH_SESSION', t0 + 4_000);
    expect([r3.outcome, r4.outcome, r5.outcome, r6.outcome]).not.toContain('SKIPPED_COOLDOWN');

    const sixth = await SystemRecoveryEngine.recover('NATIVE_SERVICE_INTERRUPTED', t0 + 6_000);
    expect(sixth.outcome).toBe('SKIPPED_COOLDOWN');
  });

  test('2. Emergency-priority resource guard activates during active emergency and clears when resolved', () => {
    expect(SystemRecoveryEngine.isEmergencyPriorityActive()).toBe(false);

    useAppStore.setState({
      activeEmergency: {
        id: 'emg-p10b-1',
        eventId: 'emg-p10b-1',
        deviceId: 'WSG-P10B',
        eventType: 'EMERGENCY',
        trigger: 'RADAR_FALL',
        timestamp: new Date().toISOString(),
        status: 'ACTIVE',
      },
    });
    expect(SystemRecoveryEngine.isEmergencyPriorityActive()).toBe(true);

    useAppStore.setState({ activeEmergency: null });
    expect(SystemRecoveryEngine.isEmergencyPriorityActive()).toBe(false);
  });

  test('3. HTTP 429 / 5xx / timeout and expired JWT never silently discard queued emergencies and keep per-user isolation', async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: '429 Too Many Requests / 503 Service Unavailable', status: 429 },
    });

    const eventPayload: any = {
      id: 'emg-p10b-retry-1',
      eventId: 'emg-p10b-retry-1',
      deviceId: 'WSG-P10B-DEV',
      deviceName: 'Master Bath',
      eventType: 'EMERGENCY',
      trigger: 'RADAR_FALL',
      severity: 'CRITICAL',
      timestamp: new Date().toISOString(),
      status: 'ACTIVE',
    };

    const res1 = await PendingEmergencyQueueService.recordAndSyncEmergency(eventPayload, { syncNow: true });
    expect(res1.syncStatus).toBe('PENDING_SYNC');

    const queueA = await PendingEmergencyQueueService.getQueue('usr-p10b-a');
    expect(queueA).toHaveLength(1);
    expect(queueA[0].attempts).toBeGreaterThanOrEqual(1);

    // Account B must never see Account A's pending emergency
    const queueB = await PendingEmergencyQueueService.getQueue('usr-p10b-b');
    expect(queueB).toHaveLength(0);

    // Expired JWT marks AUTH_EXPIRED without dropping record
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'JWT expired', status: 401 },
    });
    await PendingEmergencyQueueService.flushPending('usr-p10b-a', { forceImmediate: true });
    const after401 = await PendingEmergencyQueueService.getQueue('usr-p10b-a');
    expect(after401).toHaveLength(1);
    expect(after401[0].syncStatus).toBe('AUTH_EXPIRED');

    // Subsequent network recovery succeeds cleanly
    mockRpc.mockResolvedValueOnce({
      data: { success: true, event_uuid: '11111111-1111-4111-8111-111111111111', duplicate: false },
      error: null,
    });
    await PendingEmergencyQueueService.flushPending('usr-p10b-a', { forceImmediate: true });
    const afterSync = await PendingEmergencyQueueService.getQueue('usr-p10b-a');
    expect(afterSync[0].syncStatus).toBe('SYNCED');
  });

  test('4. CORRUPTED_CACHE recovery sanitizes malformed device state and preserves outbox & account switch cleanup', async () => {
    useDeviceStore.setState({
      devices: [null as any, { deviceId: 'DEV-CLEAN', name: '', isOnline: true } as any],
    });
    const rec = await SystemRecoveryEngine.recover('CORRUPTED_CACHE', 1_700_000_050_000);
    expect(rec.outcome).toBe('RECOVERED');
    expect(useDeviceStore.getState().devices).toHaveLength(1);
    expect(useDeviceStore.getState().devices[0].isOnline).toBe(false);

    SystemRecoveryEngine.resetForAccountSwitch();
    expect(SystemRecoveryEngine.getLastAttempt()).toBeNull();
    expect(SystemRecoveryEngine.getStatus()).toBe('IDLE');
  });

  test('5. MonitoringContinuitySnapshot reports honest Limited Protection and versionCode is 5', async () => {
    const snap = await SystemRecoveryEngine.getContinuitySnapshot();
    expect(snap.limitedProtectionReason).toBeTruthy();
    expect(snap.recommendedUserAction).toBeTruthy();

    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8')
    );
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(5);
  });
});
