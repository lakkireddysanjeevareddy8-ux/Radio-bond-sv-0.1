jest.mock('expo-notifications', () => ({
  AndroidImportance: { MAX: 5, DEFAULT: 3, LOW: 2 },
  AndroidNotificationPriority: { MAX: 'max', LOW: 'low' },
  AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 0 },
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationCategoryAsync: jest.fn(async () => null),
  getNotificationChannelAsync: jest.fn(async () => null),
  getExpoPushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'notif-1'),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
}));

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p0-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
    rpc: jest.fn(async () => ({ data: { success: true }, error: null })),
    from: jest.fn(() => ({
      upsert: jest.fn().mockResolvedValue({ error: null }),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import {
  beginStartupAttempt,
  markStartupHealthy,
  resetStartupRecoveryCacheForTesting,
  sanitizeDeviceConfig,
  sanitizePrimedPermissions,
  sanitizeSavedDevicesList,
} from '../../utils/startupRecovery';
import { storage } from '../../utils/storage';
import { EmergencyPushService } from '../EmergencyPushService';
import { MonitoringReadinessService } from '../MonitoringReadinessService';
import { PermissionService } from '../PermissionService';

describe('Phase 9 P0 Stability, FGS Safety & Firebase Diagnostics', () => {
  beforeEach(async () => {
    jest.restoreAllMocks();
    resetStartupRecoveryCacheForTesting();
    await storage.removeItem('wsg_startup_recovery_v1');
    await storage.removeItem('wsg_current_expo_push_token');
  });

  test('1. WSGConnectedDeviceService enforces startForeground/stopSelf invariant to prevent ForegroundServiceDidNotStartInTimeException', () => {
    const fgsKt = fs.readFileSync(
      path.resolve(__dirname, '../../native-android/WSGConnectedDeviceService.kt'),
      'utf8'
    );

    // Must never call startForegroundService without checking permissions first
    expect(fgsKt).toContain('if (requireForeground && !hasConnectedDeviceRuntimePermissions(context))');
    // Must stopSelf() and return START_NOT_STICKY when permission or SecurityException blocks startForeground
    expect(fgsKt).toContain('stopSelf()');
    expect(fgsKt).toContain('return START_NOT_STICKY');
    // Direct emergency alert path avoids requiring connectedDevice FGS when BT permission is denied
    expect(fgsKt).toContain('dispatchCompliantEmergencyNotification(appCtx, eventId');
    // launchIntent must be null-checked before PendingIntent.getActivity
    expect(fgsKt).toContain('val pendingIntent = launchIntent?.let');
    // Channels and GATT calls guarded against Binder/Security exceptions
    expect(fgsKt).toContain('fun ensureChannelsSafe(context: Context)');
  });

  test('2. app.json eliminates duplicate @sentry/react-native config plugin registration', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8')
    );
    const plugins: any[] = appJson.expo.plugins || [];
    const sentryEntries = plugins.filter((p) => {
      const name = Array.isArray(p) ? p[0] : p;
      return typeof name === 'string' && name.startsWith('@sentry/react-native');
    });
    expect(sentryEntries).toHaveLength(1);
    expect(appJson.expo.android.googleServicesFile).toBeUndefined();
  });

  test('3. Malformed storage sanitization handles null/corrupted cache without runtime TypeErrors', () => {
    const defaultCfg: any = {
      deviceId: 'WSG-000001',
      deviceName: 'Washroom Safety Guardian',
      stillnessThreshold: 25,
      responseTimeout: 15,
      alarmVolume: 80,
      emergencyKeywords: ['HELP', 'EMERGENCY'],
      quietHours: {
        enabled: false,
        startTime: '22:00',
        endTime: '07:00',
        emergencyBypass: true,
      },
    };

    expect(sanitizePrimedPermissions(null)).toEqual({
      bluetooth: false,
      notifications: false,
      location: false,
    });
    expect(sanitizePrimedPermissions('corrupt')).toEqual({
      bluetooth: false,
      notifications: false,
      location: false,
    });

    const recoveredCfg = sanitizeDeviceConfig(
      { deviceId: '', quietHours: null, emergencyKeywords: null, alarmVolume: 'NaN' },
      defaultCfg
    );
    expect(recoveredCfg.deviceId).toBe('WSG-000001');
    expect(recoveredCfg.quietHours?.enabled).toBe(false);
    expect(recoveredCfg.emergencyKeywords).toEqual(['HELP', 'EMERGENCY']);
    expect(recoveredCfg.alarmVolume).toBe(80);

    const sanitizedDevices = sanitizeSavedDevicesList([
      null,
      {},
      { deviceId: 'DEV-1', name: '', isOnline: true },
    ]);
    expect(sanitizedDevices).toHaveLength(1);
    expect(sanitizedDevices[0]).toMatchObject({
      deviceId: 'DEV-1',
      name: 'Washroom Safety Guardian',
      isOnline: false,
    });
  });

  test('4. Crash loop guard triggers safe recovery after >= 2 incomplete startups while preserving emergency outbox & acks', async () => {
    await storage.setJSON('wsg_last_connected_device_meta', { id: 'CORRUPT' });
    await storage.setJSON('wsg_pending_emergencies_usr-1', [{ eventId: 'evt-keep-1' }]);
    await storage.setJSON('wsg_pending_acks_usr-1', [{ eventId: 'ack-keep-1' }]);

    const first = await beginStartupAttempt();
    expect(first.inRecoveryMode).toBe(false);

    const second = await beginStartupAttempt();
    expect(second.inRecoveryMode).toBe(false);

    const third = await beginStartupAttempt();
    expect(third.inRecoveryMode).toBe(true);

    // Non-critical cache cleared, pending safety events strictly preserved
    expect(await storage.getItem('wsg_last_connected_device_meta')).toBeNull();
    expect(await storage.getJSON('wsg_pending_emergencies_usr-1', [])).toHaveLength(1);
    expect(await storage.getJSON('wsg_pending_acks_usr-1', [])).toHaveLength(1);

    await markStartupHealthy();
    const afterHealthy = await beginStartupAttempt();
    expect(afterHealthy.inRecoveryMode).toBe(false);
  });

  test('5. EmergencyPushService & MonitoringReadinessService report missing Firebase config honestly without faking push readiness', async () => {
    jest.spyOn(PermissionService, 'checkNotificationPermission').mockResolvedValue('granted');
    jest.spyOn(PermissionService, 'requestNotificationPermission').mockResolvedValue('granted');
    jest.spyOn(PermissionService, 'checkBluetoothPermission').mockResolvedValue('granted');

    const Notifications = require('expo-notifications');
    jest
      .spyOn(Notifications, 'getExpoPushTokenAsync')
      .mockRejectedValue(
        new Error('Default FirebaseApp is not initialized in this process com.sanjuamazing.app')
      );

    const token = await EmergencyPushService.registerForPushNotifications('DEV-P0');
    expect(token).toBeNull();

    const summary = await EmergencyPushService.getPushReadinessSummary();
    expect(summary.hasExpoToken).toBe(false);
    expect(summary.diagnosticCode).toBe('FIREBASE_CONFIG_MISSING');
    expect(summary.diagnosticMessage).toContain('google-services.json');

    const readiness = await MonitoringReadinessService.evaluateReadiness();
    const pushItem = readiness.items.find((i) => i.key === 'pushToken');
    expect(pushItem).toBeDefined();
    expect(pushItem?.ok).toBe(false);
    expect(pushItem?.statusText).toContain('Firebase google-services.json missing');
    expect(readiness.overallStatus).not.toBe('READY');
  });
});
