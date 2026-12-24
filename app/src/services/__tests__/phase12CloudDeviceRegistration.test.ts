const mockRpc = jest.fn<Promise<{ data: any; error: any }>, any[]>(async () => ({
  data: { success: true },
  error: null,
}));
const mockRegisterPush = jest.fn(async () => 'ExponentPushToken[cloud-reg-test]');
const mockGetToken = jest.fn(async () => '7f8e9d1c2b3a4f5e6d7c8b9a0f1e2d3c');

jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'owner-usr-1' } }, error: null })),
    },
    rpc: mockRpc,
  },
}));

jest.mock('../EmergencyPushService', () => ({
  EmergencyPushService: {
    registerForPushNotifications: mockRegisterPush,
  },
}));

jest.mock('../../utils/secureTokenStorage', () => ({
  SecureTokenStorage: {
    getDeviceToken: mockGetToken,
    removeDeviceToken: jest.fn(async () => {}),
  },
}));

import { DeviceManagementService } from '../DeviceManagementService';
import { useDeviceStore } from '../../store/useDeviceStore';

const VALID_HW_TOKEN = '7f8e9d1c2b3a4f5e6d7c8b9a0f1e2d3c';

describe('Phase 12 — Atomic Cloud Device Registration & Server Claim Proof', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRpc.mockResolvedValue({ data: { success: true }, error: null });
    useDeviceStore.setState({ devices: [], activeDeviceId: null } as any);
  });

  test('1. Atomically registers paired device via register_paired_device_atomic and binds push token', async () => {
    const res = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'WSG-000001',
      bleDeviceId: 'AA:BB:CC:DD:EE:FF',
      pairingToken: VALID_HW_TOKEN,
      name: 'WSG-01 Master',
      room: 'Master Bath',
      firmwareVersion: 'v1.2.0-esp32',
    });

    expect(res).toEqual({ success: true, deviceId: 'WSG-000001' });
    expect(mockRpc).toHaveBeenCalledWith('register_paired_device_atomic', {
      p_device_id: 'WSG-000001',
      p_raw_token: VALID_HW_TOKEN,
      p_claim_proof: 'ble:AA:BB:CC:DD:EE:FF:7f8e9d1c',
      p_name: 'WSG-01 Master',
      p_room: 'Master Bath',
      p_firmware_version: 'v1.2.0-esp32',
    });
    expect(mockRegisterPush).toHaveBeenCalledWith('WSG-000001');
  });

  test('2. Rejects fabricated tokens, missing BLE proof, raw MAC IDs, caregivers, and ownership conflicts', async () => {
    const macOnly = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'AA:BB:CC:DD:EE:FF',
      bleDeviceId: 'AA:BB:CC:DD:EE:FF',
      pairingToken: VALID_HW_TOKEN,
    });
    expect(macOnly.success).toBe(false);
    expect(macOnly.reason).toContain('LOGICAL_DEVICE_ID_REQUIRED');

    const fabricatedSeq = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'WSG-000002',
      bleDeviceId: 'AA:BB:CC:DD:EE:FF',
      pairingToken: '0123456789abcdef0123456789abcdef',
    });
    expect(fabricatedSeq.success).toBe(false);
    expect(fabricatedSeq.reason).toContain('FABRICATED_TOKEN_REJECTED');

    const fabricatedRepeat = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'WSG-000002',
      bleDeviceId: 'AA:BB:CC:DD:EE:FF',
      pairingToken: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
    expect(fabricatedRepeat.success).toBe(false);
    expect(fabricatedRepeat.reason).toContain('FABRICATED_TOKEN_REJECTED');

    const noBleProof = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'WSG-000002',
      pairingToken: VALID_HW_TOKEN,
    });
    expect(noBleProof.success).toBe(false);
    expect(noBleProof.reason).toContain('CLAIM_PROOF_REQUIRED');

    const caregiver = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'WSG-000002',
      bleDeviceId: 'AA:BB:CC:DD:EE:FF',
      pairingToken: VALID_HW_TOKEN,
      isSharedCaregiverDevice: true,
    });
    expect(caregiver.success).toBe(false);
    expect(caregiver.reason).toContain('CAREGIVER_READ_ONLY');

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'FORBIDDEN: Device is already owned by another account' },
    });
    const conflict = await DeviceManagementService.registerPairedDeviceToCloud({
      logicalDeviceId: 'WSG-000003',
      bleDeviceId: 'AA:BB:CC:DD:EE:FF',
      pairingToken: VALID_HW_TOKEN,
    });
    expect(conflict.success).toBe(false);
    expect(conflict.reason).toContain('OWNERSHIP_CONFLICT');
    expect(mockRegisterPush).not.toHaveBeenCalled();
  });

  test('3. Migrates existing locally paired owner devices atomically to cloud', async () => {
    useDeviceStore.setState({
      devices: [
        {
          deviceId: 'AA:BB:CC:11:22:33',
          logicalDeviceId: 'WSG-LOCAL-99',
          macAddress: 'AA:BB:CC:11:22:33',
          name: 'Legacy Paired WSG',
          room: 'Guest Bath',
          isShared: false,
        },
        {
          deviceId: 'WSG-SHARED-01',
          logicalDeviceId: 'WSG-SHARED-01',
          name: 'Shared Parent WSG',
          isShared: true,
        },
      ],
      activeDeviceId: 'AA:BB:CC:11:22:33',
    } as any);

    await DeviceManagementService.syncExistingLocalDevicesToCloud();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith(
      'register_paired_device_atomic',
      expect.objectContaining({ p_device_id: 'WSG-LOCAL-99' })
    );
  });
});
