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

import { BiometricAuthService } from '../BiometricAuthService';
import { DeviceProvisioningService } from '../deviceProvisioningService';
import * as LocalAuthentication from 'expo-local-authentication';
import { ConnectionManager } from '../ConnectionManager';

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  supportedAuthenticationTypesAsync: jest.fn(),
  authenticateAsync: jest.fn(),
  AuthenticationType: {
    FINGERPRINT: 1,
    FACIAL_RECOGNITION: 2,
    IRIS: 3,
  },
}));

describe('Four System Upgrades Test Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    BiometricAuthService.lockSettings();
  });

  describe('Upgrade 1: Intelligent Wi-Fi Reconnection & Provisioning Payload', () => {
    test('formats PROV_WIFI with use_saved: true when reconnecting to saved network without password', async () => {
      const mockWrite = jest.fn().mockResolvedValue(undefined);
      const mockSession: any = {
        device: { id: 'ESP32-TEST', name: 'WSG001', product: { model: 'WSG-01' } },
        provisionChar: {
          uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
          writeValue: mockWrite,
        },
      };

      // Mock notification response with IP
      const { BluetoothService } = require('../bluetoothService');
      jest.spyOn(BluetoothService, 'addNotificationListener').mockImplementation((cb: any) => {
        setTimeout(() => {
          cb({
            type: 'status',
            status: 'CONNECTED',
            ip: '192.168.1.155',
            ssid: 'Home_WiFi_2G',
            rssi: -55,
          });
        }, 50);
        return () => {};
      });

      const res = await DeviceProvisioningService.provisionEsp32(
        mockSession,
        {
          ssid: 'Home_WiFi_2G',
          useSaved: true,
        }
      );

      expect(res.success).toBe(true);
      expect(res.ipAddress).toBe('192.168.1.155');
      expect(mockWrite).toHaveBeenCalled();

      // Find the PROV_WIFI call (since GET_STATUS may be called first)
      const provCall = mockWrite.mock.calls.find((callArgs: any[]) => {
        const str = typeof callArgs[0] === 'string' ? callArgs[0] : new TextDecoder().decode(callArgs[0]);
        return str.includes('PROV_WIFI');
      });

      expect(provCall).toBeDefined();
      const rawArg = provCall[0];
      const transmittedStr = typeof rawArg === 'string' ? rawArg : new TextDecoder().decode(rawArg);
      const parsed = JSON.parse(transmittedStr);

      expect(parsed.cmd).toBe('PROV_WIFI');
      expect(parsed.ssid).toBe('Home_WiFi_2G');
      expect(parsed.use_saved).toBe(true);
      // Password must not be included or transmitted
      expect(parsed.pass).toBeUndefined();
    });

    test('formats FORGET_WIFI command properly', async () => {
      const mockWrite = jest.fn().mockResolvedValue(undefined);
      const mockSession: any = {
        device: { id: 'ESP32-TEST', name: 'WSG001' },
        provisionChar: {
          uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
          writeValue: mockWrite,
        },
      };

      const result = await DeviceProvisioningService.forgetWifi(mockSession);
      expect(result).toBe(true);

      const rawArg = mockWrite.mock.calls[0][0];
      const transmittedStr = typeof rawArg === 'string' ? rawArg : new TextDecoder().decode(rawArg);
      const parsed = JSON.parse(transmittedStr);
      expect(parsed.cmd).toBe('FORGET_WIFI');
    });
  });

  describe('Upgrade 3: Persistent Background BLE Backoff & Lifecycle', () => {
    test('calculates exponential backoff capped at 30 seconds', () => {
      expect(ConnectionManager.getBackoffDelay(1)).toBe(1);
      expect(ConnectionManager.getBackoffDelay(2)).toBe(2);
      expect(ConnectionManager.getBackoffDelay(3)).toBe(4);
      expect(ConnectionManager.getBackoffDelay(4)).toBe(8);
      expect(ConnectionManager.getBackoffDelay(5)).toBe(16);
      expect(ConnectionManager.getBackoffDelay(6)).toBe(30);
      expect(ConnectionManager.getBackoffDelay(10)).toBe(30);
    });
  });

  describe('Upgrade 4: Biometric & Device PIN Authentication', () => {
    test('denies edit and reports NOT_ENROLLED if hardware exists but no PIN or biometrics set up', async () => {
      (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
      (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(false);

      const res = await BiometricAuthService.authenticateToEditSettings();
      expect(res.success).toBe(false);
      expect(res.error).toBe('NOT_ENROLLED');
      expect(BiometricAuthService.isSessionActive()).toBe(false);
    });

    test('unlocks settings when native biometric or device PIN succeeds', async () => {
      (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
      (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(true);
      (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValue({
        success: true,
      });

      const res = await BiometricAuthService.authenticateToEditSettings();
      expect(res.success).toBe(true);
      expect(BiometricAuthService.isSessionActive()).toBe(true);
    });

    test('locks settings immediately when cancelled or failed', async () => {
      (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
      (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(true);
      (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValue({
        success: false,
        error: 'user_cancel',
      });

      const res = await BiometricAuthService.authenticateToEditSettings();
      expect(res.success).toBe(false);
      expect(BiometricAuthService.isSessionActive()).toBe(false);
    });

    test('lockSettings immediately clears active session and notifies listeners', () => {
      // Simulate unlocked state
      (BiometricAuthService as any).isUnlocked = true;
      (BiometricAuthService as any).unlockTimestamp = Date.now();

      const lockListener = jest.fn();
      const unsub = BiometricAuthService.addLockListener(lockListener);

      BiometricAuthService.lockSettings();

      expect(BiometricAuthService.isSessionActive()).toBe(false);
      expect(lockListener).toHaveBeenCalledWith(true);

      unsub();
    });
  });
});
