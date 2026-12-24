jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p11a-1', email: 'owner@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
  },
}));

jest.mock('../../utils/secureTokenStorage', () => ({
  SecureTokenStorage: {
    getDeviceToken: jest.fn().mockResolvedValue('tok-p11a-32bytes-valid-00000000001'),
    saveDeviceToken: jest.fn().mockResolvedValue(undefined),
    hasDeviceToken: jest.fn().mockResolvedValue(true),
    removeDeviceToken: jest.fn().mockResolvedValue(undefined),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { DeviceManagementService } from '../DeviceManagementService';
import { FirmwareUpdateService, DEFAULT_FALLBACK_RELEASE } from '../FirmwareUpdateService';
import { PhoneBatteryService } from '../PhoneBatteryService';
import { ConnectionManager } from '../ConnectionManager';
import { useAppStore } from '../../store/useAppStore';
import { useDeviceStore } from '../../store/useDeviceStore';

describe('Phase 11A: Device Management, QR Commissioning Security & Emergency-Safe OTA', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    PhoneBatteryService.setMockBatteryLevel(85);
    useAppStore.setState({
      activeEmergency: null,
      deviceHealth: null,
      bluetoothStatus: 'CONNECTED',
      wifiStatus: 'CONNECTED',
      esp32CloudStatus: 'DISCONNECTED',
    });
    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'WSG-P11A-1',
          logicalDeviceId: 'WSG-P11A-1',
          name: 'Master Bath',
          model: 'WSG-01',
          room: 'Master Washroom',
          isOnline: true,
          lastSeen: '2026-12-22T10:00:00Z',
          sensor: 'LD2410C',
          connectionType: 'BLE',
          firmwareVersion: 'v1.2.0-esp32',
        },
        {
          deviceId: 'WSG-P11A-SHARED',
          logicalDeviceId: 'WSG-P11A-SHARED',
          name: 'Parents Bath',
          model: 'WSG-01',
          room: 'Guest Washroom',
          isOnline: false,
          lastSeen: '2026-12-22T09:00:00Z',
          sensor: 'LD2410C',
          connectionType: 'BLE',
          isShared: true,
          userRole: 'SHARED_VIEWER',
        },
      ],
      activeDeviceId: 'WSG-P11A-1',
    });
  });

  test('1. DeviceManagementService lists multiple gadgets honestly without fabricating hardware revision or warranty', () => {
    const managed = DeviceManagementService.getManagedDevices();
    expect(managed).toHaveLength(2);
    expect(managed[0].ownershipRole).toBe('OWNER');
    expect(managed[0].hardwareRevision).toBeNull();
    expect(managed[0].warrantyStatus).toBeNull();
    expect(managed[1].ownershipRole).toBe('CAREGIVER');
  });

  test('2. QR commissioning parser extracts public IDs only and never authorizes ownership without BLE pairing proof', () => {
    const jsonQr = DeviceManagementService.parseCommissioningQrPayload(
      '{"serial":"SN-WSG-1001","hw":"WSG-01-REV1","deviceId":"WSG-1001"}'
    );
    expect(jsonQr.valid).toBe(true);
    expect(jsonQr.serialNumber).toBe('SN-WSG-1001');
    expect(jsonQr.hardwareRevision).toBe('WSG-01-REV1');
    expect(jsonQr.authorizesOwnership).toBe(false);
    expect(jsonQr.requiresBlePairingProof).toBe(true);

    const uriQr = DeviceManagementService.parseCommissioningQrPayload(
      'wsg01://commission?serial=SN-WSG-1002&hw=WSG-01-REV2'
    );
    expect(uriQr.valid).toBe(true);
    expect(uriQr.authorizesOwnership).toBe(false);
  });

  test('3. Caregivers cannot decommission owner devices; sanitized support report redacts secrets', async () => {
    const denied = await DeviceManagementService.decommissionDevice('WSG-P11A-SHARED');
    expect(denied.success).toBe(false);

    const report = DeviceManagementService.buildSanitizedSupportReport('WSG-P11A-1');
    expect(report).toContain('WSG-P11A-1');
    expect(report).toContain('Hardware Revision: Unavailable');
    expect(report).not.toMatch(/service_role/i);
  });

  test('4. FirmwareUpdateService blocks updates during active emergency, low gadget battery, downgrade, missing signature, or wrong HW rev', async () => {
    // Active emergency blocks OTA
    useAppStore.setState({
      activeEmergency: {
        id: 'emg-p11a',
        eventId: 'emg-p11a',
        deviceId: 'WSG-P11A-1',
        eventType: 'EMERGENCY',
        trigger: 'RADAR_FALL',
        timestamp: new Date().toISOString(),
        status: 'ACTIVE',
      },
    });
    const emgBlock = await FirmwareUpdateService.validatePrerequisites('WSG-P11A-1', true);
    expect(emgBlock.eligible).toBe(false);
    expect(emgBlock.reason).toContain('emergency alert is active');

    // Clear emergency; low gadget battery (<30%) blocks OTA
    useAppStore.setState({
      activeEmergency: null,
      deviceHealth: { batteryPct: 18 } as any,
    });
    const batBlock = await FirmwareUpdateService.validatePrerequisites('WSG-P11A-1', true);
    expect(batBlock.eligible).toBe(false);
    expect(batBlock.reason).toContain('18%');

    // Default fallback release has ota_verified=false -> Not Supported
    expect(FirmwareUpdateService.isOtaSupported(DEFAULT_FALLBACK_RELEASE)).toBe(false);

    // Integrity check rejects missing signature, downgrade, and wrong hardware revision
    const missingSig = FirmwareUpdateService.validateReleaseIntegrity(
      DEFAULT_FALLBACK_RELEASE,
      'v1.2.0-esp32',
      'WSG-01-REV1'
    );
    expect(missingSig.valid).toBe(false);

    const signedRelease = {
      ...DEFAULT_FALLBACK_RELEASE,
      signature: 'ecdsa_p256_valid_signature_placeholder_for_test_0001',
      ota_verified: true,
    };
    const wrongHw = FirmwareUpdateService.validateReleaseIntegrity(
      signedRelease,
      'v1.2.0-esp32',
      'WSG-99-INCOMPATIBLE'
    );
    expect(wrongHw.valid).toBe(false);

    const downgrade = FirmwareUpdateService.validateReleaseIntegrity(
      signedRelease,
      'v1.4.0-esp32',
      'WSG-01-REV1'
    );
    expect(downgrade.valid).toBe(false);
    expect(downgrade.reason).toContain('Anti-rollback');

    // Enforce verified OTA blocks prototype update start cleanly
    useAppStore.setState({ deviceHealth: null });
    jest.spyOn(ConnectionManager, 'getActiveSession').mockReturnValue({ device: { id: 'WSG-P11A-1' } } as any);
    const protoGate = await FirmwareUpdateService.validatePrerequisites('WSG-P11A-1', true, {
      enforceVerifiedOta: true,
    });
    expect(protoGate.eligible).toBe(false);
    expect(protoGate.reason).toContain('Not Supported');
  });

  test('5. Build 7 versionCode and Migration 22 + 96 pgTAP assertions are configured', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8')
    );
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(7);

    const pgtap = fs.readFileSync(
      path.resolve(__dirname, '../../../../supabase/tests/rls_security.pgtap.sql'),
      'utf8'
    );
    expect(pgtap).toContain('SELECT plan(105);');
    expect(pgtap).toContain('manufacturing_device_registry');
  });
});
