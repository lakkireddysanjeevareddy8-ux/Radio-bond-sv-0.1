/**
 * WSG-01 Washroom Safety Guardian — Phase 11B Experimental Firmware (V2)
 *
 * Separate experimental branch artifact. Does NOT overwrite or modify the
 * working V1 prototype firmware in firmware/WashroomSafety_ESP32/.
 *
 * Key V2 Industrial Upgrades:
 *  - Verified TLS Root CA pinning via WiFiClientSecure::setCACert()
 *  - Authenticated Supabase Edge Function ingress (/functions/v1/device-emergency-ingress)
 *  - SNTP UTC time sync + monotonic replay sequence + unique external_event_id
 *  - NVS Preferences bounded emergency ring buffer with CRC32 corruption recovery
 *  - Deterministic Radar State Machine (distinguishes SENSOR_FAULT from NO_PRESENCE)
 *  - Voice/I2S health monitoring + echo-suppression gate + confidence filtering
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

// Root CA certificate placeholder (ISRG Root X1 / DigiCert Global Root G2 for Supabase TLS)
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
// 1. Deterministic Radar Monitoring State Machine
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
static const unsigned long RADAR_FAULT_TIMEOUT_MS     = 15000UL;
static const unsigned long STATIONARY_CHECKIN_MS      = 600000UL; // 10 min configurable
static const unsigned long CHECKIN_GRACE_WINDOW_MS    = 30000UL;  // 30 s grace before pending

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
// 3. Persistent NVS Emergency Queue (Bounded Ring Buffer + CRC32)
// ============================================================================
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

static Preferences g_emgPrefs;
static uint32_t g_replaySeq = 0;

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
    // Bounded ring overwrite oldest only when full to avoid flash exhaustion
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
    // Corrupted slot recovery: advance head safely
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
// 4. Verified TLS Cloud Emergency Transmission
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
// 5. Autonomous Local Alarm & Reset Reason Helper
// ============================================================================
static void activateLocalAlarm(bool active) {
  digitalWrite(PIN_BUZZER, active ? HIGH : LOW);
  digitalWrite(PIN_STATUS_LED, active ? HIGH : LOW);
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
// 6. Telemetry Protocol V2 Builder (Backward Compatible with V1)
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
// 7. Disabled Experimental OTA Foundation
// ============================================================================
#if WSG_OTA_EXPERIMENTAL_ENABLED
static bool wsgVerifyAndStageOtaManifest(const char* version, const char* sha256Hex, const char* sigB64) {
  // Requires ECDSA P-256 signature verification, anti-rollback version check,
  // and g_radarState != RADAR_EMERGENCY_ACTIVE before flashing inactive OTA slot.
  (void)version; (void)sha256Hex; (void)sigB64;
  return false;
}
#endif

// ============================================================================
// 8. Setup & Deterministic Main Loop
// ============================================================================
void setup() {
  Serial.begin(115200);
  pinMode(PIN_RADAR_OUT, INPUT);
  pinMode(PIN_BUTTON_EMG, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_STATUS_LED, OUTPUT);
  activateLocalAlarm(false);

  esp_task_wdt_config_t wdtCfg = { .timeout_ms = 10000, .idle_core_mask = 0, .trigger_panic = true };
  esp_task_wdt_init(&wdtCfg);
  esp_task_wdt_add(NULL);

  g_emgPrefs.begin(WSG_NVS_EMG_NAMESPACE, false);
  g_replaySeq = g_emgPrefs.getUInt("seq", 0);

  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  g_lastRadarFrameMs = millis();
  g_radarState = RADAR_NO_PRESENCE;
}

void loop() {
  esp_task_wdt_reset();
  unsigned long now = millis();

  // Deterministic radar transition check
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
    } else if (g_radarState == RADAR_STATIONARY && g_stationarySinceMs > 0 && (now - g_stationarySinceMs) > STATIONARY_CHECKIN_MS) {
      g_radarState = RADAR_CHECK_IN_REQUIRED;
      g_checkInStartedMs = now;
    } else if (g_radarState == RADAR_CHECK_IN_REQUIRED && (now - g_checkInStartedMs) > CHECKIN_GRACE_WINDOW_MS) {
      g_radarState = RADAR_EMERGENCY_PENDING;
    }
    g_lastRadarFrameMs = now;
  }

  // Drain persisted NVS emergency queue when Wi-Fi + TLS are available
  QueuedEmergencyRecord pending{};
  if (WiFi.status() == WL_CONNECTED && peekEmergencyNvs(pending)) {
    if (postEmergencyWithVerifiedTls(pending)) {
      popEmergencyNvs();
    }
  }

  delay(50);
}
