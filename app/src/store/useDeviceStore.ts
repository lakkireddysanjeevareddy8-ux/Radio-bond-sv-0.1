import { create } from 'zustand';
import { Telemetry, UserDeviceRole } from '../types';
import { storage } from '../utils/storage';
import { supabase } from '../services/supabaseClient';
import { SecureTokenStorage } from '../utils/secureTokenStorage';
import { sanitizeSavedDevicesList } from '../utils/startupRecovery';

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
  lastSeenAt?: string | null;
  ownerUserId?: string;
  caregiverRole?: 'viewer' | 'responder';
  canAcknowledge?: boolean;
  canViewTelemetry?: boolean;
  batteryPct?: number | null;
  monitoringStatus?: string;
  hasActiveEmergency?: boolean;
}

interface DeviceStoreState {
  devices: SavedDevice[];
  activeDeviceId: string | null;
  currentAccountUserId: string | null;
  sharedSyncStatus: 'idle' | 'syncing' | 'verified' | 'offline' | 'error';
  sharedSyncError: string | null;
  lastSharedSyncAt: string | null;

  // Actions
  initDeviceStore: () => Promise<void>;
  loadOwnedDevices: () => Promise<void>;
  loadSharedDevices: () => Promise<void>;
  subscribeToMembershipChanges: () => Promise<void>;
  unsubscribeFromMembershipChanges: () => void;
  clearAccountSessionDevices: () => void;
  transferOwnership: (deviceId: string, targetEmail: string) => Promise<{ success: boolean; error?: string }>;
  addOrUpdateDevice: (device: SavedDevice) => void;
  removeDevice: (deviceId: string) => void;
  setActiveDeviceId: (deviceId: string) => void;
  updateDeviceTelemetry: (deviceId: string, telemetry: Telemetry) => void;
  getActiveDevice: () => SavedDevice | undefined;
}

const STORAGE_KEY = 'washroom_safeguard_devices_v1';
let membershipChannel: any = null;
let sharedSyncGeneration = 0;

const loadPersistedDevices = (): SavedDevice[] => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        // Never hydrate unverified shared caregiver devices from local cache before cloud verification
        return sanitizeSavedDevicesList<SavedDevice>(parsed).filter(
          (d) => !d.isShared && d.userRole !== 'SHARED_VIEWER'
        );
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
  currentAccountUserId: null,
  sharedSyncStatus: 'idle',
  sharedSyncError: null,
  lastSharedSyncAt: null,

  initDeviceStore: async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      const prevUid = get().currentAccountUserId;
      if (user?.id && prevUid && prevUid !== user.id) {
        get().clearAccountSessionDevices();
      }
      if (user?.id) {
        set({ currentAccountUserId: user.id });
      }
      const loaded = await storage.getJSON<SavedDevice[]>(STORAGE_KEY, []);
      const sanitizedLoaded = sanitizeSavedDevicesList<SavedDevice>(loaded).filter(
        (d) => !d.isShared && d.userRole !== 'SHARED_VIEWER'
      );
      if (sanitizedLoaded.length > 0) {
        set({
          devices: sanitizedLoaded,
          activeDeviceId: get().activeDeviceId || sanitizedLoaded[0]?.deviceId || null,
        });
      }
      // 1. Sync owned devices from cloud account (enables phone replacement / app reinstallation)
      await get().loadOwnedDevices();
      // 2. Query shared devices for authenticated caregiver
      await get().loadSharedDevices();
      // 3. Subscribe to realtime caregiver membership updates
      await get().subscribeToMembershipChanges();
      // 4. Restore hardware pairing tokens for owned devices into SecureStore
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

      const cloudOwned: SavedDevice[] = ownedRows.map((d: any) => {
        const lastSeenTs = d.last_seen ? Date.parse(d.last_seen) : 0;
        const verifiedCloudOnline = Boolean(lastSeenTs && (Date.now() - lastSeenTs) <= 90000);
        return {
          deviceId: d.id,
          name: d.name || d.device_name || `WSG-${d.id.slice(0, 6)}`,
          model: 'WSG-01 Guardian',
          room: d.room || 'Primary Washroom',
          isOnline: verifiedCloudOnline,
          lastSeen: d.last_seen ? new Date(d.last_seen).toLocaleTimeString() : 'Never',
          lastSeenAt: d.last_seen || null,
          ownerUserId: d.owner_user_id || user.id,
        firmwareVersion: d.firmware_version || undefined,
        sensor: 'LD2410C',
        connectionType: 'WIFI',
        userRole: 'OWNER',
        isShared: false,
        };
      });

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
    const syncGen = ++sharedSyncGeneration;
    set({ sharedSyncStatus: 'syncing', sharedSyncError: null });
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (syncGen !== sharedSyncGeneration) return;
      if (!user || !user.email) {
        set({ sharedSyncStatus: 'idle', sharedSyncError: null });
        return;
      }

      const requestAccountId = user.id;
      if (get().currentAccountUserId && get().currentAccountUserId !== requestAccountId) {
        get().clearAccountSessionDevices();
      }
      set({ currentAccountUserId: requestAccountId });

      let sharedDevices: SavedDevice[] = [];
      let loadedViaRpc = false;

      if (typeof (supabase as any).rpc === 'function') {
        try {
          const { data: rpcRows, error: rpcErr } = await (supabase as any).rpc('get_my_shared_devices');
          if (!rpcErr && Array.isArray(rpcRows)) {
            loadedViaRpc = true;
            sharedDevices = rpcRows.map((d: any) => {
              const rawTs = d.health_last_seen_at || d.last_seen || null;
              const parsedTs = rawTs ? Date.parse(rawTs) : 0;
              const verifiedOnline = Boolean(parsedTs && (Date.now() - parsedTs) <= 90000);
              return {
                deviceId: d.device_id || d.id,
                name: d.device_name || `WSG-${String(d.device_id || '').slice(0, 6)}`,
                model: 'WSG-01 Caregiver Unit',
                room: d.room || 'Shared Washroom',
                isOnline: verifiedOnline,
                lastSeen: rawTs ? new Date(rawTs).toLocaleTimeString() : 'Never',
                lastSeenAt: rawTs,
                ownerUserId: d.owner_user_id,
                caregiverRole: d.role === 'viewer' ? 'viewer' : 'responder',
                canAcknowledge: d.can_acknowledge !== false,
                canViewTelemetry: d.can_view_telemetry !== false,
                batteryPct: typeof d.battery_pct === 'number' ? d.battery_pct : null,
                monitoringStatus: d.monitoring_status || (verifiedOnline ? 'active' : 'offline'),
                hasActiveEmergency: Boolean(d.has_active_emergency),
                firmwareVersion: d.firmware_version || undefined,
                sensor: 'LD2410C',
                connectionType: 'WIFI',
                userRole: 'SHARED_VIEWER',
                isShared: true,
              } as SavedDevice;
            });
          } else if (rpcErr && !/Unknown RPC|does not exist/i.test(String(rpcErr.message || ''))) {
            set({
              sharedSyncStatus: 'error',
              sharedSyncError: rpcErr.message || 'Unable to verify shared devices.',
            });
            return;
          }
        } catch (rpcThrow: any) {
          if (!/Unknown RPC|does not exist/i.test(String(rpcThrow?.message || ''))) {
            throw rpcThrow;
          }
        }
      }

      if (!loadedViaRpc) {
        const { data: cgRows, error: cgErr } = await supabase
          .from('device_caregivers')
          .select('device_id, owner_user_id, role, can_acknowledge, can_view_telemetry, status')
          .eq('caregiver_user_id', user.id)
          .eq('status', 'active');

        if (cgErr) {
          set({
            sharedSyncStatus: 'error',
            sharedSyncError: cgErr.message || 'Partial database failure loading caregiver memberships.',
          });
          return;
        }

        const { data: contactRows, error: contactErr } = await supabase
          .from('trusted_contacts')
          .select('device_id, owner_user_id, contact_name, status')
          .eq('contact_user_id', user.id)
          .eq('status', 'accepted');

        if (contactErr) {
          set({
            sharedSyncStatus: 'error',
            sharedSyncError: contactErr.message || 'Partial database failure loading legacy contacts.',
          });
          return;
        }

        const roleByDevice = new Map<string, { role: 'viewer' | 'responder'; canAcknowledge: boolean; canViewTelemetry: boolean; ownerUserId?: string }>();
        const idSet = new Set<string>();

        for (const r of cgRows || []) {
          if (r?.device_id) {
            idSet.add(r.device_id);
            roleByDevice.set(r.device_id, {
              role: r.role === 'viewer' ? 'viewer' : 'responder',
              canAcknowledge: r.can_acknowledge !== false,
              canViewTelemetry: r.can_view_telemetry !== false,
              ownerUserId: r.owner_user_id,
            });
          }
        }
        if (!contactErr && Array.isArray(contactRows)) {
          for (const r of contactRows) {
            if (r?.device_id && !idSet.has(r.device_id)) {
              idSet.add(r.device_id);
              roleByDevice.set(r.device_id, {
                role: 'responder',
                canAcknowledge: true,
                canViewTelemetry: true,
                ownerUserId: r.owner_user_id,
              });
            }
          }
        }

        const deviceIds = Array.from(idSet);
        if (deviceIds.length > 0) {
          const { data: deviceRows, error: devErr } = await supabase
            .from('devices')
            .select('*')
            .in('id', deviceIds);

          if (devErr) {
            set({
              sharedSyncStatus: 'error',
              sharedSyncError: devErr.message || 'Partial database failure loading shared device details.',
            });
            return;
          }

          if (Array.isArray(deviceRows)) {
            sharedDevices = deviceRows.map((d: any) => {
              const lastSeenTs = d.last_seen ? Date.parse(d.last_seen) : 0;
              const verifiedCloudOnline = Boolean(lastSeenTs && (Date.now() - lastSeenTs) <= 90000);
              const meta = roleByDevice.get(d.id);
              return {
                deviceId: d.id,
                name: d.name || d.device_name || `WSG-${d.id.slice(0, 6)}`,
                model: 'WSG-01 Caregiver Unit',
                room: d.room || 'Shared Washroom',
                isOnline: verifiedCloudOnline,
                lastSeen: d.last_seen ? new Date(d.last_seen).toLocaleTimeString() : 'Never',
                lastSeenAt: d.last_seen || null,
                ownerUserId: d.owner_user_id || meta?.ownerUserId,
                caregiverRole: meta?.role || 'responder',
                canAcknowledge: meta?.canAcknowledge ?? true,
                canViewTelemetry: meta?.canViewTelemetry ?? true,
                monitoringStatus: verifiedCloudOnline ? 'active' : 'offline',
                firmwareVersion: d.firmware_version || undefined,
                sensor: 'LD2410C',
                connectionType: 'WIFI',
                userRole: 'SHARED_VIEWER',
                isShared: true,
              };
            });
          }
        }
      }

      set((state) => {
        if (syncGen !== sharedSyncGeneration || state.currentAccountUserId !== user.id) {
          return state;
        }
        const deviceMap = new Map<string, SavedDevice>();
        // Keep owned / local non-shared devices intact; prune any revoked shared entries
        state.devices.forEach((dev) => {
          if (!dev.isShared || dev.userRole === 'OWNER') {
            deviceMap.set(dev.deviceId, dev);
          }
        });
        sharedDevices.forEach((shared) => {
          const existing = deviceMap.get(shared.deviceId);
          if (!existing || existing.userRole !== 'OWNER') {
            deviceMap.set(shared.deviceId, { ...(existing || {}), ...shared });
          }
        });

        const merged = Array.from(deviceMap.values());
        persistDevices(merged);
        const stillExists = state.activeDeviceId && merged.some((d) => d.deviceId === state.activeDeviceId);
        return {
          devices: merged,
          activeDeviceId: stillExists ? state.activeDeviceId : (merged[0]?.deviceId || null),
          sharedSyncStatus: 'verified',
          sharedSyncError: null,
          lastSharedSyncAt: new Date().toISOString(),
        };
      });
    } catch (e: any) {
      console.warn('[useDeviceStore] loadSharedDevices error:', e);
      set({
        sharedSyncStatus: 'offline',
        sharedSyncError: e?.message || 'Unable to refresh shared-device authorization while offline.',
      });
    }
  },

  subscribeToMembershipChanges: async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id || typeof (supabase as any).channel !== 'function') return;

      if (membershipChannel) {
        try {
          (supabase as any).removeChannel?.(membershipChannel);
        } catch {}
        membershipChannel = null;
      }

      membershipChannel = (supabase as any)
        .channel(`wsg-caregiver-membership-${user.id}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'device_caregivers',
            filter: `caregiver_user_id=eq.${user.id}`,
          },
          () => {
            get().loadSharedDevices().catch(() => {});
          }
        )
        .subscribe();
    } catch (e) {
      console.warn('[useDeviceStore] subscribeToMembershipChanges error:', e);
    }
  },

  unsubscribeFromMembershipChanges: () => {
    if (membershipChannel) {
      try {
        (supabase as any).removeChannel?.(membershipChannel);
      } catch {}
      membershipChannel = null;
    }
  },

  clearAccountSessionDevices: () => {
    ++sharedSyncGeneration;
    get().unsubscribeFromMembershipChanges();
    set((state) => {
      const preservedLocalBle = state.devices.filter(
        (d) => !d.isShared && d.connectionType === 'BLE' && d.userRole !== 'SHARED_VIEWER'
      );
      persistDevices(preservedLocalBle);
      const activePreserved = preservedLocalBle.some((d) => d.deviceId === state.activeDeviceId)
        ? state.activeDeviceId
        : (preservedLocalBle[0]?.deviceId || null);
      return {
        devices: preservedLocalBle,
        activeDeviceId: activePreserved,
        currentAccountUserId: null,
        sharedSyncStatus: 'idle',
        sharedSyncError: null,
        lastSharedSyncAt: null,
      };
    });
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

      // Execute atomic server-side ownership & secret vault transfer via RPC
      const { error: rpcErr } = await supabase.rpc('transfer_device_ownership', {
        p_device_id: deviceId,
        p_new_owner_email: cleanEmail,
      });

      if (rpcErr) {
        return { success: false, error: rpcErr.message || 'Ownership transfer failed.' };
      }

      // Remove current user's local device pairing token cleanly after ownership transfer
      try {
        await SecureTokenStorage.removeDeviceToken(deviceId);
      } catch {}

      // Remove transferred device from current user's owned list locally
      set((state) => {
        const updated = state.devices.filter((d) => d.deviceId !== deviceId);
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
