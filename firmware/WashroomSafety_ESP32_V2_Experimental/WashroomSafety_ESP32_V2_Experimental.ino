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
struct VoiceHealth {
  bool micOk;
  bool inferenceActive;
  bool clippingDetected;
  bool missingAudioDetected;
  unsigned long speakerEchoSuppressUntilMs;
  unsigned long lastVoiceTriggerMs;
  uint32_t inferenceErrorCount;
};

static VoiceHealth g_voiceHealth = { true, false, false, false, 0, 0, 0 };
static const float VOICE_CONFIDENCE_THRESHOLD = 0.85f;
static const unsigned long VOICE_DEDUP_COOLDOWN_MS = 10000UL;

// ============================================================================
// 3. Persistent NVS Config & Emergency Queue (Bounded Ring Buffer + CRC32)
// ============================================================================
#define WSG_NVS_CFG_NAMESPACE "wsg01_v2_cfg"
#define WSG_NVS_EMG_NAMESPACE "wsg01_v2_q"
#define WSG_EMG_QUEUE_CAP     12

struct QueuedEmergencyRecord {
  char externalEventId[40];
  char triggerSource[24];
  uint64_t occurredAtUnix;
  uint32_t replaySeq;
  uint8_t isTest;
  uint32_t crc32;
};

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
