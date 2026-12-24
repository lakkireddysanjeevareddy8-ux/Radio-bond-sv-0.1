jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'owner-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({ data: null, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    channel: jest.fn(() => ({
      on: jest.fn().mockReturnThis(),
      subscribe: jest.fn(),
    })),
  },
}));

import { AppState } from 'react-native';
import { ConnectionManager } from '../ConnectionManager';
import { BluetoothService, ConnectedBleSession } from '../bluetoothService';
import { DeviceProvisioningService } from '../deviceProvisioningService';
import { Esp32Service } from '../esp32Service';
import { WifiService } from '../wifiService';
import { DeviceCommunicationService } from '../DeviceCommunicationService';
import { useAppStore } from '../../store/useAppStore';
import { useConnectionStore } from '../../store/useConnectionStore';
import { useDeviceStore } from '../../store/useDeviceStore';
import { SecureTokenStorage } from '../../utils/secureTokenStorage';

const fs = require('fs');
const path = require('path');
const { registerWSGForegroundPackage } = require('../../../plugins/withWSGForegroundService');

describe('Phase 5: Industrial-Grade BLE, Wi-Fi & Cloud Connectivity Reliability', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    ConnectionManager.resetForTesting();
    useAppStore.setState({
      hardwareMode: 'REAL_HARDWARE',
      bluetoothStatus: 'DISCONNECTED',
      wifiStatus: 'DISCONNECTED',
      supabaseStatus: 'DISCONNECTED',
      esp32CloudStatus: 'DISCONNECTED',
      cloudStatus: 'DISCONNECTED',
      radarStatus: 'OK',
      micStatus: 'OK',
      isOnline: false,
      deviceNotResponding: false,
      deviceHealth: null,
      telemetry: null,
      activeEmergency: null,
    });
    useConnectionStore.setState({
      status: 'disconnected',
      connectionManagerState: 'IDLE',
      connectedDevice: null,
      lastError: null,
      lastConnectedDeviceId: null,
    });
    useDeviceStore.setState({
      devices: [],
      activeDeviceId: null,
    });
  });

  test('1. Bounded jittered backoff respects ceiling bounds and avoids unjittered lockstep', () => {
    const mockRand = jest.spyOn(Math, 'random');
    mockRand.mockReturnValue(0.999999);
    const minMs = ConnectionManager.getJitteredBackoffDelayMs(3); // base 4000ms
    expect(minMs).toBeGreaterThanOrEqual(3199);
    expect(minMs).toBeLessThanOrEqual(4000);

    mockRand.mockReturnValue(0);
    const maxMs = ConnectionManager.getJitteredBackoffDelayMs(3);
    expect(maxMs).toBe(4000);

    expect(ConnectionManager.getJitteredBackoffDelayMs(10)).toBeLessThanOrEqual(30000);
  });

  test('2. Concurrent connect supersession prevents stale device A callback from corrupting device B', async () => {
    jest.spyOn(BluetoothService, 'isBluetoothAvailable').mockResolvedValue(true);
    jest.spyOn(BluetoothService, 'ensureSessionAndMonitoring').mockResolvedValue(null as any);
    jest.spyOn(BluetoothService, 'startDeviceEventMonitoring').mockReturnValue(() => {});
    jest.spyOn(ConnectionManager, 'cancelDeviceConnection').mockResolvedValue();

    let resolveDevA!: (val: any) => void;
    const devAPromise = new Promise((r) => {
      resolveDevA = r;
    });

    const sessionB: ConnectedBleSession = {
      device: { id: 'WSG-B', name: 'WSG-01 Bath B', rssi: -52, rawDevice: { id: 'WSG-B' }, product: { id: 'wsg-01', name: 'WSG-01', model: 'WSG-01' } as any, isNative: false },
      server: { connected: true, disconnect: jest.fn() },
      service: {},
      provisionChar: { uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8', writeValue: jest.fn(), readValue: jest.fn() },
      connectedAt: new Date(),
      isNative: false,
    };

    jest.spyOn(BluetoothService, 'connectGatt').mockImplementation(async (dev: any) => {
      if (dev.id === 'WSG-A') return (await devAPromise) as any;
      return sessionB;
    });

    const pA = ConnectionManager.connect({ id: 'WSG-A', name: 'Bath A', rawDevice: { id: 'WSG-A', gatt: {} }, isNative: false } as any);
    await new Promise((r) => setTimeout(r, 10));
    const pB = ConnectionManager.connect({ id: 'WSG-B', name: 'Bath B', rawDevice: { id: 'WSG-B', gatt: {} }, isNative: false } as any);

    const resB = await pB;
    expect(resB.device.id).toBe('WSG-B');

    // Now resolve stale handshake A late -> MUST NOT hijack activeSession/connectedDevice
    const disconnectSpy = jest.spyOn(BluetoothService, 'disconnect').mockImplementation(() => {});
    resolveDevA({ ...sessionB, device: { ...sessionB.device, id: 'WSG-A' } });
    await expect(pA).rejects.toThrow('CONNECTION_SUPERSEDED');
    expect(ConnectionManager.getConnectedDevice()?.id).toBe('WSG-B');
    expect(disconnectSpy).toHaveBeenCalled();

    // Stale disconnect event for WSG-A must NOT drop WSG-B
    ConnectionManager.handleBleDisconnect('WSG-A', 'Old handle dropped');
    expect(ConnectionManager.getState()).toBe('CONNECTED');
  });

  test('3. Account switch cleanly tears down BLE session and wipes cached device metadata', async () => {
    const disconnectSpy = jest.spyOn(BluetoothService, 'disconnect').mockImplementation(() => {});
    jest.spyOn(BluetoothService, 'isBluetoothAvailable').mockResolvedValue(true);
    jest.spyOn(BluetoothService, 'ensureSessionAndMonitoring').mockResolvedValue(null as any);
    jest.spyOn(BluetoothService, 'startDeviceEventMonitoring').mockReturnValue(() => {});

    const session: ConnectedBleSession = {
      device: { id: 'WSG-OWNED-1', name: 'Master WSG', rssi: -50, rawDevice: { id: 'WSG-OWNED-1', gatt: {} }, product: { id: 'wsg-01', model: 'WSG-01' } as any, isNative: false },
      server: { connected: true, disconnect: jest.fn() },
      service: {},
      provisionChar: { uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8', writeValue: jest.fn(), readValue: jest.fn() },
      connectedAt: new Date(),
      isNative: false,
    };
    jest.spyOn(BluetoothService, 'connectGatt').mockResolvedValue(session);

    await ConnectionManager.connect({ id: 'WSG-OWNED-1', name: 'Master WSG', rawDevice: { id: 'WSG-OWNED-1', gatt: {} } } as any);
    expect(ConnectionManager.getState()).toBe('CONNECTED');

    await ConnectionManager.resetForAccountSwitch('Switched user account');
    expect(ConnectionManager.getState()).toBe('IDLE');
    expect(ConnectionManager.getActiveSession()).toBeNull();
    expect(ConnectionManager.getConnectedDevice()).toBeNull();
    expect(useConnectionStore.getState().lastConnectedDeviceId).toBeNull();
    expect(disconnectSpy).toHaveBeenCalled();
  });

  test('4. Phone internet active does NOT mark gadget online/ready; Esp32Service and WifiService reject fake status', async () => {
    useAppStore.getState().setSupabaseStatus('CONNECTED');
    const diag = ConnectionManager.getDiagnostics();
    expect(diag.phoneInternetState).toBe('connected');
    expect(diag.bleState).toBe('disconnected');
    expect(diag.monitoringReadiness).not.toBe('ready');

    // Esp32Service MUST throw on unreachable IP instead of fabricating status: 'ONLINE'
    (globalThis as any).fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(Esp32Service.verifyDeviceOverNetwork('192.168.1.99', 500)).rejects.toThrow('Unable to reach device');

    // WifiService MUST NOT return fake router SSIDs in REAL_HARDWARE mode when no BLE/bridge exists
    const origFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = jest.fn().mockRejectedValue(new Error('no bridge'));
    jest.spyOn(WifiService, 'checkDeviceWifiEnabled').mockResolvedValue(true);
    jest.spyOn(WifiService, 'requestPermissions').mockResolvedValue('GRANTED');
    const nets = await WifiService.scanWifiNetworks(null);
    expect(nets).toEqual([]);
    (globalThis as any).fetch = origFetch;
  });

  test('5. Fragmented & malformed BLE packets do not break stream parsing; emergency queue preempts GET_STATUS', async () => {
    const writes: string[] = [];
    let releaseFirst!: () => void;
    let firstStarted = false;

    const statusListeners: Array<(data: Uint8Array) => void> = [];
    const session: ConnectedBleSession = {
      device: { id: 'WSG-FRAG', name: 'WSG-01', rssi: -58, rawDevice: { id: 'WSG-FRAG', mtu: 247 }, product: { id: 'wsg-01', model: 'WSG-01' } as any, isNative: false },
      server: { connected: true, mtu: 247 },
      service: {},
      provisionChar: {
        uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
        writeValue: jest.fn(),
        writeValueWithResponse: jest.fn(async (data: string | Uint8Array) => {
          const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
          writes.push(JSON.parse(text).cmd);
          if (!firstStarted) {
            firstStarted = true;
            await new Promise<void>((r) => {
              releaseFirst = r;
            });
          }
        }),
        readValue: jest.fn(),
      },
      statusChar: {
        uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a9',
        writeValue: jest.fn(),
        readValue: jest.fn(),
        monitor: (cb: (data: Uint8Array) => void) => {
          statusListeners.push(cb);
          return () => {};
        },
      },
      eventLogChar: {
        uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26aa',
        writeValue: jest.fn(),
        readValue: jest.fn(),
        monitor: () => () => {},
      },
      connectedAt: new Date(),
      isNative: false,
    };

    BluetoothService.setActiveSession(session);
    BluetoothService.startDeviceEventMonitoring(session);

    // 5a. Priority queue: start GET_STATUS (locks queue), queue another GET_STATUS AND TEST_EMERGENCY -> TEST_EMERGENCY jumps ahead
    const p1 = BluetoothService.sendCommand(session, { cmd: 'GET_STATUS' });
    const p2 = BluetoothService.sendCommand(session, { cmd: 'PING' });
    const p3 = BluetoothService.sendCommand(session, { cmd: 'TEST_EMERGENCY', token: 'tok-32bytes-12345678901234567890' });

    await new Promise((r) => setTimeout(r, 10));
    releaseFirst();
    await Promise.all([p1, p2, p3]);
    expect(writes).toEqual(['GET_STATUS', 'TEST_EMERGENCY', 'PING']);

    // 5b. Fragmented notification + malformed garbage recovery
    const emitStatus = (s: string) => statusListeners.forEach((cb) => cb(new TextEncoder().encode(s)));
    emitStatus('<<<GARBAGE_BYTES>>>');
    emitStatus('{"status":"CONNECTED","state":"WIFI_CON');
    emitStatus('NECTED","ssid":"HomeWiFi","ip":"192.168.1.42"}');
    expect(useAppStore.getState().wifiStatus).toBe('CONNECTED');
    expect(useConnectionStore.getState().connectedDevice?.ssid ?? useAppStore.getState().deviceHealth?.ssid).toBe('HomeWiFi');

    // 5c. pingDevice rejects cleanly when no PONG reply arrives (never treats GATT write success as PONG)
    await expect(BluetoothService.pingDevice(session, 40)).rejects.toThrow('Firmware did not confirm PING');

    // 5d. pingDevice resolves with measured RTT when PONG actually arrives
    const pingPromise = BluetoothService.pingDevice(session, 500);
    setTimeout(() => emitStatus('{"status":"PONG"}'), 15);
    const pong = await pingPromise;
    expect(pong.ok).toBe(true);
    expect(ConnectionManager.getDiagnostics().lastCommandRttMs).toBeGreaterThanOrEqual(0);
  });

  test('6. Caregiver read-only isolation blocks Wi-Fi provisioning & duplicate provisioning throws cleanly', async () => {
    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'WSG-SHARED-01',
          name: 'Mom Washroom',
          model: 'WSG-01',
          room: 'Guest',
          sensor: 'LD2410C',
          connectionType: 'WIFI',
          isOnline: true,
          lastSeen: 'Now',
          isShared: true,
          userRole: 'SHARED_VIEWER',
        },
      ],
      activeDeviceId: 'WSG-SHARED-01',
    });

    const mockSession: ConnectedBleSession = {
      device: { id: 'WSG-SHARED-01', name: 'Mom Washroom', rawDevice: {}, product: { id: 'wsg-01', model: 'WSG-01' } as any, isNative: false },
      server: { connected: true },
      service: {},
      provisionChar: { uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8', writeValueWithResponse: jest.fn(), writeValue: jest.fn(), readValue: jest.fn() },
      connectedAt: new Date(),
      isNative: false,
    };

    await expect(
      DeviceProvisioningService.provisionEsp32(mockSession, { ssid: 'EvilRouter', password: 'secret' })
    ).rejects.toThrow(/Caregiver access is read-only/i);
    await expect(DeviceProvisioningService.forgetWifi(mockSession)).rejects.toThrow(/Caregiver access is read-only/i);

    // Owned device: concurrent duplicate provision attempt must be rejected while first write is in flight
    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'WSG-OWNED-01',
          name: 'Master Bath',
          model: 'WSG-01',
          room: 'Master',
          sensor: 'LD2410C',
          connectionType: 'BLE',
          isOnline: true,
          lastSeen: 'Now',
          isShared: false,
          userRole: 'OWNER',
        },
      ],
      activeDeviceId: 'WSG-OWNED-01',
    });

    let releaseWrite!: () => void;
    const statusCallbacks: Array<(d: Uint8Array) => void> = [];
    const slowSession: ConnectedBleSession = {
      ...mockSession,
      device: { id: 'WSG-OWNED-01', name: 'Master Bath', rawDevice: { id: 'WSG-OWNED-01', mtu: 247 }, product: { id: 'wsg-01', model: 'WSG-01' } as any, isNative: false },
      provisionChar: {
        uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
        writeValueWithResponse: jest.fn(
          () =>
            new Promise<void>((resolve) => {
              releaseWrite = resolve;
            })
        ),
        writeValue: jest.fn(),
        readValue: jest.fn(),
      },
      statusChar: {
        uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a9',
        writeValue: jest.fn(),
        readValue: jest.fn(async () =>
          new TextEncoder().encode('{"status":"CONNECTED","state":"WIFI_CONNECTED","ssid":"HomeWiFi","ip":"192.168.1.50"}')
        ),
        monitor: (cb: (data: Uint8Array) => void) => {
          statusCallbacks.push(cb);
          return () => {};
        },
      },
    };
    jest.spyOn(SecureTokenStorage, 'getDeviceToken').mockResolvedValue('tok-32bytes-12345678901234567890');
    BluetoothService.startDeviceEventMonitoring(slowSession);

    const firstProv = DeviceProvisioningService.provisionEsp32(slowSession, { ssid: 'HomeWiFi', password: 'goodpassword123' });
    await new Promise((r) => setTimeout(r, 15));
    await expect(
      DeviceProvisioningService.provisionEsp32(slowSession, { ssid: 'HomeWiFi', password: 'goodpassword123' })
    ).rejects.toThrow(/already in progress/i);
    releaseWrite?.();
    statusCallbacks.forEach((cb) =>
      cb(new TextEncoder().encode('{"status":"CONNECTED","state":"WIFI_CONNECTED","ssid":"HomeWiFi","ip":"192.168.1.50"}'))
    );
    const provResult = await firstProv;
    expect(provResult.success).toBe(true);
    expect(provResult.ipAddress).toBe('192.168.1.50');
  });

  test('7. Stale cloud heartbeat marks gadget offline/degraded instead of false online, and null marks unknown', () => {
    const comm = new DeviceCommunicationService();

    // Missing timestamp -> unknown
    (comm as any).handleSupabaseHealth({ device_id: 'WSG-CLOUD-1', last_seen_at: null, updated_at: null });
    expect(ConnectionManager.getDiagnostics().gadgetCloudState).toBe('unknown');
    expect(useAppStore.getState().isOnline).toBe(false);

    // 10-minute-old stale row -> disconnected & not online
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    (comm as any).handleSupabaseHealth({ device_id: 'WSG-CLOUD-1', last_seen_at: tenMinAgo, wifi_status: 'CONNECTED' });
    expect(ConnectionManager.getDiagnostics().gadgetCloudState).toBe('disconnected');
    expect(useAppStore.getState().isOnline).toBe(false);
    expect(useAppStore.getState().esp32CloudStatus).toBe('DISCONNECTED');

    // Fresh 10s heartbeat -> connected & online
    const tenSecAgo = new Date(Date.now() - 10 * 1000).toISOString();
    (comm as any).handleSupabaseHealth({ device_id: 'WSG-CLOUD-1', last_seen_at: tenSecAgo, wifi_status: 'CONNECTED', radar_status: 'OK', mic_level: 10 });
    expect(ConnectionManager.getDiagnostics().gadgetCloudState).toBe('connected');
    expect(useAppStore.getState().isOnline).toBe(true);
    expect(useAppStore.getState().esp32CloudStatus).toBe('CONNECTED');
  });

  test('8. Expo config plugin idempotently registers WSGForegroundPackage and Migration 18 enforces unforgeable grants', () => {
    const sampleKt = `package com.sanjuamazing.app
class MainApplication : Application() {
  override val reactNativeHost: ReactNativeHost = ReactNativeHostWrapper(
    this,
    object : DefaultReactNativeHost(this) {
      override fun getPackages(): List<ReactPackage> =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet
        }
    }
  )
}`;
    const onceKt = registerWSGForegroundPackage(sampleKt, 'kt');
    const twiceKt = registerWSGForegroundPackage(onceKt, 'kt');
    expect(onceKt).toContain('add(WSGForegroundPackage())');
    expect(twiceKt).toBe(onceKt);

    const sampleJava = `package com.other.app;
public class MainApplication extends Application {
  protected List<ReactPackage> getPackages() {
    List<ReactPackage> packages = new PackageList(this).getPackages();
    return packages;
  }
}`;
    const onceJava = registerWSGForegroundPackage(sampleJava, 'java');
    const twiceJava = registerWSGForegroundPackage(onceJava, 'java');
    expect(onceJava).toContain('import com.sanjuamazing.app.WSGForegroundPackage;');
    expect(onceJava).toContain('packages.add(new WSGForegroundPackage());');
    expect(twiceJava).toBe(onceJava);

    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/18_phase5_connectivity_and_guard_hardening.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');
    const m18 = fs.readFileSync(path.resolve(repoRoot, 'docs/migrations/18_phase5_connectivity_and_guard_hardening.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.resolve(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');

    expect(m18).toContain('wsg_internal.authorized_lifecycle_updates');
    expect(m18).toContain('get_device_connectivity_snapshot');
    expect(m18).not.toContain("current_user IN ('postgres'");
    expect(pgtap).toContain('SELECT plan(105);');
  });
});
