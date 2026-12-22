import { Platform, NativeModules } from 'react-native';
import { logger } from '../utils/logger';
import { useAppStore } from '../store/useAppStore';
import { useDeviceStore, SavedDevice } from '../store/useDeviceStore';
import { useConnectionStore } from '../store/useConnectionStore';
import { ConnectionManager } from './ConnectionManager';
import { BluetoothService } from './bluetoothService';
import { PendingEmergencyQueueService } from './PendingEmergencyQueueService';
import { PendingAckQueueService } from './PendingAckQueueService';
import { NotificationHealthService } from './NotificationHealthService';
import { sanitizeDeviceConfig, sanitizeSavedDevicesList } from '../utils/startupRecovery';

export type RecoveryTrigger =
  | 'STALLED_BLE'
  | 'INVALID_CONNECTION_STATE'
  | 'STALE_TELEMETRY'
  | 'FAILED_CLOUD_SYNC'
  | 'CORRUPTED_CACHE'
  | 'EXPIRED_AUTH_SESSION'
  | 'FAILED_PUSH_REGISTRATION'
  | 'NATIVE_SERVICE_INTERRUPTED';

export type RecoveryStatus = 'IDLE' | 'RECOVERING' | 'DEGRADED' | 'COOLDOWN';

export interface RecoveryAttemptRecord {
  trigger: RecoveryTrigger;
  atIso: string;
  outcome: 'RECOVERED' | 'SKIPPED_COOLDOWN' | 'DEGRADED' | 'BLOCKED';
  actionTaken: string;
}

export interface MonitoringContinuitySnapshot {
  lastGadgetCommAtIso: string | null;
  lastCloudSyncAtIso: string | null;
  monitoringInterruptionMs: number | null;
  monitoringInterruptionLabel: string;
  pendingEmergencySyncCount: number;
  recoveryStatus: RecoveryStatus;
  lastRecoveryAttempt: RecoveryAttemptRecord | null;
  limitedProtectionReason: string | null;
  recommendedUserAction: string;
  emergencyPriorityActive: boolean;
  evaluatedAtIso: string;
}

const COOLDOWN_MS_BY_TRIGGER = 15_000;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_RECOVERIES_PER_WINDOW = 5;

class SystemRecoveryEngineClass {
  private recoveryStatus: RecoveryStatus = 'IDLE';
  private lastAttempt: RecoveryAttemptRecord | null = null;
  private lastTriggerTimestamps: Map<RecoveryTrigger, number> = new Map();
  private recentRecoveryTimestamps: number[] = [];
  private inFlightRecovery: Promise<RecoveryAttemptRecord> | null = null;

  /**
   * Emergency-Priority Resource Guard:
   * Returns true while an active emergency or unsynced ACTIVE_EMERGENCY outbox item is in flight.
   * Non-critical diagnostics, routine Wi-Fi scans, and 3D animations should yield to this.
   */
  public isEmergencyPriorityActive(): boolean {
    try {
      const activeEmg = useAppStore.getState().activeEmergency;
      if (activeEmg && String(activeEmg.status).toUpperCase() === 'ACTIVE') {
        return true;
      }
      if (PendingEmergencyQueueService.isEmergencyPriorityActive()) {
        return true;
      }
    } catch {}
    return false;
  }

  public getStatus(): RecoveryStatus {
    return this.recoveryStatus;
  }

  public getLastAttempt(): RecoveryAttemptRecord | null {
    return this.lastAttempt;
  }

  public resetForAccountSwitch(): void {
    this.recoveryStatus = 'IDLE';
    this.lastAttempt = null;
    this.lastTriggerTimestamps.clear();
    this.recentRecoveryTimestamps = [];
    this.inFlightRecovery = null;
  }

  public resetForTesting(): void {
    this.resetForAccountSwitch();
  }

  private formatDuration(ms: number): string {
    const sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const remSec = sec % 60;
    if (min < 60) return `${min}m ${remSec}s`;
    const hr = Math.floor(min / 60);
    return `${hr}h ${min % 60}m`;
  }

  public async getContinuitySnapshot(): Promise<MonitoringContinuitySnapshot> {
    const appState = useAppStore.getState();
    const diag = ConnectionManager.getDiagnostics();
    const activeDevice = useDeviceStore.getState().getActiveDevice();
    const connState = useConnectionStore.getState();

    const lastGadgetMs =
      diag.lastBleSuccessAt ||
      (appState.telemetry?.timestamp ? Date.parse(appState.telemetry.timestamp) : NaN);
    const lastGadgetCommAtIso =
      Number.isFinite(lastGadgetMs) && lastGadgetMs > 0
        ? new Date(lastGadgetMs).toISOString()
        : null;

    const [emgHealth, ackQueue, notifHealth] = await Promise.all([
      PendingEmergencyQueueService.getQueueHealth().catch(() => null),
      PendingAckQueueService.getQueue().catch(() => []),
      NotificationHealthService.evaluateHealth(activeDevice?.logicalDeviceId || activeDevice?.deviceId || null).catch(
        () => null
      ),
    ]);

    const pendingAcks = Array.isArray(ackQueue)
      ? ackQueue.filter((a) => a.syncStatus !== 'SYNCED').length
      : 0;
    const pendingEmergencySyncCount = (emgHealth?.pendingCount || 0) + pendingAcks;

    const lastCloudSyncAtIso =
      emgHealth?.lastFlushAtIso ||
      (diag.lastCloudHeartbeatAt ? new Date(diag.lastCloudHeartbeatAt).toISOString() : null);

    const bleConnected = connState.status === 'connected' || appState.bluetoothStatus === 'CONNECTED';
    const isStale =
      !bleConnected &&
      Number.isFinite(lastGadgetMs) &&
      lastGadgetMs > 0 &&
      Date.now() - lastGadgetMs > 15_000;

    const monitoringInterruptionMs =
      !bleConnected && Number.isFinite(lastGadgetMs) && lastGadgetMs > 0
        ? Math.max(0, Date.now() - lastGadgetMs)
        : null;

    const monitoringInterruptionLabel = bleConnected
      ? 'None (Live BLE link active)'
      : monitoringInterruptionMs !== null
      ? `${this.formatDuration(monitoringInterruptionMs)} since last verified communication`
      : 'No verified gadget communication recorded in this session';

    const reasons: string[] = [];
    if (!bleConnected && appState.esp32CloudStatus !== 'CONNECTED') {
      reasons.push('Gadget is not connected via Bluetooth or cloud heartbeat.');
    } else if (isStale) {
      reasons.push('Gadget telemetry is stale.');
    }
    if (notifHealth?.limitedProtectionActive && notifHealth.limitedProtectionReason) {
      reasons.push(notifHealth.limitedProtectionReason);
    }
    if ((emgHealth?.authExpiredCount || 0) > 0) {
      reasons.push(`${emgHealth?.authExpiredCount} queued emergency event(s) require fresh sign-in.`);
    } else if (pendingEmergencySyncCount > 0) {
      reasons.push(`${pendingEmergencySyncCount} safety item(s) waiting for cloud synchronization.`);
    }

    let recommendedUserAction = 'No action required. Monitoring systems operating within verified parameters.';
    if ((emgHealth?.authExpiredCount || 0) > 0) {
      recommendedUserAction = 'Sign in again to synchronize pending offline safety records.';
    } else if (!bleConnected) {
      recommendedUserAction = 'Ensure WSG-01 is powered on and within Bluetooth range, or tap Retry Connection.';
    } else if (notifHealth?.limitedProtectionActive) {
      recommendedUserAction = 'Open Emergency Alert Settings -> Notification Health to review missing Firebase/permission prerequisites.';
    }

    return {
      lastGadgetCommAtIso,
      lastCloudSyncAtIso,
      monitoringInterruptionMs,
      monitoringInterruptionLabel,
      pendingEmergencySyncCount,
      recoveryStatus: this.recoveryStatus,
      lastRecoveryAttempt: this.lastAttempt,
      limitedProtectionReason: reasons.length > 0 ? reasons.join(' ') : null,
      recommendedUserAction,
      emergencyPriorityActive: this.isEmergencyPriorityActive(),
      evaluatedAtIso: new Date().toISOString(),
    };
  }

  public async recover(trigger: RecoveryTrigger, nowMs: number = Date.now()): Promise<RecoveryAttemptRecord> {
    if (this.inFlightRecovery) {
      return this.inFlightRecovery;
    }

    const lastForTrigger = this.lastTriggerTimestamps.get(trigger) || 0;
    this.recentRecoveryTimestamps = this.recentRecoveryTimestamps.filter((ts) => nowMs - ts <= WINDOW_MS);

    if (
      nowMs - lastForTrigger < COOLDOWN_MS_BY_TRIGGER ||
      this.recentRecoveryTimestamps.length >= MAX_RECOVERIES_PER_WINDOW
    ) {
      this.recoveryStatus = 'COOLDOWN';
      const skipped: RecoveryAttemptRecord = {
        trigger,
        atIso: new Date(nowMs).toISOString(),
        outcome: 'SKIPPED_COOLDOWN',
        actionTaken: 'Rate-limited to prevent recovery loop and battery drain.',
      };
      this.lastAttempt = skipped;
      return skipped;
    }

    this.lastTriggerTimestamps.set(trigger, nowMs);
    this.recentRecoveryTimestamps.push(nowMs);
    this.recoveryStatus = 'RECOVERING';

    const task = (async (): Promise<RecoveryAttemptRecord> => {
      await Promise.resolve();
      try {
        let outcome: RecoveryAttemptRecord['outcome'] = 'RECOVERED';
        let actionTaken = 'No action required';

        switch (trigger) {
          case 'STALLED_BLE': {
            const cmState = ConnectionManager.getState();
            if (cmState === 'DISCONNECTED' || cmState === 'FAILED' || cmState === 'IDLE') {
              await ConnectionManager.retry().catch(() => {
                outcome = 'DEGRADED';
              });
              actionTaken = 'Initiated bounded ConnectionManager.retry() for stalled BLE link.';
            } else {
              actionTaken = `BLE link in ${cmState}; avoided duplicate reconnect.`;
            }
            break;
          }
          case 'INVALID_CONNECTION_STATE': {
            const appBt = useAppStore.getState().bluetoothStatus;
            const cmState = ConnectionManager.getState();
            if (cmState === 'CONNECTED' && appBt !== 'CONNECTED') {
              useAppStore.getState().setBluetoothStatus('CONNECTED');
              actionTaken = 'Reconciled useAppStore.bluetoothStatus with ConnectionManager CONNECTED state.';
            } else if (cmState === 'DISCONNECTED' && appBt === 'CONNECTED') {
              useAppStore.getState().setBluetoothStatus('DISCONNECTED');
              actionTaken = 'Cleared stale CONNECTED flag after ConnectionManager disconnected.';
            } else {
              actionTaken = 'Connection state stores already consistent.';
            }
            break;
          }
          case 'STALE_TELEMETRY': {
            const session = ConnectionManager.getActiveSession() || BluetoothService.getActiveSession();
            if (session) {
              await BluetoothService.sendCommand(session, { cmd: 'GET_STATUS' }).catch(() => {
                outcome = 'DEGRADED';
              });
              actionTaken = 'Requested fresh GET_STATUS over active BLE session.';
            } else {
              outcome = 'DEGRADED';
              actionTaken = 'No active BLE session; stale telemetry preserved without fabricating live status.';
            }
            break;
          }
          case 'FAILED_CLOUD_SYNC': {
            await PendingEmergencyQueueService.flushPending(undefined, { forceImmediate: true });
            await PendingAckQueueService.flushPending(undefined, { respectBackoff: false });
            actionTaken = 'Flushed pending offline emergency and acknowledgement queues.';
            break;
          }
          case 'CORRUPTED_CACHE': {
            const state = useAppStore.getState();
            if (state.deviceConfig) {
              state.setDeviceConfig(sanitizeDeviceConfig(state.deviceConfig, state.deviceConfig));
            }
            const devStore = useDeviceStore.getState();
            const cleaned = sanitizeSavedDevicesList<SavedDevice>(devStore.devices);
            useDeviceStore.setState({ devices: cleaned });
            actionTaken = 'Sanitized cached device config and device list without deleting user or outbox data.';
            break;
          }
          case 'EXPIRED_AUTH_SESSION': {
            outcome = 'BLOCKED';
            actionTaken = 'Preserved pending emergency records safely; user sign-in required to refresh JWT.';
            break;
          }
          case 'FAILED_PUSH_REGISTRATION': {
            const activeDev = useDeviceStore.getState().getActiveDevice();
            const { EmergencyPushService } = require('./EmergencyPushService');
            const token = await EmergencyPushService.registerForPushNotifications(
              activeDev?.logicalDeviceId || activeDev?.deviceId || 'WSG-000001'
            );
            if (!token) {
              outcome = 'DEGRADED';
              actionTaken = 'Push registration remains incomplete (check Notification Health diagnostics).';
            } else {
              actionTaken = 'Re-registered Expo push token with Supabase.';
            }
            break;
          }
          case 'NATIVE_SERVICE_INTERRUPTED': {
            if (Platform.OS === 'android') {
              const wsgFg = NativeModules?.WSGForegroundService;
              const conn = ConnectionManager.getConnectedDevice();
              if (wsgFg && typeof wsgFg.startService === 'function' && conn?.name) {
                await wsgFg.startService(conn.name, `Connected to ${conn.name} — 24/7 safety monitoring active`).catch(() => {
                  outcome = 'DEGRADED';
                });
                actionTaken = 'Requested native connectedDevice foreground service restoration.';
              } else {
                outcome = 'DEGRADED';
                actionTaken = 'Native FGS not started (device unlinked or permission unavailable).';
              }
            } else {
              actionTaken = 'Native Android FGS not applicable on this platform.';
            }
            break;
          }
        }

        this.recoveryStatus = outcome === 'RECOVERED' ? 'IDLE' : 'DEGRADED';
        const record: RecoveryAttemptRecord = {
          trigger,
          atIso: new Date(nowMs).toISOString(),
          outcome,
          actionTaken,
        };
        this.lastAttempt = record;
        logger.info('RECOVERY_ENGINE', `Recovery ${trigger}: ${outcome}`, { actionTaken });
        return record;
      } catch (err: any) {
        this.recoveryStatus = 'DEGRADED';
        const failed: RecoveryAttemptRecord = {
          trigger,
          atIso: new Date(nowMs).toISOString(),
          outcome: 'DEGRADED',
          actionTaken: err?.message || 'Recovery failed cleanly without crash.',
        };
        this.lastAttempt = failed;
        return failed;
      } finally {
        this.inFlightRecovery = null;
      }
    })();

    this.inFlightRecovery = task;
    return task;
  }
}

export const SystemRecoveryEngine = new SystemRecoveryEngineClass();
