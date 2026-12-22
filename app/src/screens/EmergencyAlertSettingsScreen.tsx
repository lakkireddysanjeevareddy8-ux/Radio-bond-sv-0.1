import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Switch,
  Platform,
  Alert,
  NativeModules,
  Linking,
  ActivityIndicator,
} from 'react-native';
import { colors, typography, spacing, borderRadius } from '../utils/theme';
import { Card, Button, Pill, SectionTitle, ListRow } from '../components/ui';
import { EmergencySoundService } from '../services/EmergencySoundService';
import { PermissionService } from '../services/PermissionService';
import { MonitoringReadinessService, MonitoringReadinessReport } from '../services/MonitoringReadinessService';
import { NotificationHealthService, NotificationHealthSnapshot } from '../services/NotificationHealthService';
import { EmergencyPushService } from '../services/EmergencyPushService';
import { BatteryOptimizationService } from '../services/BatteryOptimizationService';
import { useDeviceStore } from '../store/useDeviceStore';
import { storage } from '../utils/storage';

const ALERT_PREFS_STORAGE_KEY = 'wsg_emergency_alert_preferences';

interface PersistedAlertPrefs {
  fullScreenEnabled: boolean;
  wakeScreenEnabled: boolean;
  alarmAudioEnabled: boolean;
  vibrationEnabled: boolean;
  lockScreenHideLocation: boolean;
}

interface AlarmVolumeStatus {
  currentVolume: number;
  maxVolume: number;
  percentage: number;
  isMuted: boolean;
  isLow: boolean;
  dndActive?: boolean;
  dndPolicyAccess?: boolean;
}

export const EmergencyAlertSettingsScreen: React.FC = () => {
  const [fullScreenEnabled, setFullScreenEnabled] = useState(true);
  const [wakeScreenEnabled, setWakeScreenEnabled] = useState(true);
  const [alarmAudioEnabled, setAlarmAudioEnabled] = useState(true);
  const [vibrationEnabled, setVibrationEnabled] = useState(true);
  const [lockScreenHideLocation, setLockScreenHideLocation] = useState(false);

  // Real permission & readiness states
  const [canUseFullScreen, setCanUseFullScreen] = useState<boolean | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<string>('checking');
  const [volumeStatus, setVolumeStatus] = useState<AlarmVolumeStatus | null>(null);
  const activeDevice = useDeviceStore((s) => s.getActiveDevice());
  const [readinessReport, setReadinessReport] = useState<MonitoringReadinessReport | null>(null);
  const [notificationHealth, setNotificationHealth] = useState<NotificationHealthSnapshot | null>(null);
  const [isSendingTestNotif, setIsSendingTestNotif] = useState(false);
  const [isTestingAlarm, setIsTestingAlarm] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const syncAlertPrefsToNative = useCallback(async (next: PersistedAlertPrefs) => {
    await storage.setJSON(ALERT_PREFS_STORAGE_KEY, next).catch(() => {});
    if (Platform.OS === 'android') {
      const WSGFG = NativeModules.WSGForegroundService;
      if (WSGFG && typeof WSGFG.updateAlertPreferences === 'function') {
        await WSGFG.updateAlertPreferences(
          next.fullScreenEnabled,
          next.wakeScreenEnabled,
          next.alarmAudioEnabled,
          next.vibrationEnabled,
          next.lockScreenHideLocation
        ).catch(() => {});
      }
    }
  }, []);

  const updateAlertPref = useCallback(
    (patch: Partial<PersistedAlertPrefs>) => {
      const next: PersistedAlertPrefs = {
        fullScreenEnabled,
        wakeScreenEnabled,
        alarmAudioEnabled,
        vibrationEnabled,
        lockScreenHideLocation,
        ...patch,
      };
      if (patch.fullScreenEnabled !== undefined) setFullScreenEnabled(patch.fullScreenEnabled);
      if (patch.wakeScreenEnabled !== undefined) setWakeScreenEnabled(patch.wakeScreenEnabled);
      if (patch.alarmAudioEnabled !== undefined) setAlarmAudioEnabled(patch.alarmAudioEnabled);
      if (patch.vibrationEnabled !== undefined) setVibrationEnabled(patch.vibrationEnabled);
      if (patch.lockScreenHideLocation !== undefined) setLockScreenHideLocation(patch.lockScreenHideLocation);
      syncAlertPrefsToNative(next);
    },
    [fullScreenEnabled, wakeScreenEnabled, alarmAudioEnabled, vibrationEnabled, lockScreenHideLocation, syncAlertPrefsToNative]
  );

  const checkStatus = useCallback(async () => {
    setIsLoading(true);
    try {
      const savedPrefs = await storage.getJSON<Partial<PersistedAlertPrefs>>(ALERT_PREFS_STORAGE_KEY, {});
      if (savedPrefs) {
        const merged: PersistedAlertPrefs = {
          fullScreenEnabled: savedPrefs.fullScreenEnabled ?? true,
          wakeScreenEnabled: savedPrefs.wakeScreenEnabled ?? true,
          alarmAudioEnabled: savedPrefs.alarmAudioEnabled ?? true,
          vibrationEnabled: savedPrefs.vibrationEnabled ?? true,
          lockScreenHideLocation: savedPrefs.lockScreenHideLocation ?? false,
        };
        setFullScreenEnabled(merged.fullScreenEnabled);
        setWakeScreenEnabled(merged.wakeScreenEnabled);
        setAlarmAudioEnabled(merged.alarmAudioEnabled);
        setVibrationEnabled(merged.vibrationEnabled);
        setLockScreenHideLocation(merged.lockScreenHideLocation);
        await syncAlertPrefsToNative(merged);
      }

      // 1. Notification Permission
      const notifStatus = await PermissionService.checkNotificationPermission();
      setNotificationPermission(notifStatus);

      // 2. Android 14+ Full-Screen Intent Permission & Hardware Volume/DND
      if (Platform.OS === 'android') {
        const WSGFG = NativeModules.WSGForegroundService;
        if (WSGFG && typeof WSGFG.canUseFullScreenIntent === 'function') {
          const canUse = await WSGFG.canUseFullScreenIntent();
          setCanUseFullScreen(canUse);
        } else {
          setCanUseFullScreen(false);
        }

        if (WSGFG && typeof WSGFG.getAlarmVolumeStatus === 'function') {
          const vol = await WSGFG.getAlarmVolumeStatus();
          setVolumeStatus(vol);
        }
      } else if (Platform.OS === 'ios') {
        setCanUseFullScreen(true);
      } else {
        setCanUseFullScreen(true);
      }

      const [report, health] = await Promise.all([
        MonitoringReadinessService.evaluateReadiness(),
        NotificationHealthService.evaluateHealth(activeDevice?.logicalDeviceId || activeDevice?.deviceId || null),
      ]);
      setReadinessReport(report);
      setNotificationHealth(health);
    } catch (e) {
      console.warn('[EmergencyAlertSettings] Status check error:', e);
    } finally {
      setIsLoading(false);
    }
  }, [syncAlertPrefsToNative]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  const handleOpenFullScreenSettings = async () => {
    if (Platform.OS === 'android') {
      const WSGFG = NativeModules.WSGForegroundService;
      if (WSGFG && typeof WSGFG.openFullScreenIntentSettings === 'function') {
        await WSGFG.openFullScreenIntentSettings();
      } else {
        await PermissionService.openSettings();
      }
    } else {
      await PermissionService.openSettings();
    }
  };

  const handleTestFullScreenAlert = async () => {
    if (Platform.OS === 'android') {
      const WSGFG = NativeModules.WSGForegroundService;
      if (WSGFG && typeof WSGFG.launchFullScreenAlert === 'function') {
        await WSGFG.launchFullScreenAlert(
          `test_${Date.now()}`,
          'WSG-01 Test Unit',
          'WSG-000001',
          'Master Washroom',
          'Test Emergency Verification',
          true
        );
        return;
      }
    }

    // Fallback on iOS / Web / Simulators
    EmergencySoundService.dispatchEmergencyNotification({
      id: `test_${Date.now()}`,
      eventId: `test_${Date.now()}`,
      deviceId: 'WSG-000001',
      deviceName: 'WSG-01 Test Unit',
      type: 'EMERGENCY',
      eventType: 'EMERGENCY',
      trigger: 'TEST_EMERGENCY',
      severity: 'CRITICAL',
      presenceDuration: 0,
      timestamp: new Date().toISOString(),
      status: 'ACTIVE',
      isTestAlert: true,
      metadata: { room: 'Master Washroom' },
    });
  };

  const handleToggleAlarmTest = async () => {
    if (isTestingAlarm) {
      EmergencySoundService.stopEmergencySiren();
      EmergencySoundService.stopContinuousVibration();
      setIsTestingAlarm(false);
    } else {
      setIsTestingAlarm(true);
      if (Platform.OS === 'android') {
        const WSGFG = NativeModules.WSGForegroundService;
        if (WSGFG && typeof WSGFG.playEmergencyAlarm === 'function') {
          await WSGFG.playEmergencyAlarm(`preview_${Date.now()}`, 5000); // 5 sec preview
          setTimeout(() => setIsTestingAlarm(false), 5000);
          return;
        }
      }
      await EmergencySoundService.playEmergencySiren();
      EmergencySoundService.startContinuousVibration();
      setTimeout(() => {
        EmergencySoundService.stopEmergencySiren();
        EmergencySoundService.stopContinuousVibration();
        setIsTestingAlarm(false);
      }, 5000);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Overview Banner */}
      <Card style={styles.bannerCard}>
        <View style={styles.bannerHeader}>
          <Text style={styles.bannerIcon}>🚨</Text>
          <View style={{ flex: 1 }}>
            <Text style={styles.bannerTitle}>Life-Safety Emergency Alerts</Text>
            <Text style={styles.bannerSubtitle}>
              Configures hardware alarm sirens, full-screen lock-screen alerts, and critical push notifications.
            </Text>
          </View>
        </View>
      </Card>

      {/* Alarm Volume & Sound Section */}
      <SectionTitle title="Alarm Audio Stream (USAGE_ALARM)" />
      <Card style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1, paddingRight: spacing.md }}>
            <Text style={styles.settingLabel}>Bypass Silent Switch (Alarm Stream)</Text>
            <Text style={styles.settingDesc}>
              Plays emergency sirens through the device alarm channel, sounding even if ringer is set to silent or vibrate.
            </Text>
          </View>
          <Switch
            value={alarmAudioEnabled}
            onValueChange={(v) => updateAlertPref({ alarmAudioEnabled: v })}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        </View>

        {volumeStatus?.dndActive && (
          <View style={styles.warningBanner}>
            <Text style={styles.warningText}>
              Do Not Disturb is active.{' '}
              {volumeStatus.dndPolicyAccess
                ? 'Emergency channel bypass is enabled with policy access.'
                : 'Enable Do Not Disturb exception for Washroom Safety Guardian in system Notification Settings if needed.'}
            </Text>
          </View>
        )}

        {volumeStatus && (
          <View style={styles.volumeBox}>
            <View style={styles.rowBetween}>
              <Text style={styles.volumeLabel}>Current Alarm Volume:</Text>
              <Text style={[styles.volumeValue, volumeStatus.isLow && styles.volumeWarningText]}>
                {volumeStatus.percentage}% ({volumeStatus.currentVolume}/{volumeStatus.maxVolume})
              </Text>
            </View>

            {volumeStatus.isMuted && (
              <View style={styles.warningBanner}>
                <Text style={styles.warningText}>
                  ⚠️ System alarm volume is currently MUTED (0%). Emergency alarms will not be heard. Please raise your phone alarm volume in device settings.
                </Text>
              </View>
            )}

            {volumeStatus.isLow && !volumeStatus.isMuted && (
              <View style={styles.warningBanner}>
                <Text style={styles.warningText}>
                  ⚠️ System alarm volume is LOW (&lt;30%). We recommend setting alarm volume to 80%+ for fall emergencies.
                </Text>
              </View>
            )}
          </View>
        )}

        <View style={[styles.rowBetween, { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }]}>
          <View style={{ flex: 1, paddingRight: spacing.md }}>
            <Text style={styles.settingLabel}>Urgent Vibration Pulsing</Text>
            <Text style={styles.settingDesc}>Continuous pulsing vibration pattern during critical events.</Text>
          </View>
          <Switch
            value={vibrationEnabled}
            onValueChange={(v) => updateAlertPref({ vibrationEnabled: v })}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        </View>

        <TouchableOpacity
          style={[styles.testButton, isTestingAlarm && styles.testButtonActive]}
          onPress={handleToggleAlarmTest}
        >
          <Text style={styles.testButtonText}>
            {isTestingAlarm ? '⏹️ STOP ALARM PREVIEW' : '🔊 TEST ALARM AUDIO (5s PREVIEW)'}
          </Text>
        </TouchableOpacity>
      </Card>

      {/* Lock Screen & Full Screen Intent Section */}
      <SectionTitle title="Lock Screen & Full-Screen Alerts" />
      <Card style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1, paddingRight: spacing.md }}>
            <Text style={styles.settingLabel}>Display Over Lock Screen</Text>
            <Text style={styles.settingDesc}>
              Launches an immediate urgent full-screen warning when the phone is sleeping or locked.
            </Text>
          </View>
          <Switch
            value={fullScreenEnabled}
            onValueChange={(v) => updateAlertPref({ fullScreenEnabled: v })}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        </View>

        <View style={[styles.rowBetween, { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }]}>
          <View style={{ flex: 1, paddingRight: spacing.md }}>
            <Text style={styles.settingLabel}>Wake Screen on Alert</Text>
            <Text style={styles.settingDesc}>Turns on phone display automatically when fall is reported.</Text>
          </View>
          <Switch
            value={wakeScreenEnabled}
            onValueChange={(v) => updateAlertPref({ wakeScreenEnabled: v })}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        </View>

        <View style={[styles.rowBetween, { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }]}>
          <View style={{ flex: 1, paddingRight: spacing.md }}>
            <Text style={styles.settingLabel}>Lock-Screen Privacy Mode</Text>
            <Text style={styles.settingDesc}>Hides specific washroom room label until phone lock screen is unlocked.</Text>
          </View>
          <Switch
            value={lockScreenHideLocation}
            onValueChange={(v) => updateAlertPref({ lockScreenHideLocation: v })}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        </View>

        {/* Real Permission Status for Android 14+ / iOS */}
        <View style={styles.permissionBox}>
          <View style={styles.rowBetween}>
            <Text style={styles.permTitle}>
              {Platform.OS === 'android' ? 'Android Full-Screen Intent Permission:' : 'iOS Critical Alerts Entitlement:'}
            </Text>
            <Pill
              tone={canUseFullScreen === true ? 'safe' : 'warning'}
              label={canUseFullScreen === true ? 'GRANTED' : 'RESTRICTED'}
            />
          </View>

          {canUseFullScreen === false && Platform.OS === 'android' && (
            <View style={{ marginTop: spacing.sm }}>
              <Text style={styles.warningText}>
                Android 14+ requires explicit user authorization to display full-screen alerts over the lock screen.
              </Text>
              <TouchableOpacity
                style={styles.settingsActionBtn}
                onPress={handleOpenFullScreenSettings}
              >
                <Text style={styles.settingsActionBtnText}>⚙️ GRANT FULL-SCREEN PERMISSION</Text>
              </TouchableOpacity>
            </View>
          )}

          {Platform.OS === 'ios' && (
            <View style={{ marginTop: spacing.sm }}>
              <Text style={styles.infoText}>
                iOS supports Apple Critical Alerts (bypassing mute switch and Focus / DND filters) when approved by Apple, with automatic fallback to Time-Sensitive notifications.
              </Text>
            </View>
          )}
        </View>

        <TouchableOpacity
          style={[styles.testButton, { marginTop: spacing.md, backgroundColor: colors.warning }]}
          onPress={handleTestFullScreenAlert}
        >
          <Text style={[styles.testButtonText, { color: '#000000' }]}>
            🚨 TEST FULL-SCREEN EMERGENCY DRILL
          </Text>
        </TouchableOpacity>
      </Card>

      {/* Verified Emergency Readiness Audit */}
      <SectionTitle title="System Emergency Readiness" />
      <Card style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={styles.settingLabel}>Overall Readiness</Text>
          <Pill
            tone={
              readinessReport?.overallStatus === 'READY'
                ? 'safe'
                : readinessReport?.overallStatus === 'DEGRADED'
                ? 'warning'
                : 'emergency'
            }
            label={
              readinessReport
                ? `${readinessReport.overallStatus} (${readinessReport.readyCount}/${readinessReport.totalCount})`
                : 'CHECKING'
            }
          />
        </View>

        {isLoading && <ActivityIndicator style={{ marginVertical: spacing.sm }} color={colors.primary} />}

        {(readinessReport?.items || []).map((item) => (
          <ListRow
            key={item.key}
            title={item.label}
            subtitle={item.remediation || item.statusText}
            rightElement={<Pill tone={item.ok ? 'safe' : item.mandatory ? 'emergency' : 'warning'} label={item.ok ? 'OK' : item.mandatory ? 'MISSING' : 'WARN'} />}
          />
        ))}

        {Platform.OS === 'android' && (
          <View style={{ marginTop: spacing.sm, gap: spacing.xs }}>
            <TouchableOpacity
              style={styles.settingsActionBtn}
              onPress={() => NativeModules.WSGForegroundService?.openEmergencyChannelSettings?.()}
            >
              <Text style={styles.settingsActionBtnText}>CONFIGURE EMERGENCY CHANNEL (emergency_alerts_v2)</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.settingsActionBtn, { backgroundColor: colors.primaryDark }]}
              onPress={() => BatteryOptimizationService.openBatterySettings()}
            >
              <Text style={styles.settingsActionBtnText}>OPEN BATTERY OPTIMIZATION SETTINGS</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={[styles.permissionBox, { marginTop: spacing.md }]}>
          <Text style={styles.infoText}>
            {readinessReport?.forceStopNote || BatteryOptimizationService.getManufacturerGuidance().forceStopWarning}
          </Text>
        </View>
      </Card>

      {/* Phase 10A Notification Health Dashboard */}
      <SectionTitle title="Notification Health Dashboard" />
      <Card style={styles.card}>
        {notificationHealth?.limitedProtectionActive && (
          <View style={[styles.warningBanner, { marginTop: 0, marginBottom: spacing.md }]}>
            <Text style={styles.warningText}>
              LIMITED PROTECTION: {notificationHealth.limitedProtectionReason}
            </Text>
          </View>
        )}

        <ListRow
          title="Firebase Initialization"
          subtitle={notificationHealth?.firebaseStatusText || 'Checking...'}
          rightElement={
            <Pill
              tone={notificationHealth?.firebaseInitialized ? 'safe' : 'emergency'}
              label={notificationHealth?.firebaseInitialized ? 'INIT OK' : 'MISSING'}
            />
          }
        />
        <ListRow
          title="Notification Permissions"
          subtitle={`OS Permission: ${(notificationHealth?.notificationPermission || notificationPermission).toUpperCase()}`}
          rightElement={
            <Pill
              tone={(notificationHealth?.notificationPermission || notificationPermission) === 'granted' ? 'safe' : 'emergency'}
              label={(notificationHealth?.notificationPermission || notificationPermission) === 'granted' ? 'GRANTED' : 'DENIED'}
            />
          }
        />
        <ListRow
          title="Push Registration Status"
          subtitle={
            notificationHealth?.pushTokenPrefix
              ? `Registered (${notificationHealth.pushTokenPrefix})`
              : notificationHealth?.pushRegistrationStatus || 'UNREGISTERED'
          }
          rightElement={
            <Pill
              tone={notificationHealth?.pushRegistrationStatus === 'REGISTERED' ? 'safe' : 'emergency'}
              label={notificationHealth?.pushRegistrationStatus === 'REGISTERED' ? 'ACTIVE' : 'INCOMPLETE'}
            />
          }
        />
        <ListRow
          title="Last Successful Test Notification"
          subtitle={
            notificationHealth?.lastTestNotification
              ? `${new Date(notificationHealth.lastTestNotification.sentAtIso).toLocaleString()} (${notificationHealth.lastTestNotification.channel})`
              : 'No verified test notification sent yet'
          }
          rightElement={
            <Pill
              tone={notificationHealth?.lastTestNotification ? 'safe' : 'warning'}
              label={notificationHealth?.lastTestNotification ? 'VERIFIED' : 'NOT TESTED'}
            />
          }
        />
        <ListRow
          title="Background Monitoring Readiness"
          subtitle={notificationHealth?.backgroundMonitoringText || 'Checking...'}
          rightElement={
            <Pill
              tone={notificationHealth?.backgroundMonitoringReady ? 'safe' : 'warning'}
              label={notificationHealth?.backgroundMonitoringReady ? 'READY' : 'DEGRADED'}
            />
          }
        />
        <ListRow
          title="Cloud Connectivity"
          subtitle={`Supabase Backend: ${notificationHealth?.cloudConnectivity || 'CHECKING'}`}
          rightElement={
            <Pill
              tone={notificationHealth?.cloudConnectivity === 'CONNECTED' ? 'safe' : 'warning'}
              label={notificationHealth?.cloudConnectivity || 'CHECKING'}
            />
          }
        />
        <ListRow
          title="Family Notification Readiness"
          subtitle={notificationHealth?.familyReadiness.statusText || 'Checking caregivers...'}
          rightElement={
            <Pill
              tone={(notificationHealth?.familyReadiness.activeCaregiversCount || 0) > 0 ? 'safe' : 'warning'}
              label={`${notificationHealth?.familyReadiness.activeCaregiversCount ?? 0} LINKED`}
            />
          }
        />
        <ListRow
          title="Email Delivery Configuration"
          subtitle={notificationHealth?.emailDeliveryStatus || 'Checking...'}
          rightElement={<Pill tone="warning" label="DOMAIN REQ" />}
        />

        <View style={{ marginTop: spacing.md, gap: spacing.xs }}>
          <TouchableOpacity
            style={[styles.testButton, { backgroundColor: colors.primary }]}
            disabled={isSendingTestNotif}
            onPress={async () => {
              setIsSendingTestNotif(true);
              try {
                const res = await NotificationHealthService.sendTestNotification(
                  activeDevice?.name || 'Washroom Safety Guardian'
                );
                await checkStatus();
                if (res.success) {
                  Alert.alert('Test Notification Sent', 'Local notification channel verified. Remote FCM push still requires google-services.json.');
                } else {
                  Alert.alert('Test Notification Failed', res.error || 'Unable to trigger test notification.');
                }
              } finally {
                setIsSendingTestNotif(false);
              }
            }}
          >
            <Text style={styles.testButtonText}>
              {isSendingTestNotif ? 'SENDING TEST NOTIFICATION...' : '🔔 SEND TEST NOTIFICATION'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.settingsActionBtn, { backgroundColor: '#334155' }]}
            onPress={async () => {
              const token = await EmergencyPushService.registerForPushNotifications(
                activeDevice?.logicalDeviceId || activeDevice?.deviceId || 'WSG-000001'
              );
              await checkStatus();
              if (!token) {
                Alert.alert(
                  'Push Registration Incomplete',
                  'Remote push registration failed. On Android standalone APKs, verify notification permission and ensure Firebase google-services.json is configured for com.sanjuamazing.app.'
                );
              }
            }}
          >
            <Text style={styles.settingsActionBtnText}>↻ RETRY PUSH TOKEN REGISTRATION</Text>
          </TouchableOpacity>
        </View>
      </Card>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.md,
    paddingBottom: spacing.xl * 2,
  },
  bannerCard: {
    backgroundColor: '#1E293B',
    marginBottom: spacing.md,
    borderLeftWidth: 4,
    borderLeftColor: colors.emergency,
  },
  bannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  bannerIcon: {
    fontSize: 32,
    marginRight: spacing.md,
  },
  bannerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#FFFFFF',
    marginBottom: 4,
  },
  bannerSubtitle: {
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 18,
  },
  card: {
    marginBottom: spacing.md,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  settingLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary,
    marginBottom: 2,
  },
  settingDesc: {
    fontSize: 12,
    color: colors.textSecondary,
    lineHeight: 16,
  },
  volumeBox: {
    marginTop: spacing.md,
    backgroundColor: colors.surfaceAlt,
    padding: spacing.md,
    borderRadius: borderRadius.md,
  },
  volumeLabel: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  volumeValue: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.safe,
  },
  volumeWarningText: {
    color: colors.emergency,
  },
  warningBanner: {
    marginTop: spacing.sm,
    backgroundColor: '#FEF2F2',
    padding: spacing.sm,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  warningText: {
    fontSize: 12,
    color: '#991B1B',
    lineHeight: 16,
    fontWeight: '500',
  },
  infoText: {
    fontSize: 12,
    color: colors.textSecondary,
    lineHeight: 16,
  },
  permissionBox: {
    marginTop: spacing.md,
    backgroundColor: colors.surfaceAlt,
    padding: spacing.md,
    borderRadius: borderRadius.md,
  },
  permTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  settingsActionBtn: {
    marginTop: spacing.sm,
    backgroundColor: colors.primary,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.md,
    alignItems: 'center',
  },
  settingsActionBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },
  testButton: {
    marginTop: spacing.lg,
    backgroundColor: colors.primaryDark,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.md,
    alignItems: 'center',
  },
  testButtonActive: {
    backgroundColor: colors.emergency,
  },
  testButtonText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
    letterSpacing: 0.5,
  },
});
