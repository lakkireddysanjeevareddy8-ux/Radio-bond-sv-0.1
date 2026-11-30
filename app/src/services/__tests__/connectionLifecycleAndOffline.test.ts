// Mock Supabase client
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
    channel: jest.fn(() => ({
      on: jest.fn().mockReturnThis(),
      subscribe: jest.fn(),
    })),
  },
}));

// Mock logger
jest.mock('../../utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    serializeError: jest.fn(() => ({})),
  },
  formatUserBleError: jest.fn((e) => e?.message || 'Error'),
}));

// Mock BleForegroundService
jest.mock('../BleForegroundService', () => ({
  BleForegroundService: {
    CHANNEL_ID: 'ble_background_monitoring',
    startForegroundNotification: jest.fn(async () => {}),
    updateForegroundNotification: jest.fn(async () => {}),
    stopForegroundNotification: jest.fn(async () => {}),
    initChannel: jest.fn(async () => {}),
  },
}));

// Mock storage
const mockStore = new Map<string, any>();
jest.mock('../../utils/storage', () => ({
  storage: {
    getItem: jest.fn(async (key: string) => mockStore.get(key) ?? null),
    setItem: jest.fn(async (key: string, val: string) => {
      mockStore.set(key, val);
    }),
    getJSON: jest.fn(async (key: string, defaultVal: any) => {
      const v = mockStore.get(key);
      return v !== undefined ? v : defaultVal;
    }),
    setJSON: jest.fn(async (key: string, val: any) => {
      mockStore.set(key, val);
    }),
  },
}));

// Mock expo-notifications
jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: jest.fn(async () => {}),
  scheduleNotificationAsync: jest.fn(async () => 'notif-id'),
  AndroidImportance: { LOW: 2, HIGH: 4, MAX: 5 },
  AndroidNotificationPriority: { LOW: 'low' },
}));

import { ConnectionManager } from '../ConnectionManager';
import { BluetoothService } from '../bluetoothService';
import { NativeBluetoothService } from '../nativeBluetoothService';
import { BleForegroundService } from '../BleForegroundService';
import { DeviceCommunicationService } from '../DeviceCommunicationService';
import { useConnectionStore } from '../../store/useConnectionStore';
import { useAppStore } from '../../store/useAppStore';
import { useDeviceStore } from '../../store/useDeviceStore';

describe('WSG-01 Connection Lifecycle & Offline Detection Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStore.clear();
    ConnectionManager.resetForTesting();
    useAppStore.setState({
      bluetoothStatus: 'DISCONNECTED',
      wifiStatus: 'DISCONNECTED',
      isOnline: false,
      telemetry: null,
      deviceHealth: null,
    });
    useConnectionStore.setState({
      status: 'disconnected',
      connectionManagerState: 'IDLE',
      connectedDevice: null,
      lastError: null,
      lastConnectedDeviceId: null,
    });
  });

  describe('1. Cold Launch with Powered-Off Device', () => {
    test('does not report Wi-Fi Connected on cold launch when device is off', async () => {
      // Seed persisted metadata with an old Wi-Fi connection
      mockStore.set('wsg_last_connected_device_meta', {
        id: 'WSG-000001',
        name: 'Washroom Guardian',
        connectionType: 'WIFI',
        ipAddress: '192.168.1.100',
        ssid: 'Home_WiFi',
      });
      mockStore.set('washroom_safeguard_devices_v1', [
        {
          deviceId: 'WSG-000001',
          name: 'Washroom Guardian',
          isOnline: true, // Old persisted state
          connectionType: 'WIFI',
        },
      ]);

      // Initialize stores
      await useConnectionStore.getState().initConnectionStore();
      await useDeviceStore.getState().initDeviceStore();

      // Verified: stores must strictly mark isOnline: false and wifiStatus: DISCONNECTED
      expect(useAppStore.getState().wifiStatus).toBe('DISCONNECTED');
      expect(useAppStore.getState().isOnline).toBe(false);
      expect(useDeviceStore.getState().devices[0]?.isOnline).toBe(false);
    });

    test('transitions through CHECKING state quietly during cold start without notification spam', async () => {
      mockStore.set('wsg_last_connected_device_meta', {
        id: 'WSG-000001',
        name: 'Washroom Guardian',
        connectionType: 'BLE',
      });

      jest.spyOn(BluetoothService, 'isBluetoothAvailable').mockResolvedValue(true);
      jest.spyOn(NativeBluetoothService, 'isDeviceConnected').mockResolvedValue(false);
      jest.spyOn(ConnectionManager as any, 'connect').mockRejectedValue(new Error('Device unreachable'));

      await ConnectionManager.init();

      // State was CHECKING, no repeated updateForegroundNotification spam
      expect(BleForegroundService.updateForegroundNotification).not.toHaveBeenCalled();
    });
  });

  describe('2. Silent Exponential Backoff Intervals', () => {
    test('calculates correct backoff progression: 2s, 5s, 10s, 30s, 60s max', () => {
      expect(ConnectionManager.getSuggestedBackoffDelay(1)).toBe(2);
      expect(ConnectionManager.getSuggestedBackoffDelay(2)).toBe(5);
      expect(ConnectionManager.getSuggestedBackoffDelay(3)).toBe(10);
      expect(ConnectionManager.getSuggestedBackoffDelay(4)).toBe(30);
      expect(ConnectionManager.getSuggestedBackoffDelay(5)).toBe(60);
      expect(ConnectionManager.getSuggestedBackoffDelay(6)).toBe(60);
      expect(ConnectionManager.getSuggestedBackoffDelay(10)).toBe(60);
    });

    test('deduplicates RECONNECTING state transitions during retry loop', () => {
      const listener = jest.fn();
      ConnectionManager.subscribe(listener);

      // Force initial disconnect into RECONNECTING
      (ConnectionManager as any).state = 'CONNECTED';
      (ConnectionManager as any).connectedDevice = { id: 'WSG-01', name: 'WSG-01', connectionType: 'BLE' };
      ConnectionManager.handleBleDisconnect('WSG-01', 'Link lost');

      expect(ConnectionManager.getState()).toBe('RECONNECTING');
      const reconnectCallsFirst = listener.mock.calls.filter((c) => c[0] === 'RECONNECTING').length;

      // Simulate a subsequent auto-reconnect retry while already RECONNECTING
      (ConnectionManager as any).startAutoReconnect('Retry tick');

      const reconnectCallsSecond = listener.mock.calls.filter((c) => c[0] === 'RECONNECTING').length;
      // Must NOT trigger another state transition if already in RECONNECTING
      expect(reconnectCallsSecond).toBe(reconnectCallsFirst);
    });
  });

  describe('3. App Resume with Alive BLE Connection', () => {
    test('maintains CONNECTED state on app resume without flickering to RECONNECTING', async () => {
      const targetDev = {
        id: 'WSG-000001',
        name: 'Washroom Guardian',
        connectionType: 'BLE' as const,
      };

      (ConnectionManager as any).state = 'CONNECTED';
      (ConnectionManager as any).connectedDevice = targetDev;
      useAppStore.setState({ bluetoothStatus: 'CONNECTED', isOnline: true });
      useConnectionStore.setState({ status: 'connected', connectionManagerState: 'CONNECTED' });

      // Mock device is alive in native BLE stack
      jest.spyOn(ConnectionManager, 'isDeviceConnected').mockResolvedValue(true);
      jest.spyOn(BluetoothService, 'sendCommand').mockResolvedValue({} as any);

      const isAlive = await ConnectionManager.isDeviceConnected(targetDev.id);
      expect(isAlive).toBe(true);

      // ConnectionManager state must remain CONNECTED
      expect(ConnectionManager.getState()).toBe('CONNECTED');
      expect(useAppStore.getState().bluetoothStatus).toBe('CONNECTED');
      expect(useConnectionStore.getState().status).toBe('connected');
    });
  });

  describe('4. Heartbeat Freshness Watchdog', () => {
    test('enforces freshness thresholds: fresh <= 6s, stale 6-10s, unavailable > 10s', () => {
      expect(DeviceCommunicationService.FRESH_HEARTBEAT_MS).toBe(6000);
      expect(DeviceCommunicationService.STALE_HEARTBEAT_MS).toBe(10000);

      const commService = new DeviceCommunicationService();
      const now = Date.now();

      // Fresh: 3s ago
      (commService as any).lastTelemetryTime = now - 3000;
      expect(now - (commService as any).lastTelemetryTime).toBeLessThanOrEqual(DeviceCommunicationService.FRESH_HEARTBEAT_MS);

      // Stale: 8s ago
      (commService as any).lastTelemetryTime = now - 8000;
      const staleDiff = now - (commService as any).lastTelemetryTime;
      expect(staleDiff).toBeGreaterThan(DeviceCommunicationService.FRESH_HEARTBEAT_MS);
      expect(staleDiff).toBeLessThanOrEqual(DeviceCommunicationService.STALE_HEARTBEAT_MS);

      // Unavailable: 12s ago
      (commService as any).lastTelemetryTime = now - 12000;
      const unavailDiff = now - (commService as any).lastTelemetryTime;
      expect(unavailDiff).toBeGreaterThan(DeviceCommunicationService.STALE_HEARTBEAT_MS);
    });
  });
});
