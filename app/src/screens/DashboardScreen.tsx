import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  Platform,
  ActivityIndicator,
  RefreshControl,
  AppState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { useAppStore } from '../store/useAppStore';
import { useDeviceStore } from '../store/useDeviceStore';
import { useConnectionStore } from '../store/useConnectionStore';
import { DeviceConnectionService } from '../services/deviceConnectionService';
import { DeviceCommunicationService } from '../services/DeviceCommunicationService';
import { strings } from '../constants/strings';
import { colors, typography, spacing, borderRadius, shadows, TOUCH_TARGET, toneColors } from '../utils/theme';
import { APP_VERSION_STRING } from '../utils/version';
import { SafetyStatusCard } from '../components/SafetyStatusCard';
import { DeviceHealthBar, DeviceDiagnosticsSection } from '../components/DeviceHealthBar';
import { WellnessTabView } from '../components/WellnessTabView';
import { ManageTrustedContactsScreen } from './ManageTrustedContactsScreen';
import {
  Card,
  Button,
  Pill,
  Collapsible,
  IconBadge,
} from '../components/ui';
import {
  Shield,
  Wifi,
  WifiOff,
  Bluetooth,
  BluetoothOff,
  User,
  Activity,
  Clock,
  Volume2,
  ChevronDown,
  Check,
  Users,
  HeartPulse,
  Radio,
  X,
  AlertTriangle,
  Lock,
  RefreshCw,
  Sparkles,
  ChevronRight,
  Cloud,
  CloudOff,
  Cpu,
} from 'lucide-react-native';
import { DeviceProvisioningService } from '../services/deviceProvisioningService';
import { ConnectionManager } from '../services/ConnectionManager';
import { BluetoothService } from '../services/bluetoothService';
import { PermissionPrimerModal } from '../components/PermissionPrimerModal';
import { BatteryOptimizationService } from '../services/BatteryOptimizationService';
import {
  MonitoringReadinessService,
  MonitoringReadinessReport,
} from '../services/MonitoringReadinessService';
import { PendingEmergencyQueueService } from '../services/PendingEmergencyQueueService';
import { PendingAckQueueService } from '../services/PendingAckQueueService';
import { useWsgTheme } from '../utils/accessibility';

export const DashboardScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const palette = useWsgTheme();

  const {
    deviceConfig,
    telemetry,
    isOnline,
    bluetoothStatus,
    wifiStatus,
    cloudStatus,
    supabaseStatus,
    esp32CloudStatus,
    radarStatus,
    micStatus,
    voiceInferenceStatus,
    refreshCloudConnectivity,
    activeEmergency,
    setActiveEmergency,
    voicePrompt,
    setIsOnline,
    setTelemetry,
    hardwareMode,
    deviceHealth,
    deviceError,
    deviceNotResponding,
  } = useAppStore();

  const { devices, activeDeviceId, setActiveDeviceId, getActiveDevice } = useDeviceStore();
  const activeDevice = getActiveDevice();
  const isSharedViewer = Boolean(activeDevice?.userRole === 'SHARED_VIEWER' || activeDevice?.isShared);

  const {
    status: connStatus,
    connectionManagerState,
    connectedDevice,
    disconnect: disconnectDevice,
  } = useConnectionStore();

  const [isReconnecting, setIsReconnecting] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'ROUTINE'>('OVERVIEW');
  const [showDeviceDropdown, setShowDeviceDropdown] = useState<boolean>(false);
  const [showCaregiversModal, setShowCaregiversModal] = useState<boolean>(false);
  const [showBatteryOptModal, setShowBatteryOptModal] = useState<boolean>(false);
  const [isPullRefreshing, setIsPullRefreshing] = useState<boolean>(false);
  const isCloudConnected = cloudStatus === 'CONNECTED';
  const [isConnectionDetailsExpanded, setIsConnectionDetailsExpanded] = useState<boolean>(false);
  const [readinessReport, setReadinessReport] = useState<MonitoringReadinessReport | null>(null);
  const [pendingSyncSummary, setPendingSyncSummary] = useState<{ emergencies: number; acks: number; authExpired: number }>({
    emergencies: 0,
    acks: 0,
    authExpired: 0,
  });

  // Periodic Cloud Ingress reachability check via single source of truth in useAppStore
  useEffect(() => {
    refreshCloudConnectivity().catch(() => {});
    const interval = setInterval(() => {
      refreshCloudConnectivity().catch(() => {});
    }, 30000);
    return () => {
      clearInterval(interval);
    };
  }, [refreshCloudConnectivity]);

  // Evaluate phone notification, push token, and background monitoring readiness
  useEffect(() => {
    let cancelled = false;
    const refreshReadiness = () => {
      MonitoringReadinessService.evaluateReadiness()
        .then((report) => {
          if (!cancelled) setReadinessReport(report);
        })
        .catch(() => {});
      Promise.all([
        PendingEmergencyQueueService.getQueueHealth().catch(() => null),
        PendingAckQueueService.getQueue().catch(() => []),
      ])
        .then(([emgHealth, ackItems]) => {
          if (cancelled) return;
          const pendingAcks = Array.isArray(ackItems)
            ? ackItems.filter((a) => a.syncStatus !== 'SYNCED').length
            : 0;
          setPendingSyncSummary({
            emergencies: emgHealth?.pendingCount || 0,
            acks: pendingAcks,
            authExpired: emgHealth?.authExpiredCount || 0,
          });
        })
        .catch(() => {});
    };
    refreshReadiness();
    const interval = setInterval(refreshReadiness, 30000);
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') refreshReadiness();
    });
    return () => {
      cancelled = true;
      clearInterval(interval);
      appStateSub.remove();
    };
  }, [bluetoothStatus, cloudStatus, esp32CloudStatus]);

  const handleDashboardRefresh = async () => {
    setIsPullRefreshing(true);
    try {
      if (connStatus === 'connected' || isBleConnected) {
        const session = ConnectionManager.getActiveSession();
        if (session) {
          await BluetoothService.sendCommand(session, { cmd: 'GET_STATUS' });
        }
      } else {
        await ConnectionManager.retry();
      }
    } catch {
      // Ignored
    } finally {
      setIsPullRefreshing(false);
    }
  };

  // Prompt once to disable battery optimization on Android when a device is connected
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    BatteryOptimizationService.hasPrompted().then((prompted) => {
      if (!prompted && (connStatus === 'connected' || bluetoothStatus === 'CONNECTED')) {
        setShowBatteryOptModal(true);
      }
    }).catch(() => {});
  }, [connStatus, bluetoothStatus]);

  // Live Wi-Fi telemetry polling - ONLY runs when connected device is WIFI and status is 'connected'
  // Treats BLE as primary: never calls setIsOnline(false) or touches status while BLE is active
  useEffect(() => {
    if (
      connStatus === 'connected' &&
      connectedDevice?.connectionType === 'WIFI' &&
      connectedDevice.ipAddress &&
      connectedDevice.ipAddress !== '0.0.0.0'
    ) {
      const targetIp = connectedDevice.ipAddress;
      const unsubscribe = DeviceConnectionService.subscribe(targetIp, {
        onStatusChange: (status) => {
          // Guard: Never change status or call setIsOnline if a BLE device is active
          const currentStore = useConnectionStore.getState();
          if (currentStore.connectedDevice?.connectionType === 'BLE') {
            return;
          }
          if (status === 'CONNECTED') {
            setIsReconnecting(false);
          } else if (status === 'OFFLINE') {
            useConnectionStore.getState().setDisconnected('Wi-Fi device offline');
          }
        },
        onTelemetry: (t) => {
          setTelemetry(t);
          if (t.state === 'EMERGENCY' && !activeEmergency) {
            setActiveEmergency({
              id: `emg-wifi-${Date.now()}`,
              deviceId: t.deviceId || connectedDevice?.id || 'ESP32-LIVE',
              eventType: 'EMERGENCY',
              trigger: 'BUTTON',
              timestamp: new Date().toISOString(),
              status: 'ACTIVE',
            });
          }
        },
      });

      return () => {
        unsubscribe();
      };
    }
  }, [connStatus, connectedDevice?.id, connectedDevice?.connectionType, connectedDevice?.ipAddress]);

  const handleManualReconnect = async () => {
    const ip = connectedDevice?.ipAddress || activeDevice?.ipAddress;
    if (!ip) return;
    setIsReconnecting(true);
    const success = await DeviceConnectionService.reconnect(ip);
    setIsReconnecting(false);
    if (success) {
      useConnectionStore.getState().setConnected({
        id: activeDevice?.deviceId || 'ESP32-LIVE',
        name: activeDevice?.name || 'Washroom Guardian',
        connectionType: 'WIFI',
        ipAddress: ip,
      });
    }
  };

  const isChecking = connectionManagerState === 'CHECKING' || connStatus === 'checking';
  const isBleConnected =
    (connStatus === 'connected' && connectedDevice?.connectionType === 'BLE') ||
    (bluetoothStatus === 'CONNECTED' && connectionManagerState === 'CONNECTED');
  const hasFreshTelemetry = Boolean(
    telemetry?.timestamp && Date.now() - new Date(telemetry.timestamp).getTime() < 10000
  );
  // Wi-Fi is ONLY genuinely connected if BLE link confirms it or fresh telemetry has arrived
  const isWifiConnected =
    (isBleConnected || hasFreshTelemetry) &&
    (wifiStatus === 'CONNECTED' ||
      Boolean(connectedDevice?.connectionType === 'WIFI' && connStatus === 'connected'));
  const rawSsid = connectedDevice?.ssid || activeDevice?.ssid || deviceHealth?.ssid;
  const activeSsid = (rawSsid && rawSsid !== 'Wi-Fi Network') ? rawSsid : undefined;
  const logicalDeviceId = connectedDevice?.logicalDeviceId || activeDevice?.logicalDeviceId || deviceConfig?.deviceId || 'WSG-000001';
  const bleMacAddress = connectedDevice?.macAddress || activeDevice?.macAddress || (connectedDevice?.connectionType === 'BLE' ? connectedDevice?.id : undefined);
  const assignedIp = connectedDevice?.ipAddress || activeDevice?.ipAddress || deviceHealth?.ipAddress;
  const isDeviceConnected = isBleConnected || (isWifiConnected && (isOnline || hasFreshTelemetry));

  const isSensorsOk = isDeviceConnected && deviceHealth?.sensorsOk !== false && deviceHealth?.radarStatus !== 'FAULT' && deviceHealth?.micStatus !== 'FAULT';
  const isSensorsDegraded = isDeviceConnected && deviceHealth?.radarStatus === 'OK' && deviceHealth?.micStatus === 'FAULT';
  const sensorTone = !isDeviceConnected ? 'offline' : isSensorsOk ? 'safe' : isSensorsDegraded ? 'warning' : 'emergency';
  const sensorLabel = !isDeviceConnected
    ? 'Sensors: Offline'
    : isSensorsOk
    ? 'Sensors: OK'
    : isSensorsDegraded
    ? 'Sensors: Radar OK • Mic FAULT'
    : 'Sensors: FAULT';

  const notifCheck = readinessReport?.items.find((i) => i.key === 'notifications');
  const pushTokenCheck = readinessReport?.items.find((i) => i.key === 'pushToken');
  const bgServiceCheck = readinessReport?.items.find((i) => i.key === 'nativeService');
  const isRemoteDeliveryAvailable = Boolean(
    isCloudConnected &&
    esp32CloudStatus === 'CONNECTED' &&
    notifCheck?.ok !== false &&
    pushTokenCheck?.ok !== false
  );
  const lastVerifiedGadgetTs = telemetry?.timestamp || activeDevice?.lastSeen || null;
  const lastVerifiedGadgetLabel = lastVerifiedGadgetTs
    ? new Date(lastVerifiedGadgetTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Never verified';

  let safetyStatus:
    | 'SAFE'
    | 'LIMITED_PROTECTION'
    | 'SENSOR_FAULT'
    | 'DATA_STALE'
    | 'MONITORING'
    | 'CHECKING'
    | 'INACTIVE_DETECTED'
    | 'NO_RESPONSE'
    | 'ALARM'
    | 'EMERGENCY'
    | 'OFFLINE'
    | 'NOT_RESPONDING' = 'SAFE';

  let customExplanation: string | undefined;

  if (!isDeviceConnected && !isBleConnected) {
    safetyStatus = deviceNotResponding ? 'NOT_RESPONDING' : 'OFFLINE';
  } else if (
    telemetry?.state === 'ALARM' ||
    telemetry?.state === 'EMERGENCY' ||
    (activeEmergency && activeEmergency.status === 'ACTIVE' && telemetry?.state !== 'IDLE')
  ) {
    safetyStatus = 'ALARM';
  } else if (telemetry?.state === 'NO_RESPONSE') {
    safetyStatus = 'NO_RESPONSE';
  } else if (
    telemetry?.state === 'INACTIVE_DETECTED' ||
    telemetry?.state === 'CHECKING_WELLBEING' ||
    telemetry?.state === 'WAITING_FOR_RESPONSE'
  ) {
    safetyStatus = 'INACTIVE_DETECTED';
  } else if (
    telemetry?.state === 'PERSON_PRESENT' ||
    telemetry?.state === 'MOVING' ||
    telemetry?.state === 'STILL_MONITORING'
  ) {
    safetyStatus = 'MONITORING';
  } else if (isDeviceConnected) {
    // Check if sensors are degraded or stale before showing All Clear
    if (deviceHealth?.radarStatus === 'FAULT') {
      safetyStatus = 'SENSOR_FAULT';
      customExplanation = 'Radar hardware fault reported. Emergency fall detection cannot verify presence.';
    } else if (deviceHealth?.radarStatus === 'OK' && deviceHealth?.micStatus === 'FAULT') {
      safetyStatus = 'LIMITED_PROTECTION';
      customExplanation = 'Radar fall detection is active. Microphone is degraded; voice help calls are unavailable.';
    } else if (!hasFreshTelemetry && !isBleConnected) {
      safetyStatus = 'DATA_STALE';
      customExplanation = 'Sensor telemetry is stale (>30s). Re-syncing connection with gadget...';
    } else if (notifCheck && !notifCheck.ok) {
      safetyStatus = 'LIMITED_PROTECTION';
      customExplanation = 'Local BLE monitoring is active, but mobile notification permission is disabled. Emergency alerts cannot interrupt this phone.';
    } else if (pushTokenCheck && !pushTokenCheck.ok) {
      safetyStatus = 'LIMITED_PROTECTION';
      customExplanation = 'Local BLE monitoring is active, but remote emergency push registration is incomplete.';
    } else if (!isCloudConnected || esp32CloudStatus !== 'CONNECTED') {
      safetyStatus = 'LIMITED_PROTECTION';
      customExplanation = !isCloudConnected
        ? 'Local BLE monitoring is active. Cloud emergency backend is currently unreachable from this phone.'
        : 'Local BLE monitoring is active. Remote gadget-to-cloud emergency delivery is unconfigured on WSG-01.';
    } else if (pendingSyncSummary.emergencies > 0 || pendingSyncSummary.acks > 0) {
      safetyStatus = 'LIMITED_PROTECTION';
      customExplanation =
        pendingSyncSummary.authExpired > 0
          ? `${pendingSyncSummary.emergencies} offline emergency event(s) require fresh sign-in to complete cloud synchronization.`
          : `Synchronizing ${pendingSyncSummary.emergencies + pendingSyncSummary.acks} queued offline safety item(s) with cloud backend.`;
    }
  }

  const currentDisplayName =
    connectedDevice?.name || activeDevice?.name || deviceConfig?.deviceName || 'Washroom Guardian';
  const currentRoom = activeDevice?.room || 'Main Bathroom';
  const currentDeviceId =
    connectedDevice?.id || activeDevice?.deviceId || deviceConfig?.deviceId || 'WSG-000001';

  return (
    <View style={[styles.screen, { paddingTop: Math.max(insets.top, 12), backgroundColor: palette.background }]}>
      {/* Custom Safe-Area Header */}
      <View style={[styles.customHeader, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        {/* Device Switcher Header Row */}
        <View style={styles.headerTopRow}>
          <TouchableOpacity
            style={styles.devicePickerBtn}
            onPress={() => setShowDeviceDropdown(true)}
            onLongPress={() => navigation.navigate('DebugLogs')}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={`Switch device, currently selected ${currentDisplayName}. Long press for debug logs.`}
          >
            <View style={styles.devicePickerLeft}>
              <View style={styles.deviceNameRow}>
                <Text style={[styles.deviceNameText, { color: palette.textPrimary }]} numberOfLines={1}>
                  {currentDisplayName}
                </Text>
                <ChevronDown size={18} color={palette.textSecondary} style={{ marginLeft: 4 }} />
              </View>
              <View style={styles.deviceSubRow}>
                <Text style={[styles.roomBadgeText, { color: palette.textSecondary }]}>{currentRoom}</Text>
                {isSharedViewer && (
                  <View style={styles.sharedRoleBadge}>
                    <Users size={11} color="#1D4ED8" />
                    <Text style={styles.sharedRoleBadgeText}>Caregiver</Text>
                  </View>
                )}
              </View>
            </View>
          </TouchableOpacity>

          {/* Quick status pill for top row */}
          <Pill
            tone={isDeviceConnected ? 'safe' : isChecking ? 'warning' : 'offline'}
            label={isDeviceConnected ? 'ONLINE' : isChecking ? 'CHECKING' : 'OFFLINE'}
            size="sm"
          />
        </View>

        {/* 2-Column Responsive Status Indicators: Bluetooth, Wi-Fi, Cloud, Radar */}
        <View style={styles.twoColumnGrid}>
          {/* Col 1: Bluetooth */}
          <View style={styles.gridItem}>
            {connectionManagerState === 'CHECKING' ? (
              <Pill
                tone="warning"
                icon={<ActivityIndicator size="small" color={colors.warningText} style={{ transform: [{ scale: 0.6 }] }} />}
                label="Bluetooth: Verifying..."
                size="sm"
              />
            ) : connectionManagerState === 'RECONNECTING' ? (
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => ConnectionManager.retry()}
                accessibilityRole="button"
                accessibilityLabel="Reconnecting Bluetooth, tap to retry"
              >
                <Pill
                  tone="warning"
                  icon={<ActivityIndicator size="small" color={colors.warningText} style={{ transform: [{ scale: 0.6 }] }} />}
                  label="Bluetooth: Reconnecting..."
                  size="sm"
                />
              </TouchableOpacity>
            ) : connectionManagerState === 'FAILED' ? (
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => ConnectionManager.retry()}
                accessibilityRole="button"
                accessibilityLabel="Bluetooth connection failed, tap to retry"
              >
                <Pill
                  tone="offline"
                  icon={<RefreshCw size={12} color={colors.offlineText} />}
                  label="Bluetooth: Failed (Retry)"
                  size="sm"
                />
              </TouchableOpacity>
            ) : connectionManagerState === 'BLUETOOTH_OFF' ? (
              <Pill
                tone="offline"
                icon={<BluetoothOff size={12} color={colors.offlineText} />}
                label="Bluetooth: Off"
                size="sm"
              />
            ) : (
              <Pill
                tone={isBleConnected ? 'safe' : 'offline'}
                icon={<Bluetooth size={12} color={isBleConnected ? colors.safeText : colors.offlineText} />}
                label={isBleConnected ? 'Bluetooth: Connected' : 'Bluetooth: Disconnected'}
                size="sm"
              />
            )}
          </View>

          {/* Col 2: Wi-Fi */}
          <View style={styles.gridItem}>
            <TouchableOpacity
              activeOpacity={isWifiConnected ? 1 : 0.7}
              onPress={() => {
                if (!isWifiConnected) {
                  navigation.navigate('Devices');
                }
              }}
              accessibilityRole={isWifiConnected ? 'text' : 'button'}
              accessibilityLabel={isWifiConnected ? 'Wi-Fi Connected' : 'Wi-Fi Not connected, tap to set up'}
            >
              <Pill
                tone={isWifiConnected ? 'safe' : isChecking ? 'warning' : 'offline'}
                icon={
                  isWifiConnected ? (
                    <Wifi size={12} color={colors.safeText} />
                  ) : (
                    <WifiOff size={12} color={isChecking ? colors.warningText : colors.offlineText} />
                  )
                }
                label={
                  isWifiConnected
                    ? `Wi-Fi: Connected${activeSsid ? ` (${activeSsid.length > 10 ? `${activeSsid.slice(0, 9)}…` : activeSsid})` : ''}`
                    : isChecking
                    ? 'Wi-Fi: Checking...'
                    : 'Wi-Fi: Unavailable'
                }
                size="sm"
              />
            </TouchableOpacity>
          </View>

          {/* Col 3: Cloud */}
          <View style={styles.gridItem}>
            <Pill
              tone={isCloudConnected ? 'safe' : 'warning'}
              icon={
                isCloudConnected ? (
                  <Cloud size={12} color={colors.safeText} />
                ) : (
                  <CloudOff size={12} color={colors.warningText} />
                )
              }
              label={isCloudConnected ? 'Cloud: Active' : 'Cloud: Offline'}
              size="sm"
            />
          </View>

          {/* Col 4: Radar & Sensors */}
          <View style={styles.gridItem}>
            <TouchableOpacity
              activeOpacity={0.7}
              onPress={() => navigation.navigate('HardwareDiagnostics')}
              accessibilityRole="button"
              accessibilityLabel={`Hardware sensors status: ${sensorLabel}. Tap to open diagnostics.`}
            >
              <Pill
                tone={sensorTone}
                icon={<Cpu size={12} color={toneColors(sensorTone).icon} />}
                label={sensorLabel}
                size="sm"
              />
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isPullRefreshing}
            onRefresh={handleDashboardRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            accessibilityLabel={strings.common.pullToRefresh}
          />
        }
      >
        {/* 2-Way Segmented Control */}
        <View style={styles.segmentedControl}>
          <TouchableOpacity
            style={[
              styles.segmentBtn,
              activeTab === 'OVERVIEW' && styles.segmentBtnActive,
            ]}
            onPress={() => setActiveTab('OVERVIEW')}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === 'OVERVIEW' }}
            accessibilityLabel="Overview tab"
          >
            <Activity
              size={16}
              color={activeTab === 'OVERVIEW' ? colors.primaryDark : colors.textSecondary}
              style={{ marginRight: 6 }}
            />
            <Text
              style={[
                styles.segmentText,
                activeTab === 'OVERVIEW' && styles.segmentTextActive,
              ]}
            >
              Overview
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.segmentBtn,
              activeTab === 'ROUTINE' && styles.segmentBtnActive,
            ]}
            onPress={() => setActiveTab('ROUTINE')}
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === 'ROUTINE' }}
            accessibilityLabel="Daily routine tab"
          >
            <HeartPulse
              size={16}
              color={activeTab === 'ROUTINE' ? colors.primaryDark : colors.textSecondary}
              style={{ marginRight: 6 }}
            />
            <Text
              style={[
                styles.segmentText,
                activeTab === 'ROUTINE' && styles.segmentTextActive,
              ]}
            >
              Daily routine
            </Text>
          </TouchableOpacity>
        </View>

        {/* TAB 1: OVERVIEW */}
        {activeTab === 'OVERVIEW' && (
          <View style={styles.tabContent}>
            {/* Firmware Update Needed Banner */}
            {deviceError?.code === 'FW_UPDATE_NEEDED' && (
              <Card tone="warning" style={[styles.offlineCard, { marginBottom: spacing.md }]}>
                <View style={styles.offlineHeader}>
                  <View style={styles.offlineTitleWrap}>
                    <AlertTriangle size={18} color={colors.warningText} style={{ marginRight: 8 }} />
                    <Text style={styles.offlineTitle}>
                      Device firmware update needed
                    </Text>
                  </View>
                </View>
                <Text style={styles.offlineDesc}>
                  The connected WSG-01 device is running an older protocol version. Please update the device firmware to ensure full compatibility.
                </Text>
              </Card>
            )}

            {/* Device Disconnected Interruption Warning */}
            {!isChecking && !isBleConnected && !isWifiConnected && (
              <Card tone="emergency" style={[styles.offlineCard, { marginBottom: spacing.md }]}>
                <View style={styles.offlineHeader}>
                  <View style={styles.offlineTitleWrap}>
                    <AlertTriangle size={18} color={colors.emergencyText} style={{ marginRight: 8 }} />
                    <Text style={[styles.offlineTitle, { color: colors.emergencyText }]}>
                      Monitoring Interrupted: Device Offline
                    </Text>
                  </View>
                </View>
                <Text style={styles.offlineDesc}>
                  Washroom Safety Guardian is disconnected from both Bluetooth and Wi-Fi. Emergency fall and stillness events cannot reach this mobile device until connection is restored.
                </Text>
              </Card>
            )}

            {/* Radar Sensor Fault Warning */}
            {isBleConnected && deviceHealth?.radarStatus === 'FAULT' && (
              <Card tone="emergency" style={[styles.offlineCard, { marginBottom: spacing.md }]}>
                <View style={styles.offlineHeader}>
                  <View style={styles.offlineTitleWrap}>
                    <AlertTriangle size={18} color={colors.emergencyText} style={{ marginRight: 8 }} />
                    <Text style={[styles.offlineTitle, { color: colors.emergencyText }]}>
                      Hardware Alert: Radar Sensor Fault
                    </Text>
                  </View>
                </View>
                <Text style={styles.offlineDesc}>
                  The LD2410 24GHz mmWave radar is reporting a hardware fault over UART2 (GPIO16/17). Fall and presence monitoring is degraded. Tap Sensors badge to run diagnostics.
                </Text>
              </Card>
            )}

            {/* Big Status Hero */}
            <SafetyStatusCard status={safetyStatus} customExplanation={customExplanation} />

            {/* 3 Metric Chips: Battery, Signal, Last seen (Real data, never fake defaults) */}
            <DeviceHealthBar
              batteryPct={telemetry?.batteryPct ?? connectedDevice?.batteryLevel}
              rssi={telemetry?.wifiRSSI ?? connectedDevice?.rssi}
              lastSeen={activeDevice?.lastSeen}
              isOnline={isDeviceConnected}
              health={deviceHealth}
            />

            {/* Expandable Connection Details Section */}
            <TouchableOpacity
              style={styles.expandableConnHeader}
              onPress={() => setIsConnectionDetailsExpanded((prev) => !prev)}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Toggle connection details"
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Activity size={14} color={colors.textSecondary} />
                <Text style={styles.expandableConnTitle}>Detailed Connection Telemetry</Text>
              </View>
              <ChevronDown
                size={16}
                color={colors.textSecondary}
                style={{ transform: [{ rotate: isConnectionDetailsExpanded ? '180deg' : '0deg' }] }}
              />
            </TouchableOpacity>

            {isConnectionDetailsExpanded && (
              <Card style={styles.expandedConnCard}>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Device ID (Logical):</Text>
                  <Text style={styles.connDetailValue}>{logicalDeviceId}</Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Bluetooth MAC:</Text>
                  <Text style={styles.connDetailValue}>{bleMacAddress || '—'}</Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Wi-Fi SSID:</Text>
                  <Text style={styles.connDetailValue} numberOfLines={1} ellipsizeMode="tail">
                    {activeSsid || 'Not Connected'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>IP Address:</Text>
                  <Text style={styles.connDetailValue}>{assignedIp || '—'}</Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Radar Hardware:</Text>
                  <Text style={[styles.connDetailValue, { color: (deviceHealth?.radarStatus || radarStatus) === 'OK' ? colors.safe : colors.warning }]}>
                    {deviceHealth?.radarStatus || radarStatus || (isBleConnected ? 'OK' : 'Unknown')}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Microphone Capture:</Text>
                  <Text style={[styles.connDetailValue, { color: (deviceHealth?.micStatus || micStatus) === 'OK' ? colors.safe : '#94A3B8' }]}>
                    {(deviceHealth?.micStatus || micStatus) === 'OK' ? 'Operational' : 'Fault / Offline'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Voice Recognition:</Text>
                  <Text style={[styles.connDetailValue, { color: '#94A3B8' }]}>
                    Disabled (Diagnostic FW)
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Cloud Backend:</Text>
                  <Text style={[styles.connDetailValue, { color: isCloudConnected ? colors.safe : colors.warning }]}>
                    {isCloudConnected ? 'Supabase Ingress Active' : 'Unreachable'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>ESP32 Cloud Ingress:</Text>
                  <Text style={[styles.connDetailValue, { color: esp32CloudStatus === 'CONNECTED' ? colors.safe : '#94A3B8' }]}>
                    {esp32CloudStatus === 'CONNECTED' ? 'Active Heartbeat' : 'Unconfigured'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Notification Permission:</Text>
                  <Text style={[styles.connDetailValue, { color: notifCheck?.ok ? colors.safe : colors.warning }]}>
                    {notifCheck ? notifCheck.statusText : 'Checking...'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Background Monitoring:</Text>
                  <Text style={[styles.connDetailValue, { color: bgServiceCheck?.ok ? colors.safe : colors.warning }]}>
                    {bgServiceCheck ? bgServiceCheck.statusText : 'Checking...'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Last Gadget Comm:</Text>
                  <Text style={styles.connDetailValue}>{lastVerifiedGadgetLabel}</Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Remote Emergency Push:</Text>
                  <Text style={[styles.connDetailValue, { color: isRemoteDeliveryAvailable ? colors.safe : colors.warning }]}>
                    {isRemoteDeliveryAvailable ? 'End-to-End Ready' : 'Degraded / Local Only'}
                  </Text>
                </View>
                <View style={styles.connDetailRow}>
                  <Text style={styles.connDetailLabel}>Offline Sync Queue:</Text>
                  <Text
                    style={[
                      styles.connDetailValue,
                      {
                        color:
                          pendingSyncSummary.emergencies + pendingSyncSummary.acks > 0
                            ? colors.warning
                            : colors.safe,
                      },
                    ]}
                  >
                    {pendingSyncSummary.emergencies + pendingSyncSummary.acks > 0
                      ? `${pendingSyncSummary.emergencies} Emg • ${pendingSyncSummary.acks} Ack Pending`
                      : 'All Synchronized'}
                  </Text>
                </View>
              </Card>
            )}

            {/* 3D Bathroom Setup & Radar Optimization Card */}
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => navigation.navigate('BathroomDesigner')}
              accessibilityRole="button"
              accessibilityLabel="Open 3D Bathroom Designer to optimize radar placement and room coverage"
              style={styles.designerCardBanner}
            >
              <View style={styles.designerCardLeft}>
                <View style={styles.designerIconBadge}>
                  <Sparkles size={20} color="#0284C7" />
                </View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={styles.designerCardTitle}>Smart Bathroom 3D Setup</Text>
                    <View style={styles.designerNewPill}>
                      <Text style={styles.designerNewPillText}>3D STUDIO</Text>
                    </View>
                  </View>
                  <Text style={styles.designerCardSubtitle}>
                    Automatic 3D room generation & 24GHz mmWave radar preview
                  </Text>
                </View>
                <ChevronRight size={18} color="#64748B" />
              </View>
            </TouchableOpacity>

            {/* Offline Friendly Card: NEVER shown when BLE is connected */}
            {!isDeviceConnected && !isBleConnected && (
              <Card tone="warning" style={styles.offlineCard}>
                <View style={styles.offlineHeader}>
                  <View style={styles.offlineTitleWrap}>
                    <AlertTriangle size={18} color={colors.warningText} style={{ marginRight: 8 }} />
                    <Text style={styles.offlineTitle}>
                      Not connected. The device still sounds its own alarm
                    </Text>
                  </View>
                </View>
                <Text style={styles.offlineDesc}>
                  We cannot communicate with the washroom unit right now over the network, but its
                  built-in millimeter-wave radar sensor and local siren remain completely active.
                </Text>
                <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs, alignItems: 'center' }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={isReconnecting || connectionManagerState === 'RECONNECTING'}
                    title={
                      isReconnecting || connectionManagerState === 'RECONNECTING'
                        ? 'Reconnecting...'
                        : 'Try again'
                    }
                    onPress={async () => {
                      if (activeDevice?.ipAddress) {
                        await handleManualReconnect();
                      } else {
                        try {
                          await ConnectionManager.retry();
                        } catch {}
                      }
                    }}
                  />
                  <TouchableOpacity
                    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm }}
                    onPress={() => navigation.navigate('Troubleshooting')}
                    accessible={true}
                    accessibilityRole="button"
                    accessibilityLabel="Open troubleshooting guide"
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.primaryDark }}>
                      Troubleshooting Guide →
                    </Text>
                  </TouchableOpacity>
                </View>
              </Card>
            )}

            {/* Device Voice Prompt Banner */}
            {voicePrompt && (
              <Card tone="info" style={styles.voiceCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <IconBadge
                    icon={<Volume2 size={18} color={colors.primaryDark} />}
                    tone="primary"
                    size={36}
                    style={{ marginRight: spacing.sm }}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.voiceTitle}>Device Voice Check-in</Text>
                    <Text style={styles.voiceText}>"{voicePrompt}"</Text>
                  </View>
                </View>
              </Card>
            )}

            {/* Collapsed Device Details Section */}
            <Collapsible
              title="Device details"
              subtitle="Live sensors, radar, and diagnostics"
              icon={
                <IconBadge
                  icon={<Radio size={18} color={colors.primaryDark} />}
                  tone="primary"
                  size={36}
                />
              }
              defaultOpen={false}
              style={{ marginTop: spacing.sm }}
            >
              <Text style={styles.detailsGroupTitle}>Sensor Grid</Text>
              <View style={styles.sensorGrid}>
                <View style={styles.sensorItem}>
                  <View style={styles.sensorIconRow}>
                    <User
                      size={16}
                      color={telemetry?.presence ? colors.info : colors.textSecondary}
                    />
                    <Text style={styles.sensorLabel}>Person</Text>
                  </View>
                  <Text style={styles.sensorValue}>
                    {telemetry ? (telemetry.presence ? 'Detected' : 'Not detected') : 'Unknown'}
                  </Text>
                </View>

                <View style={styles.sensorItem}>
                  <View style={styles.sensorIconRow}>
                    <Activity
                      size={16}
                      color={telemetry?.movement ? colors.safe : colors.textSecondary}
                    />
                    <Text style={styles.sensorLabel}>Movement</Text>
                  </View>
                  <Text style={styles.sensorValue}>
                    {telemetry ? (telemetry.movement ? 'Moving' : 'Still') : 'Unknown'}
                  </Text>
                </View>

                <View style={styles.sensorItem}>
                  <View style={styles.sensorIconRow}>
                    <Clock size={16} color={colors.textSecondary} />
                    <Text style={styles.sensorLabel}>Stillness</Text>
                  </View>
                  <Text style={styles.sensorValue}>
                    {telemetry?.stillnessSeconds !== undefined
                      ? `${telemetry.stillnessSeconds}s`
                      : 'Unknown'}
                  </Text>
                </View>

                <View style={styles.sensorItem}>
                  <View style={styles.sensorIconRow}>
                    <Wifi size={16} color={isOnline ? colors.info : colors.textSecondary} />
                    <Text style={styles.sensorLabel}>Wi-Fi</Text>
                  </View>
                  <Text style={styles.sensorValue}>
                    {telemetry?.wifiRSSI !== undefined ? `${telemetry.wifiRSSI} dBm` : 'Unknown'}
                  </Text>
                </View>

                <View style={styles.sensorItem}>
                  <View style={styles.sensorIconRow}>
                    <Radio size={16} color={colors.safe} />
                    <Text style={styles.sensorLabel}>Radar</Text>
                  </View>
                  <Text style={styles.sensorValue}>
                    {deviceHealth?.radarStatus ??
                      (telemetry?.presence !== undefined ? 'Active' : 'Unknown')}
                  </Text>
                </View>

                <View style={styles.sensorItem}>
                  <View style={styles.sensorIconRow}>
                    <Shield size={16} color={colors.textSecondary} />
                    <Text style={styles.sensorLabel}>State</Text>
                  </View>
                  <Text style={styles.sensorValue}>
                    {telemetry?.state ? telemetry.state.replace(/_/g, ' ') : 'Unknown'}
                  </Text>
                </View>
              </View>

              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing.md, marginBottom: 4 }}>
                <Text style={styles.detailsGroupTitle}>
                  Diagnostics & Hardware Health
                </Text>
                <TouchableOpacity
                  onPress={() => navigation.navigate('HardwareDiagnostics')}
                  accessibilityRole="button"
                  accessibilityLabel="Run Hardware Self-Test"
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: colors.primary }}>
                    Self-Test $\rightarrow$
                  </Text>
                </TouchableOpacity>
              </View>
              <DeviceDiagnosticsSection
                health={deviceHealth}
                radarActive={telemetry?.presence !== undefined}
              />

              {isDeviceConnected && (
                <Button
                  variant="danger"
                  size="sm"
                  title="Disconnect Device"
                  onPress={() => disconnectDevice()}
                  style={{ marginTop: spacing.md, alignSelf: 'flex-start' }}
                />
              )}
            </Collapsible>

            {/* Privacy Note */}
            <View style={styles.privacyBox}>
              <Lock size={15} color={colors.textSecondary} style={{ marginRight: 8 }} />
              <Text style={styles.privacyText}>
                Voice detection listens for emergency keywords only. Audio is never stored or
                uploaded.
              </Text>
            </View>

            {/* Version Footer */}
            <View style={styles.versionFooter}>
              <Text style={styles.versionFooterText}>
                WSG-01 Guardian App • {APP_VERSION_STRING}
              </Text>
            </View>
          </View>
        )}

        {/* TAB 2: ROUTINE */}
        {activeTab === 'ROUTINE' && (
          <View style={styles.tabContent}>
            <WellnessTabView
              deviceId={currentDeviceId}
              isSimulatorMode={hardwareMode === 'DEMO_SIMULATOR'}
            />
          </View>
        )}
      </ScrollView>

      {/* Multi-Device Selector Sheet Modal */}
      <Modal
        visible={showDeviceDropdown}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowDeviceDropdown(false)}
      >
        <TouchableOpacity
          style={styles.dropdownBackdrop}
          activeOpacity={1}
          onPress={() => setShowDeviceDropdown(false)}
        >
          <View style={styles.dropdownCard}>
            <View style={styles.dropdownHeader}>
              <Text style={styles.dropdownTitle}>Switch Monitored Device</Text>
              <TouchableOpacity
                onPress={() => setShowDeviceDropdown(false)}
                accessibilityRole="button"
                accessibilityLabel="Close device switcher"
                style={styles.closeBtn}
              >
                <X size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {devices.length === 0 ? (
              <View style={styles.deviceOptionRow}>
                <Text style={styles.deviceOptionName}>{currentDisplayName}</Text>
                <Check size={18} color={colors.primary} />
              </View>
            ) : (
              <>
                {devices.some((d) => !(d.userRole === 'SHARED_VIEWER' || d.isShared)) && (
                  <Text style={{ fontSize: 11, fontWeight: '800', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 4, marginBottom: 4 }}>
                    My Devices
                  </Text>
                )}
                {devices
                  .filter((d) => !(d.userRole === 'SHARED_VIEWER' || d.isShared))
                  .map((dev) => {
                    const isSelected =
                      dev.deviceId === activeDeviceId ||
                      (!activeDeviceId && dev.deviceId === currentDeviceId);
                    return (
                      <TouchableOpacity
                        key={dev.deviceId}
                        style={[styles.deviceOptionRow, isSelected && styles.deviceOptionSelected]}
                        onPress={() => {
                          setActiveDeviceId(dev.deviceId);
                          setShowDeviceDropdown(false);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Select owned device ${dev.name || dev.deviceId}`}
                      >
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text
                              style={[
                                styles.deviceOptionName,
                                isSelected && { color: colors.primaryDark, fontWeight: '700' },
                              ]}
                            >
                              {dev.name || dev.deviceId}
                            </Text>
                            <View style={[styles.dropdownSharedPill, { backgroundColor: '#DCFCE7' }]}>
                              <Text style={[styles.dropdownSharedPillText, { color: '#166534' }]}>Owner</Text>
                            </View>
                          </View>
                          <Text style={styles.deviceOptionRoom}>
                            {dev.room || 'Washroom'} • {dev.isOnline ? 'Online' : 'Offline / Stale'} • Last: {dev.lastSeen || 'Never'}
                          </Text>
                        </View>
                        {isSelected && <Check size={18} color={colors.primaryDark} />}
                      </TouchableOpacity>
                    );
                  })}

                {devices.some((d) => d.userRole === 'SHARED_VIEWER' || d.isShared) && (
                  <Text style={{ fontSize: 11, fontWeight: '800', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 10, marginBottom: 4 }}>
                    Shared Devices (Caregiver)
                  </Text>
                )}
                {devices
                  .filter((d) => d.userRole === 'SHARED_VIEWER' || d.isShared)
                  .map((dev) => {
                    const isSelected =
                      dev.deviceId === activeDeviceId ||
                      (!activeDeviceId && dev.deviceId === currentDeviceId);
                    return (
                      <TouchableOpacity
                        key={dev.deviceId}
                        style={[styles.deviceOptionRow, isSelected && styles.deviceOptionSelected]}
                        onPress={() => {
                          setActiveDeviceId(dev.deviceId);
                          setShowDeviceDropdown(false);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Select shared device ${dev.name || dev.deviceId}`}
                      >
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text
                              style={[
                                styles.deviceOptionName,
                                isSelected && { color: colors.primaryDark, fontWeight: '700' },
                              ]}
                            >
                              {dev.name || dev.deviceId}
                            </Text>
                            <View style={styles.dropdownSharedPill}>
                              <Text style={styles.dropdownSharedPillText}>
                                {dev.caregiverRole === 'viewer' ? 'Viewer' : 'Responder'}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.deviceOptionRoom}>
                            {dev.room || 'Shared Washroom'} • {dev.isOnline ? 'Online (Cloud)' : 'Offline / Stale'}
                            {typeof dev.batteryPct === 'number' ? ` • ${dev.batteryPct}% Batt` : ''}
                          </Text>
                        </View>
                        {isSelected && <Check size={18} color={colors.primaryDark} />}
                      </TouchableOpacity>
                    );
                  })}
              </>
            )}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Manage Trusted Contacts Modal */}
      <Modal
        visible={showCaregiversModal}
        animationType="slide"
        onRequestClose={() => setShowCaregiversModal(false)}
      >
        <ManageTrustedContactsScreen
          onClose={() => setShowCaregiversModal(false)}
          isReadOnlyViewer={isSharedViewer}
        />
      </Modal>

      {/* Battery Optimization Exemption Primer Modal (Prompt once on Android) */}
      <PermissionPrimerModal
        visible={showBatteryOptModal}
        type="battery_optimization"
        onContinue={() => setShowBatteryOptModal(false)}
        onDismiss={() => setShowBatteryOptModal(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  customHeader: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statusBadgesContainer: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 4,
    marginLeft: spacing.sm,
  },
  twoColumnGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: spacing.xs,
    justifyContent: 'space-between',
  },
  gridItem: {
    flexBasis: '48%',
    flexGrow: 1,
  },
  expandableConnHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: colors.surfaceAlt,
    borderRadius: borderRadius.md,
    marginTop: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
  },
  expandableConnTitle: {
    ...typography.caption,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  expandedConnCard: {
    marginTop: 4,
    padding: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  connDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 3,
  },
  connDetailLabel: {
    ...typography.caption,
    fontSize: 12,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  connDetailValue: {
    ...typography.caption,
    fontSize: 12,
    color: colors.textPrimary,
    fontWeight: '600',
    maxWidth: '65%',
  },
  devicePickerBtn: {
    flex: 1,
    minHeight: TOUCH_TARGET,
    justifyContent: 'center',
    marginRight: spacing.sm,
  },
  devicePickerLeft: {
    justifyContent: 'center',
  },
  deviceNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  deviceNameText: {
    ...typography.h3,
    color: colors.textPrimary,
    fontWeight: '700',
    maxWidth: 220,
  },
  deviceSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
    gap: 6,
  },
  roomBadgeText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  sharedRoleBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: borderRadius.full,
    gap: 3,
  },
  sharedRoleBadgeText: {
    fontSize: 10,
    fontWeight: '600',
    color: '#1D4ED8',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,
  },
  segmentedControl: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceAlt,
    borderRadius: borderRadius.lg,
    padding: 3,
    marginBottom: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: TOUCH_TARGET - 6,
    borderRadius: borderRadius.md,
  },
  segmentBtnActive: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  segmentText: {
    ...typography.body2,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  segmentTextActive: {
    color: colors.textPrimary,
    fontWeight: '700',
  },
  tabContent: {
    marginTop: spacing.xs,
  },
  offlineCard: {
    marginTop: spacing.sm,
  },
  offlineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  offlineTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  offlineTitle: {
    ...typography.body2,
    color: colors.warningText,
    fontWeight: '700',
    flex: 1,
  },
  offlineDesc: {
    ...typography.caption,
    color: colors.warningText,
    lineHeight: 18,
    marginVertical: 4,
  },
  voiceCard: {
    marginTop: spacing.xs,
  },
  voiceTitle: {
    ...typography.caption,
    color: colors.primaryDark,
    fontWeight: '600',
  },
  voiceText: {
    ...typography.body2,
    fontWeight: '600',
    color: colors.textPrimary,
    marginTop: 2,
  },
  detailsGroupTitle: {
    ...typography.label,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
  },
  sensorGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  sensorItem: {
    flex: 1,
    minWidth: '30%',
    backgroundColor: colors.surfaceAlt,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
  },
  sensorIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 4,
  },
  sensorLabel: {
    ...typography.caption,
    fontSize: 11,
    color: colors.textSecondary,
  },
  sensorValue: {
    ...typography.body2,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  privacyBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginTop: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  privacyText: {
    ...typography.caption,
    color: colors.textSecondary,
    lineHeight: 18,
    flex: 1,
  },
  versionFooter: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.lg,
    paddingBottom: spacing.md,
  },
  versionFooterText: {
    ...typography.caption,
    color: colors.textMuted,
  },
  dropdownBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  dropdownCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 8,
  },
  dropdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  dropdownTitle: {
    ...typography.h3,
    color: colors.textPrimary,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    minHeight: TOUCH_TARGET,
  },
  deviceOptionSelected: {
    backgroundColor: colors.primarySoft,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.sm,
    borderColor: 'transparent',
  },
  deviceOptionName: {
    ...typography.body1,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  deviceOptionRoom: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  dropdownSharedPill: {
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: borderRadius.full,
    marginLeft: 6,
  },
  dropdownSharedPillText: {
    fontSize: 10,
    fontWeight: '600',
    color: '#1D4ED8',
  },
  designerCardBanner: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    marginTop: spacing.md,
    ...shadows.sm,
  },
  designerCardLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  designerIconBadge: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  designerCardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  designerNewPill: {
    backgroundColor: '#0284C7',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  designerNewPillText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: 0.4,
  },
  designerCardSubtitle: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
    lineHeight: 16,
  },
});
