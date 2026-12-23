export type SmartSenseCalibrationStatus =
  | 'UNCALIBRATED'
  | 'CALIBRATING'
  | 'CALIBRATED'
  | 'RECALIBRATION_REQUIRED'
  | 'CORRUPTED';

export interface GateBaselineScan {
  userConfirmedEmpty: boolean;
  durationSec: number;
  samples: number;
  unstable: boolean;
  radarConnected: boolean;
  movingBaselineMax: number[]; // 9 gates (0..8)
  stationaryBaselineMax: number[]; // 9 gates (0..8)
}

export interface ProposedCalibrationProfile {
  movingThresholds: number[];
  stationaryThresholds: number[];
  maxGate: number;
  presenceReleaseSec: number;
  noiseMargin: number;
  requiresHumanVerification: true;
}

export interface AcousticCalibrationInput {
  micHealthy: boolean;
  backgroundRmsDb: number;
  peakKeywordDb: number;
  clippingDetected: boolean;
  speakerEchoDetected: boolean;
  keywordResults: {
    HELP: boolean;
    SAVE_ME: boolean;
    EMERGENCY: boolean;
  };
}

export interface AcousticCalibrationResult {
  passed: boolean;
  snrDb: number;
  rawAudioRetained: false;
  issues: string[];
}

export type HumanPresenceScenario =
  | 'STANDING'
  | 'WALKING'
  | 'SITTING_TOILET'
  | 'SITTING_MOTIONLESS'
  | 'LYING_FLOOR_SIMULATED'
  | 'NEAR_POS'
  | 'FAR_POS'
  | 'DOOR_OPEN'
  | 'DOOR_CLOSED'
  | 'FAN_WATER_NOISE';

export interface HumanPresenceTestRecord {
  scenario: HumanPresenceScenario;
  detected: boolean;
  detectionLatencyMs: number;
  missedDetections: number;
  falsePresenceCount: number;
  stationaryStable: boolean;
}

export interface CalibrationApplyRequest {
  userRole: 'owner' | 'caregiver' | 'viewer';
  profile: ProposedCalibrationProfile;
  movingPersonPassed: boolean;
  stationaryPersonPassed: boolean;
  bleConnected: boolean;
  radarConnected: boolean;
  readbackMatches?: boolean;
  powerLostDuringWrite?: boolean;
}

export interface CalibrationApplyResult {
  applied: boolean;
  rolledBack: boolean;
  status: SmartSenseCalibrationStatus;
  reason?: string;
}

const MIN_GATE_THRESHOLD = 10;
const MAX_GATE_THRESHOLD = 95;
const GATE_COUNT = 9;

export class SmartSenseCalibrationService {
  /**
   * Propose deterministic LD2410C per-gate thresholds from a 60-120s empty-room scan.
   * Rejects unconfirmed, unstable, or radar-disconnected scans and preserves breathing sensitivity.
   */
  static proposeCalibrationProfile(
    scan: GateBaselineScan,
    roomLengthMeters: number
  ): { ok: true; proposal: ProposedCalibrationProfile } | { ok: false; reason: string } {
    if (!scan.radarConnected) {
      return { ok: false, reason: 'Radar UART/presence communication is disconnected.' };
    }
    if (!scan.userConfirmedEmpty) {
      return { ok: false, reason: 'User confirmation that washroom is empty is required.' };
    }
    if (scan.durationSec < 60 || scan.durationSec > 120) {
      return { ok: false, reason: 'Observation window must be between 60 and 120 seconds.' };
    }
    if (scan.unstable || scan.samples < 10) {
      return { ok: false, reason: 'Environmental scan unstable or insufficient samples; retry empty-room scan.' };
    }
    if (
      scan.movingBaselineMax.length !== GATE_COUNT ||
      scan.stationaryBaselineMax.length !== GATE_COUNT
    ) {
      return { ok: false, reason: 'Invalid LD2410C 9-gate telemetry array.' };
    }

    // Reject if strong human-level occupancy was detected during an "empty" scan
    const maxObserved = Math.max(...scan.movingBaselineMax, ...scan.stationaryBaselineMax);
    if (maxObserved > 80) {
      return { ok: false, reason: 'Occupied room or severe interference detected during empty-room scan.' };
    }

    const noiseMargin = 12;
    const movingThresholds = scan.movingBaselineMax.map((v) =>
      Math.min(MAX_GATE_THRESHOLD, Math.max(MIN_GATE_THRESHOLD, Math.round(v + noiseMargin)))
    );
    // Preserve breathing / micro-motion sensitivity with tighter stationary ceiling (<= 85)
    const stationaryThresholds = scan.stationaryBaselineMax.map((v) =>
      Math.min(85, Math.max(MIN_GATE_THRESHOLD, Math.round(v + noiseMargin)))
    );

    const estimatedGate = Math.ceil(Math.max(1.5, roomLengthMeters) / 0.75) + 1;
    const maxGate = Math.min(8, Math.max(2, estimatedGate));

    return {
      ok: true,
      proposal: {
        movingThresholds,
        stationaryThresholds,
        maxGate,
        presenceReleaseSec: 5,
        noiseMargin,
        requiresHumanVerification: true,
      },
    };
  }

  /**
   * Apply calibration only for authenticated owners after human verification & readback check.
   */
  static applyCalibrationWithVerification(req: CalibrationApplyRequest): CalibrationApplyResult {
    if (req.userRole !== 'owner') {
      return {
        applied: false,
        rolledBack: false,
        status: 'RECALIBRATION_REQUIRED',
        reason: 'UNAUTHORIZED_CAREGIVER: Only the authenticated device owner may modify calibration.',
      };
    }
    if (!req.bleConnected || !req.radarConnected) {
      return {
        applied: false,
        rolledBack: true,
        status: 'RECALIBRATION_REQUIRED',
        reason: 'BLE or radar connection interrupted; previous configuration preserved.',
      };
    }
    if (!req.movingPersonPassed || !req.stationaryPersonPassed) {
      return {
        applied: false,
        rolledBack: true,
        status: 'RECALIBRATION_REQUIRED',
        reason: 'Controlled moving and stationary human validation tests must both pass before saving.',
      };
    }

    const invalidThresh = [...req.profile.movingThresholds, ...req.profile.stationaryThresholds].some(
      (t) => !Number.isFinite(t) || t < MIN_GATE_THRESHOLD || t > MAX_GATE_THRESHOLD
    );
    if (invalidThresh || req.profile.maxGate < 2 || req.profile.maxGate > 8) {
      return {
        applied: false,
        rolledBack: false,
        status: 'RECALIBRATION_REQUIRED',
        reason: 'INVALID_THRESHOLD: Gate thresholds must remain within 10..95 and maxGate within 2..8.',
      };
    }

    if (req.powerLostDuringWrite || req.readbackMatches === false) {
      return {
        applied: false,
        rolledBack: true,
        status: 'RECALIBRATION_REQUIRED',
        reason: 'Write interrupted or LD2410C readback mismatch; rolled back to previous known-good NVS profile.',
      };
    }

    return {
      applied: true,
      rolledBack: false,
      status: 'CALIBRATED',
    };
  }

  static evaluateAcousticCalibration(input: AcousticCalibrationInput): AcousticCalibrationResult {
    const issues: string[] = [];
    const snrDb = Number((input.peakKeywordDb - input.backgroundRmsDb).toFixed(1));
    if (!input.micHealthy) issues.push('Microphone health fault detected.');
    if (input.clippingDetected) issues.push('Audio clipping detected; reduce acoustic gain or reposition.');
    if (input.speakerEchoDetected) issues.push('Speaker echo interference detected during announcement window.');
    if (snrDb < 8) issues.push(`Low keyword SNR (${snrDb} dB < 8.0 dB minimum).`);
    if (!input.keywordResults.HELP || !input.keywordResults.SAVE_ME || !input.keywordResults.EMERGENCY) {
      issues.push('One or more required emergency keywords (HELP, SAVE ME, EMERGENCY) failed.');
    }
    return {
      passed: issues.length === 0,
      snrDb,
      rawAudioRetained: false,
      issues,
    };
  }

  static getCalibrationReadiness(status: SmartSenseCalibrationStatus): {
    label: 'Qualified' | 'Limited Protection — Calibration Required';
    emergencyMonitoringActive: true;
  } {
    return {
      label: status === 'CALIBRATED' ? 'Qualified' : 'Limited Protection — Calibration Required',
      emergencyMonitoringActive: true,
    };
  }
}
