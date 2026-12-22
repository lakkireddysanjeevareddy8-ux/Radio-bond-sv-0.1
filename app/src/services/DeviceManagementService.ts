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
