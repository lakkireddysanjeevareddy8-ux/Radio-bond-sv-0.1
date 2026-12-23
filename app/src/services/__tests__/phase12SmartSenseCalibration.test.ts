declare const require: any;
declare const __dirname: string;
const fs = require('fs');
const path = require('path');

import { SmartSenseCalibrationService, GateBaselineScan } from '../SmartSenseCalibrationService';
import { parseBleMessage } from '../protocol';

const makeValidScan = (overrides: Partial<GateBaselineScan> = {}): GateBaselineScan => ({
  userConfirmedEmpty: true,
  durationSec: 60,
  samples: 60,
  unstable: false,
  radarConnected: true,
  movingBaselineMax: [20, 22, 18, 16, 14, 12, 10, 10, 10],
  stationaryBaselineMax: [18, 20, 16, 15, 12, 10, 10, 10, 10],
  ...overrides,
});

describe('Phase 12 — WSG SmartSense Calibration & Qualification', () => {
  test('1. Successful calibration proposal, human verification, and readback commit', () => {
    const prop = SmartSenseCalibrationService.proposeCalibrationProfile(makeValidScan(), 2.4);
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;

    expect(prop.proposal.movingThresholds).toHaveLength(9);
    expect(prop.proposal.stationaryThresholds).toHaveLength(9);
    expect(prop.proposal.requiresHumanVerification).toBe(true);

    const applied = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: prop.proposal,
      movingPersonPassed: true,
      stationaryPersonPassed: true,
      bleConnected: true,
      radarConnected: true,
      readbackMatches: true,
    });
    expect(applied.applied).toBe(true);
    expect(applied.rolledBack).toBe(false);
    expect(applied.status).toBe('CALIBRATED');
  });

  test('2. Rejects occupied-room, unconfirmed, unstable, and radar-disconnected scans', () => {
    expect(SmartSenseCalibrationService.proposeCalibrationProfile(makeValidScan({ userConfirmedEmpty: false }), 2.4).ok).toBe(false);
    expect(SmartSenseCalibrationService.proposeCalibrationProfile(makeValidScan({ unstable: true }), 2.4).ok).toBe(false);
    expect(SmartSenseCalibrationService.proposeCalibrationProfile(makeValidScan({ radarConnected: false }), 2.4).ok).toBe(false);
    expect(
      SmartSenseCalibrationService.proposeCalibrationProfile(
        makeValidScan({ movingBaselineMax: [90, 20, 15, 12, 10, 10, 10, 10, 10] }),
        2.4
      ).ok
    ).toBe(false);
  });

  test('3. Handles BLE interruption, power loss, readback mismatch, and failed stationary validation via rollback', () => {
    const prop = SmartSenseCalibrationService.proposeCalibrationProfile(makeValidScan(), 2.4);
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;

    const bleDrop = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: prop.proposal,
      movingPersonPassed: true,
      stationaryPersonPassed: true,
      bleConnected: false,
      radarConnected: true,
    });
    expect(bleDrop.applied).toBe(false);
    expect(bleDrop.rolledBack).toBe(true);

    const powerLoss = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: prop.proposal,
      movingPersonPassed: true,
      stationaryPersonPassed: true,
      bleConnected: true,
      radarConnected: true,
      powerLostDuringWrite: true,
    });
    expect(powerLoss.applied).toBe(false);
    expect(powerLoss.rolledBack).toBe(true);

    const readbackMismatch = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: prop.proposal,
      movingPersonPassed: true,
      stationaryPersonPassed: true,
      bleConnected: true,
      radarConnected: true,
      readbackMatches: false,
    });
    expect(readbackMismatch.applied).toBe(false);
    expect(readbackMismatch.rolledBack).toBe(true);

    const stationaryFail = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: prop.proposal,
      movingPersonPassed: true,
      stationaryPersonPassed: false,
      bleConnected: true,
      radarConnected: true,
    });
    expect(stationaryFail.applied).toBe(false);
    expect(stationaryFail.rolledBack).toBe(true);
  });

  test('4. Rejects invalid thresholds and unauthorized caregiver modification', () => {
    const prop = SmartSenseCalibrationService.proposeCalibrationProfile(makeValidScan(), 2.4);
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;

    const caregiver = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'caregiver',
      profile: prop.proposal,
      movingPersonPassed: true,
      stationaryPersonPassed: true,
      bleConnected: true,
      radarConnected: true,
    });
    expect(caregiver.applied).toBe(false);
    expect(caregiver.reason).toContain('UNAUTHORIZED_CAREGIVER');

    const badThreshold = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: {
        ...prop.proposal,
        movingThresholds: [200, 20, 20, 20, 20, 20, 20, 20, 20],
      },
      movingPersonPassed: true,
      stationaryPersonPassed: true,
      bleConnected: true,
      radarConnected: true,
    });
    expect(badThreshold.applied).toBe(false);
    expect(badThreshold.reason).toContain('INVALID_THRESHOLD');
  });

  test('5. Evaluates acoustic calibration without retaining audio and preserves emergency/V1 compatibility', () => {
    const acoustic = SmartSenseCalibrationService.evaluateAcousticCalibration({
      micHealthy: true,
      backgroundRmsDb: 42,
      peakKeywordDb: 62,
      clippingDetected: false,
      speakerEchoDetected: false,
      keywordResults: { HELP: true, SAVE_ME: true, EMERGENCY: true },
    });
    expect(acoustic.passed).toBe(true);
    expect(acoustic.snrDb).toBe(20);
    expect(acoustic.rawAudioRetained).toBe(false);

    const readiness = SmartSenseCalibrationService.getCalibrationReadiness('CALIBRATING');
    expect(readiness.label).toBe('Limited Protection — Calibration Required');
    expect(readiness.emergencyMonitoringActive).toBe(true);

    const v1 = parseBleMessage(
      JSON.stringify({
        status: 'HEARTBEAT',
        protocol: 1,
        fw: 'v1.2.0-esp32',
        model: 'WSG-01',
        device_id: 'WSG-000001',
        radar_status: 'OK',
        mic_status: 'OK',
      })
    );
    expect(v1.kind).toBe('heartbeat');

    const appJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../app.json'), 'utf8'));
    expect(appJson.expo.android.versionCode).toBeGreaterThanOrEqual(9);

    const ino = fs.readFileSync(
      path.resolve(__dirname, '../../../../firmware/WashroomSafety_ESP32_V2_Experimental/WashroomSafety_ESP32_V2_Experimental.ino'),
      'utf8'
    );
    expect(ino).toContain('CALIB_START_SCAN');
    expect(ino).toContain('CALIB_APPLY');
    expect(ino).toContain('CALIB_ROLLBACK');
    expect(ino).toContain('commitCalibrationAtomic');
  });
});
