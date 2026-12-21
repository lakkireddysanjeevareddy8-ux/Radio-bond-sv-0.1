import { DeviceConfig } from '../types';
import { storage } from './storage';
import { logger } from './logger';

const STARTUP_STATE_KEY = 'wsg_startup_recovery_v1';
const CONSECUTIVE_CRASH_THRESHOLD = 2;

// Keys safe to reset if startup crashes repeatedly due to corrupted local state.
// NEVER include pending emergencies, pending acknowledgements, or SecureTokenStorage pairing keys.
const NON_CRITICAL_RESETTABLE_KEYS = [
  'wsg_last_connected_device_meta',
  'wsg_primed_permissions',
  'wsg_manual_disconnect',
  'wsg_theme_preference_v1',
];

export interface StartupRecoveryState {
  consecutiveIncompleteStarts: number;
  lastStartMs: number;
  recoveryTriggeredAtIso: string | null;
}

export interface StartupRecoveryDecision {
  inRecoveryMode: boolean;
  consecutiveIncompleteStarts: number;
  recoveryTriggeredAtIso: string | null;
}

const DEFAULT_STARTUP_STATE: StartupRecoveryState = {
  consecutiveIncompleteStarts: 0,
  lastStartMs: 0,
  recoveryTriggeredAtIso: null,
};

let cachedRecoveryMode = false;

export function isStartupRecoveryMode(): boolean {
  return cachedRecoveryMode;
}

export function sanitizePrimedPermissions(
  raw: any
): { bluetooth: boolean; notifications: boolean; location: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { bluetooth: false, notifications: false, location: false };
  }
  return {
    bluetooth: Boolean(raw.bluetooth),
    notifications: Boolean(raw.notifications),
    location: Boolean(raw.location),
  };
}

export function sanitizeDeviceConfig(raw: any, defaultConfig: DeviceConfig): DeviceConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...defaultConfig };
  }
  const defaultQuiet = defaultConfig.quietHours ?? {
    enabled: false,
    startTime: '22:00',
    endTime: '07:00',
    emergencyBypass: true,
  };
  const mergedQuietHours =
    raw.quietHours && typeof raw.quietHours === 'object' && !Array.isArray(raw.quietHours)
      ? {
          enabled: Boolean(raw.quietHours.enabled),
          startTime:
            typeof raw.quietHours.startTime === 'string'
              ? raw.quietHours.startTime
              : defaultQuiet.startTime,
          endTime:
            typeof raw.quietHours.endTime === 'string'
              ? raw.quietHours.endTime
              : defaultQuiet.endTime,
          emergencyBypass:
            typeof raw.quietHours.emergencyBypass === 'boolean'
              ? raw.quietHours.emergencyBypass
              : defaultQuiet.emergencyBypass,
        }
      : { ...defaultQuiet };

  const keywords = Array.isArray(raw.emergencyKeywords)
    ? raw.emergencyKeywords.filter((k: any) => typeof k === 'string' && k.trim().length > 0)
    : defaultConfig.emergencyKeywords;

  return {
    ...defaultConfig,
    ...raw,
    deviceId: typeof raw.deviceId === 'string' && raw.deviceId.trim() ? raw.deviceId : defaultConfig.deviceId,
    deviceName:
      typeof raw.deviceName === 'string' && raw.deviceName.trim()
        ? raw.deviceName
        : defaultConfig.deviceName,
    stillnessThreshold: Number.isFinite(Number(raw.stillnessThreshold))
      ? Number(raw.stillnessThreshold)
      : defaultConfig.stillnessThreshold,
    responseTimeout: Number.isFinite(Number(raw.responseTimeout))
      ? Number(raw.responseTimeout)
      : defaultConfig.responseTimeout,
    alarmVolume: Number.isFinite(Number(raw.alarmVolume))
      ? Number(raw.alarmVolume)
      : defaultConfig.alarmVolume,
    emergencyKeywords: keywords.length > 0 ? keywords : defaultConfig.emergencyKeywords,
    quietHours: mergedQuietHours,
  };
}

export function sanitizeSavedDevicesList<T extends { deviceId?: any; name?: any }>(raw: any): T[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is T => Boolean(item && typeof item === 'object' && typeof item.deviceId === 'string' && item.deviceId.trim().length > 0))
    .map((item) => ({
      ...item,
      name: typeof item.name === 'string' && item.name.trim() ? item.name : 'Washroom Safety Guardian',
      isOnline: false,
    }));
}

/**
 * Records startup entry and checks whether previous launches terminated before becoming interactive.
 * On >=2 consecutive incomplete startups, resets non-critical UI/cache keys while strictly
 * preserving pending emergency queues, acks, and device pairing credentials.
 */
export async function beginStartupAttempt(): Promise<StartupRecoveryDecision> {
  try {
    const prevRaw = await storage.getJSON<any>(STARTUP_STATE_KEY, DEFAULT_STARTUP_STATE);
    const prevCount =
      prevRaw && typeof prevRaw === 'object' && Number.isFinite(Number(prevRaw.consecutiveIncompleteStarts))
        ? Math.max(0, Number(prevRaw.consecutiveIncompleteStarts))
        : 0;

    const nextCount = prevCount + 1;
    const triggeredRecovery = prevCount >= CONSECUTIVE_CRASH_THRESHOLD;
    let recoveryIso: string | null =
      typeof prevRaw?.recoveryTriggeredAtIso === 'string' ? prevRaw.recoveryTriggeredAtIso : null;

    if (triggeredRecovery) {
      cachedRecoveryMode = true;
      recoveryIso = new Date().toISOString();
      logger.warn('STARTUP_GUARD', `Entering safe recovery mode after ${prevCount} consecutive incomplete startups`, {
        consecutiveIncompleteStarts: prevCount,
      });
      await Promise.all(
        NON_CRITICAL_RESETTABLE_KEYS.map((key) => storage.removeItem(key).catch(() => {}))
      );
    }

    await storage.setJSON(STARTUP_STATE_KEY, {
      consecutiveIncompleteStarts: triggeredRecovery ? 1 : nextCount,
      lastStartMs: Date.now(),
      recoveryTriggeredAtIso: recoveryIso,
    });

    return {
      inRecoveryMode: triggeredRecovery,
      consecutiveIncompleteStarts: nextCount,
      recoveryTriggeredAtIso: recoveryIso,
    };
  } catch (e) {
    logger.warn('STARTUP_GUARD', 'beginStartupAttempt non-fatal error', e);
    return {
      inRecoveryMode: false,
      consecutiveIncompleteStarts: 0,
      recoveryTriggeredAtIso: null,
    };
  }
}

export async function markStartupHealthy(): Promise<void> {
  cachedRecoveryMode = false;
  try {
    const prevRaw = await storage.getJSON<any>(STARTUP_STATE_KEY, DEFAULT_STARTUP_STATE);
    await storage.setJSON(STARTUP_STATE_KEY, {
      consecutiveIncompleteStarts: 0,
      lastStartMs: Date.now(),
      recoveryTriggeredAtIso:
        typeof prevRaw?.recoveryTriggeredAtIso === 'string' ? prevRaw.recoveryTriggeredAtIso : null,
    });
  } catch {}
}

export function resetStartupRecoveryCacheForTesting(): void {
  cachedRecoveryMode = false;
}
