declare const require: any;
declare const __dirname: string;
const fs = require('fs');
const path = require('path');
import { parseBleMessage } from '../protocol';

describe('Phase 11B — Protocol V2 & Experimental Firmware Invariants', () => {
  test('1. Preserves backward compatibility with Protocol V1 heartbeat payloads', () => {
    const v1Raw = JSON.stringify({
      status: 'HEARTBEAT',
      device_state: 'IDLE',
      wifi_state: 'CONNECTED',
      uptime: 120,
      free_heap: 148000,
      fw: 'v1.2.0-esp32',
      protocol: 1,
      model: 'WSG-01',
      device_id: 'WSG-000001',
      radar_status: 'OK',
      mic_status: 'OK',
      rssi: -58,
    });

    const parsed = parseBleMessage(v1Raw);
    expect(parsed.kind).toBe('heartbeat');
    if (parsed.kind === 'heartbeat') {
      expect(parsed.data.protocol).toBe(1);
      expect(parsed.data.fw).toBe('v1.2.0-esp32');
      expect(parsed.data.radar_status).toBe('OK');
      expect(parsed.data.battery_pct).toBeUndefined();
      expect(parsed.data.hw_rev).toBeUndefined();
    }
  });

  test('2. Parses Protocol V2 telemetry fields and preserves null for unsupported battery hardware', () => {
    const v2Raw = JSON.stringify({
      status: 'HEARTBEAT',
      protocol: 2,
      fw: 'v2.0.0-exp',
      model: 'WSG-01',
      hw_rev: 'WSG-01-REV1',
      device_id: 'WSG-000001',
      device_state: 'PRESENT',
      radar_state: 'MOVING',
      radar_status: 'OK',
      mic_status: 'OK',
      voice_inference: 'DISABLED',
      speaker_diag: 'UNSUPPORTED',
      wifi_state: 'CONNECTED',
      rssi: -52,
      uptime: 3600,
      free_heap: 152400,
      min_free_heap: 131072,
      reset_reason: 'POWER_ON',
      emg_queue_depth: 1,
      sensors_ok: true,
      battery_pct: null,
      battery_mv: null,
      charging: null,
      power_source: 'MAINS',
    });

    const parsed = parseBleMessage(v2Raw);
    expect(parsed.kind).toBe('heartbeat');
    if (parsed.kind === 'heartbeat') {
      expect(parsed.data.protocol).toBe(2);
      expect(parsed.data.hw_rev).toBe('WSG-01-REV1');
      expect(parsed.data.radar_state).toBe('MOVING');
      expect(parsed.data.voice_inference).toBe('DISABLED');
      expect(parsed.data.speaker_diag).toBe('UNSUPPORTED');
      expect(parsed.data.min_free_heap).toBe(131072);
      expect(parsed.data.reset_reason).toBe('POWER_ON');
      expect(parsed.data.emg_queue_depth).toBe(1);
      expect(parsed.data.battery_pct).toBeNull();
      expect(parsed.data.battery_mv).toBeNull();
      expect(parsed.data.charging).toBeNull();
      expect(parsed.data.power_source).toBe('MAINS');
    }
  });

  test('3. Experimental V2 firmware enforces verified TLS, disabled OTA, and board separation', () => {
    const fwDir = path.resolve(__dirname, '../../../../firmware/WashroomSafety_ESP32_V2_Experimental');
    const ino = fs.readFileSync(path.join(fwDir, 'WashroomSafety_ESP32_V2_Experimental.ino'), 'utf8');
    const boardCfg = fs.readFileSync(path.join(fwDir, 'board_config.h'), 'utf8');
    const manifest = JSON.parse(fs.readFileSync(path.join(fwDir, 'dependency_manifest.json'), 'utf8'));

    expect(ino).not.toContain('setInsecure(');
    expect(ino).not.toContain('service_role');
    expect(ino).toContain('setCACert(SUPABASE_ROOT_CA)');
    expect(ino).toContain('/functions/v1/device-emergency-ingress');
    expect(ino).toContain('NO_PRESENCE');
    expect(ino).toContain('SENSOR_FAULT');
    expect(ino).toContain('CHECK_IN_REQUIRED');
    expect(ino).toContain('EMERGENCY_PENDING');
    expect(ino).toContain('EMERGENCY_ACTIVE');

    expect(boardCfg).toContain('#define WSG_OTA_EXPERIMENTAL_ENABLED 0');
    expect(boardCfg).toContain('CONFIG_IDF_TARGET_ESP32S3');
    expect(manifest.protocol_version).toBe(2);
    expect(manifest.status).toBe('EXPERIMENTAL_NOT_FLASHED');

    // Prototype V1 firmware must remain preserved
    const protoIno = fs.readFileSync(
      path.resolve(__dirname, '../../../../firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino'),
      'utf8'
    );
    expect(protoIno).toMatch(/PROTOCOL_VERSION\s*=\s*1/);
  });

  test('4. Android versionCode is incremented to Build 8', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8')
    );
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(8);
  });
});
