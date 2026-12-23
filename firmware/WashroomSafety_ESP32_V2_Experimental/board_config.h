#pragma once

/**
 * WSG-01 Phase 11C — Hardware & Pin Compatibility Configuration
 *
 * Isolates pin assignments between the V1 ESP32-WROOM-32 breadboard prototype
 * and future ESP32-S3 custom PCB hardware without modifying prototype firmware.
 */

// Experimental OTA remains strictly disabled until signed firmware & rollback pass bench qualification
#define WSG_OTA_EXPERIMENTAL_ENABLED 0

// Prototype hardware does not include battery fuel-gauge or charger sensing
#define WSG_BATTERY_MONITORING_SUPPORTED 0
#define WSG_SPEAKER_AMP_SUPPORTED 0

// Default monitoring thresholds (adjustable via BLE SET_CONFIG and persisted in NVS)
#define WSG_DEFAULT_STATIONARY_CHECKIN_SEC 600UL
#define WSG_DEFAULT_CHECKIN_GRACE_SEC      30UL
#define WSG_DEFAULT_REPEAT_INTERVAL_SEC    30UL
#define WSG_DEFAULT_RADAR_SENSITIVITY      7

#if defined(CONFIG_IDF_TARGET_ESP32S3)
  #define WSG_HW_MODEL              "WSG-01-S3"
  #define WSG_HW_REV                "WSG-01-REV2-S3"
  #define PIN_RADAR_OUT             4
  #define PIN_RADAR_UART_RX         17
  #define PIN_RADAR_UART_TX         18
  #define PIN_BUTTON_EMG            14
  #define PIN_BUZZER                21
  #define PIN_STATUS_LED            48
  #define PIN_I2S_SCK               5
  #define PIN_I2S_WS                6
  #define PIN_I2S_SD                7
  #define PIN_SPEAKER_AMP_EN        15
#else
  // Verified V1 ESP32-WROOM-32 prototype pinout
  #define WSG_HW_MODEL              "WSG-01"
  #define WSG_HW_REV                "WSG-01-REV1"
  #define PIN_RADAR_OUT             4
  #define PIN_RADAR_UART_RX         16
  #define PIN_RADAR_UART_TX         17
  #define PIN_BUTTON_EMG            14
  #define PIN_BUZZER                18
  #define PIN_STATUS_LED            2
  #define PIN_I2S_SCK               26
  #define PIN_I2S_WS                25
  #define PIN_I2S_SD                33
  #define PIN_SPEAKER_AMP_EN        -1
#endif

// Shared types placed in header so Arduino preprocessor prototypes resolve cleanly
enum RadarState {
  RADAR_UNKNOWN = 0,
  RADAR_NO_PRESENCE,
  RADAR_MOVING,
  RADAR_STATIONARY,
  RADAR_CHECK_IN_REQUIRED,
  RADAR_EMERGENCY_PENDING,
  RADAR_EMERGENCY_ACTIVE,
  RADAR_SENSOR_FAULT
};

struct VoiceHealth {
  bool micOk;
  bool inferenceActive;
  bool clippingDetected;
  bool missingAudioDetected;
  unsigned long speakerEchoSuppressUntilMs;
  unsigned long lastVoiceTriggerMs;
  uint32_t inferenceErrorCount;
};

struct QueuedEmergencyRecord {
  char externalEventId[40];
  char triggerSource[24];
  uint64_t occurredAtUnix;
  uint32_t replaySeq;
  uint8_t isTest;
  uint32_t crc32;
};

#define WSG_LD2410_GATE_COUNT 9
#define WSG_CAL_MIN_THRESHOLD 10
#define WSG_CAL_MAX_THRESHOLD 95

enum CalibrationStatus {
  CAL_UNCALIBRATED = 0,
  CAL_CALIBRATING,
  CAL_CALIBRATED,
  CAL_RECALIBRATION_REQUIRED,
  CAL_CORRUPTED
};

struct CalibrationProfile {
  uint16_t profileVersion;
  char deviceId[48];
  uint64_t calTimestampUnix;
  char radarFw[24];
  uint8_t movingThreshold[WSG_LD2410_GATE_COUNT];
  uint8_t stationaryThreshold[WSG_LD2410_GATE_COUNT];
  uint8_t maxGate;
  uint16_t presenceReleaseSec;
  float noiseRmsBaseline;
  uint8_t validationPassed;
  uint8_t calStatus;
  uint32_t crc32;
};
