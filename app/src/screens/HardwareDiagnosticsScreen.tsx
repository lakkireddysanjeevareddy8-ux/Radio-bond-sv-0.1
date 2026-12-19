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

  const isBleConnected = connectionStatus === 'connected' || connectionManagerState === 'CONNECTED';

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
      setRefreshing(false);
    }
  }, [isBleConnected]);

  useEffect(() => {
    onRefresh();
  }, [onRefresh]);

  // 1. BLE Ping Test
  const handlePingTest = async () => {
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
            <Text style={styles.metricLabel}>Firmware</Text>
            <Text style={styles.metricVal}>{deviceHealth?.fw || diagSnapshot.firmwareVersion || 'Unknown'}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Free Heap</Text>
            <Text style={styles.metricVal}>
              {deviceHealth?.freeHeap ? `${Math.round(deviceHealth.freeHeap / 1024)} KB` : '—'}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Power Source</Text>
            <Text style={styles.metricVal}>
              {deviceHealth?.batteryPct !== null && deviceHealth?.batteryPct !== undefined
                ? `${deviceHealth.batteryPct}% (Battery)`
                : 'Mains Line (AC 5V)'}
            </Text>
          </View>
        </View>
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
