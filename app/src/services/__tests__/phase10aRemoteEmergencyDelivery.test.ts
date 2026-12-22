jest.mock('expo-notifications', () => ({
  AndroidImportance: { MAX: 5, DEFAULT: 3, LOW: 2 },
  AndroidNotificationPriority: { MAX: 'max', LOW: 'low' },
  AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 0 },
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationCategoryAsync: jest.fn(async () => null),
  getNotificationChannelAsync: jest.fn(async () => ({ importance: 5 })),
  getExpoPushTokenAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'notif-p10a-1'),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
}));

const mockUpsertPushToken = jest.fn(async () => ({ error: null }));
const mockCaregiverSelectEq = jest.fn(async () => ({
  data: [{ id: 'cg-1', caregiver_user_id: 'usr-caregiver-1', status: 'active' }],
  error: null,
}));

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p10a-owner', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
    rpc: jest.fn(async () => ({
      data: { success: true, deactivated_notification_devices: 1, deactivated_device_push_tokens: 1 },
      error: null,
    })),
    from: jest.fn((table: string) => {
      if (table === 'device_caregivers') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: mockCaregiverSelectEq,
            }),
          }),
        };
      }
      return {
        upsert: mockUpsertPushToken,
      };
    }),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { NotificationHealthService } from '../NotificationHealthService';
import { EmergencyPushService } from '../EmergencyPushService';
import { PermissionService } from '../PermissionService';
import { EmergencySoundService } from '../EmergencySoundService';
import { useAppStore } from '../../store/useAppStore';
import { storage } from '../../utils/storage';

describe('Phase 10A: Firebase Push, Notification Health Dashboard & Remote Family Emergency Delivery', () => {
  beforeEach(async () => {
    jest.restoreAllMocks();
    mockUpsertPushToken.mockClear();
    EmergencyPushService.clearDeduplicationCache();
    await storage.removeItem('wsg_current_expo_push_token');
    await storage.removeItem('wsg_last_test_notification_v1');
    useAppStore.setState({
      user: { id: 'usr-p10a-owner', email: 'owner@wsg.test' } as any,
      supabaseStatus: 'CONNECTED',
    });
  });

  test('1. NotificationHealthService honestly reports Limited Protection when Firebase google-services.json is missing', async () => {
    jest.spyOn(PermissionService, 'checkNotificationPermission').mockResolvedValue('granted');
    jest.spyOn(PermissionService, 'checkBluetoothPermission').mockResolvedValue('granted');

    const health = await NotificationHealthService.evaluateHealth('WSG-P10A-1');
    expect(health.firebaseInitialized).toBe(false);
    expect(health.firebaseStatusText).toContain('google-services.json missing');
    expect(health.limitedProtectionActive).toBe(true);
    expect(health.limitedProtectionReason).toBeTruthy();
    expect(health.emailDeliveryStatus).toContain('EXTERNAL_DOMAIN_REQUIRED');
    expect(health.familyReadiness.activeCaregiversCount).toBe(1);
  });

  test('2. NotificationHealthService.sendTestNotification records verified timestamp only when notification succeeds', async () => {
    jest.spyOn(PermissionService, 'checkNotificationPermission').mockResolvedValue('denied');
    const failed = await NotificationHealthService.sendTestNotification('WSG-Test');
    expect(failed.success).toBe(false);
    expect(await NotificationHealthService.getLastTestNotification()).toBeNull();

    jest.spyOn(PermissionService, 'checkNotificationPermission').mockResolvedValue('granted');
    const passed = await NotificationHealthService.sendTestNotification('WSG-Test');
    expect(passed.success).toBe(true);
    expect(passed.record?.verified).toBe(true);

    const saved = await NotificationHealthService.getLastTestNotification();
    expect(saved?.deviceName).toBe('WSG-Test');
  });

  test('3. Remote caregiver emergency push triggers alert without requiring Bluetooth, deduplicates retries, and ignores resolved pushes', () => {
    jest.spyOn(EmergencySoundService, 'dispatchEmergencyNotification').mockImplementation(() => {});
    const onEmergency = jest.fn();
    EmergencyPushService.setOnEmergencyReceived(onEmergency);

    const accepted = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-remote-caregiver-1',
      deviceId: 'WSG-OWNER-DEV-1',
      deviceName: 'Parents Bathroom',
      room: 'Master Washroom',
      severity: 'CRITICAL',
      trigger: 'RADAR_FALL',
      timestamp: new Date().toISOString(),
    });
    expect(accepted).toBe(true);
    expect(onEmergency).toHaveBeenCalledTimes(1);

    // Duplicate push delivery with same eventId must be suppressed
    const dup = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-remote-caregiver-1',
      deviceId: 'WSG-OWNER-DEV-1',
      timestamp: new Date().toISOString(),
    });
    expect(dup).toBe(false);
    expect(onEmergency).toHaveBeenCalledTimes(1);

    // Already resolved push must be ignored
    const resolved = EmergencyPushService.handleIncomingPush({
      type: 'WSG01_EMERGENCY',
      eventId: 'evt-remote-caregiver-2',
      deviceId: 'WSG-OWNER-DEV-1',
      lifecycleState: 'RESOLVED',
      timestamp: new Date().toISOString(),
    });
    expect(resolved).toBe(false);
    expect(onEmergency).toHaveBeenCalledTimes(1);
  });

  test('4. app.json versionCode is incremented to 4 for Phase 10A APK release', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8')
    );
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(4);
  });
});
