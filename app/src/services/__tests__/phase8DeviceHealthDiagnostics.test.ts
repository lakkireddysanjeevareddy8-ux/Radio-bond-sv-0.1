jest.mock('../supabaseClient', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(async () => ({ data: { user: { id: 'usr-p8-a', email: 'ownera@wsg.test' } }, error: null })),
      getSession: jest.fn(async () => ({ data: { session: { access_token: 'jwt-p8', expires_at: 9999999999 } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: jest.fn(async () => ({ error: null })),
    },
    rpc: jest.fn(async () => ({ data: { success: true, throttled: false, entries: [] }, error: null })),
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      upsert: jest.fn().mockResolvedValue({ error: null }),
      update: jest.fn().mockReturnThis(),
    })),
  },
}));

declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { DeviceHealthService } from '../DeviceHealthService';
import { supabase } from '../supabaseClient';

describe('Phase 8: Device Health Assessment, Fault Detection, Battery & Diagnostics', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    DeviceHealthService.resetTracking();
    DeviceHealthService.configureThresholds({
      staleTelemetryMs: 90_000,
      lowBatteryPct: 20,
      lowFreeHeapBytes: 40_960,
      criticalMinHeapBytes: 24_576,
      repeatedBleDisconnects: 3,
      excessivePendingEmergencies: 5,
      minSupportedProtocolVersion: 1,
    });
  });

  test('1. Unsupported firmware metrics report Not Supported/Unavailable honestly without fabrication', () => {
    const metrics = DeviceHealthService.collectNormalizedMetrics({
      deviceId: 'WSG-P8-01',
      deviceHealth: {
        deviceId: 'WSG-P8-01',
        radarStatus: 'OK',
        micStatus: 'FAULT',
        voiceInferenceStatus: 'DISABLED',
        fw: 'v1.2.0-esp32',
        protocolVersion: 1,
        uptime: 420,
        freeHeap: 145000,
        minFreeHeap: 112000,
        lastSeenAt: new Date().toISOString(),
      },
      bleConnected: true,
      wifiConnected: false,
      cloudReachable: true,
      gadgetCloudConnected: false,
    });

    expect(metrics.batteryPct.supported).toBe(false);
    expect(metrics.batteryPct.displayValue).toBe('Not Supported');
    expect(metrics.batteryVoltageMv.displayValue).toBe('Not Supported');
    expect(metrics.temperatureC.displayValue).toBe('Not Supported');
    expect(metrics.resetReason.displayValue).toBe('Not Supported');
    expect(metrics.freeHeapBytes.displayValue).toBe('142 KB');
    expect(metrics.minFreeHeapBytes.displayValue).toBe('109 KB');
    expect(metrics.audioInferenceStatus.displayValue).toBe('DISABLED');
  });

  test('2. Deterministic health state assessment never trusts bare BLE connection without verified telemetry', () => {
    const bareBle = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-02',
      bleConnected: true,
      wifiConnected: false,
      cloudReachable: true,
      gadgetCloudConnected: false,
      lastDeviceCommMs: null,
    });
    expect(bareBle.state).toBe('UNKNOWN');

    const radarOkMicDisabled = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-02',
      deviceHealth: {
        radarStatus: 'OK',
        micStatus: 'FAULT',
        voiceInferenceStatus: 'DISABLED',
        freeHeap: 140000,
        uptime: 600,
        protocolVersion: 1,
        lastSeenAt: new Date().toISOString(),
      },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: Date.now(),
    });
    expect(radarOkMicDisabled.state).toBe('LIMITED_FUNCTIONALITY');

    const radarFault = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-02',
      deviceHealth: {
        radarStatus: 'FAULT',
        micStatus: 'OK',
        voiceInferenceStatus: 'DISABLED',
        lastSeenAt: new Date().toISOString(),
      },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: Date.now(),
    });
    expect(radarFault.state).toBe('CRITICAL_FAULT');
    expect(radarFault.faults.some((f) => f.code === 'RADAR_COMM_FAILURE')).toBe(true);
  });

  test('3. Fault detection, restart regression, low heap, stale telemetry & alert deduplication/recovery', async () => {
    const now = Date.now();
    // Simulate unexpected uptime drops (1000 -> 15 -> 200 -> 12) + low heap + failed emergency sync
    DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-03',
      deviceHealth: { radarStatus: 'OK', micStatus: 'OK', uptime: 1000, freeHeap: 120000, lastSeenAt: new Date(now).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: now,
      nowMs: now,
    });
    DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-03',
      deviceHealth: { radarStatus: 'OK', micStatus: 'OK', uptime: 15, freeHeap: 120000, lastSeenAt: new Date(now).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: now,
      nowMs: now + 5000,
    });
    DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-03',
      deviceHealth: { radarStatus: 'OK', micStatus: 'OK', uptime: 200, freeHeap: 120000, lastSeenAt: new Date(now).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: now,
      nowMs: now + 10000,
    });

    const faulted = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-03',
      deviceHealth: { radarStatus: 'FAULT', micStatus: 'OK', uptime: 12, freeHeap: 32000, minFreeHeap: 18000, lastSeenAt: new Date(now).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      reconnectAttempts: 4,
      pendingEmergencyCount: 6,
      failedEmergencySyncCount: 1,
      lastDeviceCommMs: now,
      nowMs: now + 15000,
    });

    const faultCodes = faulted.faults.map((f) => f.code);
    expect(faultCodes).toContain('UNEXPECTED_GADGET_RESTARTS');
    expect(faultCodes).toContain('ABNORMAL_MEMORY_USAGE');
    expect(faultCodes).toContain('REPEATED_BLE_DISCONNECTS');
    expect(faultCodes).toContain('EXCESSIVE_PENDING_EMERGENCIES');
    expect(faultCodes).toContain('FAILED_EMERGENCY_SYNC');
    expect(faultCodes).toContain('RADAR_COMM_FAILURE');

    const rpcSpy = jest.spyOn(supabase as any, 'rpc').mockResolvedValue({ data: { success: true, throttled: false }, error: null });
    const rec1 = await DeviceHealthService.recordTransitionIfNeeded('usr-p8-a', faulted, 'ble_heartbeat');
    expect(rec1.recordedEvents).toBeGreaterThan(0);

    // Repeating identical faulted state produces zero duplicate fault_opened events
    const recDup = await DeviceHealthService.recordTransitionIfNeeded('usr-p8-a', faulted, 'ble_heartbeat');
    expect(recDup.recordedEvents).toBe(0);

    // Fault recovery triggers fault_recovered entry cleanly
    const recovered = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-03',
      deviceHealth: { radarStatus: 'OK', micStatus: 'OK', voiceInferenceStatus: 'ACTIVE', uptime: 500, freeHeap: 145000, minFreeHeap: 110000, lastSeenAt: new Date(now + 20000).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: now + 20000,
      nowMs: now + 20000,
    });
    expect(recovered.state).toBe('OPERATIONAL');
    const recRecovery = await DeviceHealthService.recordTransitionIfNeeded('usr-p8-a', recovered, 'ble_heartbeat');
    expect(recRecovery.recordedEvents).toBeGreaterThan(0);
    expect(rpcSpy).toHaveBeenCalledWith(
      'record_device_health_history',
      expect.objectContaining({ p_event_kind: 'fault_recovered' })
    );
  });

  test('4. Battery runtime distinguishes verified discharge estimates, low battery warnings & charging anomalies', () => {
    const t0 = Date.now() - 20 * 60 * 1000; // 20 mins ago
    const t1 = Date.now();

    const dischargingAssessment = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-04',
      deviceHealth: { batteryPct: 18, isCharging: false, powerSource: 'BATTERY', radarStatus: 'OK', micStatus: 'OK', lastSeenAt: new Date(t1).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: t1,
      batterySamples: [
        { batteryPct: 22, timestampMs: t0, isCharging: false },
        { batteryPct: 18, timestampMs: t1, isCharging: false },
      ],
    });
    expect(dischargingAssessment.battery.isLowBattery).toBe(true);
    expect(dischargingAssessment.battery.isDeclining).toBe(true);
    expect(dischargingAssessment.battery.estimatedRemainingHours).toBe(1.5);
    expect(dischargingAssessment.recommendations.some((r) => r.id === 'recharge_gadget')).toBe(true);

    const abnormalCharging = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-04',
      deviceHealth: { batteryPct: 30, isCharging: true, powerSource: 'MAINS', radarStatus: 'OK', micStatus: 'OK', lastSeenAt: new Date(t1).toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: t1,
      batterySamples: [
        { batteryPct: 35, timestampMs: t0, isCharging: true },
        { batteryPct: 30, timestampMs: t1, isCharging: true },
      ],
    });
    expect(abnormalCharging.battery.chargingAbnormalityDetected).toBe(true);
    expect(abnormalCharging.faults.some((f) => f.code === 'CHARGING_ABNORMALITY')).toBe(true);
  });

  test('5. Diagnostics prioritize active genuine emergencies, handle timeouts cleanly, and never fake unsupported probes', async () => {
    const aborted = await DeviceHealthService.runDiagnosticCheck('speaker_playback', {
      isEmergencyActive: true,
      isBleConnected: true,
    });
    expect(aborted.state).toBe('INCONCLUSIVE');
    expect(aborted.detail).toContain('priority');

    const unsupportedBattery = await DeviceHealthService.runDiagnosticCheck('battery_monitoring', {
      isEmergencyActive: false,
      isBleConnected: true,
      deviceHealth: { batteryPct: null, fw: 'v1.2.0-esp32' },
    });
    expect(unsupportedBattery.state).toBe('UNSUPPORTED');

    const timedOutPing = await DeviceHealthService.runDiagnosticCheck('esp32_comm', {
      isEmergencyActive: false,
      isBleConnected: true,
      sendPing: async () => {
        throw new Error('PING timed out after 4000ms');
      },
    });
    expect(timedOutPing.state).toBe('FAILED');
    expect(timedOutPing.detail).toContain('timed out');
  });

  test('6. Sanitized support report redacts tokens, passwords, emails & JWTs strictly', () => {
    const assessment = DeviceHealthService.assessDeviceHealth({
      deviceId: 'WSG-P8-06',
      deviceHealth: { radarStatus: 'OK', micStatus: 'OK', fw: 'v1.2.0-esp32', lastSeenAt: new Date().toISOString() },
      bleConnected: true,
      wifiConnected: true,
      cloudReachable: true,
      gadgetCloudConnected: true,
      lastDeviceCommMs: Date.now(),
    });

    const report = DeviceHealthService.generateSanitizedSupportReport(
      assessment,
      [{ key: 'esp32_comm', label: 'PING', state: 'PASSED', latencyMs: 42, detail: 'PONG 42ms' }],
      {
        bleState: 'connected',
        deviceToken: 'secret-32byte-token-never-expose',
        wifiPassword: 'MyRouterPassword!',
        pushToken: 'ExponentPushToken[abcdefg12345]',
        ownerEmail: 'private@user.com',
        authHeader: 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
      }
    );

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('secret-32byte-token');
    expect(serialized).not.toContain('MyRouterPassword!');
    expect(serialized).not.toContain('ExponentPushToken[');
    expect(serialized).not.toContain('private@user.com');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(report.deviceId).toBe('WSG-P8-06');
  });

  test('7. Migration 21 health history RPCs, pgTAP plan(88), HTTP integration & CI parity check', () => {
    const repoRoot = fs.existsSync(path.resolve(process.cwd(), 'docs/migrations/21_phase8_device_health_history.sql'))
      ? process.cwd()
      : path.resolve(process.cwd(), '..');

    const m21 = fs.readFileSync(path.join(repoRoot, 'docs/migrations/21_phase8_device_health_history.sql'), 'utf8');
    const m21Rb = fs.readFileSync(path.join(repoRoot, 'docs/migrations/21_phase8_device_health_history_rollback.sql'), 'utf8');
    const pgtap = fs.readFileSync(path.join(repoRoot, 'supabase/tests/rls_security.pgtap.sql'), 'utf8');
    const ci = fs.readFileSync(path.join(repoRoot, '.github/workflows/backend-security-ci.yml'), 'utf8');
    const integ = fs.readFileSync(path.join(repoRoot, 'tests/integration/backendSecurity.integration.mjs'), 'utf8');

    expect(m21).toContain('CREATE TABLE IF NOT EXISTS public.device_health_history');
    expect(m21).toContain('record_device_health_history');
    expect(m21).toContain('get_device_health_history');
    expect(m21Rb).toContain('DROP TABLE IF EXISTS public.device_health_history');

    expect(pgtap).toContain('SELECT plan(105);');
    expect(pgtap).toContain('Caregiver cannot record owner device health transitions');
    expect(ci).toContain('21_phase8_device_health_history_rollback.sql');
    expect(ci).toContain('21_phase8_device_health_history.sql');
    expect(integ).toContain('record_device_health_history');
    expect(integ).toContain('get_device_health_history');
  });
});
