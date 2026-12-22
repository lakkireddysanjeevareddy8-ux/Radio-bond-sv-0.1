import { create } from 'zustand';
import { DeviceConfig, Telemetry, EmergencyEvent, SafetyState, EscalationLogEntry, DeviceHealth } from '../types';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '../services/supabaseClient';
import { storage } from '../utils/storage';
import { sanitizeDeviceConfig, sanitizePrimedPermissions } from '../utils/startupRecovery';

export type HardwareMode = 'REAL_HARDWARE' | 'DEMO_SIMULATOR';

interface AppState {
  // Runtime Mode
  hardwareMode: HardwareMode;
  setHardwareMode: (mode: HardwareMode) => void;
  hasCompletedSafetyOnboarding: boolean;
  setHasCompletedSafetyOnboarding: (completed: boolean) => void;
  isStorageLoaded: boolean;
  initAppStore: () => Promise<boolean>;
  hasPrimedPermissions: {
    bluetooth: boolean;
    notifications: boolean;
    location: boolean;
  };
  setPermissionPrimed: (type: 'bluetooth' | 'notifications' | 'location') => void;

  // Device
  deviceConfig: DeviceConfig | null;
  setDeviceConfig: (config: DeviceConfig) => void;
  
  // Telemetry
  telemetry: Telemetry | null;
  setTelemetry: (telemetry: Telemetry | null) => void;

  // Health Heartbeat & Diagnostics
  deviceHealth: DeviceHealth | null;
  setDeviceHealth: (health: DeviceHealth | null) => void;
  
  // Connection
  isOnline: boolean;
  setIsOnline: (isOnline: boolean) => void;
  deviceNotResponding: boolean;
  setDeviceNotResponding: (notResponding: boolean) => void;
  bluetoothStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'FAILED' | 'BLUETOOTH_OFF' | 'CHECKING';
  setBluetoothStatus: (status: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'FAILED' | 'BLUETOOTH_OFF' | 'CHECKING') => void;
  wifiStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'FAILED';
  setWifiStatus: (status: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'FAILED') => void;
  supabaseStatus: 'CONNECTED' | 'DISCONNECTED' | 'CHECKING';
  setSupabaseStatus: (status: 'CONNECTED' | 'DISCONNECTED' | 'CHECKING') => void;
  esp32CloudStatus: 'CONNECTED' | 'DISCONNECTED';
  setEsp32CloudStatus: (status: 'CONNECTED' | 'DISCONNECTED') => void;
  cloudStatus: 'CONNECTED' | 'DISCONNECTED';
  setCloudStatus: (status: 'CONNECTED' | 'DISCONNECTED') => void;
  radarStatus: 'OK' | 'DEGRADED' | 'FAULT';
  setRadarStatus: (status: 'OK' | 'DEGRADED' | 'FAULT') => void;
  micStatus: 'OK' | 'FAULT';
  setMicStatus: (status: 'OK' | 'FAULT') => void;
  voiceInferenceStatus: 'DISABLED' | 'ACTIVE' | 'NOT_SUPPORTED';
  setVoiceInferenceStatus: (status: 'DISABLED' | 'ACTIVE' | 'NOT_SUPPORTED') => void;
  refreshCloudConnectivity: () => Promise<boolean>;
  fakeWifiConnected: boolean;
  setFakeWifiConnected: (fake: boolean) => void;

  // Events
  activeEmergency: EmergencyEvent | null;
  setActiveEmergency: (event: EmergencyEvent | null) => void;
  escalationLogs: EscalationLogEntry[];
  setEscalationLogs: (logs: EscalationLogEntry[]) => void;
  
  // Voice feedback
  voicePrompt: string | null;
  setVoicePrompt: (prompt: string | null) => void;

  // Device Error Banner
  deviceError: { code: string; message: string; timestamp: string } | null;
  setDeviceError: (error: { code: string; message: string; timestamp: string } | null) => void;

  // Mode (Legacy compatibility, kept in sync with hardwareMode)
  isSimulatorMode: boolean;
  setIsSimulatorMode: (isSimulator: boolean) => void;

  // Phase 9 Display, Accessibility & Guided Onboarding Progress (Local App Only)
  themePreference: 'light' | 'dark' | 'system';
  setThemePreference: (pref: 'light' | 'dark' | 'system') => void;
  reducedMotionEnabled: boolean;
  setReducedMotionEnabled: (enabled: boolean) => void;
  largeTextEnabled: boolean;
  setLargeTextEnabled: (enabled: boolean) => void;
  onboardingChecklist: Record<string, boolean>;
  setOnboardingStepCompleted: (stepKey: string, completed: boolean) => void;

  // Auth
  user: User | null;
  session: Session | null;
  setUser: (user: User | null) => void;
  setSession: (session: Session | null) => void;
  initializeSupabase: () => void;
  signOut: () => Promise<void>;
}

const defaultConfig: DeviceConfig = {
  deviceId: 'WSG-000001',
  deviceName: 'Washroom Safety Guardian',
  stillnessThreshold: 25,
  responseTimeout: 15,
  t1ThresholdSeconds: 300, // 5 min default
  repeatIntervalSeconds: 15,
  alarmVolume: 80,
  voiceDetectionEnabled: true,
  speakerEnabled: true,
  emergencyKeywords: ['HELP', 'EMERGENCY', 'SAVE ME'],
  voiceSensitivity: 'Medium',
  emergencyEscalation: 'VOICE_AND_ALERT',
  quietHours: {
    enabled: false,
    startTime: '22:00',
    endTime: '07:00',
    emergencyBypass: true,
  },
};

const CONFIG_STORAGE_KEY = 'washroom_safeguard_config_v1';
const ONBOARDING_STORAGE_KEY = 'washroom_safety_onboarding_v1';
const HARDWARE_MODE_STORAGE_KEY = 'washroom_hardware_mode_v1';
const PRIMED_PERMISSIONS_STORAGE_KEY = 'wsg_primed_permissions';

// Synchronous initial fallbacks (for web / immediate rendering before async hydrate)
const loadPersistedConfigSync = (): DeviceConfig => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
      if (raw) {
        return sanitizeDeviceConfig(JSON.parse(raw), defaultConfig);
      }
    }
  } catch (e) {}
  return defaultConfig;
};

const loadPersistedOnboardingSync = (): boolean => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === 'true';
    }
  } catch (e) {}
  return false;
};

const loadPersistedPrimedPermissionsSync = (): { bluetooth: boolean; notifications: boolean; location: boolean } => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(PRIMED_PERMISSIONS_STORAGE_KEY);
      if (raw) {
        return sanitizePrimedPermissions(JSON.parse(raw));
      }
    }
  } catch {}
  return { bluetooth: false, notifications: false, location: false };
};

const loadPersistedHardwareModeSync = (): HardwareMode => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const mode = window.localStorage.getItem(HARDWARE_MODE_STORAGE_KEY);
      if (mode === 'DEMO_SIMULATOR' || mode === 'REAL_HARDWARE') {
        return mode;
      }
    }
  } catch (e) {}
  return 'REAL_HARDWARE';
};

const initialHardwareMode = loadPersistedHardwareModeSync();

export const useAppStore = create<AppState>((set, get) => ({
  // Runtime Mode
  hardwareMode: initialHardwareMode,
  setHardwareMode: (mode) => {
    storage.setItem(HARDWARE_MODE_STORAGE_KEY, mode);
    const isSim = mode === 'DEMO_SIMULATOR';
    set({
      hardwareMode: mode,
      isSimulatorMode: isSim,
      fakeWifiConnected: false,
      telemetry: isSim ? get().telemetry : null,
      isOnline: isSim ? true : false,
    });
  },

  isStorageLoaded: false,
  initAppStore: async () => {
    try {
      const [onboardingVal, configVal, modeVal, primedVal] = await Promise.all([
        storage.getItem(ONBOARDING_STORAGE_KEY),
        storage.getJSON<DeviceConfig | null>(CONFIG_STORAGE_KEY, null),
        storage.getItem(HARDWARE_MODE_STORAGE_KEY),
        storage.getJSON<{ bluetooth: boolean; notifications: boolean; location: boolean } | null>(PRIMED_PERMISSIONS_STORAGE_KEY, null),
      ]);

      const isCompleted = onboardingVal === 'true';
      const updates: Partial<AppState> = {
        isStorageLoaded: true,
        hasCompletedSafetyOnboarding: isCompleted,
      };

      if (configVal) {
        updates.deviceConfig = sanitizeDeviceConfig(configVal, defaultConfig);
      }
      if (modeVal === 'DEMO_SIMULATOR' || modeVal === 'REAL_HARDWARE') {
        updates.hardwareMode = modeVal as HardwareMode;
        updates.isSimulatorMode = modeVal === 'DEMO_SIMULATOR';
      }
      if (primedVal) {
        updates.hasPrimedPermissions = sanitizePrimedPermissions(primedVal);
      }

      set(updates);
      return isCompleted;
    } catch (e) {
      console.warn('[useAppStore] initAppStore error:', e);
      set({ isStorageLoaded: true });
      return get().hasCompletedSafetyOnboarding;
    }
  },

  hasCompletedSafetyOnboarding: loadPersistedOnboardingSync(),
  setHasCompletedSafetyOnboarding: (completed) => {
    storage.setItem(ONBOARDING_STORAGE_KEY, completed ? 'true' : 'false');
    set({ hasCompletedSafetyOnboarding: completed });
  },

  hasPrimedPermissions: loadPersistedPrimedPermissionsSync(),
  setPermissionPrimed: (type) => {
    const current = get().hasPrimedPermissions;
    const next = { ...current, [type]: true };
    storage.setJSON(PRIMED_PERMISSIONS_STORAGE_KEY, next);
    set({ hasPrimedPermissions: next });
  },

  // Device config
  deviceConfig: loadPersistedConfigSync(),
  setDeviceConfig: (config) => {
    storage.setJSON(CONFIG_STORAGE_KEY, config);
    set({ deviceConfig: config });
  },

  // Telemetry: null in REAL_HARDWARE mode until live data arrives from device
  telemetry: initialHardwareMode === 'DEMO_SIMULATOR' ? {
    deviceId: 'DEMO-DEVICE',
    timestamp: new Date().toISOString(),
    presence: false,
    movement: false,
    stillnessSeconds: 0,
    state: 'IDLE',
    voiceDetected: false,
    wifiRSSI: -58,
    uptime: 0,
    firmwareVersion: '1.0.0-sim',
  } : null,
  setTelemetry: (telemetry) => set({ telemetry }),

  // Health Heartbeat & Diagnostics
  deviceHealth: null,
  setDeviceHealth: (deviceHealth) => set({ deviceHealth }),

  // Connection status: strictly independent
  isOnline: initialHardwareMode === 'DEMO_SIMULATOR',
  setIsOnline: (isOnline) => set({ isOnline }),
  deviceNotResponding: false,
  setDeviceNotResponding: (deviceNotResponding) => set({ deviceNotResponding }),
  bluetoothStatus: 'DISCONNECTED',
  setBluetoothStatus: (bluetoothStatus) => set({ bluetoothStatus }),
  wifiStatus: 'DISCONNECTED',
  setWifiStatus: (wifiStatus) => set({ wifiStatus }),
  supabaseStatus: 'DISCONNECTED',
  setSupabaseStatus: (supabaseStatus) => set({
    supabaseStatus,
    cloudStatus: supabaseStatus === 'CONNECTED' ? 'CONNECTED' : 'DISCONNECTED',
  }),
  esp32CloudStatus: 'DISCONNECTED',
  setEsp32CloudStatus: (esp32CloudStatus) => set({ esp32CloudStatus }),
  cloudStatus: 'DISCONNECTED',
  setCloudStatus: (cloudStatus) => set({ cloudStatus }),
  radarStatus: 'OK',
  setRadarStatus: (radarStatus) => set({ radarStatus }),
  micStatus: 'FAULT',
  setMicStatus: (micStatus) => set({ micStatus }),
  voiceInferenceStatus: 'DISABLED',
  setVoiceInferenceStatus: (voiceInferenceStatus) => set({ voiceInferenceStatus }),
  refreshCloudConnectivity: async () => {
    try {
      const { DeviceProvisioningService } = require('../services/deviceProvisioningService');
      const isOk = await DeviceProvisioningService.checkCloudConnectivity(3500);
      const newStatus = isOk ? 'CONNECTED' : 'DISCONNECTED';
      set({
        supabaseStatus: newStatus,
        cloudStatus: newStatus,
      });
      if (isOk) {
        try {
          const { PendingEmergencyQueueService } = require('../services/PendingEmergencyQueueService');
          const { PendingAckQueueService } = require('../services/PendingAckQueueService');
          Promise.resolve(PendingEmergencyQueueService?.flushPending?.())
            .then(() => PendingAckQueueService?.flushPending?.())
            .catch?.(() => {});
        } catch {}
      }
      return isOk;
    } catch {
      set({
        supabaseStatus: 'DISCONNECTED',
        cloudStatus: 'DISCONNECTED',
      });
      return false;
    }
  },
  fakeWifiConnected: false,
  setFakeWifiConnected: (fakeWifiConnected) => {
    // Only permit fake Wi-Fi in DEMO_SIMULATOR mode
    if (get().hardwareMode !== 'DEMO_SIMULATOR') {
      console.warn('[Store] fakeWifiConnected rejected: Application is in REAL_HARDWARE mode.');
      set({ fakeWifiConnected: false });
      return;
    }
    set({ fakeWifiConnected });
  },

  // Emergency events
  activeEmergency: null,
  setActiveEmergency: (activeEmergency) => {
    if (activeEmergency) {
      const current = get().activeEmergency;
      if (current && current.status === 'ACTIVE') {
        if (current.id === activeEmergency.id || current.eventId === activeEmergency.eventId) {
          console.log(`[event] ignored (already handled / duplicate id): ${activeEmergency.id}`);
          return;
        }
        const currentTs = new Date(current.timestamp).getTime();
        const eventTs = new Date(activeEmergency.timestamp).getTime();
        if (current.deviceId === activeEmergency.deviceId && Math.abs(currentTs - eventTs) < 10000) {
          console.log(`[event] ignored (already handled / active within 10s): ${activeEmergency.id}`);
          return;
        }
      }
    }
    set({ activeEmergency });
  },
  escalationLogs: [],
  setEscalationLogs: (escalationLogs) => set({ escalationLogs }),

  // Voice feedback
  voicePrompt: null,
  setVoicePrompt: (voicePrompt) => set({ voicePrompt }),

  // Device Error Banner
  deviceError: null,
  setDeviceError: (deviceError) => set({ deviceError }),

  // Simulator mode toggle (syncs with hardwareMode)
  isSimulatorMode: initialHardwareMode === 'DEMO_SIMULATOR',
  setIsSimulatorMode: (isSimulatorMode) => {
    const mode = isSimulatorMode ? 'DEMO_SIMULATOR' : 'REAL_HARDWARE';
    get().setHardwareMode(mode);
  },

  // Phase 9 Display, Accessibility & Guided Onboarding Progress
  themePreference: 'light',
  setThemePreference: (themePreference) => {
    set({ themePreference });
    storage.setItem('wsg_theme_preference_v1', themePreference).catch(() => {});
  },
  reducedMotionEnabled: false,
  setReducedMotionEnabled: (reducedMotionEnabled) => {
    set({ reducedMotionEnabled });
    storage.setJSON('wsg_reduced_motion_v1', reducedMotionEnabled).catch(() => {});
  },
  largeTextEnabled: false,
  setLargeTextEnabled: (largeTextEnabled) => {
    set({ largeTextEnabled });
    storage.setJSON('wsg_large_text_v1', largeTextEnabled).catch(() => {});
  },
  onboardingChecklist: {},
  setOnboardingStepCompleted: (stepKey, completed) => {
    const next = { ...get().onboardingChecklist, [stepKey]: completed };
    set({ onboardingChecklist: next });
    storage.setJSON('wsg_onboarding_checklist_v1', next).catch(() => {});
  },

  // Auth
  user: null,
  session: null,
  setUser: (user) => set({ user }),
  setSession: (session) => set({ session }),
  initializeSupabase: async () => {
    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error) console.error('Supabase session fetch error:', error);
      if (session) {
        set({ user: session.user, session });
      }
      supabase.auth.onAuthStateChange((_event, newSession) => {
        const prevUid = get().user?.id || null;
        const nextUid = newSession?.user?.id || null;
        if (prevUid && prevUid !== nextUid) {
          try {
            const { ConnectionManager } = require('../services/ConnectionManager');
            ConnectionManager.resetForAccountSwitch?.('Auth account changed');
            const { SystemRecoveryEngine } = require('../services/SystemRecoveryEngine');
            SystemRecoveryEngine.resetForAccountSwitch?.();
          } catch {}
        }
        set({ user: newSession?.user ?? null, session: newSession ?? null });
        if (nextUid && (_event === 'SIGNED_IN' || _event === 'TOKEN_REFRESHED')) {
          try {
            const { PendingEmergencyQueueService } = require('../services/PendingEmergencyQueueService');
            const { PendingAckQueueService } = require('../services/PendingAckQueueService');
            Promise.resolve(PendingEmergencyQueueService?.flushPending?.(nextUid, { forceImmediate: true }))
              .then(() => PendingAckQueueService?.flushPending?.(nextUid, { respectBackoff: false }))
              .catch?.(() => {});
          } catch {}
        }
      });

      const deviceUuid = process.env.EXPO_PUBLIC_DEVICE_UUID;
      if (deviceUuid) {
        const current = get().deviceConfig;
        if (current) {
          set({ deviceConfig: { ...current, deviceId: deviceUuid } });
        }
      }
    } catch (e) {
      console.warn('Supabase auth init note:', e);
    }
  },
  signOut: async () => {
    try {
      const { ConnectionManager } = require('../services/ConnectionManager');
      if (typeof ConnectionManager?.resetForAccountSwitch === 'function') {
        await ConnectionManager.resetForAccountSwitch('User signed out');
      }
      const { SystemRecoveryEngine } = require('../services/SystemRecoveryEngine');
      SystemRecoveryEngine.resetForAccountSwitch?.();
    } catch {}
    try {
      const { EmergencyPushService } = require('../services/EmergencyPushService');
      if (typeof EmergencyPushService?.deactivateCurrentInstallationToken === 'function') {
        await EmergencyPushService.deactivateCurrentInstallationToken();
      }
    } catch {}
    try {
      const { useDeviceStore } = require('./useDeviceStore');
      if (typeof useDeviceStore?.getState === 'function') {
        useDeviceStore.getState().clearAccountSessionDevices?.();
      }
    } catch {}
    try {
      const { useTrustedContactStore } = require('./useTrustedContactStore');
      if (typeof useTrustedContactStore?.getState === 'function') {
        useTrustedContactStore.getState().resetStore?.();
      }
    } catch {}
    await supabase.auth.signOut();
    set({ user: null, session: null });
  },
}));

