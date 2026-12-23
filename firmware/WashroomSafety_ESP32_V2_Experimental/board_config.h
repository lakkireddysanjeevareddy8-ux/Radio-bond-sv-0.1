#pragma once

/**
 * WSG-01 Phase 11B — Hardware & Pin Compatibility Configuration
 *
 * Isolates pin assignments between the V1 ESP32-WROOM-32 breadboard prototype
 * and future ESP32-S3 custom PCB hardware without modifying prototype firmware.
 */

// Experimental OTA remains strictly disabled until physical qualification
#define WSG_OTA_EXPERIMENTAL_ENABLED 0

// Prototype hardware does not include battery fuel-gauge or charger sensing
#define WSG_BATTERY_MONITORING_SUPPORTED 0
#define WSG_SPEAKER_AMP_SUPPORTED 0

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
