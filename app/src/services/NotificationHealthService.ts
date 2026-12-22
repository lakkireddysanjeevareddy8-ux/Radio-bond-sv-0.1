import { Platform } from 'react-native';
import { EmergencyPushService, PushReadinessSummary } from './EmergencyPushService';
import { MonitoringReadinessService, MonitoringReadinessReport } from './MonitoringReadinessService';
import { PermissionService } from './PermissionService';
import { storage } from '../utils/storage';

const LAST_TEST_NOTIF_KEY = 'wsg_last_test_notification_v1';

export interface LastTestNotificationRecord {
  sentAtIso: string;
  deviceName: string;
  channel: string;
  verified: boolean;
}

export interface FamilyNotificationReadiness {
  activeCaregiversCount: number;
  statusText: string;
  checkedOnline: boolean;
}

export interface NotificationHealthSnapshot {
  firebaseInitialized: boolean;
  firebaseStatusText: string;
  notificationPermission: string;
  pushRegistrationStatus: string;
  pushTokenPrefix: string | null;
  lastTestNotification: LastTestNotificationRecord | null;
  backgroundMonitoringReady: boolean;
  backgroundMonitoringText: string;
  cloudConnectivity: 'CONNECTED' | 'DISCONNECTED' | 'CHECKING';
  familyReadiness: FamilyNotificationReadiness;
  emailDeliveryStatus: string;
  limitedProtectionActive: boolean;
  limitedProtectionReason: string | null;
  evaluatedAtIso: string;
}

class NotificationHealthServiceClass {
  public async getLastTestNotification(): Promise<LastTestNotificationRecord | null> {
    try {
      const rec = await storage.getJSON<LastTestNotificationRecord | null>(LAST_TEST_NOTIF_KEY, null);
      if (rec && typeof rec.sentAtIso === 'string' && rec.verified === true) {
        return rec;
      }
    } catch {}
    return null;
  }

  public async sendTestNotification(
    deviceName: string = 'Washroom Safety Guardian'
  ): Promise<{ success: boolean; error?: string; record?: LastTestNotificationRecord }> {
    const res = await EmergencyPushService.triggerCaregiverReadinessTestNotification(deviceName);
    if (!res.success) {
      return { success: false, error: res.error || 'Test notification failed.' };
    }

    const record: LastTestNotificationRecord = {
      sentAtIso: new Date().toISOString(),
      deviceName,
      channel: Platform.OS === 'android' ? 'emergency_alerts_v2 / default' : 'local_notification',
      verified: true,
    };
    await storage.setJSON(LAST_TEST_NOTIF_KEY, record).catch(() => {});
    return { success: true, record };
  }

  public async evaluateHealth(deviceId?: string | null): Promise<NotificationHealthSnapshot> {
    const [perm, pushSummary, readiness, lastTest] = await Promise.all([
      PermissionService.checkNotificationPermission().catch(() => 'denied'),
      EmergencyPushService.getPushReadinessSummary().catch(
        (): PushReadinessSummary => ({
          permissionStatus: 'undetermined',
          hasExpoToken: false,
          registeredTokenPrefix: null,
          diagnosticCode: 'NONE',
          diagnosticMessage: null,
          androidGoogleServicesConfigured: Platform.OS !== 'android',
        })
      ),
      MonitoringReadinessService.evaluateReadiness().catch(
        (): MonitoringReadinessReport => ({
          overallStatus: 'NOT_READY',
          readyCount: 0,
          totalCount: 9,
          items: [],
          lastRecoveryReason: null,
          forceStopNote: '',
          evaluatedAt: new Date().toISOString(),
        })
      ),
      this.getLastTestNotification(),
    ]);

    let cloudStatus: 'CONNECTED' | 'DISCONNECTED' | 'CHECKING' = 'DISCONNECTED';
    let userId: string | null = null;
    try {
      const { useAppStore } = require('../store/useAppStore');
      const state = useAppStore.getState();
      cloudStatus = state.supabaseStatus || 'DISCONNECTED';
      userId = state.user?.id || null;
    } catch {}

    const firebaseInitialized =
      Platform.OS !== 'android'
        ? true
        : Boolean(pushSummary.androidGoogleServicesConfigured || pushSummary.hasExpoToken);

    const firebaseStatusText = firebaseInitialized
      ? 'INITIALIZED'
      : 'UNCONFIGURED (google-services.json missing for com.sanjuamazing.app)';

    const pushRegistrationStatus = pushSummary.hasExpoToken
      ? 'REGISTERED'
      : pushSummary.diagnosticCode || 'UNREGISTERED';

    const bgItem = readiness.items.find((i) => i.key === 'nativeService');
    const chItem = readiness.items.find((i) => i.key === 'channelImportance');
    const backgroundMonitoringReady = Boolean(bgItem?.ok && chItem?.ok);
    const backgroundMonitoringText = backgroundMonitoringReady
      ? bgItem?.statusText || 'READY'
      : `${bgItem?.statusText || 'INACTIVE'} • ${chItem?.statusText || 'Channel unverified'}`;

    let familyReadiness: FamilyNotificationReadiness = {
      activeCaregiversCount: 0,
      statusText: 'Sign in & connect to check caregivers',
      checkedOnline: false,
    };

    if (userId && cloudStatus === 'CONNECTED') {
      try {
        const { supabase } = require('./supabaseClient');
        let query = supabase
          .from('device_caregivers')
          .select('id, caregiver_user_id, status')
          .eq('status', 'active');
        if (deviceId) {
          query = query.eq('device_id', deviceId);
        }
        const { data, error } = await query;
        if (!error && Array.isArray(data)) {
          familyReadiness = {
            activeCaregiversCount: data.length,
            statusText:
              data.length === 0
                ? '0 active caregivers linked'
                : `${data.length} active caregiver(s) authorized`,
            checkedOnline: true,
          };
        }
      } catch {}
    }

    const emailDeliveryStatus =
      'EXTERNAL_DOMAIN_REQUIRED (Resend Edge Functions ready; verified domain + RESEND_API_KEY needed for live email)';

    const reasons: string[] = [];
    if (perm !== 'granted') {
      reasons.push('Notification permission is not granted.');
    }
    if (!firebaseInitialized || !pushSummary.hasExpoToken) {
      reasons.push(
        pushSummary.diagnosticMessage ||
          'Remote emergency push registration is incomplete (Firebase google-services.json missing).'
      );
    }
    if (cloudStatus !== 'CONNECTED') {
      reasons.push('Supabase cloud backend is currently unreachable.');
    }

    return {
      firebaseInitialized,
      firebaseStatusText,
      notificationPermission: perm,
      pushRegistrationStatus,
      pushTokenPrefix: pushSummary.registeredTokenPrefix,
      lastTestNotification: lastTest,
      backgroundMonitoringReady,
      backgroundMonitoringText,
      cloudConnectivity: cloudStatus,
      familyReadiness,
      emailDeliveryStatus,
      limitedProtectionActive: reasons.length > 0,
      limitedProtectionReason: reasons.length > 0 ? reasons.join(' ') : null,
      evaluatedAtIso: new Date().toISOString(),
    };
  }
}

export const NotificationHealthService = new NotificationHealthServiceClass();
