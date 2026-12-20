import { DeviceHealth, Telemetry } from '../types';
import { storage } from '../utils/storage';
import { logger } from '../utils/logger';
import { APP_VERSION_STRING } from '../utils/version';

export type AssessedHealthState =
  | 'OPERATIONAL'
  | 'LIMITED_FUNCTIONALITY'
  | 'ATTENTION_REQUIRED'
  | 'CRITICAL_FAULT'
  | 'OFFLINE'
  | 'UNKNOWN';

export type FaultSeverity = 'info' | 'warning' | 'critical';

export type FaultCode =
  | 'COMMUNICATION_LOSS'
  | 'STALE_TELEMETRY'
  | 'REPEATED_BLE_DISCONNECTS'
  | 'REPEATED_WIFI_FAILURES'
  | 'LOW_BATTERY'
  | 'CHARGING_ABNORMALITY'
  | 'RADAR_COMM_FAILURE'
  | 'MIC_CAPTURE_FAILURE'
  | 'VOICE_INFERENCE_DISABLED'
  | 'UNEXPECTED_GADGET_RESTARTS'
  | 'ABNORMAL_MEMORY_USAGE'
  | 'FAILED_EMERGENCY_SYNC'
  | 'EXCESSIVE_PENDING_EMERGENCIES'
  | 'INCOMPATIBLE_PROTOCOL_OR_FW';

export type DiagnosticTestState =
  | 'PENDING'
  | 'RUNNING'
  | 'PASSED'
  | 'FAILED'
  | 'UNSUPPORTED'
  | 'INCONCLUSIVE';

export type DiagnosticTestKey =
  | 'esp32_comm'
  | 'radar_comm'
  | 'presence_detect'
  | 'stationary_target'
  | 'mic_capture'
  | 'speaker_playback'
  | 'bluetooth_comm'
  | 'wifi_connectivity'
  | 'cloud_comm'
  | 'battery_monitoring'
  | 'emergency_notification';

export interface TelemetryMetricField<T = number | string | boolean> {
  label: string;
  value: T | null;
  supported: boolean;
  displayValue: string;
  unit?: string;
}

export interface NormalizedDeviceMetrics {
  deviceId: string;
  batteryPct: TelemetryMetricField<number>;
  batteryVoltageMv: TelemetryMetricField<number>;
  chargingStatus: TelemetryMetricField<boolean>;
  powerSource: TelemetryMetricField<string>;
  temperatureC: TelemetryMetricField<number>;
  radarStatus: TelemetryMetricField<string>;
  micStatus: TelemetryMetricField<string>;
  speakerDiagnosticStatus: TelemetryMetricField<string>;
  bleRssi: TelemetryMetricField<number>;
  wifiRssi: TelemetryMetricField<number>;
  firmwareVersion: TelemetryMetricField<string>;
  protocolVersion: TelemetryMetricField<number>;
  uptimeSeconds: TelemetryMetricField<number>;
  resetReason: TelemetryMetricField<string>;
  freeHeapBytes: TelemetryMetricField<number>;
  minFreeHeapBytes: TelemetryMetricField<number>;
  audioInferenceStatus: TelemetryMetricField<string>;
  emergencyQueueStatus: TelemetryMetricField<number>;
  lastDeviceCommAt: TelemetryMetricField<string>;
  lastCloudHeartbeatAt: TelemetryMetricField<string>;
}

export interface DetectedFault {
  code: FaultCode;
  severity: FaultSeverity;
  title: string;
  description: string;
  detectedAtIso: string;
}

export interface MaintenanceRecommendation {
  id: string;
  priority: 'high' | 'medium' | 'low';
  action: string;
  rationale: string;
}

export interface BatterySample {
  batteryPct: number;
  timestampMs: number;
  isCharging?: boolean | null;
}

export interface BatteryAssessment {
  measuredPct: number | null;
  measuredVoltageMv: number | null;
  isCharging: boolean | null;
  powerSource: string;
  supportedByHardware: boolean;
  isLowBattery: boolean;
  isDeclining: boolean;
  chargingAbnormalityDetected: boolean;
  estimatedRemainingHours: number | null;
  estimateBasis: string;
  lowBatteryThresholdPct: number;
  warnings: string[];
}

export interface DeviceHealthAssessment {
  deviceId: string;
  state: AssessedHealthState;
  summary: string;
  evaluatedAtIso: string;
  isCachedData: boolean;
  dataAgeMs: number | null;
  faults: DetectedFault[];
  recommendations: MaintenanceRecommendation[];
  metrics: NormalizedDeviceMetrics;
  battery: BatteryAssessment;
}

export interface DiagnosticTestResult {
  key: DiagnosticTestKey;
  label: string;
  state: DiagnosticTestState;
  detail: string;
  latencyMs?: number;
  checkedAtIso?: string;
}

export interface HealthHistoryEntry {
  id?: string;
  deviceId: string;
  eventKind: 'health_state_change' | 'fault_opened' | 'fault_recovered' | 'diagnostic_run';
  faultCode?: string | null;
  previousHealthState?: string | null;
  healthState: AssessedHealthState;
  severity: FaultSeverity;
  diagnosticSource: 'ble_heartbeat' | 'ble_diagnostic' | 'cloud_snapshot' | 'mobile_app' | 'hardware_self_test';
  summary: string;
  freshnessAt: string;
  faultOccurredAt?: string | null;
  faultRecoveredAt?: string | null;
  createdAt: string;
  isCached?: boolean;
}

export interface DeviceHealthThresholds {
  staleTelemetryMs: number;
  offlineCommunicationMs: number;
  lowBatteryPct: number;
  lowFreeHeapBytes: number;
  criticalMinHeapBytes: number;
  repeatedBleDisconnects: number;
  excessivePendingEmergencies: number;
  minSupportedProtocolVersion: number;
}

export const DEFAULT_HEALTH_THRESHOLDS: DeviceHealthThresholds = {
  staleTelemetryMs: 90_000, // 90s (matches server get_device_connectivity_snapshot stale cutoff)
  offlineCommunicationMs: 300_000, // 5m
  lowBatteryPct: 20,
  lowFreeHeapBytes: 40_960, // 40 KB FreeRTOS safe floor for ESP32 BLE + TLS stacks
  criticalMinHeapBytes: 24_576, // 24 KB historic watermark floor
  repeatedBleDisconnects: 3,
  excessivePendingEmergencies: 5,
  minSupportedProtocolVersion: 1,
};

export interface HealthEvaluationInput {
  deviceId: string;
  deviceHealth?: Partial<DeviceHealth> | null;
  telemetry?: Partial<Telemetry> | null;
  bleConnected: boolean;
  wifiConnected: boolean;
  cloudReachable: boolean;
  gadgetCloudConnected: boolean;
  notificationPermissionOk?: boolean;
  reconnectAttempts?: number;
  wifiFailureCount?: number;
  lastWifiFailureReason?: string | null;
  lastDeviceCommMs?: number | null;
  lastCloudHeartbeatMs?: number | null;
  protocolCompatible?: boolean | null;
  pendingEmergencyCount?: number;
  failedEmergencySyncCount?: number;
  speakerDiagnosticState?: DiagnosticTestState;
  batterySamples?: BatterySample[];
  thresholds?: Partial<DeviceHealthThresholds>;
  nowMs?: number;
}

const HEALTH_HISTORY_STORAGE_PREFIX = 'wsg_device_health_history_';
const SENSITIVE_KEY_PATTERN = /(token|password|secret|jwt|apikey|authorization|email|phone|lat|lng)/i;

function metricField<T>(
  label: string,
  value: T | null | undefined,
  supported: boolean,
  formatter: (v: T) => string,
  unit?: string
): TelemetryMetricField<T> {
  if (!supported) {
    return { label, value: null, supported: false, displayValue: 'Not Supported', unit };
  }
  if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) {
    return { label, value: null, supported: true, displayValue: 'Unavailable', unit };
  }
  return {
    label,
    value,
    supported: true,
    displayValue: formatter(value),
    unit,
  };
}

class DeviceHealthServiceClass {
  private lastUptimeByDevice: Map<string, number> = new Map();
  private restartCountByDevice: Map<string, number> = new Map();
  private lastAssessedStateByDevice: Map<string, AssessedHealthState> = new Map();
  private activeFaultsByDevice: Map<string, Set<FaultCode>> = new Map();
  private faultNotifyCooldownMs: Map<string, number> = new Map();
  private thresholds: DeviceHealthThresholds = { ...DEFAULT_HEALTH_THRESHOLDS };

  public configureThresholds(custom: Partial<DeviceHealthThresholds>): void {
    this.thresholds = { ...this.thresholds, ...custom };
  }

  public getThresholds(): DeviceHealthThresholds {
    return { ...this.thresholds };
  }

  public resetTracking(): void {
    this.lastUptimeByDevice.clear();
    this.restartCountByDevice.clear();
    this.lastAssessedStateByDevice.clear();
    this.activeFaultsByDevice.clear();
    this.faultNotifyCooldownMs.clear();
  }

  public collectNormalizedMetrics(input: HealthEvaluationInput): NormalizedDeviceMetrics {
    const h = input.deviceHealth || {};
    const t = input.telemetry || {};
    const hasFirmwareVersion = Boolean(h.fw || t.firmwareVersion);

    const batPct = typeof h.batteryPct === 'number' ? h.batteryPct : (typeof t.batteryPct === 'number' ? t.batteryPct : null);
    const batMv = typeof h.batteryVoltageMv === 'number' ? h.batteryVoltageMv : null;
    const isCharging = typeof h.isCharging === 'boolean' ? h.isCharging : null;
    const tempC = typeof h.temperatureC === 'number' ? h.temperatureC : (typeof t.temperature === 'number' ? t.temperature : null);
    const uptimeVal = typeof h.uptime === 'number' ? h.uptime : (typeof t.uptime === 'number' ? t.uptime : null);
    const freeHeapVal = typeof h.freeHeap === 'number' ? h.freeHeap : null;
    const minHeapVal = typeof h.minFreeHeap === 'number' ? h.minFreeHeap : null;
    const bleRssiVal = typeof h.rssi === 'number' && input.bleConnected ? h.rssi : null;
    const wifiRssiVal = typeof t.wifiRSSI === 'number' && t.wifiRSSI !== 0 ? t.wifiRSSI : null;
    const protoVal = typeof h.protocolVersion === 'number' ? h.protocolVersion : null;

    const lastCommIso =
      input.lastDeviceCommMs && Number.isFinite(input.lastDeviceCommMs)
        ? new Date(input.lastDeviceCommMs).toISOString()
        : (h.lastSeenAt || t.timestamp || null);

    const lastCloudIso =
      input.lastCloudHeartbeatMs && Number.isFinite(input.lastCloudHeartbeatMs)
        ? new Date(input.lastCloudHeartbeatMs).toISOString()
        : null;

    return {
      deviceId: input.deviceId || 'WSG-000001',
      batteryPct: metricField('Battery Percentage', batPct, batPct !== null, (v) => `${Math.round(v)}%`, '%'),
      batteryVoltageMv: metricField('Battery Voltage', batMv, batMv !== null, (v) => `${(v / 1000).toFixed(2)} V`, 'mV'),
      chargingStatus: metricField('Charging Status', isCharging, isCharging !== null, (v) => (v ? 'Charging' : 'Discharging / On Battery')),
      powerSource: metricField('Power Input Source', h.powerSource && h.powerSource !== 'UNKNOWN' ? h.powerSource : null, Boolean(h.powerSource || batPct !== null), (v) => String(v)),
      temperatureC: metricField('Internal Temperature', tempC, tempC !== null, (v) => `${v.toFixed(1)} °C`, '°C'),
      radarStatus: metricField('Radar Communication', h.radarStatus || null, true, (v) => String(v)),
      micStatus: metricField('Microphone Status', h.micStatus || null, true, (v) => String(v)),
      speakerDiagnosticStatus: metricField(
        'Speaker Diagnostic',
        input.speakerDiagnosticState && input.speakerDiagnosticState !== 'PENDING'
          ? input.speakerDiagnosticState
          : (h.speakerStatus && h.speakerStatus !== 'UNSUPPORTED' ? h.speakerStatus : null),
        Boolean(
          input.speakerDiagnosticState === 'PASSED' ||
            input.speakerDiagnosticState === 'FAILED' ||
            (h.speakerStatus && h.speakerStatus !== 'UNSUPPORTED')
        ),
        (v) => String(v)
      ),
      bleRssi: metricField('Bluetooth RSSI', bleRssiVal, true, (v) => `${v} dBm`, 'dBm'),
      wifiRssi: metricField('Wi-Fi Signal Strength', wifiRssiVal, input.wifiConnected || wifiRssiVal !== null, (v) => `${v} dBm`, 'dBm'),
      firmwareVersion: metricField('Firmware Version', h.fw || t.firmwareVersion || null, hasFirmwareVersion || true, (v) => String(v)),
      protocolVersion: metricField('Protocol Version', protoVal, protoVal !== null || hasFirmwareVersion, (v) => `v${v}`),
      uptimeSeconds: metricField('Device Uptime', uptimeVal, true, (v) => `${v}s`, 's'),
      resetReason: metricField('Reset Reason', h.resetReason || null, Boolean(h.resetReason), (v) => String(v)),
      freeHeapBytes: metricField('Free Heap Memory', freeHeapVal, true, (v) => `${Math.round(v / 1024)} KB`, 'bytes'),
      minFreeHeapBytes: metricField('Minimum Free Heap', minHeapVal, minHeapVal !== null, (v) => `${Math.round(v / 1024)} KB`, 'bytes'),
      audioInferenceStatus: metricField('Audio Inference Status', h.voiceInferenceStatus || 'DISABLED', true, (v) => String(v)),
      emergencyQueueStatus: metricField(
        'Emergency Queue Depth',
        typeof h.emergencyQueueDepth === 'number' ? h.emergencyQueueDepth : (input.pendingEmergencyCount ?? 0),
        true,
        (v) => `${v} pending`
      ),
      lastDeviceCommAt: metricField('Last Device Comm', lastCommIso, true, (v) => String(v)),
      lastCloudHeartbeatAt: metricField('Last Cloud Heartbeat', lastCloudIso, true, (v) => String(v)),
    };
  }

  public evaluateBatteryHealth(
    metrics: NormalizedDeviceMetrics,
    samples: BatterySample[] = [],
    lowThresholdPct: number = this.thresholds.lowBatteryPct
  ): BatteryAssessment {
    const pct = metrics.batteryPct.value;
    const mv = metrics.batteryVoltageMv.value;
    const isCharging = metrics.chargingStatus.value;
    const powerSource = metrics.powerSource.value || 'Unavailable';
    const supported = metrics.batteryPct.supported || metrics.batteryVoltageMv.supported;
    const warnings: string[] = [];

    let isDeclining = false;
    let chargingAbnormalityDetected = false;
    let estimatedRemainingHours: number | null = null;
    let estimateBasis = supported
      ? 'Insufficient verified discharge samples (requires >=2 readings over >=5 min on battery)'
      : 'Not supported by current ESP32 v1.2.0 firmware (requires hardware voltage-divider ADC + telemetry)';

    const validSamples = samples
      .filter((s) => Number.isFinite(s.batteryPct) && s.batteryPct >= 0 && s.batteryPct <= 100 && Number.isFinite(s.timestampMs))
      .sort((a, b) => a.timestampMs - b.timestampMs);

    if (validSamples.length >= 2) {
      const first = validSamples[0];
      const latest = validSamples[validSamples.length - 1];
      const dtHours = (latest.timestampMs - first.timestampMs) / 3_600_000;
      const pctDelta = first.batteryPct - latest.batteryPct;

      if (dtHours >= 5 / 60 && pctDelta > 0) {
        isDeclining = true;
        if (latest.isCharging === true) {
          chargingAbnormalityDetected = true;
          warnings.push('Battery level declined while charging status is active; inspect USB power cable or charging circuit.');
        } else {
          const drainPerHour = pctDelta / dtHours;
          if (drainPerHour > 0.01) {
            estimatedRemainingHours = Number(Math.max(0.1, (latest.batteryPct / drainPerHour)).toFixed(1));
            estimateBasis = `Estimated from observed ${pctDelta.toFixed(1)}% discharge over ${(dtHours * 60).toFixed(0)} min (estimate only — varies with Wi-Fi & alarm load)`;
          }
        }
      }
    }

    const isLowBattery = pct !== null && pct <= lowThresholdPct && isCharging !== true;
    if (isLowBattery) {
      warnings.push(`Battery level (${pct}%) is at or below configured warning threshold (${lowThresholdPct}%).`);
    }

    return {
      measuredPct: pct,
      measuredVoltageMv: mv,
      isCharging,
      powerSource,
      supportedByHardware: supported,
      isLowBattery,
      isDeclining,
      chargingAbnormalityDetected,
      estimatedRemainingHours,
      estimateBasis,
      lowBatteryThresholdPct: lowThresholdPct,
      warnings,
    };
  }

  public assessDeviceHealth(input: HealthEvaluationInput): DeviceHealthAssessment {
    const nowMs = input.nowMs ?? Date.now();
    const cfg = { ...this.thresholds, ...(input.thresholds || {}) };
    const metrics = this.collectNormalizedMetrics(input);
    const battery = this.evaluateBatteryHealth(metrics, input.batterySamples || [], cfg.lowBatteryPct);
    const faults: DetectedFault[] = [];
    const recommendations: MaintenanceRecommendation[] = [];
    const nowIso = new Date(nowMs).toISOString();

    const addFault = (code: FaultCode, severity: FaultSeverity, title: string, description: string) => {
      faults.push({ code, severity, title, description, detectedAtIso: nowIso });
    };

    const addRec = (id: string, priority: 'high' | 'medium' | 'low', action: string, rationale: string) => {
      if (!recommendations.some((r) => r.id === id)) {
        recommendations.push({ id, priority, action, rationale });
      }
    };

    const latestCommMs = input.lastDeviceCommMs
      ?? (metrics.lastDeviceCommAt.value ? Date.parse(metrics.lastDeviceCommAt.value) : null)
      ?? (input.lastCloudHeartbeatMs ?? null);
    const dataAgeMs = latestCommMs !== null && Number.isFinite(latestCommMs) ? Math.max(0, nowMs - latestCommMs) : null;
    const isStale = dataAgeMs === null || dataAgeMs > cfg.staleTelemetryMs;

    // 1. Track unexpected gadget restarts via uptime regression cleanly
    if (metrics.uptimeSeconds.value !== null && input.deviceId) {
      const prevUptime = this.lastUptimeByDevice.get(input.deviceId);
      if (prevUptime !== undefined && metrics.uptimeSeconds.value + 5 < prevUptime) {
        const nextCount = (this.restartCountByDevice.get(input.deviceId) || 0) + 1;
        this.restartCountByDevice.set(input.deviceId, nextCount);
        if (nextCount >= 2) {
          addFault(
            'UNEXPECTED_GADGET_RESTARTS',
            'warning',
            'Repeated Gadget Restarts Detected',
            `WSG-01 uptime reset multiple times (${nextCount} unexpected restarts observed).`
          );
          addRec('check_power', 'high', 'Check 5V power cable & adapter', 'Repeated gadget resets can result from unstable USB power.');
        }
      }
      this.lastUptimeByDevice.set(input.deviceId, metrics.uptimeSeconds.value);
    }

    // 2. Evaluate connectivity & staleness faults honestly (BLE connected alone is never OPERATIONAL if no telemetry)
    if (!input.bleConnected && !input.gadgetCloudConnected) {
      addFault(
        'COMMUNICATION_LOSS',
        'critical',
        'Gadget Communication Lost',
        'Neither Bluetooth GATT nor remote Wi-Fi cloud heartbeat is currently connected to WSG-01.'
      );
      addRec('reconnect_bt', 'high', 'Move near WSG-01 & reconnect Bluetooth', 'Restore local GATT communication or verify power.');
    } else if (isStale && !input.bleConnected) {
      addFault(
        'STALE_TELEMETRY',
        'warning',
        'Device Health Telemetry Is Stale',
        'Last confirmed gadget heartbeat exceeded the freshness threshold; displayed health is cached.'
      );
    }

    if ((input.reconnectAttempts || 0) >= cfg.repeatedBleDisconnects) {
      addFault(
        'REPEATED_BLE_DISCONNECTS',
        'warning',
        'Repeated Bluetooth Disconnections',
        `${input.reconnectAttempts} Bluetooth reconnect attempts detected in the current session.`
      );
      addRec('reconnect_bt', 'medium', 'Check phone proximity & Bluetooth interference', 'Frequent BLE drops degrade local alerting.');
    }

    if ((input.wifiFailureCount || 0) >= 2 || Boolean(input.lastWifiFailureReason)) {
      addFault(
        'REPEATED_WIFI_FAILURES',
        'warning',
        'Wi-Fi Connectivity Failure',
        input.lastWifiFailureReason || 'WSG-01 reported repeated Wi-Fi connection failures.'
      );
      addRec('restore_wifi', 'high', 'Restore Wi-Fi credentials', 'Update 2.4GHz Wi-Fi SSID/password so cloud family alerts function independently.');
    }

    if (!input.cloudReachable) {
      addRec('restore_internet', 'high', 'Check phone internet connectivity', 'Mobile device cannot reach Supabase emergency backend.');
    }
    if (input.notificationPermissionOk === false) {
      addRec('enable_notifications', 'high', 'Enable mobile emergency notifications', 'OS notifications are required for urgent background warnings.');
    }

    // 3. Hardware sensor & memory faults
    if (metrics.radarStatus.value === 'FAULT') {
      addFault(
        'RADAR_COMM_FAILURE',
        'critical',
        'Radar Hardware Fault',
        'LD2410C 24GHz mmWave radar UART communication failed. Fall & stillness detection is impaired.'
      );
      addRec('seek_support', 'high', 'Inspect UART2 wiring / contact support', 'Radar sensor failure compromises primary fall monitoring.');
    }

    if (metrics.micStatus.value === 'FAULT') {
      addFault(
        'MIC_CAPTURE_FAILURE',
        'warning',
        'Microphone Capture Unavailable',
        'I2S microphone capture is reporting FAULT/offline. Voice distress detection is degraded.'
      );
      addRec('test_mic', 'medium', 'Run microphone diagnostic test', 'Confirm I2S microphone wiring or inspect diagnostic firmware status.');
    }

    if (metrics.audioInferenceStatus.value === 'DISABLED' || metrics.audioInferenceStatus.value === 'NOT_SUPPORTED') {
      addFault(
        'VOICE_INFERENCE_DISABLED',
        'info',
        'Voice Inference Disabled in Firmware',
        'On-device voice keyword inference is disabled in current firmware; radar monitoring remains active.'
      );
    }

    if (
      (metrics.freeHeapBytes.value !== null && metrics.freeHeapBytes.value < cfg.lowFreeHeapBytes) ||
      (metrics.minFreeHeapBytes.value !== null && metrics.minFreeHeapBytes.value < cfg.criticalMinHeapBytes)
    ) {
      addFault(
        'ABNORMAL_MEMORY_USAGE',
        'warning',
        'Low ESP32 Free Heap Memory',
        `Free heap=${metrics.freeHeapBytes.displayValue}, min watermark=${metrics.minFreeHeapBytes.displayValue}.`
      );
      addRec('seek_support', 'medium', 'Reboot gadget or update firmware', 'Monitor heap headroom if memory pressure persists.');
    }

    // 4. Battery, protocol compatibility & offline emergency queue faults
    if (battery.isLowBattery) {
      addFault('LOW_BATTERY', 'warning', 'Low Gadget Battery', `Measured battery is ${battery.measuredPct}%.`);
      addRec('recharge_gadget', 'high', 'Recharge or connect 5V mains power', 'Prevent power loss during unattended washroom use.');
    }
    if (battery.chargingAbnormalityDetected) {
      addFault('CHARGING_ABNORMALITY', 'warning', 'Charging Abnormality Observed', 'Battery charge declined while charging indicator was active.');
      addRec('check_power', 'high', 'Inspect USB power source safely', 'Disconnect questionable cable and use a standard UL/BIS-rated 5V supply.');
    }

    if ((input.failedEmergencySyncCount || 0) > 0) {
      addFault(
        'FAILED_EMERGENCY_SYNC',
        'critical',
        'Unsynchronized Offline Emergency Events',
        `${input.failedEmergencySyncCount} emergency alert(s) have not yet confirmed synchronization with the cloud backend.`
      );
      addRec('restore_internet', 'high', 'Restore internet / re-authenticate session', 'Allow queued offline emergency events to sync with Supabase.');
    }

    if ((input.pendingEmergencyCount || 0) >= cfg.excessivePendingEmergencies) {
      addFault(
        'EXCESSIVE_PENDING_EMERGENCIES',
        'warning',
        'Excessive Pending Emergency Queue',
        `${input.pendingEmergencyCount} emergency records are queued locally awaiting upload.`
      );
    }

    if (
      input.protocolCompatible === false ||
      (metrics.protocolVersion.value !== null && metrics.protocolVersion.value < cfg.minSupportedProtocolVersion)
    ) {
      addFault(
        'INCOMPATIBLE_PROTOCOL_OR_FW',
        'warning',
        'Incompatible Firmware / Protocol Version',
        `Detected protocol ${metrics.protocolVersion.displayValue}; update firmware when approved release is available.`
      );
      addRec('update_fw', 'medium', 'Update WSG-01 firmware when available', 'Bring protocol telemetry up to current compatibility level.');
    }

    // 5. Determine overall health classification strictly distinct from human emergency safety
    let state: AssessedHealthState = 'UNKNOWN';
    let summary = 'No verified gadget telemetry received yet.';

    const hasCriticalHw = faults.some((f) => f.code === 'RADAR_COMM_FAILURE' || f.code === 'FAILED_EMERGENCY_SYNC');
    const hasCommLoss = faults.some((f) => f.code === 'COMMUNICATION_LOSS');
    const hasNonAudioWarning = faults.some((f) => f.severity === 'warning' && f.code !== 'MIC_CAPTURE_FAILURE');
    const hasDegradedAudio = faults.some((f) => f.code === 'MIC_CAPTURE_FAILURE' || f.code === 'VOICE_INFERENCE_DISABLED');

    if (!input.bleConnected && !input.gadgetCloudConnected) {
      state = latestCommMs !== null ? 'OFFLINE' : 'UNKNOWN';
      summary =
        state === 'OFFLINE'
          ? 'WSG-01 is offline across Bluetooth and cloud telemetry.'
          : 'Awaiting initial verified telemetry from WSG-01.';
    } else if (latestCommMs === null && input.bleConnected && !input.deviceHealth?.radarStatus) {
      // Never mark OPERATIONAL merely because Bluetooth connected without verified sensor telemetry
      state = 'UNKNOWN';
      summary = 'Bluetooth connected, awaiting verified hardware status heartbeat.';
    } else if (hasCriticalHw || hasCommLoss) {
      state = 'CRITICAL_FAULT';
      summary = 'Critical hardware sensor or emergency synchronization fault requires immediate inspection.';
    } else if (hasNonAudioWarning || isStale) {
      state = 'ATTENTION_REQUIRED';
      summary = isStale
        ? 'Health telemetry is stale; verify link and connectivity.'
        : 'Device requires attention for connectivity, memory, or power warnings.';
    } else if (hasDegradedAudio) {
      state = 'LIMITED_FUNCTIONALITY';
      summary = 'Radar presence monitoring is operational; voice/microphone capabilities are degraded or disabled.';
    } else {
      state = 'OPERATIONAL';
      summary = 'All verified gadget sensors, memory, and communication links are healthy.';
    }

    return {
      deviceId: input.deviceId || 'WSG-000001',
      state,
      summary,
      evaluatedAtIso: nowIso,
      isCachedData: Boolean(!input.bleConnected && dataAgeMs !== null && dataAgeMs > cfg.staleTelemetryMs),
      dataAgeMs,
      faults,
      recommendations,
      metrics,
      battery,
    };
  }

  /**
   * Executes a single verifiable hardware/connectivity diagnostic test.
   * Refuses physical actuator tests during genuine emergencies, never fakes pass from BLE write ACK,
   * and marks unsupported v1 firmware probes cleanly as UNSUPPORTED.
   */
  public async runDiagnosticCheck(
    testKey: DiagnosticTestKey,
    deps: {
      isEmergencyActive: boolean;
      isBleConnected: boolean;
      sendPing?: () => Promise<{ rttMs: number }>;
      sendCommand?: (cmd: Record<string, any>) => Promise<any>;
      probeCloud?: () => Promise<boolean>;
      wifiConnected?: boolean;
      telemetry?: Partial<Telemetry> | null;
      deviceHealth?: Partial<DeviceHealth> | null;
      confirmActuatorObserved?: () => Promise<boolean>;
      checkNotificationReady?: () => Promise<boolean>;
      deviceId?: string;
    }
  ): Promise<DiagnosticTestResult> {
    const startMs = Date.now();
    const nowIso = new Date().toISOString();

    if (deps.isEmergencyActive && ['radar_comm', 'presence_detect', 'stationary_target', 'speaker_playback'].includes(testKey)) {
      return {
        key: testKey,
        label: testKey,
        state: 'INCONCLUSIVE',
        detail: 'Skipped: Active genuine emergency takes strict priority over diagnostic actions.',
        checkedAtIso: nowIso,
      };
    }

    switch (testKey) {
      case 'bluetooth_comm':
      case 'esp32_comm': {
        if (!deps.isBleConnected || !deps.sendPing) {
          return { key: testKey, label: testKey, state: 'FAILED', detail: 'Bluetooth GATT session unavailable.', checkedAtIso: nowIso };
        }
        try {
          const pong = await deps.sendPing();
          return {
            key: testKey,
            label: testKey,
            state: 'PASSED',
            latencyMs: pong.rttMs,
            detail: `Verified genuine firmware PONG response in ${pong.rttMs} ms.`,
            checkedAtIso: nowIso,
          };
        } catch (err: any) {
          return {
            key: testKey,
            label: testKey,
            state: 'FAILED',
            latencyMs: Date.now() - startMs,
            detail: err?.message || 'ESP32 did not return PONG within timeout.',
            checkedAtIso: nowIso,
          };
        }
      }

      case 'radar_comm': {
        if (!deps.isBleConnected) {
          return { key: testKey, label: 'Radar UART Comm', state: 'INCONCLUSIVE', detail: 'Connect Bluetooth to verify live UART2 framing.', checkedAtIso: nowIso };
        }
        if (deps.deviceHealth?.radarStatus === 'FAULT') {
          return { key: testKey, label: 'Radar UART Comm', state: 'FAILED', detail: 'ESP32 reported LD2410C UART2 fault.', checkedAtIso: nowIso };
        }
        if (deps.deviceHealth?.radarStatus === 'OK' || deps.telemetry?.presence !== undefined) {
          return { key: testKey, label: 'Radar UART Comm', state: 'PASSED', detail: 'Valid LD2410C radar health reported by firmware.', checkedAtIso: nowIso };
        }
        return { key: testKey, label: 'Radar UART Comm', state: 'INCONCLUSIVE', detail: 'Awaiting radar heartbeat frame.', checkedAtIso: nowIso };
      }

      case 'presence_detect': {
        if (!deps.isBleConnected) {
          return { key: testKey, label: 'Presence Detection', state: 'INCONCLUSIVE', detail: 'Connect Bluetooth to observe live radar target presence.', checkedAtIso: nowIso };
        }
        if (deps.deviceHealth?.radarStatus === 'FAULT') {
          return { key: testKey, label: 'Presence Detection', state: 'FAILED', detail: 'Radar fault active; presence detection offline.', checkedAtIso: nowIso };
        }
        return {
          key: testKey,
          label: 'Presence Detection',
          state: deps.telemetry?.presence ? 'PASSED' : 'INCONCLUSIVE',
          detail: deps.telemetry?.presence
            ? 'Live presence target confirmed by LD2410C radar.'
            : 'Radar clear (0 targets). Step in front of radar and re-check to confirm.',
          checkedAtIso: nowIso,
        };
      }

      case 'stationary_target': {
        if (!deps.isBleConnected) {
          return { key: testKey, label: 'Stationary Target Detection', state: 'INCONCLUSIVE', detail: 'Bluetooth offline.', checkedAtIso: nowIso };
        }
        if (deps.deviceHealth?.radarStatus === 'FAULT') {
          return { key: testKey, label: 'Stationary Target Detection', state: 'FAILED', detail: 'Radar fault active.', checkedAtIso: nowIso };
        }
        const stillSec = Number(deps.telemetry?.stillnessSeconds ?? 0);
        return {
          key: testKey,
          label: 'Stationary Target Detection',
          state: deps.telemetry?.presence && !deps.telemetry?.movement ? 'PASSED' : 'INCONCLUSIVE',
          detail:
            deps.telemetry?.presence && !deps.telemetry?.movement
              ? `Stationary micro-motion tracking verified (${stillSec}s still).`
              : 'Hold still in radar zone for several seconds to verify stationary tracking.',
          checkedAtIso: nowIso,
        };
      }

      case 'mic_capture': {
        if (deps.deviceHealth?.micStatus === 'OK') {
          return { key: testKey, label: 'Microphone Capture', state: 'PASSED', detail: 'Microphone capture pipeline healthy.', checkedAtIso: nowIso };
        }
        if (deps.deviceHealth?.micStatus === 'FAULT' || deps.deviceHealth?.voiceInferenceStatus === 'DISABLED') {
          return {
            key: testKey,
            label: 'Microphone Capture',
            state: 'UNSUPPORTED',
            detail: 'Voice/microphone inference is disabled or unsupported in diagnostic firmware v1.2.0-esp32.',
            checkedAtIso: nowIso,
          };
        }
        return { key: testKey, label: 'Microphone Capture', state: 'INCONCLUSIVE', detail: 'Awaiting firmware microphone RMS telemetry.', checkedAtIso: nowIso };
      }

      case 'speaker_playback': {
        if (!deps.isBleConnected || !deps.sendPing) {
          return { key: testKey, label: 'Speaker Playback', state: 'INCONCLUSIVE', detail: 'Bluetooth required to run actuator check.', checkedAtIso: nowIso };
        }
        const proto = deps.deviceHealth?.protocolVersion ?? 1;
        if (proto < 2) {
          return {
            key: testKey,
            label: 'Speaker Playback',
            state: 'UNSUPPORTED',
            detail: 'Firmware protocol v1 lacks dedicated PAM8403 speaker test command; use TEST_EMERGENCY buzzer check.',
            checkedAtIso: nowIso,
          };
        }
        try {
          await deps.sendCommand?.({ cmd: 'TEST_SPEAKER' });
          const confirmed = await deps.confirmActuatorObserved?.();
          return {
            key: testKey,
            label: 'Speaker Playback',
            state: confirmed ? 'PASSED' : 'INCONCLUSIVE',
            detail: confirmed ? 'User confirmed speaker audio output.' : 'Awaiting audible confirmation.',
            checkedAtIso: nowIso,
          };
        } catch (err: any) {
          return { key: testKey, label: 'Speaker Playback', state: 'FAILED', detail: err?.message || 'Speaker test failed', checkedAtIso: nowIso };
        }
      }

      case 'wifi_connectivity': {
        if (deps.wifiConnected) {
          return { key: testKey, label: 'Wi-Fi Connectivity', state: 'PASSED', detail: 'Gadget connected to 2.4 GHz Wi-Fi station.', checkedAtIso: nowIso };
        }
        return { key: testKey, label: 'Wi-Fi Connectivity', state: 'FAILED', detail: 'WSG-01 Wi-Fi disconnected.', checkedAtIso: nowIso };
      }

      case 'cloud_comm': {
        if (!deps.probeCloud) {
          return { key: testKey, label: 'Cloud Communication', state: 'INCONCLUSIVE', detail: 'No cloud probe provided.', checkedAtIso: nowIso };
        }
        try {
          const ok = await deps.probeCloud();
          return {
            key: testKey,
            label: 'Cloud Communication',
            state: ok ? 'PASSED' : 'FAILED',
            latencyMs: Date.now() - startMs,
            detail: ok ? 'Supabase Edge emergency endpoint reachable.' : 'Cloud endpoint unreachable.',
            checkedAtIso: nowIso,
          };
        } catch (err: any) {
          return { key: testKey, label: 'Cloud Communication', state: 'FAILED', detail: err?.message || 'Cloud check failed.', checkedAtIso: nowIso };
        }
      }

      case 'battery_monitoring': {
        const hasBat = typeof deps.deviceHealth?.batteryPct === 'number' || typeof deps.deviceHealth?.batteryVoltageMv === 'number';
        if (!hasBat) {
          return {
            key: testKey,
            label: 'Battery Monitoring',
            state: 'UNSUPPORTED',
            detail: 'Current ESP32 v1.2.0 firmware runs on 5V mains and does not expose battery ADC telemetry.',
            checkedAtIso: nowIso,
          };
        }
        return {
          key: testKey,
          label: 'Battery Monitoring',
          state: 'PASSED',
          detail: `Measured SoC ${deps.deviceHealth?.batteryPct ?? '—'}% verified.`,
          checkedAtIso: nowIso,
        };
      }

      case 'emergency_notification': {
        const ready = await (deps.checkNotificationReady?.() ?? Promise.resolve(false));
        return {
          key: testKey,
          label: 'Emergency Notifications',
          state: ready ? 'PASSED' : 'FAILED',
          detail: ready ? 'High-priority emergency alert channel & OS permission verified.' : 'Notification permission or emergency channel degraded.',
          checkedAtIso: nowIso,
        };
      }
    }
  }

  /**
   * Deduplicates fault warnings and persists state/fault transitions cleanly
   * to Supabase `record_device_health_history` + offline local history cache.
   */
  public async recordTransitionIfNeeded(
    userId: string | null | undefined,
    assessment: DeviceHealthAssessment,
    source: HealthHistoryEntry['diagnosticSource'] = 'ble_heartbeat'
  ): Promise<{ recordedEvents: number }> {
    const devId = assessment.deviceId;
    const prevState = this.lastAssessedStateByDevice.get(devId);
    const prevFaults = this.activeFaultsByDevice.get(devId) || new Set<FaultCode>();
    const nextFaults = new Set<FaultCode>(assessment.faults.map((f) => f.code));
    const entries: HealthHistoryEntry[] = [];
    const nowMs = Date.now();

    if (prevState !== assessment.state) {
      entries.push({
        deviceId: devId,
        eventKind: 'health_state_change',
        previousHealthState: prevState || null,
        healthState: assessment.state,
        severity: assessment.state === 'CRITICAL_FAULT' ? 'critical' : assessment.state === 'OPERATIONAL' ? 'info' : 'warning',
        diagnosticSource: source,
        summary: assessment.summary,
        freshnessAt: assessment.evaluatedAtIso,
        createdAt: assessment.evaluatedAtIso,
      });
    }

    for (const fault of assessment.faults) {
      const cooldownKey = `${devId}:${fault.code}`;
      const lastNotified = this.faultNotifyCooldownMs.get(cooldownKey) || 0;
      if (!prevFaults.has(fault.code) && nowMs - lastNotified >= 5000) {
        this.faultNotifyCooldownMs.set(cooldownKey, nowMs);
        entries.push({
          deviceId: devId,
          eventKind: 'fault_opened',
          faultCode: fault.code,
          healthState: assessment.state,
          severity: fault.severity,
          diagnosticSource: source,
          summary: `${fault.title}: ${fault.description}`,
          freshnessAt: assessment.evaluatedAtIso,
          faultOccurredAt: fault.detectedAtIso,
          createdAt: assessment.evaluatedAtIso,
        });
      }
    }

    for (const oldFault of Array.from(prevFaults)) {
      if (!nextFaults.has(oldFault)) {
        entries.push({
          deviceId: devId,
          eventKind: 'fault_recovered',
          faultCode: oldFault,
          healthState: assessment.state,
          severity: 'info',
          diagnosticSource: source,
          summary: `Fault recovered: ${oldFault}`,
          freshnessAt: assessment.evaluatedAtIso,
          faultRecoveredAt: assessment.evaluatedAtIso,
          createdAt: assessment.evaluatedAtIso,
        });
      }
    }

    this.lastAssessedStateByDevice.set(devId, assessment.state);
    this.activeFaultsByDevice.set(devId, nextFaults);

    if (entries.length === 0 || !userId) {
      return { recordedEvents: 0 };
    }

    // Persist locally offline first so history survives offline periods cleanly
    const cacheKey = `${HEALTH_HISTORY_STORAGE_PREFIX}${userId}_${devId}`;
    try {
      const existing = await storage.getJSON<HealthHistoryEntry[]>(cacheKey, []);
      const merged = [...entries, ...(Array.isArray(existing) ? existing : [])].slice(0, 100);
      await storage.setJSON(cacheKey, merged);
    } catch {}

    // Push sanitized state transition rows via owner-authenticated RPC
    try {
      const { supabase } = require('./supabaseClient');
      if (typeof supabase?.rpc === 'function') {
        const sanitizedMetrics = {
          fw: assessment.metrics.firmwareVersion.value,
          protocol: assessment.metrics.protocolVersion.value,
          free_heap: assessment.metrics.freeHeapBytes.value,
          min_free_heap: assessment.metrics.minFreeHeapBytes.value,
          uptime: assessment.metrics.uptimeSeconds.value,
          radar_status: assessment.metrics.radarStatus.value,
          mic_status: assessment.metrics.micStatus.value,
          battery_pct: assessment.metrics.batteryPct.value,
        };
        for (const e of entries) {
          await supabase.rpc('record_device_health_history', {
            p_device_id: e.deviceId,
            p_event_kind: e.eventKind,
            p_health_state: e.healthState,
            p_severity: e.severity,
            p_diagnostic_source: e.diagnosticSource,
            p_summary: e.summary,
            p_fault_code: e.faultCode || null,
            p_previous_health_state: e.previousHealthState || null,
            p_metrics_snapshot: sanitizedMetrics,
            p_freshness_at: e.freshnessAt,
            p_fault_occurred_at: e.faultOccurredAt || null,
            p_fault_recovered_at: e.faultRecoveredAt || null,
          });
        }
      }
    } catch (err) {
      logger.warn('HEALTH', 'Cloud device_health_history sync skipped (cached locally)', err);
    }

    return { recordedEvents: entries.length };
  }

  public async fetchHealthHistory(
    userId: string | null | undefined,
    deviceId: string,
    limit: number = 30
  ): Promise<{ entries: HealthHistoryEntry[]; isCachedOnly: boolean }> {
    const cacheKey = userId ? `${HEALTH_HISTORY_STORAGE_PREFIX}${userId}_${deviceId}` : null;
    try {
      const { supabase } = require('./supabaseClient');
      if (typeof supabase?.rpc === 'function') {
        const { data, error } = await supabase.rpc('get_device_health_history', {
          p_device_id: deviceId,
          p_limit: limit,
        });
        if (!error && Array.isArray(data?.entries)) {
          const mapped: HealthHistoryEntry[] = data.entries.map((r: any) => ({
            id: r.id,
            deviceId: r.device_id,
            eventKind: r.event_kind,
            faultCode: r.fault_code,
            previousHealthState: r.previous_health_state,
            healthState: r.health_state,
            severity: r.severity,
            diagnosticSource: r.diagnostic_source,
            summary: r.summary,
            freshnessAt: r.freshness_at,
            faultOccurredAt: r.fault_occurred_at,
            faultRecoveredAt: r.fault_recovered_at,
            createdAt: r.created_at,
            isCached: false,
          }));
          if (cacheKey) await storage.setJSON(cacheKey, mapped);
          return { entries: mapped, isCachedOnly: false };
        }
      }
    } catch {}

    if (cacheKey) {
      const cached = await storage.getJSON<HealthHistoryEntry[]>(cacheKey, []);
      return {
        entries: Array.isArray(cached) ? cached.map((e) => ({ ...e, isCached: true })) : [],
        isCachedOnly: true,
      };
    }
    return { entries: [], isCachedOnly: true };
  }

  /**
   * Generates a sanitized technical-support diagnostic bundle with strict redaction.
   * Never includes device pairing tokens, access JWTs, push tokens, emails, or Wi-Fi passwords.
   */
  public generateSanitizedSupportReport(
    assessment: DeviceHealthAssessment,
    diagnosticResults: DiagnosticTestResult[],
    connectionStates: Record<string, any>
  ): Record<string, any> {
    const scrubObject = (obj: any): any => {
      if (obj === null || obj === undefined) return obj;
      if (typeof obj === 'string') {
        if (/ExponentPushToken\[|eyJ[A-Za-z0-9_-]+\./.test(obj)) return '[REDACTED]';
        return obj;
      }
      if (Array.isArray(obj)) return obj.map(scrubObject);
      if (typeof obj === 'object') {
        const clean: Record<string, any> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (SENSITIVE_KEY_PATTERN.test(k)) {
            clean[k] = '[REDACTED]';
          } else {
            clean[k] = scrubObject(v);
          }
        }
        return clean;
      }
      return obj;
    };

    const metricSummary: Record<string, string> = {};
    for (const [k, m] of Object.entries(assessment.metrics)) {
      if (typeof m === 'object' && m && 'displayValue' in m) {
        metricSummary[k] = (m as TelemetryMetricField).displayValue;
      }
    }

    return scrubObject({
      generatedAt: new Date().toISOString(),
      appVersion: APP_VERSION_STRING,
      deviceId: assessment.deviceId,
      healthState: assessment.state,
      healthSummary: assessment.summary,
      isCachedData: assessment.isCachedData,
      connections: connectionStates,
      telemetryMetrics: metricSummary,
      battery: {
        measuredPct: assessment.battery.measuredPct,
        supportedByHardware: assessment.battery.supportedByHardware,
        estimatedRemainingHours: assessment.battery.estimatedRemainingHours,
        estimateBasis: assessment.battery.estimateBasis,
      },
      activeFaults: assessment.faults.map((f) => ({
        code: f.code,
        severity: f.severity,
        title: f.title,
        detectedAtIso: f.detectedAtIso,
      })),
      recommendations: assessment.recommendations,
      diagnosticTests: diagnosticResults.map((d) => ({
        key: d.key,
        state: d.state,
        latencyMs: d.latencyMs ?? null,
        detail: d.detail,
      })),
    });
  }
}

export const DeviceHealthService = new DeviceHealthServiceClass();
