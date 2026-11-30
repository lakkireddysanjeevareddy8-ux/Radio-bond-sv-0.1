import { create } from 'zustand';
import { Telemetry, UserDeviceRole } from '../types';
import { storage } from '../utils/storage';
import { supabase } from '../services/supabaseClient';
import { SecureTokenStorage } from '../utils/secureTokenStorage';

export interface SavedDevice {
  deviceId: string;
  logicalDeviceId?: string; // Logical WSG-01 ID (e.g. 'WSG-000001')
  macAddress?: string;      // Bluetooth MAC address
  name: string;
  model: string;
  room: string;
  ipAddress?: string;
  isOnline: boolean;
  lastSeen: string;
  firmwareVersion?: string;
  sensor: string; // 'LD2410C'
  connectionType: 'WIFI' | 'BLE';
  ssid?: string;
  telemetry?: Telemetry;
  userRole?: UserDeviceRole;
  isShared?: boolean;
}

interface DeviceStoreState {
  devices: SavedDevice[];
  activeDeviceId: string | null;

  // Actions
  initDeviceStore: () => Promise<void>;
  loadOwnedDevices: () => Promise<void>;
  loadSharedDevices: () => Promise<void>;
  transferOwnership: (deviceId: string, targetEmail: string) => Promise<{ success: boolean; error?: string }>;
  addOrUpdateDevice: (device: SavedDevice) => void;
  removeDevice: (deviceId: string) => void;
  setActiveDeviceId: (deviceId: string) => void;
  updateDeviceTelemetry: (deviceId: string, telemetry: Telemetry) => void;
  getActiveDevice: () => SavedDevice | undefined;
}

const STORAGE_KEY = 'washroom_safeguard_devices_v1';

const loadPersistedDevices = (): SavedDevice[] => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          // Strictly mark isOnline: false on load until live handshake/telemetry arrives
          return parsed.map((d: SavedDevice) => ({ ...d, isOnline: false }));
        }
      }
    }
  } catch (e) {
    console.warn('Could not load saved devices from local storage:', e);
  }
  return [];
};

const persistDevices = (devices: SavedDevice[]) => {
  storage.setJSON(STORAGE_KEY, devices);
};

export const useDeviceStore = create<DeviceStoreState>((set, get) => ({
  devices: loadPersistedDevices(),
  activeDeviceId: loadPersistedDevices()[0]?.deviceId || null,

  initDeviceStore: async () => {
    try {
      const loaded = await storage.getJSON<SavedDevice[]>(STORAGE_KEY, []);
      if (Array.isArray(loaded) && loaded.length > 0) {
        // Strictly mark isOnline: false until verified live
        const offlineLoaded = loaded.map((d) => ({ ...d, isOnline: false }));
        set({
          devices: offlineLoaded,
          activeDeviceId: get().activeDeviceId || offlineLoaded[0]?.deviceId || null,
        });
      }
      // 1. Sync owned devices from cloud account (enables phone replacement / app reinstallation)
      await get().loadOwnedDevices();
      // 2. Query shared devices for authenticated caregiver
      await get().loadSharedDevices();
      // 3. Restore hardware pairing tokens for owned devices into SecureStore
      await SecureTokenStorage.syncOwnerDeviceTokens();
    } catch (e) {
      console.warn('[useDeviceStore] init error:', e);
    }
  },

  loadOwnedDevices: async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: ownedRows, error: ownedErr } = await supabase
        .from('devices')
        .select('*')
        .eq('owner_user_id', user.id);

      if (ownedErr || !ownedRows || ownedRows.length === 0) return;

      const cloudOwned: SavedDevice[] = ownedRows.map((d: any) => ({
        deviceId: d.id,
        name: d.name || d.device_name || `WSG-${d.id.slice(0, 6)}`,
        model: 'WSG-01 Guardian',
        room: d.room || 'Primary Washroom',
        isOnline: true,
        lastSeen: d.last_seen ? new Date(d.last_seen).toLocaleTimeString() : new Date().toLocaleTimeString(),
        firmwareVersion: d.firmware_version || undefined,
        sensor: 'LD2410C',
        connectionType: 'WIFI',
        userRole: 'OWNER',
        isShared: false,
      }));

      set((state) => {
        const deviceMap = new Map(state.devices.map((dev) => [dev.deviceId, dev]));
        cloudOwned.forEach((owned) => {
          const existing = deviceMap.get(owned.deviceId);
          if (existing) {
            deviceMap.set(owned.deviceId, { ...existing, ...owned, userRole: 'OWNER' });
          } else {
            deviceMap.set(owned.deviceId, owned);
          }
        });

        const merged = Array.from(deviceMap.values());
        persistDevices(merged);
        return {
          devices: merged,
          activeDeviceId: state.activeDeviceId || merged[0]?.deviceId || null,
        };
      });
    } catch (e) {
      console.warn('[useDeviceStore] loadOwnedDevices error:', e);
    }
  },

  loadSharedDevices: async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || !user.email) return;

      const userEmail = user.email.toLowerCase().trim();

      // Find accepted invitations for this user
      const { data: contactRows, error: contactErr } = await supabase
        .from('trusted_contacts')
        .select('device_id, owner_user_id, contact_name, status')
        .or(`contact_user_id.eq.${user.id},contact_email.eq.${userEmail}`)
        .eq('status', 'accepted');

      if (contactErr || !contactRows || contactRows.length === 0) {
        return;
      }

      const deviceIds = contactRows.map((r: any) => r.device_id).filter(Boolean);
      if (deviceIds.length === 0) return;

      // Query devices table for these deviceIds
      const { data: deviceRows, error: devErr } = await supabase
        .from('devices')
        .select('*')
        .in('id', deviceIds);

      if (devErr || !deviceRows) return;

      const sharedDevices: SavedDevice[] = deviceRows.map((d: any) => ({
        deviceId: d.id,
        name: d.name || d.device_name || `WSG-${d.id.slice(0, 6)}`,
        model: 'WSG-01 Caregiver Unit',
        room: 'Shared Washroom',
        isOnline: true,
        lastSeen: d.last_seen ? new Date(d.last_seen).toLocaleTimeString() : new Date().toLocaleTimeString(),
        firmwareVersion: d.firmware_version || undefined,
        sensor: 'LD2410C',
        connectionType: 'WIFI',
        userRole: 'SHARED_VIEWER',
        isShared: true,
      }));

      set((state) => {
        const deviceMap = new Map(state.devices.map((dev) => [dev.deviceId, dev]));
        sharedDevices.forEach((shared) => {
          const existing = deviceMap.get(shared.deviceId);
          if (existing) {
            if (existing.userRole !== 'OWNER') {
              deviceMap.set(shared.deviceId, { ...existing, ...shared });
            }
          } else {
            deviceMap.set(shared.deviceId, shared);
          }
        });

        const merged = Array.from(deviceMap.values());
        persistDevices(merged);
        return {
          devices: merged,
          activeDeviceId: state.activeDeviceId || merged[0]?.deviceId || null,
        };
      });
    } catch (e) {
      console.warn('[useDeviceStore] loadSharedDevices error:', e);
    }
  },

  transferOwnership: async (deviceId: string, targetEmail: string) => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return { success: false, error: 'User is not authenticated.' };

      const cleanEmail = targetEmail.trim().toLowerCase();
      if (!cleanEmail.includes('@')) {
        return { success: false, error: 'Please enter a valid recipient email address.' };
      }

      // Check device ownership
      const { data: dev, error: fetchErr } = await supabase
        .from('devices')
        .select('id, owner_user_id')
        .eq('id', deviceId)
        .maybeSingle();

      if (fetchErr || !dev) {
        return { success: false, error: 'Device not found in registry.' };
      }

      if (dev.owner_user_id !== user.id) {
        return { success: false, error: 'Only the authorized primary owner can transfer device ownership.' };
      }

      // Record ownership transfer request / invitation in contact_invitations
      const transferToken = `wsg_xfer_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
      const { error: invErr } = await supabase
        .from('contact_invitations')
        .insert({
          owner_user_id: user.id,
          invite_token: transferToken,
          status: 'pending',
          expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        });

      if (invErr) {
        console.warn('[useDeviceStore] Transfer invitation note:', invErr.message);
      }

      // Demote current user's local role to caregiver viewer after transfer initiation
      set((state) => {
        const updated = state.devices.map((d) =>
          d.deviceId === deviceId
            ? { ...d, userRole: 'SHARED_VIEWER' as UserDeviceRole, isShared: true }
            : d
        );
        persistDevices(updated);
        return { devices: updated };
      });

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to transfer ownership.' };
    }
  },

  addOrUpdateDevice: (newDevice) => {
    set((state) => {
      const idx = state.devices.findIndex((d) => d.deviceId === newDevice.deviceId);
      const normalizedDevice: SavedDevice = {
        ...newDevice,
        userRole: newDevice.userRole || 'OWNER',
        isShared: newDevice.isShared ?? false,
      };

      let updated: SavedDevice[];
      if (idx >= 0) {
        updated = [...state.devices];
        const existing = updated[idx];
        updated[idx] = {
          ...existing,
          ...normalizedDevice,
          // Preserve valid metadata when incoming value is missing or empty
          logicalDeviceId: normalizedDevice.logicalDeviceId || existing.logicalDeviceId,
          macAddress: normalizedDevice.macAddress || existing.macAddress,
          ipAddress: normalizedDevice.ipAddress || existing.ipAddress,
          ssid: (normalizedDevice.ssid && normalizedDevice.ssid !== 'Wi-Fi Network') ? normalizedDevice.ssid : existing.ssid,
          firmwareVersion: normalizedDevice.firmwareVersion || existing.firmwareVersion,
        };
      } else {
        updated = [...state.devices, normalizedDevice];
      }
      persistDevices(updated);
      return {
        devices: updated,
        activeDeviceId: state.activeDeviceId || normalizedDevice.deviceId,
      };
    });
  },

  removeDevice: (deviceId) => {
    set((state) => {
      const updated = state.devices.filter((d) => d.deviceId !== deviceId);
      persistDevices(updated);
      return {
        devices: updated,
        activeDeviceId: state.activeDeviceId === deviceId ? updated[0]?.deviceId || null : state.activeDeviceId,
      };
    });
  },

  setActiveDeviceId: (activeDeviceId) => {
    set({ activeDeviceId });
  },

  updateDeviceTelemetry: (deviceId, telemetry) => {
    set((state) => {
      const updated = state.devices.map((d) =>
        d.deviceId === deviceId
          ? {
              ...d,
              telemetry,
              isOnline: true,
              lastSeen: new Date().toLocaleTimeString(),
            }
          : d
      );
      return { devices: updated };
    });
  },

  getActiveDevice: () => {
    const { devices, activeDeviceId } = get();
    return devices.find((d) => d.deviceId === activeDeviceId) || devices[0];
  },
}));
