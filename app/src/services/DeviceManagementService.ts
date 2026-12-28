import { useDeviceStore, SavedDevice } from '../store/useDeviceStore';
import { useAppStore } from '../store/useAppStore';
import { useConnectionStore } from '../store/useConnectionStore';
import { SecureTokenStorage } from '../utils/secureTokenStorage';
import { redactSensitiveString } from '../utils/logger';
import { ConnectionManager } from './ConnectionManager';
import { DeviceHealthService } from './DeviceHealthService';

export interface ManagedDeviceProfile {
  deviceId: string;
  logicalDeviceId: string;
  name: string;
  room: string;
  serialNumber: string | null;
  hardwareRevision: string | null;
  firmwareVersion: string | null;
  protocolVersion: number | null;
  firmwareCompatibility: 'COMPATIBLE' | 'UPDATE_RECOMMENDED' | 'INCOMPATIBLE' | 'UNKNOWN';
  ownershipRole: 'OWNER' | 'CAREGIVER';
  registeredAtIso: string | null;
  lastSuccessfulCommAtIso: string | null;
  warrantyStatus: string | null;
  isOnline: boolean;
}

export interface CommissioningQrPayload {
  valid: boolean;
  serialNumber: string | null;
  hardwareRevision: string | null;
  deviceIdHint: string | null;
  authorizesOwnership: false;
  requiresBlePairingProof: true;
  error?: string;
}

class DeviceManagementServiceClass {
  private cloudSyncedDeviceIds: Set<string> = new Set();
  private inFlightCloudSyncs: Map<string, Promise<{ success: boolean; deviceId?: string; reason?: string }>> =
    new Map();

  private static isMacAddress(id: string): boolean {
    return /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(id.trim());
  }

  private static isFabricatedToken(token: string): boolean {
    const t = token.trim();
    if (t.length < 32 || t.length > 256) return true;
    if (/^(0123456789abcdef|abcdef0123456789|test|fake|dummy)/i.test(t)) return true;
    if (/^(.)\1+$/.test(t)) return true;
    return false;
  }

  /**
   * Atomically registers a hardware-paired WSG-01 gadget in Supabase (`devices` +
   * `device_secrets` via `register_paired_device_atomic`, then `device_push_tokens`).
   * Rejects fabricated tokens, public serial/QR-only claims, and caregiver overwrites.
   */
  public async registerPairedDeviceToCloud(params: {
    logicalDeviceId?: string | null;
    bleDeviceId?: string | null;
    pairingToken?: string | null;
    name?: string | null;
    room?: string | null;
    firmwareVersion?: string | null;
    isSharedCaregiverDevice?: boolean;
  }): Promise<{ success: boolean; deviceId?: string; reason?: string }> {
    const rawLogical = String(params.logicalDeviceId || '').trim();
    const rawBle = String(params.bleDeviceId || '').trim();
    const canonicalId =
      rawLogical && !DeviceManagementServiceClass.isMacAddress(rawLogical)
        ? rawLogical
        : rawBle && !DeviceManagementServiceClass.isMacAddress(rawBle)
        ? rawBle
        : '';

    if (!canonicalId) {
      return {
        success: false,
        reason: 'LOGICAL_DEVICE_ID_REQUIRED: Waiting for verified WSG-01 device_id (cannot register raw BLE MAC as cloud ID).',
      };
    }

    if (params.isSharedCaregiverDevice) {
      return {
        success: false,
        reason: 'CAREGIVER_READ_ONLY: Caregivers cannot claim or register ownership of a shared device.',
      };
    }

    if (!rawBle || rawBle.length < 4) {
      return {
        success: false,
        reason: 'CLAIM_PROOF_REQUIRED: Verified BLE hardware peripheral proof is required.',
      };
    }

    const token = String(params.pairingToken || '').trim();
    if (DeviceManagementServiceClass.isFabricatedToken(token)) {
      return {
        success: false,
        reason: 'FABRICATED_TOKEN_REJECTED: Valid >= 32-char hardware pairing token is required to register cloud ownership.',
      };
    }

    const existingPromise = this.inFlightCloudSyncs.get(canonicalId);
    if (existingPromise) {
      return existingPromise;
    }

    const task = (async () => {
      try {
        const { supabase } = require('./supabaseClient');
        const { data: userData, error: userErr } = await supabase.auth.getUser();
        const userId = userData?.user?.id;
        if (userErr || !userId) {
          return { success: false, reason: 'UNAUTHENTICATED: User must be signed in for cloud registration.' };
        }

        const cleanName = String(params.name || 'Washroom Safety Guardian').trim() || 'Washroom Safety Guardian';
        const cleanRoom = String(params.room || 'Washroom').trim() || 'Washroom';
        const claimProof = `ble:${rawBle}:${token.slice(0, 8)}`;

        const { error: atomicErr } = await supabase.rpc('register_paired_device_atomic', {
          p_device_id: canonicalId,
          p_raw_token: token,
          p_claim_proof: claimProof,
          p_name: cleanName,
          p_room: cleanRoom,
          p_firmware_version: params.firmwareVersion || null,
        });

        if (atomicErr) {
          const msg = String(atomicErr.message || 'CLOUD_REGISTRATION_FAILED');
          if (msg.includes('FORBIDDEN')) {
            return { success: false, reason: `OWNERSHIP_CONFLICT: ${msg}` };
          }
          return { success: false, reason: msg };
        }

        // Refresh owned devices in store so ownerUserId is populated locally right away
        await useDeviceStore.getState().loadOwnedDevices().catch(() => {});

        // Bind push token to this canonical device_id after atomic ownership commit
        try {
          const { EmergencyPushService } = require('./EmergencyPushService');
          await EmergencyPushService.registerForPushNotifications(canonicalId);
        } catch {}

        this.cloudSyncedDeviceIds.add(canonicalId);
        return { success: true, deviceId: canonicalId };
      } catch (err: any) {
        return { success: false, reason: err?.message || 'CLOUD_REGISTRATION_FAILED' };
      } finally {
        this.inFlightCloudSyncs.delete(canonicalId);
      }
    })();

    this.inFlightCloudSyncs.set(canonicalId, task);
    return task;
  }

  /**
   * Migrates any already-paired local owner gadgets into Supabase once authenticated.
   */
  public async syncExistingLocalDevicesToCloud(): Promise<{
    attempted: number;
    synced: number;
    errors: Array<{ deviceId: string; reason: string }>;
  }> {
    const devState = useDeviceStore.getState();
    let attempted = 0;
    let synced = 0;
    const errors: Array<{ deviceId: string; reason: string }> = [];
    for (const d of devState.devices) {
      if (d.isShared || d.userRole === 'SHARED_VIEWER') continue;
      const canonicalId = d.logicalDeviceId || (!DeviceManagementServiceClass.isMacAddress(d.deviceId) ? d.deviceId : '');
      if (!canonicalId || this.cloudSyncedDeviceIds.has(canonicalId)) continue;
      const token = await SecureTokenStorage.getDeviceToken(d.deviceId, [
        d.logicalDeviceId,
        d.macAddress,
        d.name,
        'WSG-000001',
        'WSG001',
      ]);
      if (token && token.length >= 16) {
        attempted += 1;
        const res = await this.registerPairedDeviceToCloud({
          logicalDeviceId: canonicalId,
          bleDeviceId: d.macAddress || d.deviceId,
          pairingToken: token,
          name: d.name,
          room: d.room,
          firmwareVersion: d.firmwareVersion,
          isSharedCaregiverDevice: false,
        });
        if (res.success) {
          synced += 1;
        } else if (res.reason) {
          errors.push({ deviceId: canonicalId, reason: res.reason });
        }
      }
    }
    return { attempted, synced, errors };
  }
  /**
   * Returns all WSG gadgets authorized under the current account without fabricating
   * serial numbers, hardware revisions, firmware versions, or warranty dates.
   */
  public getManagedDevices(): ManagedDeviceProfile[] {
    const devState = useDeviceStore.getState();
    const appState = useAppStore.getState();
    const connState = useConnectionStore.getState();
    const diag = ConnectionManager.getDiagnostics();

    return devState.devices.map((d: SavedDevice) => {
      const isActive =
        d.deviceId === devState.activeDeviceId ||
        d.deviceId === connState.connectedDevice?.id ||
        d.logicalDeviceId === connState.connectedDevice?.logicalDeviceId;

      const fwVersion =
        d.firmwareVersion ||
        (isActive ? diag.firmwareVersion || appState.telemetry?.firmwareVersion : null) ||
        null;

      const protoVer = isActive ? diag.protocolVersion : null;
      let firmwareCompatibility: ManagedDeviceProfile['firmwareCompatibility'] = 'UNKNOWN';
      if (isActive && diag.protocolCompatible === true) {
        firmwareCompatibility = 'COMPATIBLE';
      } else if (isActive && diag.protocolCompatible === false) {
        firmwareCompatibility = 'INCOMPATIBLE';
      } else if (fwVersion) {
        firmwareCompatibility = 'COMPATIBLE';
      }

      const lastCommIso =
        isActive && diag.lastBleSuccessAt
          ? new Date(diag.lastBleSuccessAt).toISOString()
          : d.lastSeenAt || d.lastSeen || null;

      return {
        deviceId: d.deviceId,
        logicalDeviceId: d.logicalDeviceId || d.deviceId,
        name: d.name || 'Washroom Safety Guardian',
        room: d.room || 'Washroom',
        serialNumber: d.logicalDeviceId || null,
        hardwareRevision: null, // Populated only from verified registry or firmware metadata
        firmwareVersion: fwVersion,
        protocolVersion: protoVer,
        firmwareCompatibility,
        ownershipRole: d.isShared || d.userRole === 'SHARED_VIEWER' ? 'CAREGIVER' : 'OWNER',
        registeredAtIso: null,
        lastSuccessfulCommAtIso: lastCommIso,
        warrantyStatus: null,
        isOnline: Boolean(d.isOnline || (isActive && connState.status === 'connected')),
      };
    });
  }

  /**
   * Parses a WSG-01 commissioning QR code containing public identifiers only.
   * Security invariant: A public serial/QR code NEVER authorizes device ownership
   * without authenticated BLE possession proof and server verification.
   */
  public parseCommissioningQrPayload(raw: string): CommissioningQrPayload {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
      return {
        valid: false,
        serialNumber: null,
        hardwareRevision: null,
        deviceIdHint: null,
        authorizesOwnership: false,
        requiresBlePairingProof: true,
        error: 'Empty QR payload.',
      };
    }

    try {
      if (trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed);
        const serial = typeof parsed.serial === 'string' ? parsed.serial.trim() : typeof parsed.serialNumber === 'string' ? parsed.serialNumber.trim() : null;
        const hw = typeof parsed.hw === 'string' ? parsed.hw.trim() : typeof parsed.hardwareRevision === 'string' ? parsed.hardwareRevision.trim() : null;
        const hint = typeof parsed.deviceId === 'string' ? parsed.deviceId.trim() : serial;
        if (!serial && !hint) {
          return {
            valid: false,
            serialNumber: null,
            hardwareRevision: hw,
            deviceIdHint: null,
            authorizesOwnership: false,
            requiresBlePairingProof: true,
            error: 'QR JSON missing WSG-01 serial identifier.',
          };
        }
        return {
          valid: true,
          serialNumber: serial || hint,
          hardwareRevision: hw,
          deviceIdHint: hint || serial,
          authorizesOwnership: false,
          requiresBlePairingProof: true,
        };
      }

      if (trimmed.toLowerCase().startsWith('wsg01://')) {
        const queryIdx = trimmed.indexOf('?');
        const params = new URLSearchParams(queryIdx >= 0 ? trimmed.slice(queryIdx + 1) : '');
        const serial = params.get('serial')?.trim() || params.get('s')?.trim() || null;
        const hw = params.get('hw')?.trim() || null;
        const hint = params.get('deviceId')?.trim() || serial;
        if (!serial && !hint) {
          return {
            valid: false,
            serialNumber: null,
            hardwareRevision: hw,
            deviceIdHint: null,
            authorizesOwnership: false,
            requiresBlePairingProof: true,
            error: 'WSG-01 URI missing serial parameter.',
          };
        }
        return {
          valid: true,
          serialNumber: serial || hint,
          hardwareRevision: hw,
          deviceIdHint: hint || serial,
          authorizesOwnership: false,
          requiresBlePairingProof: true,
        };
      }

      if (/^WSG-[A-Z0-9_-]{3,32}$/i.test(trimmed)) {
        return {
          valid: true,
          serialNumber: trimmed.toUpperCase(),
          hardwareRevision: null,
          deviceIdHint: trimmed.toUpperCase(),
          authorizesOwnership: false,
          requiresBlePairingProof: true,
        };
      }
    } catch {}

    return {
      valid: false,
      serialNumber: null,
      hardwareRevision: null,
      deviceIdHint: null,
      authorizesOwnership: false,
      requiresBlePairingProof: true,
      error: 'Unrecognized WSG-01 QR format.',
    };
  }

  /**
   * Decommissions a gadget locally: removes pairing credential, disconnects active BLE session,
   * and removes the device from local inventory (caregiver revocation / backend transfer handled separately).
   */
  public async decommissionDevice(deviceId: string): Promise<{ success: boolean; error?: string }> {
    if (!deviceId) return { success: false, error: 'Missing deviceId' };
    try {
      const devStore = useDeviceStore.getState();
      const target = devStore.devices.find(
        (d) => d.deviceId === deviceId || d.logicalDeviceId === deviceId
      );
      if (target?.isShared || target?.userRole === 'SHARED_VIEWER') {
        return { success: false, error: 'Caregivers cannot decommission an owner gadget.' };
      }

      await SecureTokenStorage.removeDeviceToken(deviceId);
      if (ConnectionManager.getConnectedDevice()?.id === deviceId) {
        await ConnectionManager.disconnect('Device decommissioned');
      }
      devStore.removeDevice(deviceId);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Decommission failed' };
    }
  }

  /**
   * Builds a sanitized technical support diagnostic report containing zero tokens,
   * Wi-Fi passwords, emails, or Supabase secrets.
   */
  public buildSanitizedSupportReport(deviceId?: string | null): string {
    const devices = this.getManagedDevices();
    const target = devices.find((d) => d.deviceId === deviceId || d.logicalDeviceId === deviceId) || devices[0];
    const appState = useAppStore.getState();
    const diag = ConnectionManager.getDiagnostics();
    const resolvedId = target?.logicalDeviceId || deviceId || 'WSG-000001';
    const health = DeviceHealthService.assessDeviceHealth({
      deviceId: resolvedId,
      telemetry: appState.telemetry,
      deviceHealth: appState.deviceHealth,
      bleConnected: diag.bleState === 'connected',
      wifiConnected: diag.gadgetWifiState === 'connected',
      cloudReachable: diag.phoneInternetState === 'connected',
      gadgetCloudConnected: diag.gadgetCloudState === 'connected',
      reconnectAttempts: diag.reconnectAttempts || 0,
      lastDeviceCommMs: diag.lastBleSuccessAt,
      lastCloudHeartbeatMs: diag.lastCloudHeartbeatAt,
      protocolCompatible: diag.protocolCompatible,
      pendingEmergencyCount: 0,
      failedEmergencySyncCount: 0,
    });

    const lines = [
      'WSG-01 Sanitized Technical Support Report',
      `Generated: ${new Date().toISOString()}`,
      `Device ID: ${target?.logicalDeviceId || deviceId || 'Unselected'}`,
      `Hardware Revision: ${target?.hardwareRevision || 'Unavailable'}`,
      `Firmware Version: ${target?.firmwareVersion || 'Unavailable'}`,
      `Health State: ${health.state}`,
      `BLE State: ${diag.bleState} | Wi-Fi: ${diag.gadgetWifiState} | Cloud: ${diag.gadgetCloudState}`,
      `Active Faults (${health.faults.length}): ${health.faults.map((f) => f.code).join(', ') || 'None'}`,
    ];
    return redactSensitiveString(lines.join('\n'));
  }
}

export const DeviceManagementService = new DeviceManagementServiceClass();
