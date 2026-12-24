import { Platform, Linking } from 'react-native';
import { ProductDefinition, PRODUCT_CATALOG } from './productCatalog';
import { NativeBluetoothService, base64ToBytes, bytesToBase64 } from './nativeBluetoothService';
import { EscalationLogEntry, EscalationConfig, EmergencyEvent } from '../types';
import { useAppStore } from '../store/useAppStore';
import { useConnectionStore } from '../store/useConnectionStore';
import { useDeviceStore } from '../store/useDeviceStore';
import { EmergencyPushService } from './EmergencyPushService';
import { storage } from '../utils/storage';
import { logger } from '../utils/logger';
import { BleProtocol, parseBleMessage, BLE_UUIDS, BLE_ERROR_CODES, BLE_MAX_PAYLOAD } from './protocol';
import { SecureTokenStorage } from '../utils/secureTokenStorage';

export interface BleOtaHandler {
  handleOtaMessage: (data: any) => void;
  setCurrentFirmware: (fw: string) => void;
}

export interface DiscoveredBleDevice {
  id: string;
  name: string;
  rssi?: number;
  serviceUuids?: string[];
  rawDevice: any;
  product: ProductDefinition;
  isNative?: boolean;
}

export interface BleCharacteristicWrapper {
  uuid: string;
  writeValue(bytes: Uint8Array | string): Promise<void>;
  writeValueWithResponse?(bytes: Uint8Array | string): Promise<void>;
  readValue(): Promise<Uint8Array>;
  monitor?(listener: (data: Uint8Array) => void): () => void;
}

export interface ConnectedBleSession {
  device: DiscoveredBleDevice;
  server: any;
  service: any;
  provisionChar: BleCharacteristicWrapper | any;
  statusChar?: BleCharacteristicWrapper | any;
  eventLogChar?: BleCharacteristicWrapper | any;
  configChar?: BleCharacteristicWrapper | any;
  connectedAt: Date;
  isNative?: boolean;
}

export type BluetoothAdapterState = 'on' | 'off' | 'unauthorized' | 'unsupported' | 'unknown';

export type BluetoothErrorCode =
  | 'BLUETOOTH_UNAVAILABLE'
  | 'BLUETOOTH_DISABLED'
  | 'BLE_NOT_CONNECTED'
  | 'PERMISSION_DENIED'
  | 'PERMISSION_BLOCKED'
  | 'NO_DEVICE_FOUND'
  | 'DEVICE_NOT_FOUND'
  | 'CONNECTION_FAILED'
  | 'GATT_DISCOVERY_FAILED'
  | 'SERVICE_NOT_FOUND'
  | 'CHARACTERISTIC_NOT_FOUND'
  | 'USER_CANCELLED'
  | 'AUTH_FAILED'
  | 'UNAUTHORIZED'
  | 'RATE_LIMITED'
  | 'TEST_TIMEOUT'
  | 'BLE_PAYLOAD_TOO_LARGE'
  | 'BLE_RESPONSE_TIMEOUT'
  | 'BLE_WRITE_FAILED'
  | 'UNKNOWN_ERROR';

export class BluetoothError extends Error {
  public code: BluetoothErrorCode;
  constructor(code: BluetoothErrorCode, message: string) {
    super(message);
    this.name = 'BluetoothError';
    this.code = code;
  }
}

// In-memory developer simulation state (strictly disabled in production)
let fakeBluetoothOffState = false;

/**
 * Safety check: fake simulation is strictly restricted to development mode (__DEV__).
 * Never allow fake Bluetooth behavior to accidentally ship as production behavior.
 */
export const isFakeBluetoothOffEnabled = (): boolean => {
  try {
    return Boolean(typeof __DEV__ !== 'undefined' && __DEV__ && fakeBluetoothOffState);
  } catch {
    return false;
  }
};

export class BluetoothService {
  private static listeners: Set<(state: BluetoothAdapterState) => void> = new Set();
  private static nativeUnsub: (() => void) | null = null;
  private static lastEffectiveState: BluetoothAdapterState | null = null;
  private static activeSession: ConnectedBleSession | null = null;

  // Active BLE characteristic monitor references to prevent duplicate listeners across rerenders
  private static activeEventMonitorCleanup: (() => void) | null = null;
  private static activeStatusMonitorCleanup: (() => void) | null = null;
  private static activeMonitoredSessionId: string | null = null;
  private static emergencyListeners: Set<(event: EmergencyEvent) => void> = new Set();
  private static notificationListeners: Set<(notification: any, source: 'event' | 'status') => void> = new Set();
  private static lastHandledEmergencyMarker: number = 0;
  private static isInitialBufferBaseline: boolean = true;
  private static incomingBufferByChar: Map<string, string> = new Map();
  private static incomingBufferTimestamps: Map<string, number> = new Map();
  private static markerInitialized: boolean = false;
  private static otaHandler: BleOtaHandler | null = null;
  private static hardwareIdListeners: Set<(id: string) => void> = new Set();
  private static commandQueueHead: Promise<any> = Promise.resolve();
  private static highPriorityQueue: Array<() => Promise<void>> = [];
  private static normalPriorityQueue: Array<() => Promise<void>> = [];
  private static isDrainingQueue: boolean = false;

  /**
   * Registers a handler for OTA progress and status updates.
   */
  public static registerOtaHandler(handler: BleOtaHandler | null): void {
    this.otaHandler = handler;
  }

  /**
   * Registers a callback invoked whenever the device reveals its real hardware ID.
   */
  public static onHardwareId(listener: (id: string) => void): () => void {
    this.hardwareIdListeners.add(listener);
    return () => {
      this.hardwareIdListeners.delete(listener);
    };
  }

  /**
   * Registers a listener for all incoming parsed BLE notifications (Event and Status).
   */
  public static addNotificationListener(
    listener: (notification: any, source: 'event' | 'status') => void
  ): () => void {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  public static getNegotiatedPayloadLimit(session?: ConnectedBleSession | null): number {
    const rawMtu = Number((session?.server as any)?.mtu ?? (session?.device?.rawDevice as any)?.mtu ?? 247);
    if (Number.isFinite(rawMtu) && rawMtu >= 23) {
      return Math.max(20, rawMtu - 3);
    }
    return BLE_MAX_PAYLOAD;
  }

  private static isEmergencyPriorityCmd(cmd?: string): boolean {
    const upper = String(cmd || '').toUpperCase();
    return (
      upper === 'TEST_EMERGENCY' ||
      upper === 'CANCEL_TEST' ||
      upper === 'ACK_EMERGENCY' ||
      upper === 'ACK'
    );
  }

  private static enqueueBleOperation<T>(highPriority: boolean, op: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task = async () => {
        try {
          const res = await op();
          resolve(res);
        } catch (err) {
          reject(err);
        }
      };

      if (highPriority) {
        this.highPriorityQueue.push(task);
      } else {
        this.normalPriorityQueue.push(task);
      }

      if (!this.isDrainingQueue) {
        this.isDrainingQueue = true;
        this.commandQueueHead = (async () => {
          try {
            while (this.highPriorityQueue.length > 0 || this.normalPriorityQueue.length > 0) {
              const nextTask = this.highPriorityQueue.shift() || this.normalPriorityQueue.shift();
              if (nextTask) {
                await nextTask();
              }
            }
          } finally {
            this.isDrainingQueue = false;
          }
        })();
      }
    });
  }

  /**
   * Sends a JSON command to the WSG-01 device over BLE provisionChar (COMMAND characteristic).
   * Serializes commands with emergency priority pre-emption, validates MTU byte limit,
   * and masks any sensitive credentials (passwords/tokens) from logs.
   */
  public static async sendCommand(
    session: ConnectedBleSession | null | undefined,
    cmdObj: Record<string, any>
  ): Promise<boolean> {
    const targetSession = session || this.activeSession;
    if (!targetSession?.provisionChar) {
      logger.warn('BLE_CMD', `Cannot send command ${cmdObj.cmd}: provisionChar not found`);
      return false;
    }

    const commandCopy = { ...cmdObj };
    const protectedCmds = [
      'PROV_WIFI',
      'FORGET_WIFI',
      'SET_ESCALATION_CONFIG',
      'SET_CONFIG',
      'TEST_EMERGENCY',
      'CANCEL_TEST',
      'ACK_EMERGENCY',
      'SET_PAIRING_TOKEN',
    ];

    if (protectedCmds.includes(commandCopy.cmd) && !commandCopy.token) {
      const devId = targetSession?.device?.id || 'WSG-000001';
      const fallbackIds = [
        targetSession?.device?.name,
        'WSG-000001',
        'WSG001',
      ];
      try {
        const { useDeviceStore } = require('../store/useDeviceStore');
        const activeDevId = useDeviceStore.getState().activeDeviceId;
        if (activeDevId) fallbackIds.push(activeDevId);
        const configuredId = useAppStore.getState().deviceConfig?.deviceId;
        if (configuredId) fallbackIds.push(configuredId);
      } catch {}

      const storedToken = await SecureTokenStorage.getDeviceToken(devId, fallbackIds);
      if (storedToken) {
        commandCopy.token = storedToken;
        if (commandCopy.cmd === 'SET_PAIRING_TOKEN' && !commandCopy.current_token) {
          commandCopy.current_token = storedToken;
        }
      }
    }

    const payload = JSON.stringify(commandCopy);
    const payloadBytes = new TextEncoder().encode(payload).length;
    const maxBytes = this.getNegotiatedPayloadLimit(targetSession);
    if (payloadBytes > maxBytes) {
      logger.error('BLE_CMD', `Command ${commandCopy.cmd} rejected: payload (${payloadBytes}B) exceeds MTU limit (${maxBytes}B)`);
      throw new BluetoothError(
        'BLE_PAYLOAD_TOO_LARGE',
        `Command ${commandCopy.cmd} (${payloadBytes} bytes) exceeds negotiated BLE payload limit (${maxBytes} bytes).`
      );
    }

    const sanitized = { ...commandCopy };
    if ('pass' in sanitized) sanitized.pass = '***';
    if ('password' in sanitized) sanitized.password = '***';
    if ('token' in sanitized) sanitized.token = '***';
    if ('current_token' in sanitized) sanitized.current_token = '***';
    if ('new_token' in sanitized) sanitized.new_token = '***';
    logger.info('BLE_CMD', `Writing command to ${targetSession.device.id}: ${commandCopy.cmd} (${payloadBytes}B/${maxBytes}B)`, sanitized);

    const highPriority = this.isEmergencyPriorityCmd(commandCopy.cmd);

    return await this.enqueueBleOperation(highPriority, async () => {
      try {
        const char = targetSession.provisionChar;
        if (typeof char.writeValueWithResponse === 'function') {
          await char.writeValueWithResponse(payload);
        } else {
          await char.writeValue(payload);
        }
        logger.info('BLE_CMD', `Command ${commandCopy.cmd} write acknowledged by BLE stack`);
        return true;
      } catch (err: any) {
        logger.error('BLE_CMD', `Failed to send command ${commandCopy.cmd}`, logger.serializeError(err));
        throw err;
      }
    });
  }

  /**
   * Registers notification listeners BEFORE transmitting a BLE command and waits for
   * a matching genuine firmware reply (preventing stale notifications from satisfying new requests
   * and never treating characteristic write success alone as firmware execution confirmation).
   */
  public static async sendCommandAndWait(
    session: ConnectedBleSession | null | undefined,
    cmdObj: Record<string, any>,
    matcher: (notification: any, source: 'event' | 'status') => boolean,
    timeoutMs: number = 4500
  ): Promise<{ ok: true; response: any; rttMs: number }> {
    const targetSession = session || this.activeSession;
    if (!targetSession?.provisionChar) {
      throw new BluetoothError('BLE_NOT_CONNECTED', 'Active BLE session required.');
    }

    this.startDeviceEventMonitoring(targetSession);
    const sendStartMs = Date.now();

    return await new Promise<{ ok: true; response: any; rttMs: number }>(async (resolve, reject) => {
      let settled = false;
      let timer: any = null;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        unsub();
      };

      const unsub = this.addNotificationListener((notif, source) => {
        if (settled) return;
        const receivedAt = Date.now();
        // Guard against stale buffered notifications arriving before transmission began
        if (receivedAt < sendStartMs) return;
        try {
          if (matcher(notif, source)) {
            settled = true;
            cleanup();
            const rttMs = Math.max(0, receivedAt - sendStartMs);
            try {
              const { ConnectionManager } = require('./ConnectionManager');
              ConnectionManager.recordCommandRtt?.(rttMs);
              ConnectionManager.recordBleSuccess?.();
            } catch {}
            resolve({ ok: true, response: notif, rttMs });
          }
        } catch {}
      });

      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new BluetoothError('BLE_RESPONSE_TIMEOUT', `Firmware did not confirm ${cmdObj.cmd} within ${timeoutMs}ms.`));
      }, timeoutMs);

      try {
        const sent = await this.sendCommand(targetSession, cmdObj);
        if (!sent && !settled) {
          settled = true;
          cleanup();
          reject(new BluetoothError('BLE_WRITE_FAILED', `Failed to transmit ${cmdObj.cmd}.`));
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      }
    });
  }

  /**
   * Executes a verified hardware PING/PONG round-trip check over BLE.
   * Requires a genuine firmware {"status":"PONG"} response within timeoutMs.
   */
  public static async pingDevice(
    session?: ConnectedBleSession | null,
    timeoutMs: number = 4000
  ): Promise<{ ok: boolean; rttMs: number }> {
    const res = await this.sendCommandAndWait(
      session,
      { cmd: 'PING' },
      (n) => String(n?.status || '').toUpperCase() === 'PONG',
      timeoutMs
    );
    return { ok: res.ok, rttMs: res.rttMs };
  }

  /**
   * Returns the currently active connected BLE session, if any.
   */
  public static getActiveSession(): ConnectedBleSession | null {
    return this.activeSession;
  }

  /**
   * Sets the currently active connected BLE session.
   */
  public static setActiveSession(session: ConnectedBleSession | null): void {
    this.activeSession = session;
  }

  /**
   * Set fake Bluetooth OFF simulation state.
   * Only active when __DEV__ is true.
   */
  public static setFakeBluetoothOff(enabled: boolean): void {
    fakeBluetoothOffState = Boolean(enabled);
    this.notifyListeners();
  }

  /**
   * Check if fake Bluetooth OFF simulation is currently active.
   */
  public static isFakeBluetoothOff(): boolean {
    return isFakeBluetoothOffEnabled();
  }

  /**
   * Queries the REAL operating-system Bluetooth adapter state.
   * On Android / iOS: queries real native Bluetooth radio state via BLE manager.
   * On Web / Windows: queries Web Bluetooth getAvailability() and Windows adapter status.
   */
  public static async getRealBluetoothState(): Promise<BluetoothAdapterState> {
    // 1. Real Native Mobile (Android / iOS)
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      try {
        const nativeState = await NativeBluetoothService.getState();
        return nativeState;
      } catch (err) {
        console.warn('[BluetoothService] Real native state query error:', err);
        return 'off';
      }
    }

    // 2. Real Web / Windows Desktop
    if (typeof navigator === 'undefined') return 'unsupported';
    const bluetooth = (navigator as any)?.bluetooth;
    if (!bluetooth) return 'unsupported';

    if (bluetooth.getAvailability) {
      try {
        const isAvail = await bluetooth.getAvailability();
        if (!isAvail) return 'off';
        // Web Bluetooth getAvailability() indicates only adapter hardware presence, NOT whether
        // the user has the physical radio toggled ON in Windows Action Center, nor does it allow
        // background scanning without a user gesture. We safely report 'unknown' to prompt user verification.
        return 'unknown';
      } catch (err) {
        console.warn('[BluetoothService] Real web availability query note:', err);
        return 'off';
      }
    }

    return 'unknown';
  }

  /**
   * Central effective Bluetooth state function (Requirement D).
   *
   * Logic:
   * if (fakeBluetoothOff === true) {
   *     return "off";
   * }
   * return REAL_OS_BLUETOOTH_STATE;
   *
   * Every Bluetooth connection/scan flow must use this effective state.
   */
  public static async getEffectiveBluetoothState(): Promise<BluetoothAdapterState> {
    // A. If developer fake Bluetooth OFF simulation is active (dev-only), immediately return "off"
    if (isFakeBluetoothOffEnabled()) {
      return 'off';
    }

    // B. Otherwise, query and return the REAL OS Bluetooth adapter state
    return await this.getRealBluetoothState();
  }

  /**
   * Checks if effective Bluetooth state is usable for scanning.
   */
  public static async isBluetoothAvailable(): Promise<boolean> {
    const effectiveState = await this.getEffectiveBluetoothState();
    return effectiveState === 'on' || (Platform.OS === 'web' && effectiveState === 'unknown');
  }

  /**
   * Subscribe to effective Bluetooth state transitions.
   * Fires whenever real OS Bluetooth toggles or when fake simulation is toggled in dev.
   */
  public static addBluetoothStateListener(
    listener: (state: BluetoothAdapterState) => void
  ): () => void {
    this.listeners.add(listener);

    // Setup native subscription if not already active
    if (!this.nativeUnsub && (Platform.OS === 'android' || Platform.OS === 'ios')) {
      this.nativeUnsub = NativeBluetoothService.onStateChange(() => {
        this.notifyListeners();
      });
    }

    // Emit current state immediately to the new listener
    this.getEffectiveBluetoothState().then((initialState) => {
      if (this.lastEffectiveState === null) {
        this.lastEffectiveState = initialState;
      }
      try {
        listener(initialState);
      } catch { }
    });

    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Notify all registered listeners of effective Bluetooth state changes.
   * Only fires when the effective state actually transitions to a new state.
   */
  public static async notifyListeners(): Promise<void> {
    const effectiveState = await this.getEffectiveBluetoothState();
    if (this.lastEffectiveState === effectiveState) {
      return;
    }
    this.lastEffectiveState = effectiveState;
    this.listeners.forEach((fn) => {
      try {
        fn(effectiveState);
      } catch (e) {
        console.warn('[BluetoothService] Listener error:', e);
      }
    });
  }

  /**
   * Request Bluetooth scanning and connection permissions.
   */
  public static async requestPermissions(): Promise<boolean> {
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      return await NativeBluetoothService.requestPermissions();
    }
    return true; // Web uses user-gesture browser permission prompt
  }

  /**
   * Prompts OS (Android Mobile/Tablet, iOS Mobile/Tablet, Windows Desktop) to open Bluetooth settings if disabled.
   */
  public static openSystemBluetoothSettings(): void {
    // 1. Native Android & iOS
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      NativeBluetoothService.openSettings();
      return;
    }

    // 2. Web on Mobile / Tablet / Desktop
    if (typeof window !== 'undefined') {
      const userAgent = (navigator.userAgent || '').toLowerCase();
      const isAndroidWeb = /android/i.test(userAgent);
      const isIosWeb = /iphone|ipad|ipod/i.test(userAgent);

      if (isAndroidWeb) {
        try {
          window.location.href = 'intent:#Intent;action=android.settings.BLUETOOTH_SETTINGS;end;';
          return;
        } catch { }
      }

      if (isIosWeb) {
        try {
          window.location.href = 'App-Prefs:Bluetooth';
          return;
        } catch { }
      }

      // 3. Windows Desktop & local bridge fallback
      try {
        fetch('http://127.0.0.1:5005/open?target=bluetooth').catch(() => { });
      } catch { }

      try {
        const a = document.createElement('a');
        a.href = 'ms-settings:bluetooth';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } catch { }
    }
  }

  /**
   * Continuous device scanner: emits discovered devices as they advertise.
   */
  public static async startDeviceScan(
    onDeviceFound: (device: DiscoveredBleDevice) => void,
    onError: (error: Error) => void,
    options?: { serviceUuids?: string[]; timeoutMs?: number; targetNamePrefix?: string }
  ): Promise<void> {
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      await NativeBluetoothService.startScan(
        (nativeDev) => {
          onDeviceFound({
            ...nativeDev,
            isNative: true,
          });
        },
        onError,
        options
      );
      return;
    }

    // Web cannot do background continuous scans; user must invoke scanNearbyDevices()
    onError(new Error('Continuous scanning without user interaction is not supported by Web Bluetooth.'));
  }

  /**
   * Stop active scanner.
   */
  public static stopScan(): void {
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      NativeBluetoothService.stopScan();
    }
  }

  /**
   * Performs genuine Bluetooth Low Energy discovery specifically targeting the WSG-01 product.
   */
  public static async scanForProduct(product: ProductDefinition): Promise<DiscoveredBleDevice> {
    const isAvail = await this.isBluetoothAvailable();
    if (!isAvail) {
      this.openSystemBluetoothSettings();
      throw new BluetoothError('BLUETOOTH_DISABLED', 'Bluetooth is turned off.');
    }

    // Native Android / iOS BLE discovery
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      return new Promise<DiscoveredBleDevice>((resolve, reject) => {
        let isResolved = false;

        const timeoutId = setTimeout(() => {
          if (!isResolved) {
            isResolved = true;
            NativeBluetoothService.stopScan();
            reject(
              new BluetoothError(
                'NO_DEVICE_FOUND',
                `No ${product.name} detected. Ensure device is powered on and in pairing range.`
              )
            );
          }
        }, 12000);

        NativeBluetoothService.startScan(
          (device) => {
            if (!isResolved) {
              isResolved = true;
              clearTimeout(timeoutId);
              NativeBluetoothService.stopScan();
              resolve({
                ...device,
                isNative: true,
              });
            }
          },
          (err) => {
            if (!isResolved) {
              isResolved = true;
              clearTimeout(timeoutId);
              reject(err);
            }
          },
          {
            serviceUuids: [product.bleServiceUuid],
            targetNamePrefix: 'WSG-01',
            timeoutMs: 12000,
          }
        ).catch((err) => {
          if (!isResolved) {
            isResolved = true;
            clearTimeout(timeoutId);
            reject(err);
          }
        });
      });
    }

    // Web Bluetooth path
    return this.scanNearbyDevices();
  }

  /**
   * Fast Pair / Discovery scan:
   * On Web: Prompts user with browser device picker.
   * On Native: Scans for nearby WSG-01 devices and returns first discovered match.
   */
  public static async scanNearbyDevices(): Promise<DiscoveredBleDevice> {
    const isAvailable = await this.isBluetoothAvailable();
    if (!isAvailable) {
      this.openSystemBluetoothSettings();
      throw new BluetoothError('BLUETOOTH_DISABLED', 'Bluetooth is turned off.');
    }

    // Native Mobile
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      const defaultProduct = PRODUCT_CATALOG.find((p) => p.id === 'wsg-01') || PRODUCT_CATALOG[0];
      return this.scanForProduct(defaultProduct);
    }

    // Web Bluetooth API
    const bluetooth = (navigator as any)?.bluetooth;
    if (!bluetooth) {
      throw new BluetoothError(
        'BLUETOOTH_UNAVAILABLE',
        'Bluetooth is not supported in this browser. Please use Chrome on Android or Edge on Windows.'
      );
    }

    let rawDevice: any;
    try {
      rawDevice = await bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [
          'battery_service',
          'device_information',
          'generic_access',
          'generic_attribute',
          '0000180f-0000-1000-8000-00805f9b34fb',
          '0000180a-0000-1000-8000-00805f9b34fb',
          '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
          '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
        ],
      });
    } catch (err: any) {
      const msg = String(err.message || '').toLowerCase();
      if (msg.includes('user cancelled') || err.name === 'NotFoundError') {
        throw new BluetoothError('USER_CANCELLED', 'Device selection was cancelled.');
      }
      if (msg.includes('adapter') || msg.includes('disabled') || msg.includes('turned off')) {
        this.openSystemBluetoothSettings();
        throw new BluetoothError('BLUETOOTH_DISABLED', 'Bluetooth is turned off.');
      }
      throw err;
    }

    if (!rawDevice) {
      throw new BluetoothError('NO_DEVICE_FOUND', 'No device was selected.');
    }

    const devName = rawDevice.name ? rawDevice.name.trim() : 'Nearby Bluetooth Device';
    const defaultProduct = PRODUCT_CATALOG.find((p) => p.id === 'wsg-01') || PRODUCT_CATALOG[0];

    return {
      id: rawDevice.id || `ble-${Math.random().toString(36).substring(2, 9)}`,
      name: devName,
      rssi: -45,
      rawDevice,
      product: {
        ...defaultProduct,
        name: devName,
      },
      isNative: false,
    };
  }

  /**
   * Enumerate paired audio/Bluetooth devices on the system (earbuds, headsets, safety gadgets)
   * Only used in Web/Windows desktop environment.
   */
  public static async getSystemBluetoothDevices(): Promise<DiscoveredBleDevice[]> {
    const list: DiscoveredBleDevice[] = [];
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        const seen = new Set<string>();
        for (const d of devs) {
          // Strictly exclude microphones and audio inputs; only consider output audio for Windows earbuds mode
          if (d.kind === 'audiooutput') {
            const label = d.label || '';
            const lowerLabel = label.toLowerCase();
            if (
              label &&
              !seen.has(label) &&
              !lowerLabel.includes('mic') &&
              !lowerLabel.includes('array') &&
              !lowerLabel.includes('realtek')
            ) {
              seen.add(label);
              list.push({
                id: d.deviceId || `sys-${Math.random().toString(36).substring(2, 7)}`,
                name: label,
                rssi: -38,
                rawDevice: null,
                product: {
                  id: 'wsg-audio',
                  name: label,
                  model: 'Bluetooth Audio Device',
                  category: 'Safety',
                  image: require('../../assets/wsg01_product.jpg'),
                  tagline: 'Paired System Audio',
                  description: 'Connected Audio / Safety Device',
                  features: [],
                  specs: {} as any,
                  bleServiceUuid: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
                  bleProvisionCharUuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
                  bleStatusCharUuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a9',
                  firmwareFamily: 'ESP32-LD2410C',
                  defaultPort: 80,
                },
                isNative: false,
              });
            }
          }
        }
      } catch { }
    }
    return list;
  }

  /**
   * Connects to the device GATT server smoothly on both Native Mobile and Web.
   */
  public static async connectGatt(
    discovered: DiscoveredBleDevice
  ): Promise<ConnectedBleSession> {
    logger.info('BLE_CONN', `connectGatt initiated for ${discovered.name || discovered.id} (${discovered.id})`, {
      id: discovered.id,
      name: discovered.name,
      isNative: discovered.isNative,
    });
    // 1. Native Mobile GATT connection
    if (discovered.isNative || Platform.OS === 'android' || Platform.OS === 'ios') {
      const nativeSession = await NativeBluetoothService.connectGatt(
        discovered as any,
        discovered.product
      );
      const session: ConnectedBleSession = {
        device: discovered,
        server: nativeSession.server,
        service: nativeSession.service,
        provisionChar: nativeSession.provisionChar,
        statusChar: nativeSession.statusChar,
        eventLogChar: nativeSession.eventLogChar,
        configChar: nativeSession.configChar,
        connectedAt: nativeSession.connectedAt,
        isNative: true,
      };
      this.activeSession = session;
      logger.info('BLE_CONN', `Native GATT session created for ${discovered.id}`);
      this.startDeviceEventMonitoring(session);
      return session;
    }

    // 2. Web Bluetooth GATT connection
    const raw = discovered.rawDevice;
    let server: any = null;
    let service: any = null;
    let provisionChar: any = null;
    let statusChar: any = null;
    let eventLogChar: any = null;
    let configChar: any = null;

    if (raw && raw.gatt) {
      try {
        server = await raw.gatt.connect();
      } catch (gattErr: any) {
        console.warn('Web GATT handshake note:', gattErr);
      }

      if (server && server.connected) {
        try {
          // Strictly verify WSG-01 primary service UUID - NEVER fall back to generic services
          service = await server.getPrimaryService(discovered.product.bleServiceUuid.toLowerCase());
          if (!service) {
            throw new Error(
              `WSG-01 Service Not Found: Device does not expose the required safety service (${discovered.product.bleServiceUuid}).`
            );
          }

          // Strictly verify WSG-01 provisioning characteristic
          provisionChar = await service.getCharacteristic(
            discovered.product.bleProvisionCharUuid.toLowerCase()
          );
          if (!provisionChar) {
            throw new Error(
              `WSG-01 Characteristic Not Found: Required provisioning characteristic (${discovered.product.bleProvisionCharUuid}) was not found.`
            );
          }

          try {
            statusChar = await service.getCharacteristic(
              discovered.product.bleStatusCharUuid.toLowerCase()
            );
          } catch { }

          try {
            const eventLogUuid = (discovered.product.bleEventLogCharUuid || 'beb5483e-36e1-4688-b7f5-ea07361b26aa').toLowerCase();
            eventLogChar = await service.getCharacteristic(eventLogUuid);
          } catch { }

          try {
            const configUuid = (discovered.product.bleConfigCharUuid || 'beb5483e-36e1-4688-b7f5-ea07361b26ab').toLowerCase();
            configChar = await service.getCharacteristic(configUuid);
          } catch { }
        } catch (servErr: any) {
          console.warn('[WebBLE] Service discovery error:', servErr);
          throw new Error(
            servErr.message || 'WSG-01 GATT service verification failed. Ensure the physical ESP32 device is running WSG-01 firmware.'
          );
        }
      }
    }

    // Uniform wrapper for web characteristics
    const wrapWebChar = (c: any): BleCharacteristicWrapper => ({
      uuid: c.uuid,
      writeValue: async (data: Uint8Array | string) => {
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        if (c.writeValueWithResponse) {
          await c.writeValueWithResponse(bytes);
        } else if (c.writeValue) {
          await c.writeValue(bytes);
        } else if (c.writeValueWithoutResponse) {
          await c.writeValueWithoutResponse(bytes);
        }
      },
      writeValueWithResponse: async (data: Uint8Array | string) => {
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        if (c.writeValueWithResponse) {
          await c.writeValueWithResponse(bytes);
        } else if (c.writeValue) {
          await c.writeValue(bytes);
        } else if (c.writeValueWithoutResponse) {
          await c.writeValueWithoutResponse(bytes);
        }
      },
      readValue: async () => {
        const dataView: DataView = await c.readValue();
        return new Uint8Array(dataView.buffer);
      },
      monitor: (listener: (data: Uint8Array) => void) => {
        if (c.addEventListener) {
          console.log(`[event] subscribed ${c.uuid}`);
          const handler = (evt: any) => {
            const dv = evt.target?.value;
            if (dv) {
              const bytes = new Uint8Array(dv.buffer);
              const b64 = bytesToBase64(bytes);
              console.log(`[event] raw received ${b64}`);
              listener(bytes);
            }
          };
          c.startNotifications().then(() => {
            c.addEventListener('characteristicvaluechanged', handler);
          }).catch(() => { });
          return () => {
            try {
              c.removeEventListener('characteristicvaluechanged', handler);
              c.stopNotifications().catch(() => { });
            } catch { }
          };
        }
        return () => { };
      },
    });

    if (raw && typeof raw.addEventListener === 'function') {
      try {
        raw.addEventListener('gattserverdisconnected', () => {
          console.log('[conn] Web GATT disconnected event');
          this.activeSession = null;
          try {
            const { ConnectionManager } = require('./ConnectionManager');
            ConnectionManager.handleBleDisconnect(discovered.id, 'Web GATT disconnected');
          } catch {}
        }, { once: true });
      } catch (e) {
        console.warn('[conn] Could not attach gattserverdisconnected:', e);
      }
    }

    const webSession: ConnectedBleSession = {
      device: discovered,
      server,
      service,
      provisionChar: provisionChar ? wrapWebChar(provisionChar) : provisionChar,
      statusChar: statusChar ? wrapWebChar(statusChar) : undefined,
      eventLogChar: eventLogChar ? wrapWebChar(eventLogChar) : undefined,
      configChar: configChar ? wrapWebChar(configChar) : undefined,
      connectedAt: new Date(),
      isNative: false,
    };
    this.activeSession = webSession;
    this.startDeviceEventMonitoring(webSession);
    return webSession;
  }

  /**
   * Reads circular buffer of escalation events over BLE event log characteristic.
   */
  public static async readEscalationLogs(session: ConnectedBleSession | null): Promise<EscalationLogEntry[]> {
    if (!session?.eventLogChar) return [];
    try {
      const bytes: Uint8Array = await session.eventLogChar.readValue();
      const text = new TextDecoder().decode(bytes);
      const data = JSON.parse(text);
      if (Array.isArray(data)) {
        return data.map((item: any, idx: number) => ({
          id: item.id || `log-${idx}-${item.timestamp || Date.now()}`,
          timestamp: item.timestamp ? new Date(item.timestamp).toISOString() : new Date().toISOString(),
          fromState: item.from || item.fromState || 'IDLE',
          toState: item.to || item.toState || 'IDLE',
          trigger: item.trigger || 'UNKNOWN',
          stillnessSeconds: Number(item.stillness_seconds || item.stillnessSeconds || 0),
        }));
      }
    } catch (e) {
      console.warn('[BLE] Could not read escalation logs over BLE:', e);
    }
    return [];
  }

  /**
   * Configures T1 threshold, repeat interval, and alarm volume over BLE.
   */
  public static async writeEscalationConfig(
    session: ConnectedBleSession | null,
    config: EscalationConfig
  ): Promise<boolean> {
    if (!session) {
      logger.warn('BLE_CMD', 'writeEscalationConfig failed: no active session');
      return false;
    }
    const token = (await SecureTokenStorage.getDeviceToken(session.device.id)) || undefined;
    const payload = BleProtocol.formatSetEscalationConfig({
      t1: config.t1Seconds,
      repeat: config.repeatIntervalSec,
      volume: config.alarmVolume,
      token,
    }, token);
    logger.info('BLE_CMD', `Writing escalation config to ${session.device.id}`, {
      ...config,
      token: token ? '***' : undefined,
    });

    try {
      if (session.configChar) {
        if (session.configChar.writeValueWithResponse) {
          await session.configChar.writeValueWithResponse(payload);
        } else {
          await session.configChar.writeValue(payload);
        }
        logger.info('BLE_CMD', 'writeEscalationConfig succeeded via configChar');
        return true;
      } else if (session.provisionChar) {
        if (session.provisionChar.writeValueWithResponse) {
          await session.provisionChar.writeValueWithResponse(payload);
        } else {
          await session.provisionChar.writeValue(payload);
        }
        logger.info('BLE_CMD', 'writeEscalationConfig succeeded via provisionChar');
        return true;
      }
    } catch (err) {
      logger.error('BLE_CMD', 'Failed to write escalation config', logger.serializeError(err));
      console.error('[BLE] Failed to write escalation config:', err);
    }
    return false;
  }

  /**
   * Reads current escalation config from ESP32 over BLE.
   */
  public static async readEscalationConfig(
    session: ConnectedBleSession | null
  ): Promise<EscalationConfig | null> {
    if (!session?.configChar) {
      logger.warn('BLE_CMD', 'readEscalationConfig failed: configChar not found');
      return null;
    }
    try {
      logger.info('BLE_CMD', `Reading escalation config from ${session.device.id}`);
      const bytes: Uint8Array = await session.configChar.readValue();
      const text = new TextDecoder().decode(bytes);
      const data = JSON.parse(text);
      logger.info('BLE_CMD', 'readEscalationConfig succeeded', data);
      return {
        t1Seconds: Number(data.t1 || 300),
        repeatIntervalSec: Number(data.repeat || 15),
        alarmVolume: Number(data.volume || 80),
      };
    } catch (e) {
      logger.error('BLE_CMD', 'Could not read escalation config over BLE', logger.serializeError(e));
      console.warn('[BLE] Could not read escalation config over BLE:', e);
    }
    return null;
  }

  /**
   * Ensures an active, connected BLE session is available.
   * If an active session exists and is connected, reuses it.
   * Otherwise, attempts to reconnect using the known device ID or fast targeted scan.
   */
  public static async ensureActiveSession(): Promise<ConnectedBleSession> {
    // 1. Check if activeSession exists and is still connected
    if (this.activeSession) {
      if (this.activeSession.server && typeof this.activeSession.server.isConnected === 'function') {
        try {
          const isConn = await this.activeSession.server.isConnected();
          if (isConn) {
            this.startDeviceEventMonitoring(this.activeSession);
            return this.activeSession;
          }
        } catch {
          // connection check failed
        }
      } else if (!this.activeSession.isNative && this.activeSession.server?.connected) {
        this.startDeviceEventMonitoring(this.activeSession);
        return this.activeSession;
      }
    }

    console.log('[WSG-01] No active connected BLE session. Reconnecting to WSG-01...');

    const defaultProduct = PRODUCT_CATALOG.find((p) => p.id === 'wsg-01') || PRODUCT_CATALOG[0];

    // Retrieve previously paired device identifier
    let preferredId: string | undefined;
    try {
      const { useDeviceStore } = require('../store/useDeviceStore');
      const activeDev = useDeviceStore.getState().getActiveDevice();
      if (activeDev?.deviceId && !activeDev.deviceId.startsWith('wsg-01')) {
        preferredId = activeDev.deviceId;
      } else if (useDeviceStore.getState().devices?.[0]?.deviceId) {
        const firstId = useDeviceStore.getState().devices[0].deviceId;
        if (!firstId.startsWith('wsg-01')) {
          preferredId = firstId;
        }
      }
    } catch { }

    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      const nativeSession = await NativeBluetoothService.reconnectOrScan(preferredId, defaultProduct);
      const session: ConnectedBleSession = {
        device: {
          id: nativeSession.device.id,
          name: nativeSession.device.name,
          rssi: nativeSession.device.rssi,
          serviceUuids: nativeSession.device.serviceUuids,
          rawDevice: nativeSession.device.rawDevice,
          product: defaultProduct,
          isNative: true,
        },
        server: nativeSession.server,
        service: nativeSession.service,
        provisionChar: nativeSession.provisionChar,
        statusChar: nativeSession.statusChar,
        eventLogChar: nativeSession.eventLogChar,
        configChar: nativeSession.configChar,
        connectedAt: nativeSession.connectedAt,
        isNative: true,
      };

      this.activeSession = session;
      this.startDeviceEventMonitoring(session);
      return session;
    }

    throw new BluetoothError('BLE_NOT_CONNECTED', 'WSG-01 is not connected. Please reconnect the device.');
  }

  /**
   * Returns true if a BLE session is active and connected.
   */
  public static async isConnected(): Promise<boolean> {
    if (!this.activeSession) return false;
    try {
      if (this.activeSession.server && typeof this.activeSession.server.isConnected === 'function') {
        return await this.activeSession.server.isConnected();
      }
      return Boolean(this.activeSession.server?.connected);
    } catch {
      return false;
    }
  }

  /**
   * Trigger Test Emergency sequence on the device over BLE (authenticated with pairing token).
   * MUST write exclusively to provisionChar (beb5483e-36e1-4688-b7f5-ea07361b26a8).
   * Does NOT require an active Wi-Fi connection.
   */
  public static async triggerTestEmergency(
    session?: ConnectedBleSession | null,
    token?: string
  ): Promise<boolean> {
    console.log('[WSG-01] TEST_EMERGENCY BUTTON PRESSED');
    console.log('[TEST DEBUG 2] triggerTestEmergency entered');
    console.log('[TEST DEBUG 3] activeSession exists =', Boolean(this.activeSession));

    let targetSession = session || this.activeSession;

    // Check if current session is still connected
    if (targetSession?.server && typeof targetSession.server.isConnected === 'function') {
      try {
        const isConn = await targetSession.server.isConnected();
        if (!isConn) {
          console.log('[WSG-01] Existing BLE session disconnected. Triggering reconnect...');
          targetSession = null;
        }
      } catch {
        targetSession = null;
      }
    }

    // If no active session, attempt real reconnect
    if (!targetSession) {
      try {
        console.log('[WSG-01] Obtaining/reconnecting BLE GATT session...');
        targetSession = await this.ensureActiveSession();
      } catch (reconnErr: any) {
        console.log('[WSG-01] BLE session state: DISCONNECTED');
        console.error('[WSG-01] BLE WRITE FAILED');
        console.error('[WSG-01] Error:', reconnErr?.message || reconnErr);
        throw new BluetoothError(
          'BLE_NOT_CONNECTED',
          'WSG-01 is not connected over Bluetooth. Please reconnect the device.'
        );
      }
    }

    console.log('[TEST DEBUG 4] device ID =', targetSession.device.id);
    let serverConnected = false;
    try {
      serverConnected = targetSession.server && typeof targetSession.server.isConnected === 'function'
        ? await targetSession.server.isConnected()
        : Boolean(targetSession.server?.connected);
    } catch {
      serverConnected = false;
    }
    console.log('[TEST DEBUG 5] server connected =', serverConnected);
    console.log('[TEST DEBUG 6] provisionChar exists =', Boolean(targetSession.provisionChar));

    console.log('[WSG-01] BLE session state: CONNECTED');
    console.log('[WSG-01] Device:', targetSession.device.name);
    console.log('[WSG-01] Device ID:', targetSession.device.id);

    // Ensure event monitoring is actively attached so notifications are captured
    this.startDeviceEventMonitoring(targetSession);

    // CONTRACT RULE: TEST_EMERGENCY MUST ONLY be written to provisionChar
    const targetChar = targetSession.provisionChar;
    if (!targetChar) {
      console.error('[WSG-01] BLE WRITE FAILED');
      console.error('[WSG-01] Error: provisionChar is missing on BLE session');
      throw new BluetoothError(
        'CHARACTERISTIC_NOT_FOUND',
        'WSG-01 command characteristic was not found on device.'
      );
    }

    // Verify characteristic UUID matches contract: beb5483e-36e1-4688-b7f5-ea07361b26a8
    const normTargetUuid = targetChar.uuid.toLowerCase().replace(/[^a-f0-9]/g, '');
    const expectedProvUuid = 'beb5483e-36e1-4688-b7f5-ea07361b26a8'.toLowerCase().replace(/[^a-f0-9]/g, '');
    if (normTargetUuid !== expectedProvUuid) {
      console.error('[WSG-01] BLE WRITE FAILED');
      console.error('[WSG-01] Error: Target characteristic UUID does not match provisionChar contract:', targetChar.uuid);
      throw new BluetoothError(
        'CHARACTERISTIC_NOT_FOUND',
        `Contract violation: Characteristic UUID ${targetChar.uuid} is not provisionChar.`
      );
    }

    console.log('[TEST DEBUG 7] provisionChar UUID =', targetChar.uuid);
    console.log('[WSG-01] Command characteristic:', 'provisionChar');
    console.log('[WSG-01] Command characteristic UUID:', targetChar.uuid);

    // Resolve pairing token securely without using any placeholder or hardcoded tokens
    let effectiveToken = token?.trim();
    const devId = targetSession.device.id;
    const devName = targetSession.device.name;
    const fallbackIds = [devName, 'WSG-000001', 'WSG001'];
    try {
      const { useDeviceStore } = require('../store/useDeviceStore');
      const activeDevId = useDeviceStore.getState().activeDeviceId;
      if (activeDevId) fallbackIds.push(activeDevId);
      const configuredId = useAppStore.getState().deviceConfig?.deviceId;
      if (configuredId) fallbackIds.push(configuredId);
    } catch {}

    if (!effectiveToken) {
      effectiveToken = (await SecureTokenStorage.getDeviceToken(devId, fallbackIds)) || undefined;
    }

    // If token is missing, attempt to query GET_STATUS to retrieve token during pairing window
    if (!effectiveToken && targetSession.provisionChar) {
      try {
        console.log('[WSG-01] No stored token found. Querying GET_STATUS to check pairing window...');
        const statusPromise = new Promise<string | null>((resolve) => {
          let timer: any = null;
          const unsub = this.addNotificationListener((resp) => {
            if (resp?.token && typeof resp.token === 'string') {
              clearTimeout(timer);
              unsub();
              resolve(resp.token.trim());
            }
          });
          timer = setTimeout(() => {
            unsub();
            resolve(null);
          }, 2500);
        });

        await this.sendCommand(targetSession, { cmd: 'GET_STATUS' });
        const retrieved = await statusPromise;
        if (retrieved) {
          effectiveToken = retrieved;
          await SecureTokenStorage.saveDeviceToken(devId, retrieved, fallbackIds);
          console.log('[WSG-01] Retrieved token from active pairing window and saved securely');
        }
      } catch (tokenFetchErr) {
        console.warn('[WSG-01] Failed querying GET_STATUS for pairing token:', tokenFetchErr);
      }
    }

    if (!effectiveToken) {
      throw new BluetoothError(
        'AUTH_FAILED',
        'Valid device pairing token required. Please restart the ESP32 to open the 5-minute pairing window.'
      );
    }

    const payload = BleProtocol.formatTestEmergency(effectiveToken);
    const payloadBytes = new TextEncoder().encode(payload);
    console.log('[TEST DEBUG 9] payload byte length =', payloadBytes.length);
    console.log('[WSG-01] Payload (token redacted for security):', payload.replace(effectiveToken, '***'));
    console.log('[WSG-01] Sending TEST_EMERGENCY...');

    logger.info('BLE_CMD', `Sending TEST_EMERGENCY to ${targetSession.device.id}`, {
      deviceId: targetSession.device.id,
      tokenAvailable: Boolean(effectiveToken),
      payloadByteLength: payloadBytes.length,
    });

    // Setup listener to catch firmware response (AUTH_FAILED / UNAUTHORIZED / RATE_LIMITED / TEST_EMERGENCY)
    let authErrorPromise: Promise<void> | null = null;
    let authErrorReject: ((err: any) => void) | null = null;

    const responseWatcher = new Promise<void>((resolve, reject) => {
      authErrorReject = reject;
      let watcherTimeout: any = null;

      const unsub = this.addNotificationListener((resp) => {
        if (!resp) return;
        const normStatus = String(resp.status || '').toUpperCase();
        const normError = String(resp.error || '').toUpperCase();
        const normEvent = String(resp.event || '').toUpperCase();

        if (normStatus === 'ERROR' && (normError === 'UNAUTHORIZED' || normError === 'AUTH_FAILED')) {
          clearTimeout(watcherTimeout);
          unsub();
          // Stale or invalid token rejected by firmware; invalidate stored token
          SecureTokenStorage.removeDeviceToken(devId, fallbackIds).catch(() => {});
          reject(
            new BluetoothError(
              'AUTH_FAILED',
              resp.message || 'ESP32 rejected command: Valid device pairing token required. Stale token removed. Please restart ESP32 within 5 minutes to re-pair.'
            )
          );
        } else if (normStatus === 'ERROR' && normError === 'RATE_LIMITED') {
          clearTimeout(watcherTimeout);
          unsub();
          reject(
            new BluetoothError(
              'RATE_LIMITED',
              resp.message || 'ESP32 rate limit reached. Please wait before triggering another emergency test.'
            )
          );
        } else if (
          normStatus === 'TEST_EMERGENCY' ||
          normEvent === 'TEST_EMERGENCY' ||
          (normStatus === 'ALARM' && Boolean(resp.is_test))
        ) {
          clearTimeout(watcherTimeout);
          unsub();
          resolve();
        }
      });

      watcherTimeout = setTimeout(() => {
        unsub();
        reject(
          new BluetoothError(
            'TEST_TIMEOUT',
            'WSG-01 did not acknowledge TEST_EMERGENCY within 5 seconds. Please ensure the device is connected and within range.'
          )
        );
      }, 5000);
    });

    try {
      if (typeof targetChar.writeValueWithResponse === 'function') {
        console.log('[TEST DEBUG 8] write method = writeValueWithResponse');
        console.log('[WSG-01] BLE WRITE (writeValueWithResponse)');
        await targetChar.writeValueWithResponse(payload);
      } else {
        console.log('[TEST DEBUG 8] write method = writeValue');
        console.log('[WSG-01] BLE WRITE (writeValue)');
        await targetChar.writeValue(payload);
      }
      logger.info('BLE_CMD', `TEST_EMERGENCY write completed for ${targetSession.device.id}`);
      console.log('[WSG-01] BLE WRITE SUCCESS');

      // Await immediate firmware ack / error
      await responseWatcher;
      return true;
    } catch (e: any) {
      logger.error('BLE_CMD', `TEST_EMERGENCY rejected or write failed for ${targetSession.device.id}`, logger.serializeError(e));
      console.error('[WSG-01] BLE WRITE FAILED');
      console.error('[WSG-01] Error:', e?.message || e);
      throw e;
    }
  }

  /**
   * Cancel Test Emergency sequence on the device over BLE.
   * MUST write exclusively to provisionChar.
   */
  public static async cancelTestEmergency(
    session?: ConnectedBleSession | null,
    token?: string
  ): Promise<boolean> {
    console.log('[WSG-01] CANCEL_TEST requested');
    const targetSession = session || this.activeSession;
    if (!targetSession) {
      console.warn('[WSG-01] No active BLE session available for CANCEL_TEST');
      return false;
    }

    let effectiveToken = token?.trim();
    const devId = targetSession.device.id;
    const devName = targetSession.device.name;
    const fallbackIds = [devName, 'WSG-000001', 'WSG001'];
    try {
      const { useDeviceStore } = require('../store/useDeviceStore');
      const activeDevId = useDeviceStore.getState().activeDeviceId;
      if (activeDevId) fallbackIds.push(activeDevId);
      const configuredId = useAppStore.getState().deviceConfig?.deviceId;
      if (configuredId) fallbackIds.push(configuredId);
    } catch {}

    if (!effectiveToken && devId) {
      effectiveToken = (await SecureTokenStorage.getDeviceToken(devId, fallbackIds)) || undefined;
    }

    const payload = BleProtocol.formatCancelTest(effectiveToken || '');
    try {
      const targetChar = targetSession.provisionChar;
      if (targetChar) {
        if (typeof targetChar.writeValueWithResponse === 'function') {
          await targetChar.writeValueWithResponse(payload);
        } else {
          await targetChar.writeValue(payload);
        }
        logger.info('BLE_CMD', `CANCEL_TEST written to ${devId}`);
        return true;
      } else {
        console.error('[WSG-01] provisionChar not found on session for CANCEL_TEST');
      }
    } catch (e) {
      console.error('[WSG-01] Failed to cancel test emergency:', e);
    }
    return false;
  }

  /**
   * Safely decodes incoming BLE notification data from Uint8Array, string, or base64.
   */
  public static decodeBleNotificationData(data: Uint8Array | string | any): string {
    if (!data) return '';
    let str = '';
    if (data instanceof Uint8Array) {
      try {
        str = new TextDecoder('utf-8').decode(data).trim();
      } catch {
        str = String.fromCharCode.apply(null, Array.from(data)).trim();
      }
    } else if (typeof data === 'string') {
      str = data.trim();
    } else if (typeof data === 'object') {
      try {
        return JSON.stringify(data);
      } catch {
        return String(data);
      }
    } else {
      str = String(data).trim();
    }

    // If string is Base64 encoded JSON, decode it to string
    if (str && !str.startsWith('{') && !str.startsWith('[') && /^[A-Za-z0-9+/=]+$/.test(str) && str.length % 4 === 0) {
      try {
        const decodedBytes = base64ToBytes(str);
        const secondStr = new TextDecoder('utf-8').decode(decodedBytes).trim();
        if (secondStr.startsWith('{') || secondStr.startsWith('[')) {
          str = secondStr;
        }
      } catch { }
    }

    return str;
  }

  private static async ensureMarkerLoaded(): Promise<void> {
    if (this.markerInitialized) return;
    this.markerInitialized = true;
    try {
      const saved = await storage.getItem('wsg_last_handled_emergency_marker');
      if (saved) {
        this.lastHandledEmergencyMarker = Number(saved) || 0;
      }
    } catch {}
  }

  /**
   * Processes incoming BLE notifications from Event Characteristic or Status Characteristic.
   */
  private static handleIncomingBleNotification(
    session: ConnectedBleSession,
    data: Uint8Array | string | any,
    source: 'event' | 'status'
  ): void {
    const rawStr = this.decodeBleNotificationData(data);
    if (!rawStr) return;
    console.log('EVENT raw:', rawStr);

    const charKey = `${session.device.id}_${source}`;
    let candidate = rawStr;
    const now = Date.now();
    const lastChunkTime = this.incomingBufferTimestamps.get(charKey) || 0;
    const existingChunk = this.incomingBufferByChar.get(charKey);

    // Fragment framing: Expire stale buffers after 3000ms
    if (existingChunk && now - lastChunkTime < 3000) {
      candidate = existingChunk + rawStr;
    } else if (existingChunk) {
      this.incomingBufferByChar.delete(charKey);
      this.incomingBufferTimestamps.delete(charKey);
    }

    const msg = parseBleMessage(candidate);
    if (msg.kind === 'malformed') {
      // If it looks like a partial fragment of a JSON object/array, buffer it for next chunk
      if ((candidate.startsWith('{') || candidate.startsWith('[')) && candidate.length < 8192) {
        this.incomingBufferByChar.set(charKey, candidate);
        this.incomingBufferTimestamps.set(charKey, now);
      } else {
        this.incomingBufferByChar.delete(charKey);
        this.incomingBufferTimestamps.delete(charKey);
      }
      logger.warn('BLE_NOTIF', `Malformed BLE payload on ${source}: ${msg.error}`, { candidate });
      console.log(`[event] parse error ${msg.error} | raw: ${candidate}`);
      return;
    }

    // Valid JSON received, clear the chunk buffer
    this.incomingBufferByChar.delete(charKey);
    this.incomingBufferTimestamps.delete(charKey);

    const parsed = msg.raw;
    logger.info('BLE_NOTIF', `Parsed notification from ${source}`, parsed);
    console.log(`[event] parsed ${JSON.stringify(parsed)}`);

    try {
      const { ConnectionManager } = require('./ConnectionManager');
      ConnectionManager.recordBleSuccess?.(typeof parsed?.rssi === 'number' ? parsed.rssi : undefined);
      if (parsed?.fw || typeof parsed?.protocol === 'number') {
        ConnectionManager.recordFirmwareInfo?.(parsed.fw, parsed.protocol, true);
      }
    } catch {}

    // Ingest genuine real-time Heartbeat & Sensor Telemetry into App Store
    const curTelemetry = useAppStore.getState().telemetry;
    const curHealth = useAppStore.getState().deviceHealth;
    const curConn = useConnectionStore.getState().connectedDevice;

    if (msg.kind === 'heartbeat' || String(parsed?.status || '').toUpperCase() === 'HEARTBEAT') {
      const hb = (msg.kind === 'heartbeat' ? msg.data : parsed) as any;
      const logicalId = hb.device_id || parsed.device_id || curConn?.logicalDeviceId || curHealth?.logicalDeviceId;
      const macAddr = session?.device?.id || curConn?.macAddress;
      const hbDevId = logicalId || macAddr || 'WSG-000001';
      const isPresence = hb.device_state === 'PRESENT' || hb.device_state === 'PERSON_PRESENT' || Boolean(parsed.presenceDetected);
      const radarSt: 'OK' | 'FAULT' = (hb.radar_status === 'FAULT' || parsed.radar_status === 'FAULT') ? 'FAULT' : 'OK';
      const micSt: 'OK' | 'FAULT' = (hb.mic_status === 'OK' || parsed.mic_status === 'OK') ? 'OK' : 'FAULT';
      const fwVer = hb.fw || parsed.fw || curHealth?.fw || curConn?.firmwareVersion;
      const realUptime = typeof hb.uptime === 'number' ? hb.uptime : (typeof parsed.uptime === 'number' ? parsed.uptime : (curHealth?.uptime || 0));
      const realHeap = typeof hb.free_heap === 'number' ? hb.free_heap : (typeof parsed.free_heap === 'number' ? parsed.free_heap : curHealth?.freeHeap);
      const realMinHeap = typeof hb.min_free_heap === 'number' ? hb.min_free_heap : (typeof parsed.min_free_heap === 'number' ? parsed.min_free_heap : curHealth?.minFreeHeap);
      const realRssi = typeof hb.rssi === 'number' ? hb.rssi : (typeof parsed.rssi === 'number' ? parsed.rssi : (session.device.rssi || curHealth?.rssi));
      const realProto = typeof hb.protocol === 'number' ? hb.protocol : (typeof parsed.protocol === 'number' ? parsed.protocol : curHealth?.protocolVersion);
      const rawBatPct = typeof hb.battery_pct === 'number' ? hb.battery_pct : (typeof parsed.battery_pct === 'number' ? parsed.battery_pct : (typeof parsed.battery === 'number' ? parsed.battery : null));
      const rawBatMv = typeof hb.battery_mv === 'number' ? hb.battery_mv : (typeof parsed.battery_mv === 'number' ? parsed.battery_mv : null);
      const rawTempC = typeof hb.temp_c === 'number' ? hb.temp_c : (typeof parsed.temp_c === 'number' ? parsed.temp_c : null);

      useAppStore.getState().setRadarStatus(radarSt);
      useAppStore.getState().setMicStatus(micSt);

      useAppStore.getState().setDeviceHealth({
        deviceId: hbDevId,
        logicalDeviceId: logicalId,
        macAddress: macAddr,
        batteryPct: rawBatPct,
        batteryVoltageMv: rawBatMv,
        isCharging: typeof (hb.charging ?? parsed.charging) === 'boolean' ? Boolean(hb.charging ?? parsed.charging) : null,
        powerSource: hb.power_source || parsed.power_source || (rawBatPct !== null ? 'BATTERY' : 'MAINS'),
        temperatureC: rawTempC,
        rssi: realRssi,
        lastSeenAt: new Date().toISOString(),
        radarStatus: radarSt,
        micStatus: micSt,
        voiceInferenceStatus: hb.voice_inference === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
        speakerStatus: (hb.speaker_diag || parsed.speaker_diag || curHealth?.speakerStatus || 'UNSUPPORTED') as any,
        buzzerStatus: 'OK',
        sensorsOk: hb.sensors_ok !== undefined ? Boolean(hb.sensors_ok) : (radarSt === 'OK'),
        wifiStatus: (hb.wifi_state === 'CONNECTED' || parsed.wifi_state === 'CONNECTED') ? 'CONNECTED' : 'OFFLINE',
        ssid: curHealth?.ssid || curConn?.ssid,
        ipAddress: curHealth?.ipAddress || curConn?.ipAddress,
        bleStatus: 'CONNECTED',
        uptime: realUptime,
        freeHeap: realHeap,
        minFreeHeap: realMinHeap,
        resetReason: hb.reset_reason || parsed.reset_reason || curHealth?.resetReason || null,
        protocolVersion: realProto ?? null,
        emergencyQueueDepth: typeof (hb.emg_queue_depth ?? parsed.emg_queue_depth) === 'number'
          ? Number(hb.emg_queue_depth ?? parsed.emg_queue_depth)
          : null,
        fw: fwVer,
        rawPayload: parsed,
      });

      useAppStore.getState().setTelemetry({
        deviceId: hbDevId,
        timestamp: new Date().toISOString(),
        presence: isPresence,
        movement: Boolean(parsed.radarMoving || parsed.moving),
        stillnessSeconds: Number(parsed.stillness_seconds || 0),
        state: (hb.device_state === 'EMERGENCY' ? 'EMERGENCY' : isPresence ? 'PERSON_PRESENT' : 'IDLE') as any,
        voiceDetected: false,
        wifiRSSI: typeof realRssi === 'number' ? realRssi : 0,
        uptime: realUptime,
        firmwareVersion: fwVer || '—',
      });

      if (hb.wifi_state) {
        useAppStore.getState().setWifiStatus(hb.wifi_state === 'CONNECTED' ? 'CONNECTED' : 'DISCONNECTED');
      }
      useAppStore.getState().setDeviceNotResponding(false);

      // Preserve metadata in connectedDevice & deviceStore
      if (curConn) {
        useConnectionStore.setState({
          connectedDevice: {
            ...curConn,
            logicalDeviceId: logicalId || curConn.logicalDeviceId,
            macAddress: macAddr || curConn.macAddress,
            firmwareVersion: fwVer || curConn.firmwareVersion,
          },
        });
      }
      const activeDevId = useDeviceStore.getState().activeDeviceId;
      if (activeDevId) {
        const activeDev = useDeviceStore.getState().getActiveDevice();
        if (activeDev) {
          useDeviceStore.getState().addOrUpdateDevice({
            ...activeDev,
            logicalDeviceId: logicalId || activeDev.logicalDeviceId,
            macAddress: macAddr || activeDev.macAddress,
            firmwareVersion: fwVer || activeDev.firmwareVersion,
            isOnline: true,
          });
        }
      }
    }

    // Ingest genuine Wi-Fi status messages
    if (msg.kind === 'wifi_status' || parsed?.type === 'status') {
      const st = (msg.kind === 'wifi_status' ? msg.data : parsed) as any;
      const stUpper = String(st.status || '').toUpperCase();
      const stateUpper = String(st.state || '').toUpperCase();
      const isConnected = stUpper === 'CONNECTED' || stateUpper === 'WIFI_CONNECTED';
      const isConnecting = stUpper === 'CONNECTING' || stateUpper === 'WIFI_CONNECTING';
      const isFailed =
        stUpper === 'AUTH_FAILED' ||
        stUpper === 'NO_SSID' ||
        stUpper === 'SSID_NOT_FOUND' ||
        stUpper === 'WIFI_TIMEOUT' ||
        stateUpper === 'WIFI_FAILED';
      const isDisconnected = stUpper === 'DISCONNECTED' || stateUpper === 'WIFI_DISCONNECTED' || isFailed;
      if (isConnected) {
        useAppStore.getState().setWifiStatus('CONNECTED');
        try {
          require('./ConnectionManager').ConnectionManager?.recordWifiFailure?.(null);
        } catch {}
      } else if (isConnecting) {
        useAppStore.getState().setWifiStatus('CONNECTING');
      } else if (isFailed) {
        useAppStore.getState().setWifiStatus('FAILED');
        try {
          require('./ConnectionManager').ConnectionManager?.recordWifiFailure?.(stUpper || stateUpper);
        } catch {}
      } else if (isDisconnected) {
        useAppStore.getState().setWifiStatus('DISCONNECTED');
      }

      const rStatus = st?.radar_status || parsed?.radar_status;
      const mStatus = st?.mic_status || parsed?.mic_status;
      if (rStatus) useAppStore.getState().setRadarStatus(rStatus === 'FAULT' ? 'FAULT' : 'OK');
      if (mStatus) useAppStore.getState().setMicStatus(mStatus === 'OK' ? 'OK' : 'FAULT');

      const incomingSsid = (typeof st?.ssid === 'string' && st.ssid.length > 0) ? st.ssid : (typeof st?.saved_ssid === 'string' && st.saved_ssid.length > 0 ? st.saved_ssid : undefined);
      const incomingIp = (typeof st?.ip === 'string' && st.ip.length > 0) ? st.ip : undefined;
      const logicalId = st?.device_id || parsed?.device_id || curConn?.logicalDeviceId || curHealth?.logicalDeviceId;
      const macAddr = session?.device?.id || curConn?.macAddress;
      const fwVer = st?.fw || parsed?.fw || curHealth?.fw || curConn?.firmwareVersion;

      const updatedHealth = useAppStore.getState().deviceHealth;
      useAppStore.getState().setDeviceHealth({
        deviceId: logicalId || macAddr || 'WSG-000001',
        ...updatedHealth,
        logicalDeviceId: logicalId || updatedHealth?.logicalDeviceId,
        macAddress: macAddr || updatedHealth?.macAddress,
        lastSeenAt: new Date().toISOString(),
        radarStatus: rStatus || updatedHealth?.radarStatus || 'OK',
        micStatus: mStatus || updatedHealth?.micStatus || 'FAULT',
        voiceInferenceStatus: 'DISABLED',
        bleStatus: 'CONNECTED',
        wifiStatus: isConnected ? 'CONNECTED' : (isDisconnected ? 'OFFLINE' : (updatedHealth?.wifiStatus || 'OFFLINE')),
        ssid: incomingSsid || updatedHealth?.ssid || curConn?.ssid,
        ipAddress: incomingIp || updatedHealth?.ipAddress || curConn?.ipAddress,
        fw: fwVer || updatedHealth?.fw,
      });

      // Update connectedDevice and activeDevice in store, preserving metadata
      const freshConn = useConnectionStore.getState().connectedDevice;
      if (freshConn) {
        useConnectionStore.setState({
          connectedDevice: {
            ...freshConn,
            logicalDeviceId: logicalId || freshConn.logicalDeviceId,
            macAddress: macAddr || freshConn.macAddress,
            ssid: incomingSsid || freshConn.ssid,
            ipAddress: incomingIp || freshConn.ipAddress,
            firmwareVersion: fwVer || freshConn.firmwareVersion,
          },
        });
      }
      const activeDevId = useDeviceStore.getState().activeDeviceId;
      if (activeDevId) {
        const activeDev = useDeviceStore.getState().getActiveDevice();
        if (activeDev) {
          useDeviceStore.getState().addOrUpdateDevice({
            ...activeDev,
            logicalDeviceId: logicalId || activeDev.logicalDeviceId,
            macAddress: macAddr || activeDev.macAddress,
            ssid: incomingSsid || activeDev.ssid,
            ipAddress: incomingIp || activeDev.ipAddress,
            firmwareVersion: fwVer || activeDev.firmwareVersion,
            isOnline: true,
          });
        }
      }
    }

    // If device revealed pairing token during first-pairing window, save securely in SecureStore
    if (parsed?.token && typeof parsed.token === 'string' && session?.device?.id) {
      const cleanTok = parsed.token.trim();
      const aliases = [session.device.name, parsed.device_id, parsed.deviceId, 'WSG-000001', 'WSG001'].filter(Boolean);
      SecureTokenStorage.saveDeviceToken(session.device.id, cleanTok, aliases)
        .then(() => {
          try {
            const { DeviceManagementService } = require('./DeviceManagementService');
            const curDev = useDeviceStore.getState().getActiveDevice();
            DeviceManagementService.registerPairedDeviceToCloud({
              logicalDeviceId: parsed.device_id || parsed.deviceId || curDev?.logicalDeviceId,
              bleDeviceId: session.device.id,
              pairingToken: cleanTok,
              name: curDev?.name || session.device.name,
              room: curDev?.room,
              firmwareVersion: parsed.fw || curDev?.firmwareVersion,
              isSharedCaregiverDevice: Boolean(curDev?.isShared || curDev?.userRole === 'SHARED_VIEWER'),
            }).catch(() => {});
          } catch {}
        })
        .catch((stErr) => {
          logger.error('SECURE_STORE', `Could not save device token for ${session.device.id}`, logger.serializeError(stErr));
        });
    }

    // Backfill cloud ownership for existing locally paired owner gadgets on verified heartbeat
    if (msg.kind === 'heartbeat') {
      try {
        const { DeviceManagementService } = require('./DeviceManagementService');
        DeviceManagementService.syncExistingLocalDevicesToCloud().catch(() => {});
      } catch {}
    }

    // Check for outdated protocol version
    if (msg.kind === 'outdated_protocol') {
      logger.error('DEVICE', `Device firmware update needed: protocol ${msg.protocol} < ${msg.minSupported}`);
      try {
        require('./ConnectionManager').ConnectionManager?.recordFirmwareInfo?.(msg.fw, msg.protocol, false);
      } catch {}
      useAppStore.getState().setDeviceError({
        code: 'FW_UPDATE_NEEDED',
        message: 'Device firmware update needed',
        timestamp: new Date().toISOString(),
      });
    }

    // Forward OTA progress and status notifications to registered OTA handler
    if (msg.kind === 'ota_progress' || msg.kind === 'ota_status') {
      BluetoothService.otaHandler?.handleOtaMessage(msg.data);
    }
    if (parsed?.fw && typeof parsed.fw === 'string') {
      BluetoothService.otaHandler?.setCurrentFirmware(parsed.fw);
    }

    // Dispatch to registered notification listeners
    this.notificationListeners.forEach((listener) => {
      try {
        listener(parsed, source);
      } catch (lErr) {
        console.warn('[BLE] Notification listener callback error:', lErr);
      }
    });

    // Device error reporting: check if device returned an error payload
    if (msg.kind === 'device_error') {
      const errCode = String(msg.data.error || msg.data.code || 'DEV-501');
      const errMsg = String(msg.data.message || 'Device reported error');
      logger.error('DEVICE', `Device reported error: [${errCode}] ${errMsg}`, parsed);
      useAppStore.getState().setDeviceError({
        code: errCode,
        message: errMsg,
        timestamp: new Date().toISOString(),
      });
    } else if (!Array.isArray(parsed)) {
      const normType = String(parsed?.type || '').toUpperCase();
      const normStatus = String(parsed?.status || '').toUpperCase();
      if (normType === 'ERROR' || normStatus === 'ERROR' || Boolean(parsed?.error)) {
        const errCode = String(parsed.code || parsed.error || 'DEV-501');
        const errMsg = String(parsed.message || parsed.error || 'Device reported error');
        logger.error('DEVICE', `Device reported error: [${errCode}] ${errMsg}`, parsed);
        useAppStore.getState().setDeviceError({
          code: errCode,
          message: errMsg,
          timestamp: new Date().toISOString(),
        });
      }
    }

    // Update real hardware ID if present in status / heartbeat
    const reportedDevId = parsed?.device_id || parsed?.deviceId;
    if (reportedDevId && reportedDevId !== 'WSG-000001') {
      const currentConfig = useAppStore.getState().deviceConfig;
      if (currentConfig && currentConfig.deviceId !== reportedDevId) {
        console.log(`[device] learned real hardware ID from BLE notification: ${reportedDevId}`);
        useAppStore.getState().setDeviceConfig({
          ...currentConfig,
          deviceId: reportedDevId,
        });
        BluetoothService.hardwareIdListeners.forEach((fn) => {
          try {
            fn(reportedDevId);
          } catch (e) {
            console.warn('[BLE] Error in hardwareIdListener:', e);
          }
        });
      }
    }

    // A. Array handling: Circular buffer escalation history
    if (Array.isArray(parsed)) {
      const mapped = parsed.map((item: any, idx: number) => ({
        id: item.id || `log-${idx}-${item.timestamp || item.timestampMs || Date.now()}`,
        timestamp: (item.timestamp || item.timestampMs) ? new Date(item.timestamp || item.timestampMs).toISOString() : new Date().toISOString(),
        fromState: item.from || item.fromState || 'IDLE',
        toState: item.to || item.toState || 'IDLE',
        trigger: item.trigger || 'UNKNOWN',
        stillnessSeconds: Number(item.stillness_seconds || item.stillnessSec || item.stillnessSeconds || 0),
      }));
      useAppStore.getState().setEscalationLogs(mapped);

      // Baseline check on initial connection: ignore existing historical buffer
      if (this.isInitialBufferBaseline) {
        const maxTs = Math.max(0, ...parsed.map((item: any) => Number(item.timestamp || item.timestampMs || 0)));
        this.lastHandledEmergencyMarker = Math.max(this.lastHandledEmergencyMarker, maxTs);
        storage.setItem('wsg_last_handled_emergency_marker', String(this.lastHandledEmergencyMarker)).catch(() => {});
        console.log(`[event] ignored (already handled / initial history) - baseline established with ${parsed.length} entries (marker: ${this.lastHandledEmergencyMarker})`);
        this.isInitialBufferBaseline = false;
        return;
      }

      // Check newest entry for new emergency
      if (parsed.length > 0) {
        const newest = parsed[parsed.length - 1];
        const toState = String(newest.to || newest.toState || '').toUpperCase();
        if (toState === 'ALARM' || toState === 'EMERGENCY') {
          const itemTs = Number(newest.timestamp || newest.timestampMs || 0);
          const itemEventId = `emg_${session.device.id}_${itemTs || Date.now()}`;

          if (itemTs > 0 && itemTs <= this.lastHandledEmergencyMarker) {
            logger.info('EMERGENCY', `Ignored historical log: timestamp ${itemTs} <= marker ${this.lastHandledEmergencyMarker}`);
            console.log(`[event] ignored (already handled / initial history) - timestamp ${itemTs} <= marker ${this.lastHandledEmergencyMarker}`);
            return;
          }

          if (EmergencyPushService.isEventAlreadyProcessed(itemEventId)) {
            logger.info('EMERGENCY', `Ignored duplicate event: ${itemEventId}`);
            console.log(`[event] ignored (already handled / initial history) - event ID ${itemEventId} already processed`);
            return;
          }

          // Mark and persist marker
          this.lastHandledEmergencyMarker = Math.max(this.lastHandledEmergencyMarker, itemTs);
          storage.setItem('wsg_last_handled_emergency_marker', String(this.lastHandledEmergencyMarker)).catch(() => {});

          const trigger = String(newest.trigger || 'ALARM');
          const isTestEmergency = trigger.includes('TEST');
          const emergencyEvent: EmergencyEvent = {
            id: itemEventId,
            eventId: itemEventId,
            deviceId: session.device.id,
            deviceName: session.device.name || 'Washroom Safety Guardian',
            type: 'EMERGENCY',
            eventType: 'EMERGENCY',
            trigger: trigger,
            source: isTestEmergency ? 'test' : 'manual_device_trigger',
            severity: 'CRITICAL',
            status: 'ACTIVE',
            timestamp: itemTs ? new Date(itemTs).toISOString() : new Date().toISOString(),
            isTestAlert: isTestEmergency,
            isTest: isTestEmergency,
            presenceDuration: Number(newest.stillness_seconds || newest.stillnessSec || 20),
            metadata: {
              bleReceived: true,
              sourceCharacteristic: source,
              ...newest,
            },
          };

          logger.info('EMERGENCY', `BLE emergency event active: ${itemEventId}`, {
            eventId: itemEventId,
            deviceId: session.device.id,
            trigger,
          });
          console.log(`[event] showing emergency UI: ${itemEventId}`);
          EmergencyPushService.handleIncomingPush(emergencyEvent);
          try {
            require('./PendingEmergencyQueueService').PendingEmergencyQueueService?.recordAndSyncEmergency?.(emergencyEvent)?.catch?.(() => {});
          } catch {}
          useAppStore.getState().setActiveEmergency(emergencyEvent);
          this.emergencyListeners.forEach((listener) => {
            try { listener(emergencyEvent); } catch (e) { console.warn('[event] listener error:', e); }
          });
          return;
        }
      }
      return;
    }

    // B. Single object handling (TEST_EMERGENCY, Status Characteristic, etc.)
    const normType = String(parsed.type || '').toUpperCase();
    const normStatus = String(parsed.status || '').toUpperCase();
    const normState = String(parsed.state || '').toUpperCase();
    const normEvent = String(parsed.event || '').toUpperCase();

    const isTestEmergency =
      normEvent === 'TEST_EMERGENCY' ||
      normStatus === 'TEST_EMERGENCY' ||
      (normType === 'STATUS' && normStatus === 'TEST_EMERGENCY') ||
      Boolean(parsed.is_test && (normState === 'EMERGENCY' || normStatus === 'EMERGENCY'));

    const isGeneralEmergency =
      normType === 'EMERGENCY' ||
      normStatus === 'EMERGENCY' ||
      normStatus === 'ALARM' ||
      normState === 'EMERGENCY' ||
      normEvent === 'EMERGENCY' ||
      normEvent === 'ALARM';

    if (isTestEmergency || isGeneralEmergency) {
      const devId = parsed.deviceId || parsed.device_id || session.device.id || 'WSG-000001';
      const devName = parsed.deviceName || parsed.name || session.device.name || 'Washroom Safety Guardian';
      const eventTimestamp = parsed.timestamp
        ? (typeof parsed.timestamp === 'number' ? new Date().toISOString() : String(parsed.timestamp))
        : new Date().toISOString();
      const eventId = String(
        parsed.eventId ||
        parsed.event_id ||
        parsed.id ||
        `emg_${devId}_${parsed.timestamp || Date.now()}`
      );

      if (EmergencyPushService.isEventAlreadyProcessed(eventId)) {
        logger.info('EMERGENCY', `Ignored duplicate single event: ${eventId}`);
        console.log(`[event] ignored (already handled / initial history) - event ID ${eventId} already processed`);
        return;
      }

      const trigger = isTestEmergency ? 'TEST' : (parsed.trigger || (parsed.state === 'EMERGENCY' ? 'VOICE' : 'OTHER'));
      const triggerSource = isTestEmergency ? 'device' : (parsed.source || 'manual_device_trigger');

      const emergencyEvent: EmergencyEvent = {
        id: eventId,
        eventId: eventId,
        deviceId: devId,
        deviceName: devName,
        type: 'EMERGENCY',
        eventType: 'EMERGENCY',
        trigger: trigger,
        source: triggerSource as any,
        severity: 'CRITICAL',
        status: 'ACTIVE',
        timestamp: eventTimestamp,
        isTestAlert: isTestEmergency,
        isTest: isTestEmergency,
        presenceDuration: Number(parsed.stillness_seconds || parsed.presenceDuration || 20),
        metadata: {
          bleReceived: true,
          sourceCharacteristic: source,
          ...parsed,
        },
      };

      logger.info('EMERGENCY', `BLE single emergency event active: ${eventId}`, {
        eventId,
        deviceId: devId,
        trigger,
      });
      console.log(`[event] showing emergency UI: ${emergencyEvent.eventId}`);
      EmergencyPushService.handleIncomingPush(emergencyEvent);
      try {
        require('./PendingEmergencyQueueService').PendingEmergencyQueueService?.recordAndSyncEmergency?.(emergencyEvent)?.catch?.(() => {});
      } catch {}
      useAppStore.getState().setActiveEmergency(emergencyEvent);

      // Notify any registered external listeners
      this.emergencyListeners.forEach((listener) => {
        try {
          listener(emergencyEvent);
        } catch (e) {
          console.warn('[event] listener error:', e);
        }
      });
    } else if (
      parsed.test_cancelled ||
      normEvent === 'TEST_CANCELLED' ||
      normEvent === 'WSG01_CANCEL' ||
      normType === 'WSG01_CANCEL' ||
      (normStatus === 'OK' && parsed.test_cancelled)
    ) {
      console.log('[WSG BLE EVENT] Emergency cancelled by device notification');
      useAppStore.getState().setActiveEmergency(null);
    }
  }

  /**
   * Starts monitoring WSG-01 Event Characteristic and Status Characteristic.
   * Prevents duplicate subscriptions across rerenders.
   */
  public static startDeviceEventMonitoring(
    session?: ConnectedBleSession | null,
    onEmergency?: (event: EmergencyEvent) => void
  ): (() => void) | null {
    const targetSession = session || this.activeSession;
    if (!targetSession) {
      logger.warn('BLE_MONITOR', 'Cannot start event monitoring: No active BLE session');
      console.warn('[WSG BLE EVENT] Cannot start event monitoring: No active BLE session');
      return null;
    }

    if (onEmergency) {
      this.emergencyListeners.add(onEmergency);
    }

    this.isInitialBufferBaseline = true;
    this.ensureMarkerLoaded().catch(() => {});

    const sessionId = targetSession.device.id + '_' + (targetSession.connectedAt ? targetSession.connectedAt.getTime() : '0');
    if (this.activeMonitoredSessionId === sessionId && this.activeEventMonitorCleanup) {
      logger.info('BLE_MONITOR', `Event monitoring already active for session ${sessionId}`);
      console.log('[WSG BLE EVENT] Event monitoring already active for session:', sessionId);
      return () => {
        if (onEmergency) this.emergencyListeners.delete(onEmergency);
      };
    }

    // Clean up any previous listener before establishing a new one (prevents duplicate listeners)
    this.stopDeviceEventMonitoring();
    this.activeMonitoredSessionId = sessionId;

    logger.info('BLE_MONITOR', `Starting event and status monitors for ${targetSession.device.id}`);
    console.log('[WSG BLE EVENT] Starting event and status characteristic monitors for device:', targetSession.device.id);

    // 1. Subscribe to Event Characteristic (beb5483e-36e1-4688-b7f5-ea07361b26aa)
    if (targetSession.eventLogChar && typeof targetSession.eventLogChar.monitor === 'function') {
      try {
        const unsubEvent = targetSession.eventLogChar.monitor((data: Uint8Array) => {
          this.handleIncomingBleNotification(targetSession, data, 'event');
        });
        this.activeEventMonitorCleanup = unsubEvent;
        logger.info('BLE_MONITOR', `Subscribed to Event Characteristic (${targetSession.eventLogChar.uuid})`);
        console.log(`[event] subscribed ${targetSession.eventLogChar.uuid}`);
      } catch (err) {
        logger.error('BLE_MONITOR', 'Failed to monitor Event Characteristic', logger.serializeError(err));
        console.error('[WSG BLE EVENT] Failed to monitor Event Characteristic:', err);
      }
    } else {
      logger.warn('BLE_MONITOR', 'Event Characteristic not available on session for monitoring');
      console.warn('[WSG BLE EVENT] Event Characteristic not available on session for monitoring');
    }

    // 2. Subscribe to Status Characteristic (beb5483e-36e1-4688-b7f5-ea07361b26a9)
    if (targetSession.statusChar && typeof targetSession.statusChar.monitor === 'function') {
      try {
        const unsubStatus = targetSession.statusChar.monitor((data: Uint8Array) => {
          this.handleIncomingBleNotification(targetSession, data, 'status');
        });
        this.activeStatusMonitorCleanup = unsubStatus;
        logger.info('BLE_MONITOR', `Subscribed to Status Characteristic (${targetSession.statusChar.uuid})`);
        console.log(`[event] subscribed ${targetSession.statusChar.uuid}`);
      } catch (err) {
        logger.error('BLE_MONITOR', 'Failed to monitor Status Characteristic', logger.serializeError(err));
        console.error('[WSG BLE EVENT] Failed to monitor Status Characteristic:', err);
      }
    }

    return () => {
      if (onEmergency) this.emergencyListeners.delete(onEmergency);
    };
  }

  /**
   * Ensures GATT session is discovered and event characteristic monitoring is running.
   * Can be called safely from any connection flow.
   */
  public static async ensureSessionAndMonitoring(
    deviceInfo: { id: string; name: string; rawDevice?: any; connectionType?: string }
  ): Promise<ConnectedBleSession | null> {
    if (deviceInfo.connectionType && deviceInfo.connectionType !== 'BLE') {
      return null;
    }

    // 1. If active session already exists for this device, ensure event monitors are running
    if (this.activeSession && this.activeSession.device.id === deviceInfo.id) {
      this.startDeviceEventMonitoring(this.activeSession);
      return this.activeSession;
    }

    // 2. If raw device exists, build session and discover characteristics
    if (deviceInfo.rawDevice) {
      if (Platform.OS === 'android' || Platform.OS === 'ios') {
        try {
          const rawDev = deviceInfo.rawDevice;
          if (Platform.OS === 'android' && typeof rawDev.requestMTU === 'function') {
            try {
              await rawDev.requestMTU(512);
              console.log('[NativeBLE] Negotiated MTU 512 for device:', deviceInfo.id);
            } catch (e) {}
          }
          const nativeSession = await NativeBluetoothService.buildSessionFromConnectedDevice(
            rawDev,
            PRODUCT_CATALOG[0]
          );
          const session: ConnectedBleSession = {
            device: {
              id: deviceInfo.id,
              name: deviceInfo.name,
              rssi: -50,
              rawDevice: rawDev,
              product: PRODUCT_CATALOG[0],
              isNative: true,
            },
            server: nativeSession.server,
            service: nativeSession.service,
            provisionChar: nativeSession.provisionChar,
            statusChar: nativeSession.statusChar,
            eventLogChar: nativeSession.eventLogChar,
            configChar: nativeSession.configChar,
            connectedAt: nativeSession.connectedAt,
            isNative: true,
          };
          this.activeSession = session;
          this.startDeviceEventMonitoring(session);
          return session;
        } catch (err) {
          console.warn('[BluetoothService] ensureSessionAndMonitoring native note:', err);
        }
      }
    }

    return null;
  }

  /**
   * Stop active BLE event and status monitoring and clean up subscriptions.
   */
  public static stopDeviceEventMonitoring(): void {
    logger.info('BLE_MONITOR', 'stopDeviceEventMonitoring called');
    if (this.activeEventMonitorCleanup) {
      try {
        this.activeEventMonitorCleanup();
        console.log('[WSG BLE EVENT] Cleaned up Event Characteristic monitor');
      } catch (cleanupErr) {
        logger.warn('BLE_MONITOR', 'Error cleaning up Event Characteristic monitor', logger.serializeError(cleanupErr));
      }
      this.activeEventMonitorCleanup = null;
    }
    if (this.activeStatusMonitorCleanup) {
      try {
        this.activeStatusMonitorCleanup();
        console.log('[WSG BLE EVENT] Cleaned up Status Characteristic monitor');
      } catch (cleanupErr) {
        logger.warn('BLE_MONITOR', 'Error cleaning up Status Characteristic monitor', logger.serializeError(cleanupErr));
      }
      this.activeStatusMonitorCleanup = null;
    }
    this.activeMonitoredSessionId = null;
  }

  /**
   * Monitor real WSG-01 emergency events transmitted over BLE status/event notification characteristics.
   * Backward compatibility alias for startDeviceEventMonitoring.
   */
  public static monitorDeviceEmergency(
    session: ConnectedBleSession | null,
    onEmergency: (event: any) => void
  ): (() => void) | null {
    return this.startDeviceEventMonitoring(session, onEmergency);
  }

  /**
   * Safely disconnects a GATT session.
   */
  public static disconnect(session: ConnectedBleSession | null): void {
    if (!session) return;
    logger.info('BLE_CONN', `BluetoothService.disconnect called for ${session.device?.name || session.device?.id}`);

    this.stopDeviceEventMonitoring();
    this.emergencyListeners.clear();

    if (this.activeSession === session) {
      this.activeSession = null;
    }

    if (session.isNative) {
      NativeBluetoothService.disconnect(session as any);
      return;
    }

    try {
      if (session.server && session.server.connected) {
        session.server.disconnect();
      }
    } catch (e) {
      console.warn('Error disconnecting Web BLE GATT:', e);
    }
  }
}

// Attach to window in development mode for easy developer console testing
if (typeof window !== 'undefined' && typeof __DEV__ !== 'undefined' && __DEV__) {
  (window as any).BluetoothService = BluetoothService;
}
