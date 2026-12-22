jest.mock('expo-notifications', () => ({
  AndroidImportance: { MAX: 5, DEFAULT: 3, LOW: 2 },
  AndroidNotificationPriority: { MAX: 'max', LOW: 'low' },
  AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 0 },
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationCategoryAsync: jest.fn(async () => null),
  getNotificationChannelAsync: jest.fn(async () => ({ importance: 5 })),
  getExpoPushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'notif-p10c-1'),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
}));

const mockRpc = jest.fn();
jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p10c-a', email: 'ownera@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({
        data: { session: { access_token: 'jwt-p10c-a', expires_at: 9999999999 } },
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

import { PendingEmergencyQueueService } from '../PendingEmergencyQueueService';
import { EmergencyPushService } from '../EmergencyPushService';
import { EmergencySoundService } from '../EmergencySoundService';
import { SystemRecoveryEngine } from '../SystemRecoveryEngine';
import { useAppStore } from '../../store/useAppStore';
import { storage } from '../../utils/storage';

describe('Phase 10C: Emergency Fault Injection, Delivery Telemetry & Build 6 Security Verification', () => {
  beforeEach(async () => {
    jest.restoreAllMocks();
    mockRpc.mockReset();
    EmergencyPushService.clearDeduplicationCache();
    SystemRecoveryEngine.resetForTesting();
    await PendingEmergencyQueueService.clearForUser('usr-p10c-a');
    await PendingEmergencyQueueService.clearForUser('usr-p10c-b');
    await storage.removeItem('wsg_pending_emergencies_wal_usr-p10c-a');
    useAppStore.setState({
      user: { id: 'usr-p10c-a', email: 'ownera@wsg.test' } as any,
      activeEmergency: null,
      bluetoothStatus: 'DISCONNECTED',
      supabaseStatus: 'DISCONNECTED',
    });
  });

  test('1. Simultaneous BLE + internet outage retains multiple emergencies in WAL without loss', async () => {
    mockRpc.mockRejectedValue(new Error('Network request failed'));

    const e1: any = {
      id: 'emg-p10c-1',
      eventId: 'emg-p10c-1',
      deviceId: 'WSG-P10C',
      deviceName: 'Master Bath',
      eventType: 'EMERGENCY',
      trigger: 'RADAR_FALL',
      severity: 'CRITICAL',
      timestamp: new Date().toISOString(),
      status: 'ACTIVE',
    };
    const e2: any = { ...e1, id: 'emg-p10c-2', eventId: 'emg-p10c-2', trigger: 'BUTTON' };

    const r1 = await PendingEmergencyQueueService.recordAndSyncEmergency(e1, { syncNow: true });
    const r2 = await PendingEmergencyQueueService.recordAndSyncEmergency(e2, { syncNow: true });

    expect(r1.syncStatus).toBe('PENDING_SYNC');
    expect(r2.syncStatus).toBe('PENDING_SYNC');
    const q = await PendingEmergencyQueueService.getQueue('usr-p10c-a');
    expect(q.map((x) => x.eventId)).toEqual(expect.arrayContaining(['emg-p10c-1', 'emg-p10c-2']));
    expect(PendingEmergencyQueueService.isEmergencyPriorityActive()).toBe(true);
  });

  test('2. Crash mid-write recovers emergency from WAL and rejects cross-account leakage', async () => {
    await storage.setJSON('wsg_pending_emergencies_wal_usr-p10c-a', [
      {
        eventId: 'emg-wal-crash-1',
        deviceId: 'WSG-P10C',
        deviceName: 'Bath 1',
        userId: 'usr-p10c-a',
        trigger: 'RADAR_FALL',
        source: 'ble',
        severity: 'CRITICAL',
        isTest: false,
        detectedAtMs: Date.now(),
        detectedAtIso: new Date().toISOString(),
        queuedAtMs: Date.now(),
        lastAttemptAtMs: null,
        nextRetryAtMs: Date.now(),
        syncedAtIso: null,
        serverEventUuid: null,
        classification: 'ACTIVE_EMERGENCY',
        attempts: 0,
        syncStatus: 'PENDING_SYNC',
        lastError: null,
      },
    ]);

    const recoveredA = await PendingEmergencyQueueService.getQueue('usr-p10c-a');
    expect(recoveredA).toHaveLength(1);
    expect(recoveredA[0].eventId).toBe('emg-wal-crash-1');

    // Account switch to User B must not expose User A's queue
    SystemRecoveryEngine.resetForAccountSwitch();
    const recoveredB = await PendingEmergencyQueueService.getQueue('usr-p10c-b');
    expect(recoveredB).toHaveLength(0);
  });

  test('3. Duplicate/expired/resolved notifications are suppressed and only genuine deliveries record handset receipt', () => {
    jest.spyOn(EmergencySoundService, 'dispatchEmergencyNotification').mockImplementation(() => {});

    const staleMs = Date.now() - 45 * 60 * 1000;
    expect(
      EmergencyPushService.handleIncomingPush({
        type: 'WSG01_EMERGENCY',
        eventId: 'emg-expired-1',
        deviceId: 'WSG-P10C',
        timestamp: new Date(staleMs).toISOString(),
      })
    ).toBe(false);

    expect(
      EmergencyPushService.handleIncomingPush({
        type: 'WSG01_EMERGENCY',
        eventId: 'emg-live-1',
        deviceId: 'WSG-P10C',
        timestamp: new Date().toISOString(),
      })
    ).toBe(true);

    // Duplicate retry blocked
    expect(
      EmergencyPushService.handleIncomingPush({
        type: 'WSG01_EMERGENCY',
        eventId: 'emg-live-1',
        deviceId: 'WSG-P10C',
        timestamp: new Date().toISOString(),
      })
    ).toBe(false);

    const receipts = EmergencyPushService.getHandsetDeliveryReceipts();
    const liveReceipt = receipts.find((r) => r.eventId === 'emg-live-1');
    expect(liveReceipt).toBeDefined();
    expect(liveReceipt?.stage).toBe('handset_received');
    expect(receipts.find((r) => r.eventId === 'emg-expired-1')).toBeUndefined();
  });

  test('4. Build 6 APK config, native manifest plugin & secret-free mobile source invariants hold', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8')
    );
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(6);

    const pluginJs = fs.readFileSync(
      path.resolve(__dirname, '../../../plugins/withWSGForegroundService.js'),
      'utf8'
    );
    expect(pluginJs).toContain('WSGConnectedDeviceService');
    expect(pluginJs).toContain('EmergencyAlertActivity');
    expect(pluginJs).toContain('WSGBootReceiver');

    // Mobile source must never embed Supabase service_role or Firebase private keys
    const pushSvc = fs.readFileSync(
      path.resolve(__dirname, '../EmergencyPushService.ts'),
      'utf8'
    );
    expect(pushSvc).not.toMatch(/service_role/i);
    expect(pushSvc).not.toMatch(/-----BEGIN PRIVATE KEY-----/);
  });
});
