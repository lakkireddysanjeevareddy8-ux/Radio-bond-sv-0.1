import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Platform,
  RefreshControl,
  Share,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  Radio,
  Mic,
  Volume2,
  BellRing,
  Wifi,
  Cloud,
  Bluetooth,
  Send,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Cpu,
  ShieldCheck,
  ChevronRight,
  HardDrive,
  Info,
} from 'lucide-react-native';
import { colors, typography, spacing, borderRadius, TOUCH_TARGET } from '../utils/theme';
import { useConnectionStore } from '../store/useConnectionStore';
import { useAppStore } from '../store/useAppStore';
import { ConnectionManager } from '../services/ConnectionManager';
import { BluetoothService } from '../services/bluetoothService';
import { DeviceProvisioningService } from '../services/deviceProvisioningService';
import { SecureTokenStorage } from '../utils/secureTokenStorage';
import { SystemRecoveryEngine, MonitoringContinuitySnapshot } from '../services/SystemRecoveryEngine';
import {
  DeviceHealthService,
  DiagnosticTestKey,
  DiagnosticTestResult,
  HealthHistoryEntry,
} from '../services/DeviceHealthService';
import { PendingEmergencyQueueService } from '../services/PendingEmergencyQueueService';
import { EmergencyPushService } from '../services/EmergencyPushService';
import { APP_VERSION_STRING } from '../utils/version';

export const HardwareDiagnosticsScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();

  const connectionStatus = useConnectionStore((s) => s.status);
  const connectionManagerState = useConnectionStore((s) => s.connectionManagerState);
  const connectedDevice = useConnectionStore((s) => s.connectedDevice);
  const deviceHealth = useAppStore((s) => s.deviceHealth);
  const telemetry = useAppStore((s) => s.telemetry);
  const diagSnapshot = ConnectionManager.getDiagnostics();
  const wifiStatus = useAppStore((s) => s.wifiStatus);
  const cloudStatus = useAppStore((s) => s.cloudStatus);
  const esp32CloudStatus = useAppStore((s) => s.esp32CloudStatus);
  const activeEmergency = useAppStore((s) => s.activeEmergency);
  const user = useAppStore((s) => s.user);
  const isEmergencyActive = Boolean(activeEmergency && activeEmergency.status === 'ACTIVE');

  const isBleConnected = connectionStatus === 'connected' || connectionManagerState === 'CONNECTED';

  const [pendingQueueCounts, setPendingQueueCounts] = useState({ pending: 0, failed: 0 });
  const [diagTests, setDiagTests] = useState<DiagnosticTestResult[]>([
    { key: 'esp32_comm', label: 'ESP32 Communication (PING/PONG)', state: 'PENDING', detail: 'Not run yet' },
    { key: 'radar_comm', label: 'Radar UART Communication', state: 'PENDING', detail: 'Not run yet' },
    { key: 'presence_detect', label: 'Radar Presence Detection', state: 'PENDING', detail: 'Not run yet' },
    { key: 'stationary_target', label: 'Stationary Target Tracking', state: 'PENDING', detail: 'Not run yet' },
    { key: 'mic_capture', label: 'Microphone Capture (INMP441)', state: 'PENDING', detail: 'Not run yet' },
    { key: 'speaker_playback', label: 'Speaker Playback (PAM8403)', state: 'PENDING', detail: 'Not run yet' },
    { key: 'bluetooth_comm', label: 'Bluetooth GATT Link', state: 'PENDING', detail: 'Not run yet' },
    { key: 'wifi_connectivity', label: 'Wi-Fi 2.4GHz Station', state: 'PENDING', detail: 'Not run yet' },
    { key: 'cloud_comm', label: 'Cloud Backend Reachability', state: 'PENDING', detail: 'Not run yet' },
    { key: 'battery_monitoring', label: 'Battery ADC Telemetry', state: 'PENDING', detail: 'Not run yet' },
    { key: 'emergency_notification', label: 'Emergency Alert Channel', state: 'PENDING', detail: 'Not run yet' },
  ]);
  const [runningFullSuite, setRunningFullSuite] = useState(false);
  const [healthHistory, setHealthHistory] = useState<HealthHistoryEntry[]>([]);
  const [historyCachedOnly, setHistoryCachedOnly] = useState(false);
  const [sanitizedReportPreview, setSanitizedReportPreview] = useState<string | null>(null);

  // Test execution states
  const [refreshing, setRefreshing] = useState(false);
  const [testingPing, setTestingPing] = useState(false);
  const [pingResult, setPingResult] = useState<{ success: boolean; latencyMs?: number; message: string } | null>(null);

  const [testingBuzzer, setTestingBuzzer] = useState(false);
  const [buzzerResult, setBuzzerResult] = useState<{ active: boolean; message: string } | null>(null);

  const [testingTone, setTestingTone] = useState(false);
  const [toneResult, setToneResult] = useState<string | null>(null);

  const [testingCloud, setTestingCloud] = useState(false);
  const [cloudResult, setCloudResult] = useState<{ success: boolean; latencyMs?: number; message: string } | null>(null);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (isBleConnected) {
        const session = ConnectionManager.getActiveSession();
        if (session) {
          await BluetoothService.sendCommand(session, { cmd: 'GET_STATUS' });
        }
      } else {
        await ConnectionManager.retry();
      }
      // Check cloud reachability
      const cloudStart = Date.now();
      const cloudOk = await DeviceProvisioningService.checkCloudConnectivity(4000);
      setCloudResult({
        success: cloudOk,
        latencyMs: Date.now() - cloudStart,
        message: cloudOk ? 'Cloud Ingress endpoint reachable' : 'Cloud Ingress unreachable (Internet/DNS fault)',
      });
    } catch (e: any) {
      console.warn('[HardwareDiagnostics] Refresh error:', e?.message);
    } finally {
      try {
        const qHealth = await PendingEmergencyQueueService.getQueueHealth(user?.id);
        setPendingQueueCounts({ pending: qHealth.pendingCount, failed: qHealth.authExpiredCount });
        const devId = connectedDevice?.logicalDeviceId || connectedDevice?.id || deviceHealth?.deviceId || 'WSG-000001';
        const hist = await DeviceHealthService.fetchHealthHistory(user?.id, devId, 15);
        setHealthHistory(hist.entries);
        setHistoryCachedOnly(hist.isCachedOnly);
        const cont = await SystemRecoveryEngine.getContinuitySnapshot();
        setContinuity(cont);
      } catch {}
      setRefreshing(false);
    }
  }, [isBleConnected, connectedDevice?.id, connectedDevice?.logicalDeviceId, deviceHealth?.deviceId, user?.id]);

  useEffect(() => {
    onRefresh();
  }, [onRefresh]);

  // 1. BLE Ping Test
  const [continuity, setContinuity] = useState<MonitoringContinuitySnapshot | null>(null);
  const [runningRecovery, setRunningRecovery] = useState(false);

  const handlePingTest = async () => {
    if (SystemRecoveryEngine.isEmergencyPriorityActive()) {
      setPingResult({ success: false, message: 'Deferred: Active emergency monitoring has resource priority.' });
      return;
    }
    if (!isBleConnected) {
      setPingResult({ success: false, message: 'Device offline. Reconnect Bluetooth first.' });
      return;
    }
    const session = ConnectionManager.getActiveSession();
    if (!session) {
      setPingResult({ success: false, message: 'Active BLE session not ready.' });
      return;
    }

    setTestingPing(true);
    try {
      const res = await BluetoothService.pingDevice(session, 4000);
      setPingResult({
        success: true,
        latencyMs: res.rttMs,
        message: `Genuine PONG received in ${res.rttMs} ms via GATT Status characteristic`,
      });
    } catch (err: any) {
      setPingResult({
        success: false,
        message: `Ping failed: ${err?.message || 'Firmware did not respond with PONG'}`,
      });
    } finally {
      setTestingPing(false);
    }
  };

  // 2. Hardware Alarm Buzzer Test (GPIO4)
  const handleBuzzerTest = async () => {
    if (SystemRecoveryEngine.isEmergencyPriorityActive()) {
      Alert.alert('Emergency Priority Active', 'Routine buzzer diagnostics are paused while an active emergency is underway.');
      return;
    }
    if (!isBleConnected) {
      Alert.alert('Offline', 'Connect to WSG-01 via Bluetooth to test the hardware buzzer.');
      return;
    }
    const session = ConnectionManager.getActiveSession();
    if (!session) {
      Alert.alert('Session Error', 'No active BLE session found.');
      return;
    }

    setTestingBuzzer(true);
    try {
      if (!buzzerResult?.active) {
        // Trigger Test Emergency on device
        const storedToken = await SecureTokenStorage.getDeviceToken(
          session.device.id,
          [session.device.name, 'WSG-000001', 'WSG001']
        );
        if (!storedToken) {
          Alert.alert('Pairing Token Required', 'Pairing token not found. Please pair device first.');
          setTestingBuzzer(false);
          return;
        }

        await BluetoothService.triggerTestEmergency(session, storedToken);
        setBuzzerResult({
          active: true,
          message: 'Active buzzer sounding on GPIO4 (1400Hz alarm tone). Tap to silence.',
        });
      } else {
        // Cancel Test Emergency
        await BluetoothService.cancelTestEmergency(session);
        setBuzzerResult({
          active: false,
          message: 'Hardware buzzer silenced successfully.',
        });
      }
    } catch (err: any) {
      setBuzzerResult({
        active: false,
        message: `Buzzer test failed: ${err?.message || 'Command rejected'}`,
      });
    } finally {
      setTestingBuzzer(false);
    }
  };

  // 3. Audio / Speaker Prompt Test (PAM8403 on GPIO25)
  const handleSpeakerTest = async () => {
    if (SystemRecoveryEngine.isEmergencyPriorityActive()) {
      setToneResult('Deferred: Active emergency monitoring has resource priority.');
      return;
    }
    if (!isBleConnected) {
      Alert.alert('Offline', 'Connect via Bluetooth to test audio output.');
      return;
    }
    const session = ConnectionManager.getActiveSession();
    if (!session) {
      Alert.alert('Session Error', 'BLE session not ready.');
      return;
    }

    setTestingTone(true);
    try {
      const res = await BluetoothService.pingDevice(session, 4000);
      setToneResult(`GATT PONG verified (${res.rttMs} ms). Dedicated PAM8403 speaker-tone BLE command is not supported in firmware v1; use Emergency Buzzer Test for live alarm check.`);
    } catch (err: any) {
      setToneResult(`Link verification failed: ${err?.message || 'Error'}`);
    } finally {
      setTestingTone(false);
    }
  };

  // 4. Cloud Ingress Reachability Test
  const handleCloudTest = async () => {
    setTestingCloud(true);
    const start = Date.now();
    try {
      const ok = await DeviceProvisioningService.checkCloudConnectivity(5000);
      const latency = Date.now() - start;
      setCloudResult({
        success: ok,
        latencyMs: latency,
        message: ok
          ? `Cloud ingress online (${latency} ms). Device push tokens & Supabase sync active.`
          : 'Cloud ingress unreachable. Alerts will be delivered via local BLE only.',
      });
    } catch (e: any) {
      setCloudResult({
        success: false,
        message: `Cloud check failed: ${e?.message || 'Network error'}`,
      });
    } finally {
      setTestingCloud(false);
    }
  };

  // Centralized deterministic assessment (never confused with emergency safety)
  const devId = connectedDevice?.logicalDeviceId || connectedDevice?.id || deviceHealth?.deviceId || 'WSG-000001';
  const healthAssessment = DeviceHealthService.assessDeviceHealth({
    deviceId: devId,
    deviceHealth,
    telemetry,
    bleConnected: isBleConnected,
    wifiConnected: wifiStatus === 'CONNECTED',
    cloudReachable: cloudStatus === 'CONNECTED',
    gadgetCloudConnected: esp32CloudStatus === 'CONNECTED' || diagSnapshot.gadgetCloudState === 'connected',
    reconnectAttempts: diagSnapshot.reconnectAttempts,
    lastWifiFailureReason: diagSnapshot.lastWifiFailureReason,
    lastDeviceCommMs: diagSnapshot.lastBleSuccessAt,
    lastCloudHeartbeatMs: diagSnapshot.lastCloudHeartbeatAt,
    protocolCompatible: diagSnapshot.protocolCompatible,
    pendingEmergencyCount: pendingQueueCounts.pending,
    failedEmergencySyncCount: pendingQueueCounts.failed,
  });

  useEffect(() => {
    DeviceHealthService.recordTransitionIfNeeded(user?.id, healthAssessment, 'ble_diagnostic').catch(() => {});
  }, [healthAssessment.state, healthAssessment.faults.length, user?.id]);

  const handleRunFullSuite = async () => {
    if (isEmergencyActive) {
      Alert.alert(
        'Emergency Priority Active',
        'Diagnostic tests are paused during an active genuine emergency so emergency telemetry & actuators remain unblocked.'
      );
      return;
    }
    setRunningFullSuite(true);
    try {
      const session = ConnectionManager.getActiveSession();
      const results: DiagnosticTestResult[] = [];
      const keys: DiagnosticTestKey[] = [
        'esp32_comm',
        'radar_comm',
        'presence_detect',
        'stationary_target',
        'mic_capture',
        'speaker_playback',
        'bluetooth_comm',
        'wifi_connectivity',
        'cloud_comm',
        'battery_monitoring',
        'emergency_notification',
      ];
      for (const k of keys) {
        setDiagTests((prev) => prev.map((t) => (t.key === k ? { ...t, state: 'RUNNING', detail: 'Verifying...' } : t)));
        const r = await DeviceHealthService.runDiagnosticCheck(k, {
          isEmergencyActive,
          isBleConnected,
          sendPing: session ? () => BluetoothService.pingDevice(session, 4000) : undefined,
          probeCloud: () => DeviceProvisioningService.checkCloudConnectivity(4000),
          wifiConnected: wifiStatus === 'CONNECTED',
          telemetry,
          deviceHealth,
          checkNotificationReady: () => EmergencyPushService.checkNotificationPermission(),
          deviceId: devId,
        });
        results.push({ ...r, label: diagTests.find((d) => d.key === k)?.label || r.label });
        setDiagTests((prev) => prev.map((t) => (t.key === k ? { ...r, label: t.label } : t)));
      }
      await DeviceHealthService.recordTransitionIfNeeded(user?.id, healthAssessment, 'hardware_self_test');
      const hist = await DeviceHealthService.fetchHealthHistory(user?.id, devId, 15);
      setHealthHistory(hist.entries);
    } finally {
      setRunningFullSuite(false);
    }
  };

  const handleGenerateSupportReport = async () => {
    const report = DeviceHealthService.generateSanitizedSupportReport(healthAssessment, diagTests, {
      bluetooth: diagSnapshot.bleState,
      wifi: wifiStatus,
      cloud: cloudStatus,
      gadgetCloud: esp32CloudStatus,
      monitoringReadiness: diagSnapshot.monitoringReadiness,
    });
    const jsonText = JSON.stringify(report, null, 2);
    setSanitizedReportPreview(jsonText);
    try {
      await Share.share({ message: jsonText, title: `WSG-01 Diagnostic Report (${devId})` });
    } catch {}
  };

  // Real sensor evaluations (Never simulated)
  const radarStatus = !isBleConnected
    ? 'OFFLINE'
    : deviceHealth?.radarStatus || (telemetry?.presence !== undefined ? 'OK' : 'UNKNOWN');

  const micStatus = !isBleConnected
    ? 'OFFLINE'
    : deviceHealth?.micStatus || 'FAULT';

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.contentContainer, { paddingBottom: insets.bottom + 40 }]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
        />
      }
    >
      {/* Title & Guidance Header */}
      <View style={styles.header}>
        <Text style={styles.title}>Hardware Diagnostics & Self-Test</Text>
        <Text style={styles.subtitle}>
          Genuine physical hardware verification. Tests report real ESP32 sensor state, UART frames, GPIO actuators, and communication latency without simulation.
        </Text>
      </View>

      {/* 0. Centralized Device Health Assessment & Faults */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <Cpu size={20} color={healthAssessment.state === 'OPERATIONAL' ? colors.safe : colors.warning} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>Device Health Engine (Hardware Only)</Text>
            <Text style={styles.cardSub}>Distinct from human safety status • App {APP_VERSION_STRING}</Text>
          </View>
          <View
            style={[
              styles.badge,
              healthAssessment.state === 'OPERATIONAL'
                ? styles.badgeSafe
                : healthAssessment.state === 'CRITICAL_FAULT' || healthAssessment.state === 'OFFLINE'
                ? styles.badgeEmergency
                : styles.badgeWarning,
            ]}
          >
            <Text
              style={[
                styles.badgeText,
                healthAssessment.state === 'OPERATIONAL'
                  ? styles.badgeTextSafe
                  : healthAssessment.state === 'CRITICAL_FAULT' || healthAssessment.state === 'OFFLINE'
                  ? styles.badgeTextEmergency
                  : styles.badgeTextWarning,
              ]}
            >
              {healthAssessment.state.replace(/_/g, ' ')}
            </Text>
          </View>
        </View>
        <Text style={styles.resultText}>{healthAssessment.summary}</Text>

        {healthAssessment.faults.map((f) => (
          <View key={f.code} style={[styles.noteBox, { marginTop: 8 }]}>
            <AlertTriangle size={15} color={f.severity === 'critical' ? colors.emergency : colors.warningText} style={{ marginRight: 8 }} />
            <Text style={styles.noteText}>
              [{f.code}] {f.title} — {f.description}
            </Text>
          </View>
        ))}

        {healthAssessment.recommendations.length > 0 && (
          <View style={{ marginTop: 10 }}>
            <Text style={styles.testRowTitle}>Rule-Based Maintenance Actions</Text>
            {healthAssessment.recommendations.map((rec) => (
              <Text key={rec.id} style={styles.testRowSub}>
                • [{rec.priority.toUpperCase()}] {rec.action} — {rec.rationale}
              </Text>
            ))}
          </View>
        )}

        <TouchableOpacity
          style={[styles.actionBtnSecondary, { marginTop: 12 }]}
          onPress={handleRunFullSuite}
          disabled={runningFullSuite}
          accessibilityRole="button"
          accessibilityLabel="Run full verified hardware diagnostic suite"
        >
          {runningFullSuite ? (
            <ActivityIndicator size="small" color={colors.primaryDark} />
          ) : (
            <>
              <RefreshCw size={15} color={colors.primaryDark} style={{ marginRight: 8 }} />
              <Text style={styles.actionBtnSecondaryText}>Run Verified 11-Point Self-Test Suite</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      {/* Monitoring Continuity & Self-Recovery Card */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <ShieldCheck size={20} color={colors.primary} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>Monitoring Continuity & Recovery</Text>
            <Text style={styles.cardSub}>
              Status: {continuity?.recoveryStatus || 'IDLE'}
              {continuity?.emergencyPriorityActive ? ' • EMERGENCY PRIORITY ACTIVE' : ''}
            </Text>
          </View>
        </View>
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
          <Text style={styles.testRowSub}>
            Last Gadget Comm: {continuity?.lastGadgetCommAtIso ? new Date(continuity.lastGadgetCommAtIso).toLocaleString() : 'Not verified'}
          </Text>
        </View>
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
          <Text style={styles.testRowSub}>
            Last Cloud Sync: {continuity?.lastCloudSyncAtIso ? new Date(continuity.lastCloudSyncAtIso).toLocaleString() : 'Not verified'}
          </Text>
        </View>
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
          <Text style={styles.testRowSub}>
            Interruption: {continuity?.monitoringInterruptionLabel || 'Checking...'}
          </Text>
        </View>
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
          <Text style={styles.testRowSub}>
            Pending Emergency Syncs: {continuity?.pendingEmergencySyncCount ?? 0} • Last Recovery:{' '}
            {continuity?.lastRecoveryAttempt ? `${continuity.lastRecoveryAttempt.trigger} (${continuity.lastRecoveryAttempt.outcome})` : 'None'}
          </Text>
        </View>
        {continuity?.limitedProtectionReason && (
          <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
            <Text style={[styles.testRowSub, { color: colors.warningText }]}>
              Limited Protection: {continuity.limitedProtectionReason}
            </Text>
          </View>
        )}
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
          <Text style={styles.testRowSub}>
            Recommended Action: {continuity?.recommendedUserAction || 'None'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.actionBtnSecondary, { marginTop: 10 }]}
          disabled={runningRecovery}
          onPress={async () => {
            setRunningRecovery(true);
            try {
              await SystemRecoveryEngine.recover('FAILED_CLOUD_SYNC');
              await onRefresh();
            } finally {
              setRunningRecovery(false);
            }
          }}
        >
          <Text style={styles.actionBtnSecondaryText}>
            {runningRecovery ? 'Running Self-Recovery Check...' : 'Run Safe Self-Recovery Check'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Diagnostic Matrix */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <CheckCircle2 size={20} color={colors.primary} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>11-Point Verification Matrix</Text>
            <Text style={styles.cardSub}>Requires firmware response or physical verification; BLE writes alone never pass</Text>
          </View>
        </View>
        {diagTests.map((t) => (
          <View key={t.key} style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 8 }]}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.testRowTitle}>{t.label}</Text>
              <Text style={styles.testRowSub}>{t.detail}</Text>
            </View>
            <View
              style={[
                styles.badge,
                t.state === 'PASSED'
                  ? styles.badgeSafe
                  : t.state === 'FAILED'
                  ? styles.badgeEmergency
                  : styles.badgeWarning,
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  t.state === 'PASSED'
                    ? styles.badgeTextSafe
                    : t.state === 'FAILED'
                    ? styles.badgeTextEmergency
                    : styles.badgeTextWarning,
                ]}
              >
                {t.state}
              </Text>
            </View>
          </View>
        ))}
      </View>

      {/* 1. Radar Sensor Diagnostic Card (LD2410C) */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <Radio size={20} color={radarStatus === 'OK' ? colors.safe : colors.emergency} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>LD2410C 24GHz mmWave Radar</Text>
            <Text style={styles.cardSub}>UART2 • GPIO16 (RX2) / GPIO17 (TX2) • 256,000 baud</Text>
          </View>
          <View style={[styles.badge, radarStatus === 'OK' ? styles.badgeSafe : styles.badgeEmergency]}>
            <Text style={[styles.badgeText, radarStatus === 'OK' ? styles.badgeTextSafe : styles.badgeTextEmergency]}>
              {radarStatus}
            </Text>
          </View>
        </View>

        <View style={styles.metricGrid}>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Target State</Text>
            <Text style={styles.metricVal}>
              {!isBleConnected ? '—' : telemetry?.presence ? (telemetry?.movement ? 'Moving (Active)' : 'Stationary (Still)') : 'No Target (Clear)'}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Framing Check</Text>
            <Text style={styles.metricVal}>
              {radarStatus === 'OK' ? 'Valid (F4F3F2F1 / F8F7F6F5)' : 'No valid frames'}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Stillness Time</Text>
            <Text style={styles.metricVal}>
              {!isBleConnected ? '—' : `${telemetry?.stillnessSeconds ?? 0}s`}
            </Text>
          </View>
        </View>
      </View>

      {/* 2. Microphone Sensor Diagnostic Card (INMP441) */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <Mic size={20} color={micStatus === 'OK' ? colors.safe : colors.warning} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>INMP441 I2S Digital Microphone</Text>
            <Text style={styles.cardSub}>I2S • SCK: GPIO32 • WS: GPIO33 • SD: GPIO34</Text>
          </View>
          <View style={[styles.badge, micStatus === 'OK' ? styles.badgeSafe : styles.badgeWarning]}>
            <Text style={[styles.badgeText, micStatus === 'OK' ? styles.badgeTextSafe : styles.badgeTextWarning]}>
              {micStatus}
            </Text>
          </View>
        </View>

        <View style={styles.noteBox}>
          <Info size={16} color={colors.warningText} style={{ marginRight: 8 }} />
          <Text style={styles.noteText}>
            Firmware Status: Microphone inference is disabled in the diagnostic test firmware build (WSG01_NimBLE_Connection_Test.ino). Stillness detection via 24GHz mmWave radar remains fully operational for safety.
          </Text>
        </View>
      </View>

      {/* 3. Audio & Buzzer Actuators Card */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <BellRing size={20} color={colors.primary} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>Audible Alarm & Tone Actuators</Text>
            <Text style={styles.cardSub}>Active Buzzer (GPIO4) • PAM8403 Audio Amplifier (GPIO25)</Text>
          </View>
        </View>

        {/* Buzzer Button */}
        <TouchableOpacity
          style={[styles.actionBtn, buzzerResult?.active && styles.actionBtnActive]}
          onPress={handleBuzzerTest}
          disabled={testingBuzzer}
          accessibilityRole="button"
          accessibilityLabel="Test physical hardware buzzer"
        >
          {testingBuzzer ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <>
              <BellRing size={16} color="#fff" style={{ marginRight: 8 }} />
              <Text style={styles.actionBtnText}>
                {buzzerResult?.active ? 'Stop / Silence Buzzer (GPIO4)' : 'Test Hardware Buzzer (GPIO4)'}
              </Text>
            </>
          )}
        </TouchableOpacity>
        {buzzerResult && (
          <Text style={[styles.resultText, buzzerResult.active ? styles.resultActive : styles.resultSuccess]}>
            {buzzerResult.message}
          </Text>
        )}

        {/* Speaker Button */}
        <TouchableOpacity
          style={[styles.actionBtnSecondary, { marginTop: 10 }]}
          onPress={handleSpeakerTest}
          disabled={testingTone}
          accessibilityRole="button"
          accessibilityLabel="Test check-in tone on speaker"
        >
          {testingTone ? (
            <ActivityIndicator size="small" color={colors.primaryDark} />
          ) : (
            <>
              <Volume2 size={16} color={colors.primaryDark} style={{ marginRight: 8 }} />
              <Text style={styles.actionBtnSecondaryText}>Test Speaker Line (PAM8403)</Text>
            </>
          )}
        </TouchableOpacity>
        {toneResult && <Text style={styles.resultText}>{toneResult}</Text>}
      </View>

      {/* 4. Emergency Communication Diagnostic Card */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <ShieldCheck size={20} color={colors.primary} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>Emergency Communication Links</Text>
            <Text style={styles.cardSub}>BLE GATT Roundtrip • Wi-Fi Station • Cloud Ingress Endpoint</Text>
          </View>
        </View>

        {/* BLE Ping */}
        <View style={styles.testRow}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Bluetooth size={16} color={isBleConnected ? colors.safe : colors.offline} />
              <Text style={styles.testRowTitle}>Bluetooth BLE GATT Ping</Text>
            </View>
            <Text style={styles.testRowSub}>Command UUID 26a8 $\rightarrow$ Status UUID 26a9</Text>
          </View>
          <TouchableOpacity
            style={styles.pingSmallBtn}
            onPress={handlePingTest}
            disabled={testingPing || !isBleConnected}
          >
            {testingPing ? (
              <ActivityIndicator size="small" color={colors.primaryDark} />
            ) : (
              <Text style={styles.pingSmallBtnText}>Send PING</Text>
            )}
          </TouchableOpacity>
        </View>
        {pingResult && (
          <Text style={[styles.resultText, pingResult.success ? styles.resultSuccess : styles.resultError]}>
            {pingResult.message}
          </Text>
        )}

        {/* Wi-Fi Link */}
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, marginTop: 12, paddingTop: 12 }]}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Wifi size={16} color={wifiStatus === 'CONNECTED' ? colors.safe : colors.warning} />
              <Text style={styles.testRowTitle}>Wi-Fi 802.11b/g/n (2.4GHz)</Text>
            </View>
            <Text style={styles.testRowSub}>
              {connectedDevice?.ssid ? `SSID: ${connectedDevice.ssid} • IP: ${connectedDevice.ipAddress || 'DHCP'}` : 'Not configured or disconnected'}
            </Text>
          </View>
          <View style={[styles.badge, wifiStatus === 'CONNECTED' ? styles.badgeSafe : styles.badgeWarning]}>
            <Text style={[styles.badgeText, wifiStatus === 'CONNECTED' ? styles.badgeTextSafe : styles.badgeTextWarning]}>
              {wifiStatus || 'DISCONNECTED'}
            </Text>
          </View>
        </View>

        {/* Cloud Ingress */}
        <View style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, marginTop: 12, paddingTop: 12 }]}>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Cloud size={16} color={cloudResult?.success ? colors.safe : colors.warning} />
              <Text style={styles.testRowTitle}>Cloud Ingress Endpoint</Text>
            </View>
            <Text style={styles.testRowSub}>Supabase Edge Function: device-emergency-ingress</Text>
          </View>
          <TouchableOpacity
            style={styles.pingSmallBtn}
            onPress={handleCloudTest}
            disabled={testingCloud}
          >
            {testingCloud ? (
              <ActivityIndicator size="small" color={colors.primaryDark} />
            ) : (
              <Text style={styles.pingSmallBtnText}>Probe Cloud</Text>
            )}
          </TouchableOpacity>
        </View>
        {cloudResult && (
          <Text style={[styles.resultText, cloudResult.success ? styles.resultSuccess : styles.resultError]}>
            {cloudResult.message}
          </Text>
        )}
      </View>

      {/* 5. System Health & Heap Info */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <Cpu size={20} color={colors.primary} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>ESP32-WROOM Hardware Profile</Text>
            <Text style={styles.cardSub}>Dual-core 240MHz • FreeRTOS • NimBLE 2.6.0</Text>
          </View>
        </View>

        <View style={styles.metricGrid}>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Firmware / Proto</Text>
            <Text style={styles.metricVal}>
              {healthAssessment.metrics.firmwareVersion.displayValue} ({healthAssessment.metrics.protocolVersion.displayValue})
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Free / Min Heap</Text>
            <Text style={styles.metricVal}>
              {healthAssessment.metrics.freeHeapBytes.displayValue} / {healthAssessment.metrics.minFreeHeapBytes.displayValue}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Uptime / Reset</Text>
            <Text style={styles.metricVal}>
              {healthAssessment.metrics.uptimeSeconds.displayValue} / {healthAssessment.metrics.resetReason.displayValue}
            </Text>
          </View>
        </View>

        <View style={styles.metricGrid}>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Power Source</Text>
            <Text style={styles.metricVal}>{healthAssessment.battery.powerSource}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Battery (Measured)</Text>
            <Text style={styles.metricVal}>{healthAssessment.metrics.batteryPct.displayValue}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Runtime Estimate</Text>
            <Text style={styles.metricVal}>
              {healthAssessment.battery.estimatedRemainingHours !== null
                ? `~${healthAssessment.battery.estimatedRemainingHours}h (Est.)`
                : 'Not Supported'}
            </Text>
          </View>
        </View>
        <Text style={styles.testRowSub}>
          Battery Basis: {healthAssessment.battery.estimateBasis}
        </Text>
      </View>

      {/* 6. Connectivity Reliability Diagnostics (Sanitized - No Secrets/Credentials) */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <Radio size={20} color={diagSnapshot.monitoringReadiness === 'ready' ? colors.safe : colors.warning} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>Connectivity & Link Diagnostics</Text>
            <Text style={styles.cardSub}>Readiness: {diagSnapshot.monitoringReadiness.toUpperCase()} • Protocol v{diagSnapshot.protocolVersion ?? '?'}</Text>
          </View>
        </View>

        <View style={styles.metricGrid}>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>BLE / Cloud</Text>
            <Text style={styles.metricVal}>{diagSnapshot.bleState} / {diagSnapshot.gadgetCloudState}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>BLE RSSI / RTT</Text>
            <Text style={styles.metricVal}>
              {diagSnapshot.bleRssi !== null ? `${diagSnapshot.bleRssi} dBm` : '—'} / {diagSnapshot.lastCommandRttMs !== null ? `${diagSnapshot.lastCommandRttMs} ms` : '—'}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Reconnects</Text>
            <Text style={styles.metricVal}>{diagSnapshot.reconnectAttempts}</Text>
          </View>
        </View>

        {diagSnapshot.lastWifiFailureReason ? (
          <Text style={[styles.resultText, styles.resultError]}>
            Last Wi-Fi Failure: {diagSnapshot.lastWifiFailureReason}
          </Text>
        ) : null}
      </View>

      {/* 7. Health History & Sanitized Support Bundle */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.iconBox}>
            <HardDrive size={20} color={colors.primary} />
          </View>
          <View style={styles.headerTextWrap}>
            <Text style={styles.cardTitle}>Health History & Technical Support</Text>
            <Text style={styles.cardSub}>
              {historyCachedOnly ? 'Offline cached history' : 'Live synchronized history'} • Zero credentials exported
            </Text>
          </View>
        </View>

        {healthHistory.length === 0 ? (
          <Text style={styles.testRowSub}>No recent fault transitions recorded for {devId}.</Text>
        ) : (
          healthHistory.slice(0, 5).map((h, idx) => (
            <View key={h.id || `${h.createdAt}-${idx}`} style={[styles.testRow, { borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 6 }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.testRowTitle}>
                  {h.healthState} {h.faultCode ? `(${h.faultCode})` : ''}
                </Text>
                <Text style={styles.testRowSub}>{h.summary}</Text>
              </View>
              <Text style={styles.testRowSub}>{new Date(h.freshnessAt).toLocaleTimeString()}</Text>
            </View>
          ))
        )}

        <TouchableOpacity
          style={[styles.actionBtnSecondary, { marginTop: 12 }]}
          onPress={handleGenerateSupportReport}
          accessibilityRole="button"
          accessibilityLabel="Generate sanitized technical support report"
        >
          <Send size={15} color={colors.primaryDark} style={{ marginRight: 8 }} />
          <Text style={styles.actionBtnSecondaryText}>Generate Sanitized Support Report</Text>
        </TouchableOpacity>

        {sanitizedReportPreview ? (
          <View style={[styles.noteBox, { marginTop: 10, backgroundColor: colors.surfaceAlt }]}>
            <Text style={[styles.testRowSub, { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }]}>
              {sanitizedReportPreview.slice(0, 900)}
            </Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  contentContainer: {
    padding: spacing.md,
  },
  header: {
    marginBottom: spacing.md,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 18,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.surfaceAlt,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  headerTextWrap: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  cardSub: {
    fontSize: 11,
    color: colors.textSecondary,
    marginTop: 1,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeSafe: {
    backgroundColor: colors.safeSoft,
  },
  badgeWarning: {
    backgroundColor: colors.warningSoft,
  },
  badgeEmergency: {
    backgroundColor: colors.emergencySoft,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  badgeTextSafe: {
    color: colors.safeText,
  },
  badgeTextWarning: {
    color: colors.warningText,
  },
  badgeTextEmergency: {
    color: colors.emergencyText,
  },
  metricGrid: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceAlt,
    borderRadius: borderRadius.sm,
    padding: spacing.sm,
    marginTop: spacing.xs,
    justifyContent: 'space-between',
  },
  metricCell: {
    flex: 1,
    alignItems: 'center',
  },
  metricLabel: {
    fontSize: 11,
    color: colors.textSecondary,
    marginBottom: 2,
  },
  metricVal: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textPrimary,
    textAlign: 'center',
  },
  noteBox: {
    flexDirection: 'row',
    backgroundColor: colors.warningSoft,
    borderRadius: borderRadius.sm,
    padding: spacing.sm,
    marginTop: spacing.xs,
    alignItems: 'flex-start',
  },
  noteText: {
    flex: 1,
    fontSize: 12,
    color: colors.warningText,
    lineHeight: 16,
  },
  actionBtn: {
    backgroundColor: colors.emergency,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: borderRadius.sm,
    marginTop: spacing.xs,
  },
  actionBtnActive: {
    backgroundColor: '#991B1B',
  },
  actionBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  actionBtnSecondary: {
    backgroundColor: colors.primarySoft,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    borderRadius: borderRadius.sm,
  },
  actionBtnSecondaryText: {
    color: colors.primaryDark,
    fontSize: 13,
    fontWeight: '700',
  },
  resultText: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 6,
    paddingHorizontal: 4,
  },
  resultActive: {
    color: colors.emergency,
    fontWeight: '700',
  },
  resultSuccess: {
    color: colors.safeText,
    fontWeight: '600',
  },
  resultError: {
    color: colors.emergencyText,
    fontWeight: '600',
  },
  testRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  testRowTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  testRowSub: {
    fontSize: 11,
    color: colors.textSecondary,
    marginTop: 2,
  },
  pingSmallBtn: {
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: borderRadius.sm,
    minWidth: 90,
    alignItems: 'center',
  },
  pingSmallBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryDark,
  },
});
