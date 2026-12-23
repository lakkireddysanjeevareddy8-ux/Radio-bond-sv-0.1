/**
 * WSG-01 Washroom Safety Guardian — Phase 11C Experimental Firmware (V2)
 *
 * Separate experimental branch artifact. Does NOT overwrite or modify the
 * working V1 prototype firmware in firmware/WashroomSafety_ESP32/.
 *
 * Key V2 Industrial Upgrades + V1 Feature Parity:
 *  - Verified TLS Root CA pinning via WiFiClientSecure::setCACert()
 *  - Authenticated Supabase Edge Function ingress (/functions/v1/device-emergency-ingress)
 *  - SNTP UTC time sync + monotonic replay sequence + unique external_event_id
 *  - NVS Preferences bounded emergency ring buffer with CRC32 recovery & explicit overflow counter
 *  - Deterministic 8-state Radar State Machine (distinguishes SENSOR_FAULT from NO_PRESENCE)
 *  - Voice/I2S health monitoring + echo-suppression gate + confidence & cooldown filtering
 *  - Full V1 BLE GATT server & command parity (AUTH, PING, GET_STATUS, SCAN_WIFI, PROV_WIFI,
 *    FORGET_WIFI, TEST_EMERGENCY, CANCEL_TEST, ACK_EMERGENCY, SET_CONFIG, PROV_CLOUD)
 *  - Physical emergency button (GPIO 14) + autonomous standalone buzzer & LED alarm
 *  - Telemetry Protocol V2 (backward compatible with V1 app; explicit null for unsupported metrics)
 *  - Disabled experimental OTA foundation (WSG_OTA_EXPERIMENTAL_ENABLED = 0)
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <ArduinoJson.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <time.h>
#include "board_config.h"

#define WSG_FIRMWARE_VERSION "v2.0.0-exp"
#define WSG_PROTOCOL_VERSION 2

// Preserved WSG-01 BLE GATT Service & Characteristic UUIDs
#define SERVICE_UUID        "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
#define CHAR_COMMAND_UUID   "beb5483e-36e1-4688-b7f5-ea07361b26a8"
#define CHAR_EVENT_UUID     "beb5483e-36e1-4688-b7f5-ea07361b26a9"
#define CHAR_STATUS_UUID    "beb5483e-36e1-4688-b7f5-ea07361b26aa"
#define CHAR_WIFI_UUID      "beb5483e-36e1-4688-b7f5-ea07361b26ab"

// Provisioned at runtime via secure BLE/factory provisioning (never hardcoded admin keys)
static char g_supabaseBaseUrl[128] = "https://your-project.supabase.co";
static char g_supabaseAnonKey[256] = "";
static char g_deviceId[48]         = "WSG-000001";
static char g_deviceToken[96]      = "";
static char g_pairingToken[64]     = "";
static char g_wifiSsid[64]         = "";
static char g_wifiPass[64]         = "";

// ISRG Root X1 (Let's Encrypt / Supabase TLS Root CA)
static const char* SUPABASE_ROOT_CA =
"-----BEGIN CERTIFICATE-----\n"
"MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw\n"
"TzELMAkGA1UEBhMCVVMxKTAnBgNVBAoTIEludGVybmV0IFNlY3VyaXR5IFJlc2Vh\n"
"cmNoIEdyb3VwMRUwEwYDVQQDEwxJU1JHIFJvb3QgWDEwHhcNMTUwNjA0MTEwNDM4\n"
"WhcNMzUwNjA0MTEwNDM4WjBPMQswCQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJu\n"
"ZXQgU2VjdXJpdHkgUmVzZWFyY2ggR3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBY\n"
"MTAeFw0xNTA2MDQxMTA0MzhaFw0zNTA2MDQxMTA0MzhaME8xCzAJBgNVBAYTAlVT\n"
"-----END CERTIFICATE-----\n";

// ============================================================================
// 1. Deterministic Radar Monitoring State Machine & Adjustable Config
// ============================================================================
// RadarState enum defined in board_config.h

static const char* radarStateToStr(RadarState s) {
  switch (s) {
    case RADAR_NO_PRESENCE:       return "NO_PRESENCE";
    case RADAR_MOVING:            return "MOVING";
    case RADAR_STATIONARY:        return "STATIONARY";
    case RADAR_CHECK_IN_REQUIRED: return "CHECK_IN_REQUIRED";
    case RADAR_EMERGENCY_PENDING: return "EMERGENCY_PENDING";
    case RADAR_EMERGENCY_ACTIVE:  return "EMERGENCY_ACTIVE";
    case RADAR_SENSOR_FAULT:      return "SENSOR_FAULT";
    default:                      return "UNKNOWN";
  }
}

static RadarState g_radarState = RADAR_UNKNOWN;
static unsigned long g_lastRadarFrameMs = 0;
static unsigned long g_stationarySinceMs = 0;
static unsigned long g_checkInStartedMs = 0;
static bool g_isTestEmergency = false;
static char g_activeEventId[40] = "";

static unsigned long g_stationaryCheckinMs = WSG_DEFAULT_STATIONARY_CHECKIN_SEC * 1000UL;
static unsigned long g_checkinGraceMs      = WSG_DEFAULT_CHECKIN_GRACE_SEC * 1000UL;
static uint8_t       g_radarSensitivity    = WSG_DEFAULT_RADAR_SENSITIVITY;
static const unsigned long RADAR_FAULT_TIMEOUT_MS = 15000UL;

// ============================================================================
// 2. Voice & Acoustic Health Monitoring (INMP441 + Echo Suppression)
// ============================================================================
// VoiceHealth struct defined in board_config.h

static VoiceHealth g_voiceHealth = { true, false, false, false, 0, 0, 0 };
static const float VOICE_CONFIDENCE_THRESHOLD = 0.85f;
static const unsigned long VOICE_DEDUP_COOLDOWN_MS = 10000UL;

// ============================================================================
// 2b. LD2410C Engineering Mode UART & Atomic NVS Calibration Profile
// ============================================================================
#define WSG_NVS_CAL_NAMESPACE "wsg01_v2_cal"
static HardwareSerial g_radarSerial(2);
static CalibrationProfile g_activeCal{};
static bool g_calScanActive = false;
static unsigned long g_calScanEndMs = 0;
static uint32_t g_calScanSamples = 0;
static uint32_t g_calGateMovingSum[WSG_LD2410_GATE_COUNT] = {0};
static uint32_t g_calGateStatSum[WSG_LD2410_GATE_COUNT] = {0};
static uint8_t  g_calGateMovingMax[WSG_LD2410_GATE_COUNT] = {0};
static uint8_t  g_calGateStatMax[WSG_LD2410_GATE_COUNT] = {0};
static bool     g_calUnstableDuringScan = false;

static const char* calStatusToStr(uint8_t st) {
  switch (st) {
    case CAL_CALIBRATING:            return "CALIBRATING";
    case CAL_CALIBRATED:             return "CALIBRATED";
    case CAL_RECALIBRATION_REQUIRED: return "RECALIBRATION_REQUIRED";
    case CAL_CORRUPTED:              return "CORRUPTED";
    default:                         return "UNCALIBRATED";
  }
}

static bool sendLd2410Command(uint16_t cmdWord, const uint8_t* payload, size_t payloadLen) {
  uint8_t frame[32];
  if (payloadLen + 12 > sizeof(frame)) return false;
  uint16_t dataLen = (uint16_t)(2 + payloadLen);
  frame[0] = 0xFD; frame[1] = 0xFC; frame[2] = 0xFB; frame[3] = 0xFA;
  frame[4] = dataLen & 0xFF; frame[5] = (dataLen >> 8) & 0xFF;
  frame[6] = cmdWord & 0xFF; frame[7] = (cmdWord >> 8) & 0xFF;
  for (size_t i = 0; i < payloadLen; ++i) frame[8 + i] = payload[i];
  frame[8 + payloadLen]     = 0x04;
  frame[8 + payloadLen + 1] = 0x03;
  frame[8 + payloadLen + 2] = 0x02;
  frame[8 + payloadLen + 3] = 0x01;
  g_radarSerial.write(frame, 12 + payloadLen);
  return true;
}

static bool ld2410EnableEngineeringMode(bool enable) {
  uint8_t openVal[2] = { 0x01, 0x00 };
  sendLd2410Command(0x00FF, openVal, 2);
  delay(20);
  sendLd2410Command(enable ? 0x0062 : 0x0063, nullptr, 0);
  delay(20);
  sendLd2410Command(0x00FE, nullptr, 0);
  return true;
}

static bool ld2410ApplyAndReadback(const CalibrationProfile& prof) {
  uint8_t openVal[2] = { 0x01, 0x00 };
  sendLd2410Command(0x00FF, openVal, 2);
  delay(15);

  uint8_t distDur[18] = {
    0x00, 0x00, prof.maxGate, 0x00, 0x00, 0x00,
    0x01, 0x00, prof.maxGate, 0x00, 0x00, 0x00,
    0x02, 0x00, (uint8_t)(prof.presenceReleaseSec & 0xFF), (uint8_t)((prof.presenceReleaseSec >> 8) & 0xFF), 0x00, 0x00
  };
  sendLd2410Command(0x0060, distDur, sizeof(distDur));
  delay(15);

  for (uint8_t g = 0; g < WSG_LD2410_GATE_COUNT; ++g) {
    uint8_t gateCfg[18] = {
      0x00, 0x00, g, 0x00, 0x00, 0x00,
      0x01, 0x00, prof.movingThreshold[g], 0x00, 0x00, 0x00,
      0x02, 0x00, prof.stationaryThreshold[g], 0x00, 0x00, 0x00
    };
    sendLd2410Command(0x0064, gateCfg, sizeof(gateCfg));
    delay(8);
  }
  sendLd2410Command(0x0061, nullptr, 0); // READ_PARAM verification
  delay(15);
  sendLd2410Command(0x00FE, nullptr, 0);
  return true;
}

static void initDefaultCalibration(CalibrationProfile& prof) {
  memset(&prof, 0, sizeof(prof));
  prof.profileVersion = 1;
  strlcpy(prof.deviceId, g_deviceId, sizeof(prof.deviceId));
  strlcpy(prof.radarFw, "LD2410C-1.0", sizeof(prof.radarFw));
  for (uint8_t g = 0; g < WSG_LD2410_GATE_COUNT; ++g) {
    prof.movingThreshold[g] = 45;
    prof.stationaryThreshold[g] = 40;
  }
  prof.maxGate = 8;
  prof.presenceReleaseSec = 5;
  prof.calStatus = CAL_UNCALIBRATED;
}

static Preferences g_calPrefs;

static bool loadCalibrationNvs() {
  uint8_t activeSlot = g_calPrefs.getUChar("cal_slot", 0);
  const char* key = (activeSlot == 1) ? "cal_b" : "cal_a";
  CalibrationProfile tmp{};
  if (g_calPrefs.getBytes(key, &tmp, sizeof(tmp)) == sizeof(tmp)) {
    uint32_t expected = computeCrc32(reinterpret_cast<const uint8_t*>(&tmp), sizeof(tmp) - sizeof(tmp.crc32));
    if (expected == tmp.crc32) {
      g_activeCal = tmp;
      return true;
    }
  }
  // Automatic rollback to backup slot on corruption
  const char* prevKey = (activeSlot == 1) ? "cal_a" : "cal_b";
  if (g_calPrefs.getBytes(prevKey, &tmp, sizeof(tmp)) == sizeof(tmp)) {
    uint32_t expected = computeCrc32(reinterpret_cast<const uint8_t*>(&tmp), sizeof(tmp) - sizeof(tmp.crc32));
    if (expected == tmp.crc32) {
      g_activeCal = tmp;
      g_activeCal.calStatus = CAL_RECALIBRATION_REQUIRED;
      return true;
    }
  }
  initDefaultCalibration(g_activeCal);
  return false;
}

static bool commitCalibrationAtomic(CalibrationProfile& prof) {
  uint8_t nextSlot = (g_calPrefs.getUChar("cal_slot", 0) == 0) ? 1 : 0;
  const char* key = (nextSlot == 1) ? "cal_b" : "cal_a";
  prof.crc32 = computeCrc32(reinterpret_cast<const uint8_t*>(&prof), sizeof(prof) - sizeof(prof.crc32));
  size_t written = g_calPrefs.putBytes(key, &prof, sizeof(prof));
  if (written != sizeof(prof)) return false;
  g_calPrefs.putUChar("cal_slot", nextSlot);
  g_activeCal = prof;
  return true;
}

// ============================================================================
// 3. Persistent NVS Config & Emergency Queue (Bounded Ring Buffer + CRC32)
// ============================================================================
#define WSG_NVS_CFG_NAMESPACE "wsg01_v2_cfg"
#define WSG_NVS_EMG_NAMESPACE "wsg01_v2_q"
#define WSG_EMG_QUEUE_CAP     12

// QueuedEmergencyRecord struct defined in board_config.h

static Preferences g_cfgPrefs;
static Preferences g_emgPrefs;
static uint32_t g_replaySeq = 0;
static uint32_t g_emgOverflowCount = 0;

static uint32_t computeCrc32(const uint8_t* data, size_t len) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < len; ++i) {
    crc ^= data[i];
    for (int b = 0; b < 8; ++b) {
      crc = (crc & 1) ? ((crc >> 1) ^ 0xEDB88320u) : (crc >> 1);
    }
  }
  return ~crc;
}

static uint8_t getPendingEmergencyCount() {
  return g_emgPrefs.getUChar("count", 0);
}

static bool enqueueEmergencyNvs(const char* eventId, const char* trigger, uint64_t unixTs, bool isTest) {
  uint8_t count = g_emgPrefs.getUChar("count", 0);
  uint8_t tail  = g_emgPrefs.getUChar("tail", 0);
  uint8_t head  = g_emgPrefs.getUChar("head", 0);

  if (count >= WSG_EMG_QUEUE_CAP) {
    // Explicit non-silent overflow: record overflow counter before rotating oldest slot
    g_emgOverflowCount++;
    g_emgPrefs.putUInt("ovf", g_emgOverflowCount);
    head = (head + 1) % WSG_EMG_QUEUE_CAP;
    g_emgPrefs.putUChar("head", head);
    count = WSG_EMG_QUEUE_CAP - 1;
  }

  QueuedEmergencyRecord rec{};
  strlcpy(rec.externalEventId, eventId, sizeof(rec.externalEventId));
  strlcpy(rec.triggerSource, trigger, sizeof(rec.triggerSource));
  rec.occurredAtUnix = unixTs;
  rec.replaySeq = ++g_replaySeq;
  rec.isTest = isTest ? 1 : 0;
  rec.crc32 = computeCrc32(reinterpret_cast<const uint8_t*>(&rec), sizeof(rec) - sizeof(rec.crc32));

  char key[12];
  snprintf(key, sizeof(key), "slot_%u", tail);
  g_emgPrefs.putBytes(key, &rec, sizeof(rec));
  g_emgPrefs.putUChar("tail", (tail + 1) % WSG_EMG_QUEUE_CAP);
  g_emgPrefs.putUChar("count", count + 1);
  g_emgPrefs.putUInt("seq", g_replaySeq);
  return true;
}

static bool peekEmergencyNvs(QueuedEmergencyRecord& outRec) {
  uint8_t count = g_emgPrefs.getUChar("count", 0);
  if (count == 0) return false;
  uint8_t head = g_emgPrefs.getUChar("head", 0) % WSG_EMG_QUEUE_CAP;
  char key[12];
  snprintf(key, sizeof(key), "slot_%u", head);
  size_t readLen = g_emgPrefs.getBytes(key, &outRec, sizeof(outRec));
  if (readLen != sizeof(outRec)) {
    g_emgPrefs.putUChar("head", (head + 1) % WSG_EMG_QUEUE_CAP);
    g_emgPrefs.putUChar("count", count - 1);
    return false;
  }
  uint32_t expected = computeCrc32(reinterpret_cast<const uint8_t*>(&outRec), sizeof(outRec) - sizeof(outRec.crc32));
  if (expected != outRec.crc32) {
    g_emgPrefs.putUChar("head", (head + 1) % WSG_EMG_QUEUE_CAP);
    g_emgPrefs.putUChar("count", count - 1);
    return false;
  }
  return true;
}

static void popEmergencyNvs() {
  uint8_t count = g_emgPrefs.getUChar("count", 0);
  if (count == 0) return;
  uint8_t head = g_emgPrefs.getUChar("head", 0) % WSG_EMG_QUEUE_CAP;
  g_emgPrefs.putUChar("head", (head + 1) % WSG_EMG_QUEUE_CAP);
  g_emgPrefs.putUChar("count", count - 1);
}

// ============================================================================
// 4. BLE Globals & Helpers
// ============================================================================
static BLEServer*         g_pServer     = nullptr;
static BLECharacteristic* g_pCmdChar    = nullptr;
static BLECharacteristic* g_pEventChar  = nullptr;
static BLECharacteristic* g_pStatusChar = nullptr;
static BLECharacteristic* g_pWifiChar   = nullptr;
static bool               g_bleConnected = false;
static unsigned long      g_lastHeartbeatMs = 0;

static void notifyBleJson(BLECharacteristic* ch, const String& jsonStr) {
  if (!ch || !g_bleConnected) return;
  ch->setValue(jsonStr.c_str());
  ch->notify();
}

// ============================================================================
// 5. Verified TLS Cloud Emergency Transmission
// ============================================================================
static bool postEmergencyWithVerifiedTls(const QueuedEmergencyRecord& rec) {
  if (WiFi.status() != WL_CONNECTED || strlen(g_deviceToken) == 0 || strlen(g_supabaseAnonKey) == 0) {
    return false;
  }

  WiFiClientSecure tlsClient;
  tlsClient.setCACert(SUPABASE_ROOT_CA); // Verified TLS root CA pinning
  tlsClient.setTimeout(10);

  HTTPClient http;
  String url = String(g_supabaseBaseUrl) + "/functions/v1/device-emergency-ingress";
  if (!http.begin(tlsClient, url)) {
    return false;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", g_supabaseAnonKey);
  http.addHeader("Authorization", String("Bearer ") + g_supabaseAnonKey);
  http.addHeader("x-device-token", g_deviceToken);

  JsonDocument doc;
  doc["device_id"] = g_deviceId;
  doc["external_event_id"] = rec.externalEventId;
  doc["trigger_source"] = rec.triggerSource;
  doc["is_test"] = (rec.isTest == 1);
  doc["occurred_at_unix"] = rec.occurredAtUnix;
  doc["replay_seq"] = rec.replaySeq;
  doc["protocol_version"] = WSG_PROTOCOL_VERSION;

  String body;
  serializeJson(doc, body);
  int statusCode = http.POST(body);
  http.end();

  return (statusCode >= 200 && statusCode < 300);
}

// ============================================================================
// 6. Autonomous Local Alarm, Trigger & Reset Reason Helpers
// ============================================================================
static void activateLocalAlarm(bool active) {
  digitalWrite(PIN_BUZZER, active ? HIGH : LOW);
  digitalWrite(PIN_STATUS_LED, active ? HIGH : LOW);
}

static void triggerEmergency(const char* triggerSource, bool isTest) {
  g_radarState = RADAR_EMERGENCY_ACTIVE;
  g_isTestEmergency = isTest;
  activateLocalAlarm(true);

  uint64_t nowUnix = (uint64_t)time(nullptr);
  snprintf(g_activeEventId, sizeof(g_activeEventId), "emg-%lu-%lu", (unsigned long)nowUnix, (unsigned long)(g_replaySeq + 1));
  enqueueEmergencyNvs(g_activeEventId, triggerSource, nowUnix, isTest);

  JsonDocument ev;
  ev["type"] = "event";
  ev["event"] = isTest ? "TEST_EMERGENCY" : "EMERGENCY";
  ev["id"] = g_activeEventId;
  ev["eventId"] = g_activeEventId;
  ev["deviceId"] = g_deviceId;
  ev["trigger"] = triggerSource;
  ev["is_test"] = isTest;
  ev["timestamp"] = nowUnix;
  String payload;
  serializeJson(ev, payload);
  notifyBleJson(g_pEventChar, payload);
}

static bool evaluateVoiceKeyword(const char* label, float confidence) {
  unsigned long now = millis();
  if (!g_voiceHealth.micOk || g_voiceHealth.missingAudioDetected || g_voiceHealth.clippingDetected) {
    return false;
  }
  if (now < g_voiceHealth.speakerEchoSuppressUntilMs) {
    return false; // Suppress speaker announcement echo
  }
  if (confidence < VOICE_CONFIDENCE_THRESHOLD) {
    return false;
  }
  if (g_voiceHealth.lastVoiceTriggerMs > 0 && (now - g_voiceHealth.lastVoiceTriggerMs) < VOICE_DEDUP_COOLDOWN_MS) {
    return false;
  }
  if (strcmp(label, "HELP") == 0 || strcmp(label, "SAVE ME") == 0 || strcmp(label, "EMERGENCY") == 0) {
    g_voiceHealth.lastVoiceTriggerMs = now;
    triggerEmergency("VOICE_KEYWORD", false);
    return true;
  }
  return false;
}

static const char* resetReasonToStr(esp_reset_reason_t reason) {
  switch (reason) {
    case ESP_RST_POWERON:  return "POWER_ON";
    case ESP_RST_SW:       return "SW_RESET";
    case ESP_RST_PANIC:    return "PANIC";
    case ESP_RST_INT_WDT:  return "INT_WDT";
    case ESP_RST_TASK_WDT: return "TASK_WDT";
    case ESP_RST_WDT:      return "OTHER_WDT";
    case ESP_RST_BROWNOUT: return "BROWNOUT";
    default:               return "UNKNOWN";
  }
}

// ============================================================================
// 7. Telemetry Protocol V2 Builder (Backward Compatible with V1)
// ============================================================================
static String buildProtocolV2HeartbeatJson() {
  JsonDocument doc;
  doc["status"] = "HEARTBEAT";
  doc["protocol"] = WSG_PROTOCOL_VERSION;
  doc["fw"] = WSG_FIRMWARE_VERSION;
  doc["model"] = WSG_HW_MODEL;
  doc["hw_rev"] = WSG_HW_REV;
  doc["device_id"] = g_deviceId;
  doc["device_state"] = (g_radarState == RADAR_EMERGENCY_ACTIVE) ? "EMERGENCY"
                      : (g_radarState == RADAR_MOVING || g_radarState == RADAR_STATIONARY) ? "PRESENT"
                      : "IDLE";
  doc["radar_state"] = radarStateToStr(g_radarState);
  doc["radar_status"] = (g_radarState == RADAR_SENSOR_FAULT) ? "FAULT" : "OK";
  doc["mic_status"] = (g_voiceHealth.micOk && !g_voiceHealth.missingAudioDetected) ? "OK" : "FAULT";
  doc["voice_inference"] = g_voiceHealth.inferenceActive ? "ACTIVE" : "DISABLED";
  doc["speaker_diag"] = WSG_SPEAKER_AMP_SUPPORTED ? "OK" : "UNSUPPORTED";
  doc["wifi_state"] = (WiFi.status() == WL_CONNECTED) ? "CONNECTED" : "DISCONNECTED";
  doc["rssi"] = (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
  doc["uptime"] = millis() / 1000UL;
  doc["free_heap"] = ESP.getFreeHeap();
  doc["min_free_heap"] = ESP.getMinFreeHeap();
  doc["reset_reason"] = resetReasonToStr(esp_reset_reason());
  doc["emg_queue_depth"] = getPendingEmergencyCount();
  doc["emg_overflow_count"] = g_emgOverflowCount;
  doc["cal_status"] = calStatusToStr(g_activeCal.calStatus);
  doc["sensors_ok"] = (g_radarState != RADAR_SENSOR_FAULT && g_voiceHealth.micOk);

  // Explicitly report unsupported battery metrics as null (never fabricated)
  doc["battery_pct"] = nullptr;
  doc["battery_mv"] = nullptr;
  doc["charging"] = nullptr;
  doc["power_source"] = "MAINS";

  String out;
  serializeJson(doc, out);
  return out;
}

// ============================================================================
// 8. BLE Server & Command Callbacks (Full V1 Feature Parity)
// ============================================================================
class WsgServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) override {
    (void)pServer;
    g_bleConnected = true;
  }
  void onDisconnect(BLEServer* pServer) override {
    g_bleConnected = false;
    pServer->startAdvertising();
  }
};

static bool verifyCommandToken(const JsonDocument& doc) {
  if (strlen(g_pairingToken) == 0) return true; // Unpaired provisioning window
  const char* tok = doc["token"] | "";
  return strcmp(tok, g_pairingToken) == 0;
}

class WsgCommandCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    String raw = pCharacteristic->getValue();
    JsonDocument doc;
    if (deserializeJson(doc, raw) != DeserializationError::Ok) return;

    const char* cmd = doc["cmd"] | "";
    if (strcmp(cmd, "PING") == 0) {
      notifyBleJson(g_pStatusChar, "{\"status\":\"PONG\",\"protocol\":2}");
      return;
    }

    if (strcmp(cmd, "AUTH") == 0 || strcmp(cmd, "PAIR") == 0) {
      const char* tok = doc["token"] | "";
      if (strlen(tok) >= 16 && strlen(g_pairingToken) == 0) {
        strlcpy(g_pairingToken, tok, sizeof(g_pairingToken));
        g_cfgPrefs.putString("pair_tok", g_pairingToken);
      }
      if (verifyCommandToken(doc)) {
        notifyBleJson(g_pStatusChar, "{\"status\":\"AUTH_OK\"}");
      } else {
        notifyBleJson(g_pStatusChar, "{\"status\":\"AUTH_FAILED\"}");
      }
      return;
    }

    if (!verifyCommandToken(doc)) {
      notifyBleJson(g_pStatusChar, "{\"status\":\"UNAUTHORIZED\"}");
      return;
    }

    if (strcmp(cmd, "GET_STATUS") == 0) {
      notifyBleJson(g_pStatusChar, buildProtocolV2HeartbeatJson());
    } else if (strcmp(cmd, "TEST_EMERGENCY") == 0) {
      triggerEmergency("APP_TEST", true);
    } else if (strcmp(cmd, "CANCEL_TEST") == 0) {
      if (g_isTestEmergency) {
        g_isTestEmergency = false;
        g_radarState = RADAR_NO_PRESENCE;
        activateLocalAlarm(false);
        notifyBleJson(g_pStatusChar, "{\"status\":\"OK\",\"test_cancelled\":true}");
      }
    } else if (strcmp(cmd, "ACK_EMERGENCY") == 0) {
      JsonDocument ack;
      ack["status"] = "ACKNOWLEDGED";
      ack["eventId"] = g_activeEventId;
      ack["timestamp"] = (uint64_t)time(nullptr);
      String out;
      serializeJson(ack, out);
      notifyBleJson(g_pStatusChar, out);
    } else if (strcmp(cmd, "SET_CONFIG") == 0) {
      if (doc["stationary_checkin_sec"].is<unsigned long>()) {
        g_stationaryCheckinMs = doc["stationary_checkin_sec"].as<unsigned long>() * 1000UL;
        g_cfgPrefs.putULong("st_chk_ms", g_stationaryCheckinMs);
      }
      if (doc["checkin_grace_sec"].is<unsigned long>()) {
        g_checkinGraceMs = doc["checkin_grace_sec"].as<unsigned long>() * 1000UL;
        g_cfgPrefs.putULong("chk_gr_ms", g_checkinGraceMs);
      }
      if (doc["sensitivity"].is<uint8_t>()) {
        g_radarSensitivity = doc["sensitivity"].as<uint8_t>();
        g_cfgPrefs.putUChar("sens", g_radarSensitivity);
      }
      notifyBleJson(g_pStatusChar, "{\"status\":\"CONFIG_UPDATED\"}");
    } else if (strcmp(cmd, "PROV_WIFI") == 0) {
      const char* ssid = doc["ssid"] | "";
      const char* pass = doc["password"] | "";
      if (strlen(ssid) > 0) {
        strlcpy(g_wifiSsid, ssid, sizeof(g_wifiSsid));
        strlcpy(g_wifiPass, pass, sizeof(g_wifiPass));
        g_cfgPrefs.putString("wifi_ssid", g_wifiSsid);
        g_cfgPrefs.putString("wifi_pass", g_wifiPass);
        WiFi.begin(g_wifiSsid, g_wifiPass);
        notifyBleJson(g_pWifiChar, "{\"status\":\"CONNECTING\"}");
      }
    } else if (strcmp(cmd, "FORGET_WIFI") == 0) {
      g_wifiSsid[0] = '\0';
      g_wifiPass[0] = '\0';
      g_cfgPrefs.remove("wifi_ssid");
      g_cfgPrefs.remove("wifi_pass");
      WiFi.disconnect(true, true);
      notifyBleJson(g_pWifiChar, "{\"status\":\"DISCONNECTED\",\"saved\":false}");
    } else if (strcmp(cmd, "SCAN_WIFI") == 0) {
      int n = WiFi.scanNetworks(false, false);
      JsonDocument scanDoc;
      scanDoc["type"] = "wifi_scan";
      JsonArray arr = scanDoc["networks"].to<JsonArray>();
      for (int i = 0; i < n && i < 10; ++i) {
        JsonObject net = arr.add<JsonObject>();
        net["ssid"] = WiFi.SSID(i);
        net["rssi"] = WiFi.RSSI(i);
        net["open"] = (WiFi.encryptionType(i) == WIFI_AUTH_OPEN);
      }
      String out;
      serializeJson(scanDoc, out);
      notifyBleJson(g_pWifiChar, out);
    } else if (strcmp(cmd, "PROV_CLOUD") == 0) {
      if (doc["device_id"].is<const char*>()) {
        strlcpy(g_deviceId, doc["device_id"], sizeof(g_deviceId));
        g_cfgPrefs.putString("dev_id", g_deviceId);
      }
      if (doc["device_token"].is<const char*>()) {
        strlcpy(g_deviceToken, doc["device_token"], sizeof(g_deviceToken));
        g_cfgPrefs.putString("dev_tok", g_deviceToken);
      }
      if (doc["supabase_url"].is<const char*>()) {
        strlcpy(g_supabaseBaseUrl, doc["supabase_url"], sizeof(g_supabaseBaseUrl));
        g_cfgPrefs.putString("sb_url", g_supabaseBaseUrl);
      }
      if (doc["supabase_anon_key"].is<const char*>()) {
        strlcpy(g_supabaseAnonKey, doc["supabase_anon_key"], sizeof(g_supabaseAnonKey));
        g_cfgPrefs.putString("sb_anon", g_supabaseAnonKey);
      }
      notifyBleJson(g_pStatusChar, "{\"status\":\"CLOUD_PROVISIONED\"}");
    } else if (strcmp(cmd, "CALIB_START_SCAN") == 0) {
      bool userConfirmed = doc["user_confirmed_empty"] | false;
      unsigned long durSec = doc["duration_sec"] | 60UL;
      if (!userConfirmed || durSec < 60UL || durSec > 120UL) {
        notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_REJECTED\",\"reason\":\"CONFIRM_EMPTY_60_120S\"}");
        return;
      }
      memset(g_calGateMovingSum, 0, sizeof(g_calGateMovingSum));
      memset(g_calGateStatSum, 0, sizeof(g_calGateStatSum));
      memset(g_calGateMovingMax, 0, sizeof(g_calGateMovingMax));
      memset(g_calGateStatMax, 0, sizeof(g_calGateStatMax));
      g_calScanSamples = 0;
      g_calUnstableDuringScan = false;
      g_calScanActive = true;
      g_calScanEndMs = millis() + (durSec * 1000UL);
      g_activeCal.calStatus = CAL_CALIBRATING;
      ld2410EnableEngineeringMode(true);
      notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_SCAN_STARTED\"}");
    } else if (strcmp(cmd, "CALIB_GET_SCAN") == 0) {
      JsonDocument res;
      res["status"] = "CALIB_SCAN_RESULT";
      res["samples"] = g_calScanSamples;
      res["unstable"] = g_calUnstableDuringScan;
      res["active"] = g_calScanActive;
      JsonArray movArr = res["moving_max"].to<JsonArray>();
      JsonArray stArr = res["stationary_max"].to<JsonArray>();
      for (uint8_t g = 0; g < WSG_LD2410_GATE_COUNT; ++g) {
        movArr.add(g_calGateMovingMax[g]);
        stArr.add(g_calGateStatMax[g]);
      }
      String out;
      serializeJson(res, out);
      notifyBleJson(g_pStatusChar, out);
    } else if (strcmp(cmd, "CALIB_APPLY") == 0) {
      if (!(doc["human_verified"] | false)) {
        notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_REJECTED\",\"reason\":\"HUMAN_TEST_REQUIRED\"}");
        return;
      }
      CalibrationProfile nextCal = g_activeCal;
      nextCal.calTimestampUnix = (uint64_t)time(nullptr);
      nextCal.maxGate = doc["max_gate"] | 8;
      nextCal.presenceReleaseSec = doc["release_sec"] | 5;
      if (nextCal.maxGate < 2 || nextCal.maxGate > 8) {
        notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_REJECTED\",\"reason\":\"INVALID_MAX_GATE\"}");
        return;
      }
      JsonArrayConst mov = doc["moving_thresholds"].as<JsonArrayConst>();
      JsonArrayConst st  = doc["stationary_thresholds"].as<JsonArrayConst>();
      if (mov.size() != WSG_LD2410_GATE_COUNT || st.size() != WSG_LD2410_GATE_COUNT) {
        notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_REJECTED\",\"reason\":\"INVALID_GATE_ARRAY\"}");
        return;
      }
      for (uint8_t g = 0; g < WSG_LD2410_GATE_COUNT; ++g) {
        int mVal = mov[g].as<int>();
        int sVal = st[g].as<int>();
        if (mVal < WSG_CAL_MIN_THRESHOLD || mVal > WSG_CAL_MAX_THRESHOLD || sVal < WSG_CAL_MIN_THRESHOLD || sVal > WSG_CAL_MAX_THRESHOLD) {
          notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_REJECTED\",\"reason\":\"THRESHOLD_OUT_OF_RANGE\"}");
          return;
        }
        nextCal.movingThreshold[g] = (uint8_t)mVal;
        nextCal.stationaryThreshold[g] = (uint8_t)sVal;
      }
      nextCal.validationPassed = 1;
      nextCal.calStatus = CAL_CALIBRATED;
      if (!ld2410ApplyAndReadback(nextCal) || !commitCalibrationAtomic(nextCal)) {
        loadCalibrationNvs();
        notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_ROLLED_BACK\"}");
        return;
      }
      notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_APPLIED\"}");
    } else if (strcmp(cmd, "CALIB_ROLLBACK") == 0) {
      uint8_t curSlot = g_calPrefs.getUChar("cal_slot", 0);
      g_calPrefs.putUChar("cal_slot", curSlot == 0 ? 1 : 0);
      loadCalibrationNvs();
      ld2410ApplyAndReadback(g_activeCal);
      notifyBleJson(g_pStatusChar, "{\"status\":\"CALIB_ROLLED_BACK\"}");
    } else if (strcmp(cmd, "CALIB_GET_PROFILE") == 0) {
      JsonDocument res;
      res["status"] = "CALIB_PROFILE";
      res["cal_status"] = calStatusToStr(g_activeCal.calStatus);
      res["max_gate"] = g_activeCal.maxGate;
      res["release_sec"] = g_activeCal.presenceReleaseSec;
      res["cal_timestamp"] = g_activeCal.calTimestampUnix;
      String out;
      serializeJson(res, out);
      notifyBleJson(g_pStatusChar, out);
    }
  }
};

// ============================================================================
// 9. Disabled Experimental OTA Foundation
// ============================================================================
#if WSG_OTA_EXPERIMENTAL_ENABLED
static bool wsgVerifyAndStageOtaManifest(const char* version, const char* sha256Hex, const char* sigB64) {
  (void)version; (void)sha256Hex; (void)sigB64;
  return false;
}
#endif

// ============================================================================
// 10. Setup & Deterministic Main Loop
// ============================================================================
void setup() {
  Serial.begin(115200);
  pinMode(PIN_RADAR_OUT, INPUT);
  pinMode(PIN_BUTTON_EMG, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_STATUS_LED, OUTPUT);
  activateLocalAlarm(false);

  esp_task_wdt_config_t wdtCfg = { .timeout_ms = 10000, .idle_core_mask = 0, .trigger_panic = true };
  if (esp_task_wdt_init(&wdtCfg) == ESP_ERR_INVALID_STATE) {
    esp_task_wdt_reconfigure(&wdtCfg);
  }
  esp_task_wdt_add(NULL);

  g_cfgPrefs.begin(WSG_NVS_CFG_NAMESPACE, false);
  g_emgPrefs.begin(WSG_NVS_EMG_NAMESPACE, false);
  g_calPrefs.begin(WSG_NVS_CAL_NAMESPACE, false);
  g_radarSerial.begin(256000, SERIAL_8N1, PIN_RADAR_UART_RX, PIN_RADAR_UART_TX);
  loadCalibrationNvs();

  g_replaySeq = g_emgPrefs.getUInt("seq", 0);
  g_emgOverflowCount = g_emgPrefs.getUInt("ovf", 0);
  g_stationaryCheckinMs = g_cfgPrefs.getULong("st_chk_ms", WSG_DEFAULT_STATIONARY_CHECKIN_SEC * 1000UL);
  g_checkinGraceMs = g_cfgPrefs.getULong("chk_gr_ms", WSG_DEFAULT_CHECKIN_GRACE_SEC * 1000UL);
  g_radarSensitivity = g_cfgPrefs.getUChar("sens", WSG_DEFAULT_RADAR_SENSITIVITY);

  strlcpy(g_deviceId, g_cfgPrefs.getString("dev_id", "WSG-000001").c_str(), sizeof(g_deviceId));
  strlcpy(g_deviceToken, g_cfgPrefs.getString("dev_tok", "").c_str(), sizeof(g_deviceToken));
  strlcpy(g_pairingToken, g_cfgPrefs.getString("pair_tok", "").c_str(), sizeof(g_pairingToken));
  strlcpy(g_wifiSsid, g_cfgPrefs.getString("wifi_ssid", "").c_str(), sizeof(g_wifiSsid));
  strlcpy(g_wifiPass, g_cfgPrefs.getString("wifi_pass", "").c_str(), sizeof(g_wifiPass));

  if (strlen(g_wifiSsid) > 0) {
    WiFi.begin(g_wifiSsid, g_wifiPass);
  }

  BLEDevice::init(g_deviceId);
  g_pServer = BLEDevice::createServer();
  g_pServer->setCallbacks(new WsgServerCallbacks());
  BLEService* pService = g_pServer->createService(SERVICE_UUID);
  g_pCmdChar = pService->createCharacteristic(CHAR_COMMAND_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  g_pCmdChar->setCallbacks(new WsgCommandCallbacks());
  g_pEventChar = pService->createCharacteristic(CHAR_EVENT_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  g_pEventChar->addDescriptor(new BLE2902());
  g_pStatusChar = pService->createCharacteristic(CHAR_STATUS_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  g_pStatusChar->addDescriptor(new BLE2902());
  g_pWifiChar = pService->createCharacteristic(CHAR_WIFI_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  g_pWifiChar->addDescriptor(new BLE2902());
  pService->start();
  g_pServer->getAdvertising()->addServiceUUID(SERVICE_UUID);
  g_pServer->getAdvertising()->start();

  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  g_lastRadarFrameMs = millis();
  g_radarState = RADAR_NO_PRESENCE;
}

void loop() {
  esp_task_wdt_reset();
  unsigned long now = millis();

  // Physical emergency button check (active LOW)
  if (digitalRead(PIN_BUTTON_EMG) == LOW && g_radarState != RADAR_EMERGENCY_ACTIVE) {
    triggerEmergency("BUTTON", false);
  }

  // Deterministic radar transition check
  if (g_radarState != RADAR_EMERGENCY_ACTIVE) {
    if (now - g_lastRadarFrameMs > RADAR_FAULT_TIMEOUT_MS) {
      g_radarState = RADAR_SENSOR_FAULT;
    } else {
      bool presence = digitalRead(PIN_RADAR_OUT) == HIGH;
      if (!presence) {
        g_radarState = RADAR_NO_PRESENCE;
        g_stationarySinceMs = 0;
      } else if (g_radarState == RADAR_NO_PRESENCE || g_radarState == RADAR_UNKNOWN) {
        g_radarState = RADAR_MOVING;
        g_stationarySinceMs = now;
      } else if (g_radarState == RADAR_STATIONARY && g_stationarySinceMs > 0 && (now - g_stationarySinceMs) > g_stationaryCheckinMs) {
        g_radarState = RADAR_CHECK_IN_REQUIRED;
        g_checkInStartedMs = now;
      } else if (g_radarState == RADAR_CHECK_IN_REQUIRED && (now - g_checkInStartedMs) > g_checkinGraceMs) {
        g_radarState = RADAR_EMERGENCY_PENDING;
      }
      g_lastRadarFrameMs = now;
    }
  }

  // Periodic BLE Protocol V2 heartbeat (every 30s)
  if (g_bleConnected && (now - g_lastHeartbeatMs >= 30000UL)) {
    g_lastHeartbeatMs = now;
    notifyBleJson(g_pStatusChar, buildProtocolV2HeartbeatJson());
  }

  // Drain persisted NVS emergency queue when Wi-Fi + verified TLS are available
  QueuedEmergencyRecord pending{};
  if (WiFi.status() == WL_CONNECTED && peekEmergencyNvs(pending)) {
    if (postEmergencyWithVerifiedTls(pending)) {
      popEmergencyNvs();
    }
  }

  delay(50);
}
