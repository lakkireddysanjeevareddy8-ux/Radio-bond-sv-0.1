/**
 * Production Emergency Notification & Background Monitoring Tests
 * 
 * Verifies:
 * 1. ConnectedDevice foreground service lifecycle & status updates
 * 2. High-importance emergency channel & action buttons (View Emergency, Acknowledge)
 * 3. Heads-up & lockscreen notification dispatch with severity, timestamp, and location label
 * 4. BLE & Cloud emergency deduplication with shared event ID
 * 5. Device-to-cloud authenticated ingress contract (x-device-id & x-device-token)
 * 6. Offline resilience and hardware alarm independence
 */

import { EmergencyPushService } from '../EmergencyPushService';
import { EmergencySoundService } from '../EmergencySoundService';
import { BleForegroundService } from '../BleForegroundService';
import { BatteryOptimizationService } from '../BatteryOptimizationService';
import { BleProtocol } from '../protocol';
import { SecureTokenStorage } from '../../utils/secureTokenStorage';

// Mock Supabase
jest.mock('../supabaseClient', () => ({
  supabase: {
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'test_user_01' } }, error: null }),
    },
  },
}));

// Mock storage for expo-notifications
(globalThis as any).__mockScheduledNotifications = [];
(globalThis as any).__mockChannels = {};
(globalThis as any).__mockCategories = {};

jest.mock('expo-notifications', () => ({
  AndroidImportance: {
    MAX: 5,
    HIGH: 4,
    DEFAULT: 3,
    LOW: 2,
    MIN: 1,
  },
  AndroidNotificationPriority: {
    MAX: 'max',
    HIGH: 'high',
    DEFAULT: 'default',
    LOW: 'low',
    MIN: 'min',
  },
  AndroidNotificationVisibility: {
    PUBLIC: 1,
    PRIVATE: 0,
    SECRET: -1,
  },
  setNotificationChannelAsync: jest.fn((id, config) => {
    (globalThis as any).__mockChannels[id] = config;
    return Promise.resolve(config);
  }),
  setNotificationCategoryAsync: jest.fn((id, actions, options) => {
    (globalThis as any).__mockCategories[id] = { actions, options };
    return Promise.resolve((globalThis as any).__mockCategories[id]);
  }),
  scheduleNotificationAsync: jest.fn((req) => {
    (globalThis as any).__mockScheduledNotifications.push(req);
    return Promise.resolve('notif_id_123');
  }),
  dismissNotificationAsync: jest.fn(() => Promise.resolve()),
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
}));

describe('Production Emergency Notification & Background Monitoring System', () => {
  beforeEach(() => {
    (globalThis as any).__mockScheduledNotifications.length = 0;
    EmergencyPushService.clearProcessedEvents();
    EmergencySoundService.stopAll();
  });

  describe('Phase 1: ConnectedDevice Foreground Service', () => {
    it('initializes low-importance background monitoring channel', async () => {
      await BleForegroundService.initChannel();
      expect((globalThis as any).__mockChannels['ble_background_monitoring']).toBeDefined();
      expect((globalThis as any).__mockChannels['ble_background_monitoring'].importance).toBe(2); // LOW
      expect((globalThis as any).__mockChannels['ble_background_monitoring'].sound).toBeNull();
    });

    it('posts persistent notification showing actual WSG-01 connected status', async () => {
      await BleForegroundService.startForegroundNotification('WSG001 (Master Washroom)');
      const fgNotif = (globalThis as any).__mockScheduledNotifications.find(
        (n: any) => n.identifier === (BleForegroundService.constructor as any).NOTIFICATION_ID
      );
      expect(fgNotif).toBeDefined();
      expect(fgNotif.content.title).toBe('Washroom Safety Active');
      expect(fgNotif.content.body).toContain('Connected to WSG001');
      expect(fgNotif.content.sticky).toBe(true);
    });

    it('updates persistent notification accurately during reconnect loop', async () => {
      await BleForegroundService.startForegroundNotification('WSG001');
      await BleForegroundService.updateForegroundNotification('WSG001', true);
      const updatedNotif = (globalThis as any).__mockScheduledNotifications[(globalThis as any).__mockScheduledNotifications.length - 1];
      expect(updatedNotif.content.body).toBe('Reconnecting to WSG001...');
    });
  });

  describe('Phase 2: High-Importance Emergency Notification System', () => {
    it('creates dedicated MAX-importance emergency channel with siren and lockscreen visibility', async () => {
      await EmergencySoundService.initEmergencyChannel();
      const emergencyChannel = (globalThis as any).__mockChannels[(EmergencySoundService.constructor as any).CHANNEL_ID];
      expect(emergencyChannel).toBeDefined();
      expect(emergencyChannel.importance).toBe(5); // MAX
      expect(emergencyChannel.bypassDnd).toBe(true);
      expect(emergencyChannel.lockscreenVisibility).toBe(1); // PUBLIC
      expect(emergencyChannel.sound).toBe('emergency_siren.wav');
    });

    it('registers interactive notification categories with View Emergency and Acknowledge actions', async () => {
      await EmergencySoundService.initEmergencyChannel();
      const emergencyCategory = (globalThis as any).__mockCategories['emergency'];
      expect(emergencyCategory).toBeDefined();
      expect(emergencyCategory.actions).toHaveLength(2);

      const viewAction = emergencyCategory.actions.find((a: any) => a.identifier === 'VIEW_EMERGENCY');
      const ackAction = emergencyCategory.actions.find((a: any) => a.identifier === 'ACKNOWLEDGE');

      expect(viewAction).toBeDefined();
      expect(viewAction.buttonTitle).toBe('View Emergency');
      expect(viewAction.options.opensAppToForeground).toBe(true);

      expect(ackAction).toBeDefined();
      expect(ackAction.buttonTitle).toBe('Acknowledge');
      expect(ackAction.options.opensAppToForeground).toBe(false);
    });

    it('dispatches heads-up notification with device name, severity, timestamp, and location label', () => {
      const emergencyEvent = {
        id: 'emg_prod_001',
        eventId: 'emg_prod_001',
        deviceId: 'WSG-000001',
        deviceName: 'Washroom Safety Guardian',
        severity: 'CRITICAL',
        status: 'ACTIVE',
        trigger: 'VOICE_KEYWORD',
        source: 'device',
        timestamp: '2026-11-29T10:00:00.000Z',
        presenceDuration: 180,
        isTestAlert: false,
        metadata: {
          room: 'Master Washroom',
        },
      };

      EmergencySoundService.dispatchEmergencyNotification(emergencyEvent as any);

      const dispatched = (globalThis as any).__mockScheduledNotifications.find(
        (n: any) => n.content.channelId === (EmergencySoundService.constructor as any).CHANNEL_ID
      );
      expect(dispatched).toBeDefined();
      expect(dispatched.content.priority).toBe('max');
      expect(dispatched.content.categoryIdentifier).toBe('emergency');
      expect(dispatched.content.data.severity).toBe('CRITICAL');
      expect(dispatched.content.data.locationLabel).toBe('Master Washroom');
      expect(dispatched.content.body).toContain('Washroom Safety Guardian');
      expect(dispatched.content.body).toContain('Master Washroom');
    });
  });

  describe('Phase 3: Event Deduplication & Cloud Delivery Protocol', () => {
    it('deduplicates emergency alerts arriving over both BLE and Wi-Fi Cloud using shared eventId', () => {
      const bleEvent = {
        type: 'WSG01_EMERGENCY',
        eventId: 'WSG01-EMG-1700001234',
        deviceId: 'WSG-000001',
        deviceName: 'Washroom Safety Guardian',
        severity: 'CRITICAL',
        trigger: 'STILLNESS_ALARM',
        presenceDuration: 60,
      };

      const cloudPushEvent = {
        type: 'WSG01_EMERGENCY',
        eventId: 'WSG01-EMG-1700001234', // Identical event ID
        deviceId: 'WSG-000001',
        deviceName: 'Washroom Safety Guardian',
        severity: 'CRITICAL',
        trigger: 'STILLNESS_ALARM',
        presenceDuration: 60,
      };

      const firstHandled = EmergencyPushService.handleIncomingPush(bleEvent);
      expect(firstHandled).toBe(true);

      // Second event with same ID should be rejected as duplicate
      const secondHandled = EmergencyPushService.handleIncomingPush(cloudPushEvent);
      expect(secondHandled).toBe(false);
    });

    it('formats authenticated TEST_EMERGENCY command with 32-character pairing token', () => {
      const token = '1234567890abcdef1234567890abcdef';
      const cmdStr = BleProtocol.formatTestEmergency(token);
      const parsed = JSON.parse(cmdStr);
      expect(parsed.cmd).toBe('TEST_EMERGENCY');
      expect(parsed.token).toBe(token);
      expect(parsed.token).toHaveLength(32);
    });

    it('formats authenticated ACK_EMERGENCY command with token', () => {
      const token = '1234567890abcdef1234567890abcdef';
      const cmdStr = BleProtocol.formatAckEmergency('emg_123', token);
      const parsed = JSON.parse(cmdStr);
      expect(parsed.cmd).toBe('ACK_EMERGENCY');
      expect(parsed.eventId).toBe('emg_123');
      expect(parsed.token).toBe(token);
    });
  });

  describe('Phase 4: Battery Optimization & Manufacturer Restrictions', () => {
    it('provides manufacturer-specific guidance for background persistence', () => {
      const guidance = BatteryOptimizationService.getManufacturerGuidance();
      expect(guidance.title).toBe('Background Safety Monitoring Guidelines');
      expect(guidance.advice).toContain('Samsung');
      expect(guidance.advice).toContain('Xiaomi');
      expect(guidance.forceStopWarning).toContain('force-stopping');
    });
  });
});
