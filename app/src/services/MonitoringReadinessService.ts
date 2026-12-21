import { NativeModules, Platform } from 'react-native';
import { PermissionService, PermissionStatus } from './PermissionService';
import { EmergencyPushService } from './EmergencyPushService';
import { EmergencySoundService } from './EmergencySoundService';
import { BatteryOptimizationService } from './BatteryOptimizationService';

export type ReadinessOverallStatus = 'READY' | 'DEGRADED' | 'NOT_READY';

export interface ReadinessCheckItem {
  key:
    | 'notifications'
    | 'bluetooth'
    | 'channelImportance'
    | 'fullScreenIntent'
    | 'batteryOptimization'
    | 'nativeService'
    | 'pushToken'
    | 'internet'
    | 'gadget';
  label: string;
  mandatory: boolean;
  ok: boolean;
  statusText: string;
  remediation?: string;
}

export interface MonitoringReadinessReport {
  overallStatus: ReadinessOverallStatus;
  readyCount: number;
  totalCount: number;
  items: ReadinessCheckItem[];
  lastRecoveryReason: string | null;
  forceStopNote: string;
  evaluatedAt: string;
}

class MonitoringReadinessServiceClass {
  public async evaluateReadiness(): Promise<MonitoringReadinessReport> {
    const isAndroid = Platform.OS === 'android';
    const wsgFg = isAndroid ? NativeModules?.WSGForegroundService : null;

    let notifPerm: PermissionStatus = 'denied';
    let btPerm: PermissionStatus = 'denied';
    try {
      notifPerm = await PermissionService.checkNotificationPermission();
      btPerm = await PermissionService.checkBluetoothPermission();
    } catch {}

    let pushSummary: import('./EmergencyPushService').PushReadinessSummary = {
      permissionStatus: 'undetermined',
      hasExpoToken: false,
      registeredTokenPrefix: null,
    };
    try {
      pushSummary = await EmergencyPushService.getPushReadinessSummary();
    } catch {}

    let nativeMetrics: any = null;
    if (isAndroid && wsgFg && typeof wsgFg.getReadinessMetrics === 'function') {
      try {
        nativeMetrics = await wsgFg.getReadinessMetrics();
      } catch {}
    } else if (isAndroid && wsgFg && typeof wsgFg.canUseFullScreenIntent === 'function') {
      try {
        const fsi = await wsgFg.canUseFullScreenIntent();
        nativeMetrics = { canUseFullScreenIntent: Boolean(fsi) };
      } catch {}
    }

    let channelImportanceOk = !isAndroid;
    let channelStatusText = isAndroid ? 'Channel not initialized' : 'Supported';
    if (isAndroid) {
      if (nativeMetrics && typeof nativeMetrics.emergencyChannelImportance === 'number') {
        const imp = nativeMetrics.emergencyChannelImportance;
        const blocked = Boolean(nativeMetrics.emergencyChannelBlocked);
        channelImportanceOk = !blocked && imp >= 4; // IMPORTANCE_HIGH = 4
        channelStatusText = blocked
          ? 'Blocked by OS settings'
          : imp >= 4
          ? `HIGH (${imp})`
          : imp < 0
          ? 'Channel not created'
          : `Reduced (${imp}) — may not heads-up`;
      } else {
        try {
          const Notifications = require('expo-notifications');
          const ch = await Notifications.getNotificationChannelAsync(EmergencySoundService.constructor ? 'emergency_alerts_v2' : 'emergency_alerts_v2');
          if (ch) {
            channelImportanceOk = Number(ch.importance ?? 0) >= 4;
            channelStatusText = channelImportanceOk ? 'HIGH (emergency_alerts_v2)' : `Reduced (${ch.importance})`;
          }
        } catch {}
      }
    }

    const fullScreenGranted = !isAndroid
      ? true
      : typeof nativeMetrics?.canUseFullScreenIntent === 'boolean'
      ? nativeMetrics.canUseFullScreenIntent
      : false;

    const batteryUnrestricted = !isAndroid
      ? true
      : typeof nativeMetrics?.ignoringBatteryOptimizations === 'boolean'
      ? nativeMetrics.ignoringBatteryOptimizations
      : false;

    const nativeServiceRunning = !isAndroid
      ? true
      : Boolean(nativeMetrics?.serviceRunning);

    let supabaseConnected = false;
    let bleConnected = false;
    let cloudConnected = false;
    try {
      const { useAppStore } = require('../store/useAppStore');
      const { ConnectionManager } = require('./ConnectionManager');
      const appState = useAppStore.getState();
      const diag = ConnectionManager.getDiagnostics();
      supabaseConnected = appState.supabaseStatus === 'CONNECTED' || diag.phoneInternetState === 'connected';
      bleConnected = diag.bleState === 'connected';
      cloudConnected = diag.gadgetCloudState === 'connected' || diag.gadgetCloudState === 'degraded';
    } catch {}

    const gadgetOnline = bleConnected || cloudConnected;

    const items: ReadinessCheckItem[] = [
      {
        key: 'notifications',
        label: 'Notification Permission',
        mandatory: true,
        ok: notifPerm === 'granted',
        statusText: notifPerm.toUpperCase(),
        remediation: notifPerm === 'granted' ? undefined : 'Grant notification permission in App Settings.',
      },
      {
        key: 'bluetooth',
        label: 'Bluetooth Permission',
        mandatory: true,
        ok: btPerm === 'granted',
        statusText: btPerm.toUpperCase(),
        remediation: btPerm === 'granted' ? undefined : 'Allow Nearby Devices / Bluetooth Scan & Connect permissions.',
      },
      {
        key: 'channelImportance',
        label: 'Emergency Channel Importance',
        mandatory: true,
        ok: channelImportanceOk,
        statusText: channelStatusText,
        remediation: channelImportanceOk ? undefined : 'Set "Emergency Alerts (Life Safety)" channel to Urgent / Pop on screen.',
      },
      {
        key: 'fullScreenIntent',
        label: 'Full-Screen Lock-Screen Alert',
        mandatory: false, // Android 14+ restricts FSI for some apps; falls back to high-priority notification
        ok: fullScreenGranted,
        statusText: fullScreenGranted ? 'GRANTED' : 'DENIED (Heads-Up Notification Fallback Active)',
        remediation: fullScreenGranted
          ? undefined
          : 'Enable "Display full-screen notifications" in Android Settings if supported.',
      },
      {
        key: 'batteryOptimization',
        label: 'Battery Optimization Exemption',
        mandatory: false, // Improves OEM background reliability without gating basic operation
        ok: batteryUnrestricted,
        statusText: batteryUnrestricted ? 'UNRESTRICTED' : 'OPTIMIZED / RESTRICTED',
        remediation: batteryUnrestricted
          ? undefined
          : 'Set battery usage to Unrestricted to prevent OEM background termination.',
      },
      {
        key: 'nativeService',
        label: 'Native Background Guardian Service',
        mandatory: isAndroid,
        ok: nativeServiceRunning,
        statusText: nativeServiceRunning
          ? `RUNNING (${nativeMetrics?.nativeBleState || 'STANDBY'})`
          : isAndroid
          ? 'INACTIVE / NOT BOUND'
          : 'N/A',
        remediation: nativeServiceRunning ? undefined : 'Connect or arm a WSG-01 device to activate connectedDevice monitoring.',
      },
      {
        key: 'pushToken',
        label: 'Remote Push Token Registration',
        mandatory: true,
        ok: pushSummary.hasExpoToken,
        statusText: pushSummary.hasExpoToken
          ? `REGISTERED (${pushSummary.registeredTokenPrefix || 'Expo'})`
          : pushSummary.diagnosticCode === 'FIREBASE_CONFIG_MISSING'
          ? 'UNREGISTERED (Firebase google-services.json missing)'
          : 'MISSING / UNREGISTERED',
        remediation: pushSummary.hasExpoToken
          ? undefined
          : pushSummary.diagnosticMessage ||
            'Configure Firebase Android google-services.json + FCM v1 credentials and sign in to register push notifications.',
      },
      {
        key: 'internet',
        label: 'Mobile Internet & Backend Link',
        mandatory: true,
        ok: supabaseConnected,
        statusText: supabaseConnected ? 'CONNECTED' : 'OFFLINE / DISCONNECTED',
        remediation: supabaseConnected ? undefined : 'Verify mobile Wi-Fi or cellular data connectivity for remote push sync.',
      },
      {
        key: 'gadget',
        label: 'WSG-01 Gadget Link (BLE or Cloud)',
        mandatory: true,
        ok: gadgetOnline,
        statusText: bleConnected
          ? 'BLE CONNECTED'
          : cloudConnected
          ? 'CLOUD HEARTBEAT ACTIVE'
          : 'DISCONNECTED / OFFLINE',
        remediation: gadgetOnline ? undefined : 'Power WSG-01 on, verify Wi-Fi provisioning, or move within Bluetooth range.',
      },
    ];

    const mandatoryFailed = items.some((i) => i.mandatory && !i.ok);
    const optionalFailed = items.some((i) => !i.mandatory && !i.ok);

    let overallStatus: ReadinessOverallStatus = 'READY';
    if (mandatoryFailed) {
      overallStatus = 'NOT_READY';
    } else if (optionalFailed) {
      overallStatus = 'DEGRADED';
    }

    const readyCount = items.filter((i) => i.ok).length;

    return {
      overallStatus,
      readyCount,
      totalCount: items.length,
      items,
      lastRecoveryReason: nativeMetrics?.lastRecoveryReason || null,
      forceStopNote: BatteryOptimizationService.getManufacturerGuidance().forceStopWarning,
      evaluatedAt: new Date().toISOString(),
    };
  }
}

export const MonitoringReadinessService = new MonitoringReadinessServiceClass();
