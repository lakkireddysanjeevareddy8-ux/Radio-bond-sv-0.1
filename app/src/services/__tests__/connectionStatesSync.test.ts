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
  },
}));

import { useAppStore } from '../../store/useAppStore';
import { useConnectionStore } from '../../store/useConnectionStore';
import { useDeviceStore } from '../../store/useDeviceStore';
import { BluetoothService } from '../bluetoothService';
import { DeviceProvisioningService } from '../deviceProvisioningService';

describe('Connection States Synchronization & Single Source of Truth Test Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAppStore.setState({
      bluetoothStatus: 'DISCONNECTED',
      wifiStatus: 'DISCONNECTED',
      supabaseStatus: 'DISCONNECTED',
      esp32CloudStatus: 'DISCONNECTED',
      cloudStatus: 'DISCONNECTED',
      radarStatus: 'OK',
      micStatus: 'FAULT',
      voiceInferenceStatus: 'DISABLED',
      isOnline: false,
      telemetry: null,
      deviceHealth: null,
    });
    useConnectionStore.setState({
      status: 'disconnected',
      connectedDevice: null,
    });
  });

  describe('1. Single Source of Truth & Independent States', () => {
    test('maintains independent states: Wi-Fi connection does NOT mark Cloud as connected', () => {
      // Set Wi-Fi connected on ESP32
      useAppStore.getState().setWifiStatus('CONNECTED');

      expect(useAppStore.getState().wifiStatus).toBe('CONNECTED');
      // Cloud must remain DISCONNECTED - never assumed merely because Wi-Fi is connected!
      expect(useAppStore.getState().cloudStatus).toBe('DISCONNECTED');
      expect(useAppStore.getState().supabaseStatus).toBe('DISCONNECTED');
      expect(useAppStore.getState().esp32CloudStatus).toBe('DISCONNECTED');
    });

    test('cloudStatus and supabaseStatus update consistently via refreshCloudConnectivity', async () => {
      jest.spyOn(DeviceProvisioningService, 'checkCloudConnectivity').mockResolvedValueOnce(true);

      const ok = await useAppStore.getState().refreshCloudConnectivity();
      expect(ok).toBe(true);
      expect(useAppStore.getState().supabaseStatus).toBe('CONNECTED');
      expect(useAppStore.getState().cloudStatus).toBe('CONNECTED');

      // Now simulate backend unreachable
      jest.spyOn(DeviceProvisioningService, 'checkCloudConnectivity').mockResolvedValueOnce(false);
      const failed = await useAppStore.getState().refreshCloudConnectivity();
      expect(failed).toBe(false);
      expect(useAppStore.getState().supabaseStatus).toBe('DISCONNECTED');
      expect(useAppStore.getState().cloudStatus).toBe('DISCONNECTED');
    });

    test('separates microphone hardware capture health from voice inference status', () => {
      useAppStore.getState().setMicStatus('OK');
      useAppStore.getState().setVoiceInferenceStatus('DISABLED');

      const state = useAppStore.getState();
      expect(state.micStatus).toBe('OK');
      expect(state.voiceInferenceStatus).toBe('DISABLED');
    });
  });

  describe('2. Metadata Ingestion and Preservation Across Heartbeats', () => {
    test('extracts SSID, IP, logical ID, and MAC from status message and preserves them across heartbeats', () => {
      const mockSession: any = {
        device: { id: '24:6F:28:AB:CD:EF', name: 'WSG001', rssi: -62 },
      };

      // Set initial connected device in connectionStore
      useConnectionStore.getState().setConnected({
        id: '24:6F:28:AB:CD:EF',
        name: 'WSG001',
        connectionType: 'BLE',
      });

      // 1. Hardware publishes full Wi-Fi status notification
      (BluetoothService as any).handleIncomingBleNotification(
        mockSession,
        JSON.stringify({
          type: 'status',
          status: 'CONNECTED',
          model: 'WSG-01',
          protocol: 1,
          fw: 'WSG-01-1.0.1',
          device_id: 'WSG-000001',
          radar_status: 'OK',
          mic_status: 'FAULT',
          ssid: 'MyHome_2.4G',
          ip: '192.168.1.188',
          saved: 'true',
          saved_ssid: 'MyHome_2.4G',
        }),
        'status'
      );

      // Verify ingested metadata
      const healthAfterStatus = useAppStore.getState().deviceHealth;
      expect(healthAfterStatus?.ssid).toBe('MyHome_2.4G');
      expect(healthAfterStatus?.ipAddress).toBe('192.168.1.188');
      expect(healthAfterStatus?.logicalDeviceId).toBe('WSG-000001');
      expect(healthAfterStatus?.macAddress).toBe('24:6F:28:AB:CD:EF');
      expect(healthAfterStatus?.fw).toBe('WSG-01-1.0.1');

      const connAfterStatus = useConnectionStore.getState().connectedDevice;
      expect(connAfterStatus?.ssid).toBe('MyHome_2.4G');
      expect(connAfterStatus?.ipAddress).toBe('192.168.1.188');
      expect(connAfterStatus?.logicalDeviceId).toBe('WSG-000001');
      expect(connAfterStatus?.macAddress).toBe('24:6F:28:AB:CD:EF');

      // 2. Subsequent routine heartbeat arrives (which omits SSID and IP to keep packet small)
      (BluetoothService as any).handleIncomingBleNotification(
        mockSession,
        JSON.stringify({
          status: 'HEARTBEAT',
          device_state: 'PRESENT',
          wifi_state: 'CONNECTED',
          uptime: 145,
          free_heap: 185200,
          fw: 'WSG-01-1.0.1',
          protocol: 1,
          model: 'WSG-01',
          device_id: 'WSG-000001',
          radar_status: 'OK',
          mic_status: 'FAULT',
          sensors_ok: false,
          rssi: -58,
        }),
        'status'
      );

      // Verify that SSID and IP are PRESERVED and NOT wiped out by heartbeat!
      const healthAfterHeartbeat = useAppStore.getState().deviceHealth;
      expect(healthAfterHeartbeat?.ssid).toBe('MyHome_2.4G');
      expect(healthAfterHeartbeat?.ipAddress).toBe('192.168.1.188');
      expect(healthAfterHeartbeat?.logicalDeviceId).toBe('WSG-000001');
      expect(healthAfterHeartbeat?.macAddress).toBe('24:6F:28:AB:CD:EF');
      expect(healthAfterHeartbeat?.uptime).toBe(145);
      expect(healthAfterHeartbeat?.radarStatus).toBe('OK');
      expect(healthAfterHeartbeat?.micStatus).toBe('FAULT');

      const connAfterHeartbeat = useConnectionStore.getState().connectedDevice;
      expect(connAfterHeartbeat?.ssid).toBe('MyHome_2.4G');
      expect(connAfterHeartbeat?.ipAddress).toBe('192.168.1.188');
      expect(connAfterHeartbeat?.logicalDeviceId).toBe('WSG-000001');
    });

    test('distinguishes logical device ID from Bluetooth MAC address', () => {
      useConnectionStore.getState().setConnected({
        id: '24:6F:28:11:22:33', // Bluetooth MAC
        name: 'WSG001',
        connectionType: 'BLE',
        logicalDeviceId: 'WSG-000001', // Logical Device ID
        macAddress: '24:6F:28:11:22:33',
      });

      const conn = useConnectionStore.getState().connectedDevice;
      expect(conn?.logicalDeviceId).toBe('WSG-000001');
      expect(conn?.macAddress).toBe('24:6F:28:11:22:33');
      expect(conn?.logicalDeviceId).not.toBe(conn?.macAddress);
    });
  });

  describe('3. Live Radar Presence, Motion and Staleness Detection', () => {
    test('updates live presence and stillness duration from telemetry', () => {
      useAppStore.getState().setTelemetry({
        deviceId: 'WSG-000001',
        timestamp: new Date().toISOString(),
        presence: true,
        movement: false,
        stillnessSeconds: 42,
        state: 'PERSON_PRESENT',
        voiceDetected: false,
        wifiRSSI: -55,
        uptime: 200,
        firmwareVersion: 'WSG-01-1.0.1',
      });

      const telemetry = useAppStore.getState().telemetry;
      expect(telemetry?.presence).toBe(true);
      expect(telemetry?.movement).toBe(false);
      expect(telemetry?.stillnessSeconds).toBe(42);

      const isStale = Date.now() - new Date(telemetry!.timestamp).getTime() > 30000;
      expect(isStale).toBe(false);
    });

    test('flags sensor data as stale when timestamp is older than 30 seconds', () => {
      const oldTimestamp = new Date(Date.now() - 35000).toISOString();
      useAppStore.getState().setTelemetry({
        deviceId: 'WSG-000001',
        timestamp: oldTimestamp,
        presence: true,
        movement: true,
        stillnessSeconds: 0,
        state: 'PERSON_PRESENT',
        voiceDetected: false,
        wifiRSSI: -55,
        uptime: 100,
        firmwareVersion: 'WSG-01-1.0.1',
      });

      const telemetry = useAppStore.getState().telemetry;
      const isStale = Date.now() - new Date(telemetry!.timestamp).getTime() > 30000;
      expect(isStale).toBe(true);
    });
  });
});
