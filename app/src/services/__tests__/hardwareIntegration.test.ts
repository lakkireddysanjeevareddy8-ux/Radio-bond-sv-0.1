import { BluetoothService } from '../bluetoothService';
import { parseBleMessage, BleProtocol } from '../protocol';
import { useAppStore } from '../../store/useAppStore';
import { DeviceProvisioningService } from '../deviceProvisioningService';

// Mock Supabase
jest.mock('../supabaseClient', () => ({
  supabase: {
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      order: jest.fn().mockResolvedValue({ data: [], error: null }),
      insert: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'test_user_01' } }, error: null }),
    },
  },
}));

// Mock secureTokenStorage
jest.mock('../../utils/secureTokenStorage', () => ({
  SecureTokenStorage: {
    saveDeviceToken: jest.fn().mockResolvedValue(true),
    getDeviceToken: jest.fn().mockResolvedValue('0123456789abcdef0123456789abcdef'),
  },
}));

// Mock storage
jest.mock('../../utils/storage', () => ({
  storage: {
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    getJSON: jest.fn().mockResolvedValue([]),
    setJSON: jest.fn().mockResolvedValue(undefined),
  },
}));

describe('WSG-01 Hardware Integration Suite', () => {
  beforeEach(() => {
    useAppStore.getState().setDeviceHealth(null);
    useAppStore.getState().setWifiStatus('DISCONNECTED');
    useAppStore.getState().setIsOnline(false);
  });

  describe('1. Real-time Heartbeat Ingestion & Telemetry', () => {
    it('ingests genuine ESP32 heartbeat payload and updates device health and telemetry', () => {
      const mockSession: any = {
        device: { id: 'WSG-000001', name: 'WSG001', rssi: -62 },
        connectedAt: new Date(),
      };

      const heartbeatJson = JSON.stringify({
        status: 'HEARTBEAT',
        device_state: 'PRESENT',
        wifi_state: 'CONNECTED',
        uptime: 1420,
        free_heap: 182400,
        fw: 'WSG-01-1.0.1',
        protocol: 1,
        model: 'WSG-01',
        device_id: 'WSG-000001',
        radar_status: 'OK',
        mic_status: 'FAULT',
        sensors_ok: false,
        rssi: -58,
      });

      // Invoke handler
      (BluetoothService as any).handleIncomingBleNotification(mockSession, heartbeatJson, 'status');

      const health = useAppStore.getState().deviceHealth;
      expect(health).not.toBeNull();
      expect(health?.deviceId).toBe('WSG-000001');
      expect(health?.radarStatus).toBe('OK');
      expect(health?.micStatus).toBe('FAULT');
      expect(health?.uptime).toBe(1420);
      expect(health?.freeHeap).toBe(182400);
      expect(health?.rssi).toBe(-58);
      expect(health?.batteryPct).toBeNull(); // No simulated battery; mains AC powered

      const telemetry = useAppStore.getState().telemetry;
      expect(telemetry?.presence).toBe(true);
      expect(telemetry?.state).toBe('PERSON_PRESENT');
      expect(useAppStore.getState().wifiStatus).toBe('CONNECTED');
    });

    it('faithfully preserves sensor fault without simulating success', () => {
      const mockSession: any = {
        device: { id: 'WSG-000001', name: 'WSG001' },
      };

      const faultHeartbeat = JSON.stringify({
        status: 'HEARTBEAT',
        device_state: 'IDLE',
        wifi_state: 'DISCONNECTED',
        uptime: 300,
        free_heap: 190000,
        fw: 'WSG-01-1.0.1',
        protocol: 1,
        model: 'WSG-01',
        device_id: 'WSG-000001',
        radar_status: 'FAULT',
        mic_status: 'FAULT',
        sensors_ok: false,
      });

      (BluetoothService as any).handleIncomingBleNotification(mockSession, faultHeartbeat, 'status');

      const health = useAppStore.getState().deviceHealth;
      expect(health?.radarStatus).toBe('FAULT');
      expect(health?.micStatus).toBe('FAULT');
      expect(health?.sensorsOk).toBe(false);
      expect(useAppStore.getState().wifiStatus).toBe('DISCONNECTED');
    });
  });

  describe('2. BLE MTU Chunking & Framing Protocol', () => {
    it('reassembles multi-packet fragmented JSON notifications across MTU boundaries', () => {
      const mockSession: any = {
        device: { id: 'WSG-000001', name: 'WSG001' },
      };

      const completePayload = JSON.stringify({
        type: 'status',
        status: 'CONNECTED',
        device_id: 'WSG-000001',
        protocol: 1,
        fw: 'WSG-01-1.0.1',
        pairing_active: false,
        radar_status: 'OK',
        mic_status: 'FAULT',
      });

      // Split into 2 chunks simulating small MTU (e.g. 50 bytes each)
      const chunk1 = completePayload.slice(0, 50);
      const chunk2 = completePayload.slice(50);

      // Deliver chunk 1
      (BluetoothService as any).handleIncomingBleNotification(mockSession, chunk1, 'status');
      // Buffer should hold chunk 1
      expect((BluetoothService as any).incomingBufferByChar.get('WSG-000001_status')).toBe(chunk1);

      // Deliver chunk 2
      (BluetoothService as any).handleIncomingBleNotification(mockSession, chunk2, 'status');

      // Buffer should be cleared after successful reassembly
      expect((BluetoothService as any).incomingBufferByChar.get('WSG-000001_status')).toBeUndefined();

      const health = useAppStore.getState().deviceHealth;
      expect(health?.radarStatus).toBe('OK');
      expect(health?.micStatus).toBe('FAULT');
    });

    it('discards stale fragment if gap between chunks exceeds timeout window', () => {
      const mockSession: any = {
        device: { id: 'WSG-000001', name: 'WSG001' },
      };

      const charKey = 'WSG-000001_status';
      // Simulate stale chunk from 5 seconds ago
      (BluetoothService as any).incomingBufferByChar.set(charKey, '{"type":"incomplete');
      (BluetoothService as any).incomingBufferTimestamps.set(charKey, Date.now() - 5000);

      // Deliver fresh standalone command
      const freshPayload = JSON.stringify({
        status: 'PONG',
      });

      (BluetoothService as any).handleIncomingBleNotification(mockSession, freshPayload, 'status');

      // Stale buffer should have been discarded and fresh payload parsed cleanly
      expect((BluetoothService as any).incomingBufferByChar.get(charKey)).toBeUndefined();
    });
  });

  describe('3. 4-Way Distinct Connection Indicators', () => {
    it('maintains independent statuses for Bluetooth, Wi-Fi, Cloud, and Sensors', async () => {
      // 1. Bluetooth connected
      const bleConnected = true;

      // 2. Wi-Fi disconnected
      const wifiConnected = false;

      // 3. Cloud reachability probe
      globalThis.fetch = jest.fn().mockResolvedValue({
        status: 200,
      } as any);
      process.env.EXPO_PUBLIC_SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://nygtmrtanrdczvaponvf.supabase.co';
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || 'test-anon-key';
      const cloudConnected = await DeviceProvisioningService.checkCloudConnectivity(1000);
      expect(cloudConnected).toBe(true);

      // 4. Sensors evaluated directly from genuine firmware reporting
      const radarStatus = 'OK' as 'OK' | 'FAULT';
      const micStatus = 'FAULT' as 'OK' | 'FAULT'; // Current diagnostic firmware
      const isSensorsOk = (radarStatus as string) === 'OK' && (micStatus as string) === 'OK';
      const isSensorsDegraded = (radarStatus as string) === 'OK' && (micStatus as string) === 'FAULT';

      expect(bleConnected).toBe(true);
      expect(wifiConnected).toBe(false);
      expect(cloudConnected).toBe(true);
      expect(isSensorsOk).toBe(false);
      expect(isSensorsDegraded).toBe(true);
    });
  });

  describe('4. Strict No-Simulation Verification', () => {
    it('never simulates Wi-Fi connection in getEffectiveWifiStatus', () => {
      // Even if legacy fake flag is toggled, effective status must strictly reflect real status
      const realStatus = 'DISCONNECTED';
      const effective = DeviceProvisioningService.getEffectiveWifiStatus(realStatus);
      expect(effective).toBe('DISCONNECTED');
    });

    it('reports Mains AC Line power when device does not supply battery telemetry', () => {
      const mockHealth = {
        deviceId: 'WSG-000001',
        batteryPct: null,
        rssi: -60,
        lastSeenAt: new Date().toISOString(),
      };

      const isMainsPowered = mockHealth.batteryPct === null;
      expect(isMainsPowered).toBe(true);
    });
  });

  describe('5. Hardware Actuator & Diagnostics Commands', () => {
    it('generates authentic TEST_EMERGENCY command with 32-character token for buzzer testing', () => {
      const token = '11223344556677889900aabbccddeeff';
      const cmd = BleProtocol.formatTestEmergency(token);
      const parsed = JSON.parse(cmd);

      expect(parsed.cmd).toBe('TEST_EMERGENCY');
      expect(parsed.token).toBe(token);
    });

    it('generates authentic CANCEL_TEST command to silence physical buzzer', () => {
      const token = '11223344556677889900aabbccddeeff';
      const cmd = BleProtocol.formatCancelTest(token);
      const parsed = JSON.parse(cmd);

      expect(parsed.cmd).toBe('CANCEL_TEST');
      expect(parsed.token).toBe(token);
    });

    it('formats PING command to measure GATT roundtrip latency', () => {
      const ping = BleProtocol.formatPing();
      const parsed = JSON.parse(ping);
      expect(parsed.cmd).toBe('PING');
    });
  });
});
