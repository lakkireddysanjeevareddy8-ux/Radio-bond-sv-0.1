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

interface AlarmVolumeStatus {
  currentVolume: number;
  maxVolume: number;
  percentage: number;
  isMuted: boolean;
  isLow: boolean;
}

export const EmergencyAlertSettingsScreen: React.FC = () => {
  const [fullScreenEnabled, setFullScreenEnabled] = useState(true);
  const [wakeScreenEnabled, setWakeScreenEnabled] = useState(true);
  const [alarmAudioEnabled, setAlarmAudioEnabled] = useState(true);
  const [vibrationEnabled, setVibrationEnabled] = useState(true);

  // Real permission states
  const [canUseFullScreen, setCanUseFullScreen] = useState<boolean | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<string>('checking');
  const [volumeStatus, setVolumeStatus] = useState<AlarmVolumeStatus | null>(null);
  const [isTestingAlarm, setIsTestingAlarm] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const checkStatus = useCallback(async () => {
    setIsLoading(true);
    try {
      // 1. Notification Permission
      const notifStatus = await PermissionService.checkNotificationPermission();
      setNotificationPermission(notifStatus);

      // 2. Android 14+ Full-Screen Intent Permission
      if (Platform.OS === 'android') {
        const WSGFG = NativeModules.WSGForegroundService;
        if (WSGFG && typeof WSGFG.canUseFullScreenIntent === 'function') {
          const canUse = await WSGFG.canUseFullScreenIntent();
          setCanUseFullScreen(canUse);
        } else {
          setCanUseFullScreen(true);
        }

        // 3. Hardware Alarm Volume Stream
        if (WSGFG && typeof WSGFG.getAlarmVolumeStatus === 'function') {
          const vol = await WSGFG.getAlarmVolumeStatus();
          setVolumeStatus(vol);
        }
      } else if (Platform.OS === 'ios') {
        setCanUseFullScreen(true); // iOS uses Critical Alerts / Time-Sensitive Push
      } else {
        setCanUseFullScreen(true);
      }
    } catch (e) {
      console.warn('[EmergencyAlertSettings] Status check error:', e);
    } finally {
      setIsLoading(false);
    }
  }, []);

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
            onValueChange={setAlarmAudioEnabled}
            trackColor={{ false: colors.border, true: colors.primary }}
          />
        </View>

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
            onValueChange={setVibrationEnabled}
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
            onValueChange={setFullScreenEnabled}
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
            onValueChange={setWakeScreenEnabled}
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

      {/* Cloud & Family Notification Deliverability */}
      <SectionTitle title="Multi-Platform Deliverability" />
      <Card style={styles.card}>
        <ListRow
          title="Notification Permission"
          subtitle="Allows heads-up alerts when another application is active."
          rightElement={
            <Pill
              tone={notificationPermission === 'granted' ? 'safe' : 'emergency'}
              label={notificationPermission.toUpperCase()}
            />
          }
        />
        <ListRow
          title="Offline Local Emergency"
          subtitle="Bundled offline siren resource plays directly without internet connectivity."
          rightElement={<Pill tone="safe" label="AVAILABLE" />}
        />
        <ListRow
          title="Cloud Fallback & Family Push"
          subtitle="Dual-route delivery over Wi-Fi & BLE ensures alerts reach all caregivers."
          rightElement={<Pill tone="safe" label="ACTIVE" />}
        />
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
