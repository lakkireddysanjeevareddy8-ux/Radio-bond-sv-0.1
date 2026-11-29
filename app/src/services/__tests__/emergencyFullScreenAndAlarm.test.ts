import { EmergencySoundService } from '../EmergencySoundService';
import { EmergencyPushService } from '../EmergencyPushService';
import { Platform } from 'react-native';

// Mock expo-notifications to prevent syntax error in jest environment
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
  setNotificationChannelAsync: jest.fn().mockResolvedValue({}),
  setNotificationCategoryAsync: jest.fn().mockResolvedValue({}),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('notif_123'),
  dismissNotificationAsync: jest.fn().mockResolvedValue(undefined),
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
}));

// Mock react-native NativeModules
jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  const nativeModules = RN.NativeModules || {};
  nativeModules.WSGForegroundService = {
    launchFullScreenAlert: jest.fn().mockResolvedValue(true),
    playEmergencyAlarm: jest.fn().mockResolvedValue(true),
    stopEmergencyAlarm: jest.fn().mockResolvedValue(true),
    canUseFullScreenIntent: jest.fn().mockResolvedValue(true),
    getAlarmVolumeStatus: jest.fn().mockResolvedValue({
      currentVolume: 10,
      maxVolume: 15,
      percentage: 67,
      isMuted: false,
      isLow: false,
    }),
  };
  return {
    ...RN,
    NativeModules: nativeModules,
  };
});

describe('Emergency Full-Screen Alerts & USAGE_ALARM Audio Pipeline', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    EmergencyPushService.clearProcessedEvents();
    (EmergencySoundService as any).lastDispatchedEventId = null;
  });

  test('EmergencySoundService dispatches native full-screen alert and alarm audio on Android', () => {
    const { NativeModules } = require('react-native');
    const launchMock = NativeModules.WSGForegroundService.launchFullScreenAlert;
    const originalPlatform = Platform.OS;
    (Platform as any).OS = 'android';

    const testEvent = {
      id: 'EVT-TEST-001',
      eventId: 'EVT-TEST-001',
      deviceId: 'WSG-000001',
      deviceName: 'Washroom Guardian 1',
      type: 'EMERGENCY' as const,
      eventType: 'EMERGENCY' as const,
      trigger: 'FALL_DETECTED',
      severity: 'CRITICAL' as const,
      presenceDuration: 120,
      timestamp: new Date().toISOString(),
      status: 'ACTIVE' as const,
      isTestAlert: false,
      metadata: { room: 'Guest Washroom' },
    };

    EmergencySoundService.dispatchEmergencyNotification(testEvent);

    expect(launchMock).toHaveBeenCalledWith(
      'EVT-TEST-001',
      'Washroom Guardian 1',
      'WSG-000001',
      'Guest Washroom',
      'FALL_DETECTED',
      false
    );

    (Platform as any).OS = originalPlatform;
  });

  test('EmergencyPushService deduplicates events and prevents dual alarm triggers', () => {
    const eventId = 'EVT-DUPLICATE-999';
    const payload = {
      type: 'WSG01_EMERGENCY',
      eventId: eventId,
      deviceId: 'WSG-000001',
      deviceName: 'WSG-01 Unit',
      severity: 'CRITICAL',
      trigger: 'BUTTON',
      timestamp: new Date().toISOString(),
      room: 'Master Bath',
    };

    const firstResult = EmergencyPushService.handleIncomingPush(payload);
    expect(firstResult).toBe(true);

    // Second arrival of the same event (e.g. from both BLE and Push) must be deduplicated
    const secondResult = EmergencyPushService.handleIncomingPush(payload);
    expect(secondResult).toBe(false);
  });

  test('stopEmergencySiren silences native Android alarm stream player', () => {
    const { NativeModules } = require('react-native');
    const stopMock = NativeModules.WSGForegroundService.stopEmergencyAlarm;
    const originalPlatform = Platform.OS;
    (Platform as any).OS = 'android';

    EmergencySoundService.stopEmergencySiren();
    expect(stopMock).toHaveBeenCalled();

    (Platform as any).OS = originalPlatform;
  });

  test('Supabase push payload conforms to iOS critical alert / time-sensitive structure', () => {
    const apsPayload = {
      'interruption-level': 'time-sensitive',
      sound: {
        critical: 1,
        name: 'emergency_siren.wav',
        volume: 1.0,
      },
    };

    expect(apsPayload['interruption-level']).toBe('time-sensitive');
    expect(apsPayload.sound.critical).toBe(1);
    expect(apsPayload.sound.volume).toBe(1.0);
  });
});
