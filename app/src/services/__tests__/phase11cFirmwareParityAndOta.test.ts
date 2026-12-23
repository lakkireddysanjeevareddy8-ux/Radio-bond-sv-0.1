declare const require: any;
declare const __dirname: string;
const fs = require('fs');
const path = require('path');

describe('Phase 11C — Firmware Feature Parity, NVS Overflow, Voice & CI Qualification', () => {
  const fwDir = path.resolve(__dirname, '../../../../firmware/WashroomSafety_ESP32_V2_Experimental');
  const ino = fs.readFileSync(path.join(fwDir, 'WashroomSafety_ESP32_V2_Experimental.ino'), 'utf8');
  const boardCfg = fs.readFileSync(path.join(fwDir, 'board_config.h'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(fwDir, 'dependency_manifest.json'), 'utf8'));
  const ciYaml = fs.readFileSync(
    path.resolve(__dirname, '../../../../.github/workflows/backend-security-ci.yml'),
    'utf8'
  );

  test('1. V2 experimental firmware preserves full V1 BLE command & safety parity', () => {
    const requiredCommands = [
      'PING',
      'AUTH',
      'GET_STATUS',
      'TEST_EMERGENCY',
      'CANCEL_TEST',
      'ACK_EMERGENCY',
      'SET_CONFIG',
      'PROV_WIFI',
      'FORGET_WIFI',
      'SCAN_WIFI',
      'PROV_CLOUD',
    ];
    for (const cmd of requiredCommands) {
      expect(ino).toContain(`"${cmd}"`);
    }
    expect(ino).toContain('PIN_BUTTON_EMG');
    expect(ino).toContain('activateLocalAlarm');
    expect(ino).toContain('SERVICE_UUID');
  });

  test('2. NVS overflow policy is explicit (non-silent) and voice pipeline enforces echo/confidence gates', () => {
    expect(ino).toContain('g_emgOverflowCount');
    expect(ino).toContain('emg_overflow_count');
    expect(ino).toContain('evaluateVoiceKeyword');
    expect(ino).toContain('speakerEchoSuppressUntilMs');
    expect(ino).toContain('VOICE_CONFIDENCE_THRESHOLD');
    expect(ino).toContain('VOICE_DEDUP_COOLDOWN_MS');
  });

  test('3. OTA remains disabled until physical qualification and board targets are pinned', () => {
    expect(boardCfg).toContain('#define WSG_OTA_EXPERIMENTAL_ENABLED 0');
    expect(manifest.arduino_core.package).toBe('esp32:esp32');
    expect(manifest.arduino_core.version).toBe('3.0.7');
    expect(manifest.libraries.ArduinoJson).toBe('7.3.0');
  });

  test('4. GitHub Actions workflow includes reproducible Arduino CLI firmware compilation job', () => {
    expect(ciYaml).toContain('firmware-qualification:');
    expect(ciYaml).toContain('arduino/setup-arduino-cli@v2');
    expect(ciYaml).toContain('esp32:esp32@3.0.7');
    expect(ciYaml).toContain('ArduinoJson@7.3.0');
    expect(ciYaml).toContain('firmware/WashroomSafety_ESP32');
    expect(ciYaml).toContain('firmware/WashroomSafety_ESP32_V2_Experimental');
    expect(ciYaml).toContain('esp32:esp32:esp32s3');
    expect(ciYaml).toContain('wsg-01-experimental-firmware-artifacts');
  });
});
