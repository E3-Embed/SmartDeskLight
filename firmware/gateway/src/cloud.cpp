#include "cloud.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_system.h>
#include <string.h>
#include <time.h>

#include "ai_client.h"
#include "alert_outbox.h"
#include "app.h"
#include "ca_bundle.h"
#include "lamp.h"
#include "ring_buffer.h"
#include "secrets.h"

namespace cloud {
namespace {

WiFiClientSecure tls;
PubSubClient mqtt(tls);
RingBuffer<app::TelemetryRecord, cfg::kBufferSlots> backlog;  // readings waiting for the cloud
alert_outbox::AlertOutbox<cfg::kAlertBacklogSlots, cfg::kAlertTextMax> alertOutbox;
alert_outbox::Cooldown discordCooldown;
bool discordConfigured = false;

uint32_t lastWifiTryMs = 0;
uint32_t lastMqttTryMs = 0;
uint32_t lastStateMs = 0;
uint32_t lastGwTelemetryMs = 0;
uint32_t lastPresenceMs = 0;
uint32_t lastPresenceSig = 0;
uint32_t nextAiAllowedMs = 0;
bool aiHasRun = false;
bool aiInitialDone = false;
ai_logic::AiBackoff aiBackoff;
uint32_t lastNtpRetryMs = 0;
bool timeConfigured = false;
bool wasOnline = false;
uint32_t offlineSinceMs = 0;
bool gwTelemetryDue = true;  // publish gateway health as soon as MQTT comes up
bool presenceDue = true;     // republish node presence (retained) on every connect
uint32_t wifiRetries = 0;    // WiFi.reconnect() calls
uint32_t mqttFails = 0;      // TLS or MQTT connect attempts that failed

// ---------------------------------------------------------------- dashboard commands
// Filter test payloads on @msg/sdl/cmd: {"filter":"nd","enabled":true} or {"filter":"auto"}.
void onMqttMessage(char *topic, byte *payload, unsigned int length) {
  JsonDocument doc;
  if (deserializeJson(doc, reinterpret_cast<const char *>(payload), length)) return;

  app::ControlEvent ev{};
  const char *filter = doc["filter"];
  if (filter) {
    if (!strcmp(filter, "auto")) {
      ev.type = app::EventType::AutoFilters;
    } else {
      if (!doc["enabled"].is<bool>()) return;
      if (!strcmp(filter, "diffuser")) ev.filter = lamp::kDiffuser;
      else if (!strcmp(filter, "nd")) ev.filter = lamp::kNd;
      else if (!strcmp(filter, "warm")) ev.filter = lamp::kWarm;
      else return;
      ev.type = app::EventType::SetFilter;
      ev.filterIn = doc["enabled"].as<bool>();
    }
    xQueueSend(app::qControl, &ev, 0);
    return;
  }
  const char *mode = doc["mode"];
  if (mode && app::modeFromString(mode, ev.mode)) {
    ev.type = app::EventType::SetMode;
    xQueueSend(app::qControl, &ev, 0);
  }
  const char *fb = doc["feedback"];
  if (fb) {
    if (!strcmp(fb, "reset")) {
      ev.type = app::EventType::ResetPreference;
      xQueueSend(app::qControl, &ev, 0);
    } else {
      ev.type = app::EventType::Feedback;
      ev.feedback = !strcmp(fb, "too_bright") ? 1 : (!strcmp(fb, "too_dim") ? -1 : 0);
      if (ev.feedback != 0) xQueueSend(app::qControl, &ev, 0);
    }
  }
  const char *aiCmd = doc["ai"];
  if (aiCmd) {
    if (!strcmp(aiCmd, "refresh")) {
      app::StateLock lock;
      if (ai::enabled() && app::state.ai.autoEnabled) {
        app::requestAiProfileLocked(ai_logic::AiTrigger::Manual, 0);
      }
    } else if (!strcmp(aiCmd, "auto") || !strcmp(aiCmd, "off")) {
      ev.type = app::EventType::SetAiAuto;
      ev.aiAuto = !strcmp(aiCmd, "auto");
      xQueueSend(app::qControl, &ev, 0);
    }
  }
}

// ---------------------------------------------------------------- connections
// Every TLS endpoint (EMQX 8883, Google, Discord) is verified against the built-in
// CA bundle, and chain verification compares the certificate's validity dates with
// the system clock. Until NTP has set that clock, every handshake fails with
// "certificate is not yet valid", so nothing may connect before the time is real.
bool timeValid() { return app::nowEpoch() != 0; }  // same threshold the rest of the app uses

bool ensureTime() {
  if (timeValid()) return true;
  if (!timeConfigured) {
    configTime(cfg::kUtcOffsetSec, 0, cfg::kNtpServer1, cfg::kNtpServer2, cfg::kNtpServer3);
    timeConfigured = true;
    lastNtpRetryMs = millis();
    Serial.printf("[cloud] waiting for NTP (%s) before TLS...\n", cfg::kNtpServer1);
  } else if (millis() - lastNtpRetryMs > 60000) {
    // SNTP never landed (blocked UDP/123, dead DNS): arm it again instead of failing forever.
    configTime(cfg::kUtcOffsetSec, 0, cfg::kNtpServer1, cfg::kNtpServer2, cfg::kNtpServer3);
    lastNtpRetryMs = millis();
    Serial.println("[cloud] NTP still not synced, re-arming");
  }
  return false;
}

bool ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    xEventGroupSetBits(app::events, app::kBitWifiUp);
    return true;
  }
  xEventGroupClearBits(app::events, app::kBitWifiUp | app::kBitMqttUp);
  if (millis() - lastWifiTryMs > 10000) {
    lastWifiTryMs = millis();
    Serial.println("[cloud] Wi-Fi reconnecting...");
    wifiRetries++;
    WiFi.reconnect();
  }
  return false;
}

bool ensureMqtt() {
  if (mqtt.connected()) return true;
  xEventGroupClearBits(app::events, app::kBitMqttUp);
  if (millis() - lastMqttTryMs < 5000) return false;
  lastMqttTryMs = millis();

  // E5: the broker is authenticated by the CA bundle chain check. The TLS session is
  // opened before any credential is sent, so the token never reaches an unverified peer.
  if (!tls.connected()) {
    if (!tls.connect(cfg::kMqttHost, cfg::kMqttPort)) {
      mqttFails++;
      Serial.printf("[cloud] TLS connect to the broker failed (clock=%lld)\n",
                    static_cast<long long>(time(nullptr)));
      return false;
    }
  }

  // EMQX: client id = cfg::kDeviceName, username/password come from secrets.h (the macros
  // keep their NETPIE names). Two sessions with the same client id kick each other off.
  // The Last Will is retained: when the gateway disappears without a clean DISCONNECT
  // (power cut, crash, radio gone past the 30 s keepalive), EMQX publishes "offline"
  // for us and every subscriber sees it.
  if (!mqtt.connect(cfg::kDeviceName, NETPIE_TOKEN, NETPIE_SECRET, cfg::kTopicStatus, 1, true,
                    "offline")) {
    mqttFails++;
    Serial.printf("[cloud] MQTTS connect failed, state %d\n", mqtt.state());
    return false;
  }
  // Retained too, so replacing the will's value is atomic from a subscriber's view.
  if (!mqtt.publish(cfg::kTopicStatus, "online", true)) {
    Serial.println("[cloud] status publish failed");
  }
  mqtt.subscribe(cfg::kTopicCmd);
  xEventGroupSetBits(app::events, app::kBitMqttUp);
  gwTelemetryDue = true;  // report the fresh link immediately, then on the normal cadence
  presenceDue = true;     // the retained presence map must reflect this session, not the last
  Serial.printf("[cloud] MQTTS connected to %s\n", cfg::kMqttHost);
  return true;
}

// ---------------------------------------------------------------- publishing
bool publishReading(const app::TelemetryRecord &rec) {
  JsonDocument doc;
  char nodeName[8];
  snprintf(nodeName, sizeof(nodeName), "N%u", rec.pkt.node_id);
  doc["node_id"] = nodeName;
  doc["seq"] = rec.pkt.seq;
  if (rec.epoch) doc["ts"] = rec.epoch;  // wall clock when the gateway received it
  doc["node_ms"] = rec.pkt.ts_ms;
  doc["lux"] = rec.pkt.lux;
  doc["r"] = rec.pkt.r;
  doc["g"] = rec.pkt.g;
  doc["b"] = rec.pkt.b;
  doc["c"] = rec.pkt.c;
  doc["cct"] = rec.pkt.cct;

  char payload[256];
  size_t n = serializeJson(doc, payload, sizeof(payload));
  // One readings topic for every node; node_id in the payload separates them, so a
  // dashboard subscribes once instead of once per node.
  return mqtt.publish(cfg::kTopicSensorTelemetry, reinterpret_cast<const uint8_t *>(payload), n);
}

// Which local sensor sees someone, for the dashboard's presence line.
const char *presenceSourceName(uint8_t src) {
  const bool pir = (src & app::kPresencePir) != 0;
  const bool tof = (src & app::kPresenceToF) != 0;
  if (pir && tof) return "pir+tof";
  if (pir) return "pir";
  if (tof) return "tof";
  return "none";
}

// Average power over the time that mode was active, from the integrated energy. 0 means
// "this mode has not run yet", which is honest for a fresh boot.
float averagePowerMw(float wh, uint32_t ms) {
  return ms ? wh * 3600000.0f / static_cast<float>(ms) : 0.0f;
}

void fillAiFields(JsonObject d, const app::State &s) {
  d["ai"] = s.profile.fromAi ? 1 : 0;
  d["ai_auto"] = s.ai.autoEnabled ? 1 : 0;
  d["ai_status"] = ai_logic::aiStatusName(s.ai.status);
  d["ai_reason"] = s.ai.reason;
  d["ai_error"] = s.ai.lastError;
  d["ai_ts"] = s.ai.updatedEpoch;
  d["ai_ms"] = s.ai.latencyMs;
  d["ai_base_lux"] = s.ai.baseLux;
  d["pref_pct"] = s.prefPct;
  d["ai_suggestions"] = s.ai.suggestions;
  d["ai_accepted"] = s.ai.accepted;
  d["ai_adjusted"] = s.ai.adjusted;
}

// Full snapshot for dashboards, every kStatePeriodMs: what the lamp is doing plus the last
// value seen from every node. Flat JSON — this used to be a NETPIE shadow document, but on a
// self-hosted broker there is no shadow store to wrap it in.
void publishState() {
  JsonDocument doc;
  JsonObject d = doc.to<JsonObject>();
  d["device"] = cfg::kDeviceName;
  // Gateway clock (epoch seconds) so history can be placed on a trusted axis;
  // 0 until NTP has landed.
  d["ts"] = app::nowEpoch();
  {
    app::StateLock lock;
    const auto &s = app::state;
    uint32_t now = millis();
    for (const auto &n : s.nodes) {
      if (!n.used) continue;
      char key[24];
      if (n.received > 0) {  // telemetry age only makes sense once telemetry has arrived
        snprintf(key, sizeof(key), "n%u_lux", n.id);   d[key] = n.lux;
        snprintf(key, sizeof(key), "n%u_cct", n.id);   d[key] = n.cct;
        snprintf(key, sizeof(key), "n%u_age_s", n.id); d[key] = (now - n.lastSeenMs) / 1000;
        snprintf(key, sizeof(key), "n%u_rx", n.id);    d[key] = n.received;
        snprintf(key, sizeof(key), "n%u_seq", n.id);   d[key] = n.lastSeq;
      }
      if (n.sysSeen) {  // health heartbeat from the node itself
        snprintf(key, sizeof(key), "n%u_up_s", n.id);      d[key] = n.uptimeS;
        snprintf(key, sizeof(key), "n%u_heap", n.id);      d[key] = n.freeHeap;
        snprintf(key, sizeof(key), "n%u_temp_c", n.id);    d[key] = n.tempCdeg / 10.0f;
        snprintf(key, sizeof(key), "n%u_sys_age_s", n.id); d[key] = (now - n.lastSysMs) / 1000;
      }
    }
    d["dist_mm"] = s.local.distOk ? s.local.distMm : 0;
    d["dist_ok"] = s.local.distOk ? 1 : 0;
    d["tof_ok"] = s.local.tofOk ? 1 : 0;
    d["presence"] = s.local.presence ? 1 : 0;
    d["presence_src"] = presenceSourceName(s.local.presenceSrc);
    d["lamp_mW"] = s.local.powerMw;
    d["bus_V"] = s.local.busV;
    d["current_mA"] = s.local.currentMa;
    d["ina_ok"] = s.local.inaOk ? 1 : 0;
    d["energy_Wh"] = s.local.energyWh;
    d["energy_reading_Wh"] = s.local.modeEnergyWh[0];
    d["energy_coding_Wh"] = s.local.modeEnergyWh[1];
    d["energy_drawing_Wh"] = s.local.modeEnergyWh[2];
    d["power_reading_mW"] = averagePowerMw(s.local.modeEnergyWh[0], s.local.modeMs[0]);
    d["power_coding_mW"] = averagePowerMw(s.local.modeEnergyWh[1], s.local.modeMs[1]);
    d["power_drawing_mW"] = averagePowerMw(s.local.modeEnergyWh[2], s.local.modeMs[2]);
    d["diffuser"] = s.lamp.filters[0] ? 1 : 0;
    d["nd"] = s.lamp.filters[1] ? 1 : 0;
    d["warm"] = s.lamp.filters[2] ? 1 : 0;
    d["filter_ready"] = s.lamp.filterReady;
    d["filter_manual"] = s.lamp.filterManual;
    d["pwm"] = s.lamp.pwm;
    d["safe"] = s.lamp.safe ? 1 : 0;
    d["away"] = s.lamp.away ? 1 : 0;
    d["sensor_ready"] = s.lamp.sensorReady ? 1 : 0;
    d["sensor_offline"] = s.lamp.sensorOffline ? 1 : 0;
    d["mode"] = app::modeName(s.mode);
    d["target_lux"] = s.profile.targetLux;
    d["target_cct"] = s.profile.targetCct;
    fillAiFields(d, s);
  }
  d["buffered"] = backlog.size();
  d["dropped"] = backlog.dropped();
  d["heap"] = ESP.getFreeHeap();
  d["uptime_s"] = millis() / 1000;

  char payload[3072];  // kMaxNodes entries with health keys; must stay <= mqtt buffer size
  size_t n = serializeJson(doc, payload, sizeof(payload));
  if (n > 0 && n < sizeof(payload)) {
    mqtt.publish(cfg::kTopicState, reinterpret_cast<const uint8_t *>(payload), n);
  }
}

// Which kind of reset brought the firmware back — the first thing to look at after a mystery reboot.
const char *resetReasonName(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON: return "poweron";
    case ESP_RST_EXT: return "external";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "panic";
    case ESP_RST_INT_WDT: return "int_wdt";
    case ESP_RST_TASK_WDT: return "task_wdt";
    case ESP_RST_WDT: return "wdt";
    case ESP_RST_DEEPSLEEP: return "deepsleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO: return "sdio";
    default: return "unknown";
  }
}

// Gateway health on its own topic, every kGwTelemetryPeriodMs. Keys stay flat so a dashboard
// or a log pipeline can pick them up without nesting. "uptime_s" resetting to a small number
// is how a dashboard spots a reboot; "reset" says why.
void publishGatewayTelemetry() {
  JsonDocument doc;
  doc["device"] = cfg::kDeviceName;
  doc["uptime_s"] = millis() / 1000;
  doc["wifi_up"] = WiFi.status() == WL_CONNECTED ? 1 : 0;
  doc["wifi_code"] = static_cast<int>(WiFi.status());  // WL_* enum, for the status table
  doc["rssi"] = WiFi.RSSI();
  doc["wifi_ch"] = WiFi.channel();
  doc["ip"] = WiFi.localIP().toString();
  doc["wifi_retries"] = wifiRetries;
  doc["mqtt_fails"] = mqttFails;
  doc["ntp"] = timeValid() ? 1 : 0;
  doc["time"] = app::nowEpoch();
  doc["heap"] = ESP.getFreeHeap();
  doc["heap_min"] = ESP.getMinFreeHeap();
  doc["temp_c"] = temperatureRead();
  doc["reset"] = resetReasonName(esp_reset_reason());
  {
    app::StateLock lock;
    int nodes = 0;
    for (const auto &n : app::state.nodes) {
      if (n.used) nodes++;
    }
    doc["nodes"] = nodes;
    doc["mode"] = app::modeName(app::state.mode);
    doc["safe"] = app::state.lamp.safe ? 1 : 0;
    doc["away"] = app::state.lamp.away ? 1 : 0;
    doc["sensor_ready"] = app::state.lamp.sensorReady ? 1 : 0;
    doc["sensor_offline"] = app::state.lamp.sensorOffline ? 1 : 0;
    doc["pwm"] = app::state.lamp.pwm;
    doc["target_lux"] = app::state.profile.targetLux;
    doc["target_cct"] = app::state.profile.targetCct;
    fillAiFields(doc.as<JsonObject>(), app::state);
    doc["diffuser"] = app::state.lamp.filters[0] ? 1 : 0;
    doc["nd"] = app::state.lamp.filters[1] ? 1 : 0;
    doc["warm"] = app::state.lamp.filters[2] ? 1 : 0;
    doc["filter_ready"] = app::state.lamp.filterReady;
    doc["filter_manual"] = app::state.lamp.filterManual;

    // Live local sensors on the 2 s topic too: presence and power should not wait for the
    // 10 s state snapshot. The dashboard prefers these when they are newer.
    const auto &l = app::state.local;
    doc["dist_mm"] = l.distOk ? l.distMm : 0;
    doc["dist_ok"] = l.distOk ? 1 : 0;
    doc["tof_ok"] = l.tofOk ? 1 : 0;
    doc["presence"] = l.presence ? 1 : 0;
    doc["presence_src"] = presenceSourceName(l.presenceSrc);
    doc["lamp_mW"] = l.powerMw;
    doc["bus_V"] = l.busV;
    doc["current_mA"] = l.currentMa;
    doc["ina_ok"] = l.inaOk ? 1 : 0;
    doc["energy_Wh"] = l.energyWh;
  }
  doc["buffered"] = backlog.size();
  doc["dropped"] = backlog.dropped();

  char payload[1536];
  size_t n = serializeJson(doc, payload, sizeof(payload));
  if (n == 0 || n >= sizeof(payload) ||
      !mqtt.publish(cfg::kTopicGwTelemetry, reinterpret_cast<const uint8_t *>(payload), n)) {
    Serial.println("[cloud] gateway telemetry publish failed");
  }
}

// Sensor-node board health, republished for the node that has no Wi-Fi stack of its own.
// This topic carries health keys only; measured values are on @msg/sdl/sensor/telemetry,
// so a consumer never has to guess whether a payload is a reading or a heartbeat.
void publishNodeHealth(const app::NodeSysRecord &rec) {
  JsonDocument doc;
  char nodeName[8];
  snprintf(nodeName, sizeof(nodeName), "N%u", rec.pkt.node_id);
  doc["node_id"] = nodeName;
  doc["seq"] = rec.pkt.seq;
  if (rec.epoch) doc["ts"] = rec.epoch;  // wall clock when the gateway received it
  doc["node_ms"] = rec.pkt.ts_ms;
  doc["uptime_s"] = rec.pkt.uptime_s;
  doc["heap"] = rec.pkt.free_heap;
  doc["heap_min"] = rec.pkt.min_free_heap;
  doc["wifi_ch"] = rec.pkt.channel;
  doc["reset"] = resetReasonName(static_cast<esp_reset_reason_t>(rec.pkt.reset_reason));
  doc["temp_c"] = rec.pkt.temp_cdeg / 10.0f;
  doc["tx_acked"] = rec.pkt.tx_acked;
  doc["tx_attempts"] = rec.pkt.tx_attempts;

  char payload[320];
  size_t n = serializeJson(doc, payload, sizeof(payload));
  if (!mqtt.publish(cfg::kTopicSensorHealth, reinterpret_cast<const uint8_t *>(payload), n)) {
    Serial.println("[cloud] node health publish failed");
  }
}

// Sensor presence, inferred from ESP-NOW traffic because the nodes have no MQTT session of
// their own. A node is online while heartbeats or readings keep arriving; the thresholds are
// the same ones the status LED uses, so the light and the broker never disagree.
bool nodeOnline(const app::NodeState &n, uint32_t now) {
  return (n.sysSeen && now - n.lastSysMs < cfg::kNodeStaleMs) ||
         (n.received > 0 && now - n.lastSeenMs < cfg::kNodeStaleMs);
}

// One bit per table slot for "known", one bit per slot at +16 for "online". Slots are stable
// for the lifetime of a boot, so comparing signatures catches every transition.
static_assert(cfg::kMaxNodes <= 16, "presence signature packs two bitsets into 32 bits");

uint32_t presenceSignature() {
  app::StateLock lock;
  const uint32_t now = millis();
  uint32_t sig = 0;
  int slot = 0;
  for (const auto &n : app::state.nodes) {
    if (n.used) {
      sig |= 1UL << slot;
      if (nodeOnline(n, now)) sig |= 1UL << (slot + 16);
    }
    ++slot;
  }
  return sig;
}

// Retained, so a dashboard that subscribes later still sees who is online right away.
void publishSensorStatus() {
  JsonDocument doc;
  doc["ts"] = app::nowEpoch();  // 0 until NTP; lets consumers age the map after a gateway outage
  {
    app::StateLock lock;
    const uint32_t now = millis();
    for (const auto &n : app::state.nodes) {
      if (!n.used) continue;
      char key[8];
      snprintf(key, sizeof(key), "N%u", n.id);
      doc[key] = nodeOnline(n, now) ? "online" : "offline";
    }
  }
  char payload[256];
  const size_t len = serializeJson(doc, payload, sizeof(payload));
  if (!mqtt.publish(cfg::kTopicSensorStatus, reinterpret_cast<const uint8_t *>(payload), len,
                    true)) {
    Serial.println("[cloud] sensor status publish failed");
  }
}

// Sends what is waiting, oldest first. Stops at the first failure so order is kept.
void flushBacklog(int maxItems) {
  app::TelemetryRecord rec;
  while (maxItems-- > 0 && backlog.peek(rec)) {
    if (!publishReading(rec)) return;
    backlog.pop();
  }
}

// ---------------------------------------------------------------- alerts
bool sendDiscord(const char *text, int &codeOut, uint32_t &retryAfterMsOut) {
  codeOut = 0;
  retryAfterMsOut = cfg::kDiscordRetryMs;
  if (!discordConfigured) return false;
  WiFiClientSecure client;
#if defined(ALLOW_INSECURE_TLS)
  client.setInsecure();  // development only: build with -DALLOW_INSECURE_TLS
#else
  ca::useBuiltin(client);  // Discord's chain is publicly trusted
#endif
  client.setHandshakeTimeout(5);

  HTTPClient http;
  if (!http.begin(client, DISCORD_WEBHOOK)) return false;
  http.setConnectTimeout(5000);
  http.setTimeout(5000);
  const char *hdrs[] = {"Retry-After"};
  http.collectHeaders(hdrs, 1);
  http.addHeader("Content-Type", "application/json");
  JsonDocument doc;
  doc["content"] = String("**SmartDeskLight** · ") + text;
  String body;
  serializeJson(doc, body);
  codeOut = http.POST(body);
  if (codeOut == 429) {
    retryAfterMsOut = alert_outbox::parseRetryAfterMs(
        http.header("Retry-After").c_str(), cfg::kDiscordRetryMs, cfg::kDiscordMinIntervalMs,
        cfg::kDiscordRetryMaxMs);
  }
  http.end();
  return alert_outbox::isDiscordSuccessHttp(codeOut);
}

void handleAlerts(bool httpUp, bool mqttUp) {
  const uint32_t now = millis();
  app::Alert a;
  while (xQueueReceive(app::qAlerts, &a, 0) == pdTRUE) {
    alertOutbox.push(a.text, now, true, discordConfigured);
  }
  alertOutbox.pruneExpired(now, cfg::kAlertMaxAgeMs);

  if (mqttUp) {
    size_t idx = alertOutbox.nextMqttIndex();
    while (idx < cfg::kAlertBacklogSlots) {
      const auto *entry = alertOutbox.at(idx);
      if (!entry || !mqtt.publish(cfg::kTopicAlert, entry->text)) break;
      alertOutbox.markMqttSent(idx);
      idx = alertOutbox.nextMqttIndex();
    }
  }

  const bool discordReady = discordCooldown.isReady(now);
  if (httpUp && discordConfigured && discordReady) {
    const size_t idx = alertOutbox.nextDiscordIndex();
    const auto *entry = alertOutbox.at(idx);
    if (entry != nullptr) {
      int httpCode = 0;
      uint32_t retryAfterMs = cfg::kDiscordRetryMs;
      const bool ok = sendDiscord(entry->text, httpCode, retryAfterMs);
      const uint32_t doneMs = millis();
      if (ok) {
        alertOutbox.markDiscordSent(idx);
        discordCooldown.arm(doneMs, cfg::kDiscordMinIntervalMs);
      } else {
        const bool retryable = alert_outbox::isDiscordRetryableHttp(httpCode);
        const bool willRetry =
            alertOutbox.markDiscordFailed(idx, retryable, cfg::kDiscordMaxAttempts);
        if (willRetry) {
          const uint32_t waitMs = (httpCode == 429) ? retryAfterMs : cfg::kDiscordRetryMs;
          discordCooldown.arm(doneMs, waitMs);
          Serial.printf("[cloud] Discord HTTP %d, retrying in %lu ms\n", httpCode,
                        static_cast<unsigned long>(waitMs));
        } else {
          discordCooldown.arm(doneMs, cfg::kDiscordMinIntervalMs);
          Serial.printf("[cloud] Discord HTTP %d, alert dropped (%s)\n", httpCode,
                        retryable ? "max retries" : "permanent");
        }
      }
    }
  }
}

// ---------------------------------------------------------------- AI
void maybeRunAi(bool online) {
  if (!online) return;

  const uint32_t now = millis();
  const bool requested = (xEventGroupGetBits(app::events) & app::kBitAiRequest) != 0;
  ai::Context ctx{};
  {
    app::StateLock lock;
    auto &s = app::state;
    if (!s.ai.autoEnabled) {
      if (requested) {
        xEventGroupClearBits(app::events, app::kBitAiRequest);
        s.ai.pendingTriggerMask = 0;
        s.ai.requestNotBeforeMs = 0;
      }
      return;
    }
    if (!s.lamp.sensorReady || s.lamp.safe || s.lamp.away) return;
    if (requested && s.ai.requestNotBeforeMs != 0 &&
        static_cast<int32_t>(now - s.ai.requestNotBeforeMs) < 0) {
      return;
    }
    if (!requested && aiHasRun && static_cast<int32_t>(now - nextAiAllowedMs) < 0) {
      return;
    }

    xEventGroupClearBits(app::events, app::kBitAiRequest);
    const ai_logic::AiTrigger trigger =
        requested ? s.ai.latestTrigger
                  : (aiInitialDone ? ai_logic::AiTrigger::Periodic : ai_logic::AiTrigger::Startup);
    s.ai.pendingTriggerMask = 0;
    s.ai.requestNotBeforeMs = 0;
    s.ai.status = ai_logic::AiStatus::Thinking;
    s.ai.lastError[0] = '\0';

    for (const auto &n : s.nodes) {
      if (n.used && n.id == cfg::kPrimaryNodeId) {
        ctx.lux = n.lux;
        ctx.cct = n.cct;
      }
    }
    ctx.distMm = s.local.distMm;
    ctx.distOk = s.local.distOk;
    ctx.presence = !s.lamp.away;
    ctx.mode = s.mode;
    for (int i = 0; i < 3; i++) ctx.filters[i] = s.lamp.filters[i];
    ctx.filterManual = s.lamp.filterManual;
    ctx.pwm = s.lamp.pwm;
    ctx.currentTargetLux = s.profile.targetLux;
    ctx.baseTargetLux = s.ai.baseLux;
    ctx.prefPct = s.prefPct;
    ctx.trigger = trigger;
    const auto &fbLog = s.modeFeedback[static_cast<unsigned>(s.mode)];
    ctx.feedbackCount = fbLog.count;
    memcpy(ctx.feedback, fbLog.entries, sizeof(ctx.feedback));
  }
  app::requestTelemetryNow();

  time_t t = time(nullptr);
  struct tm local;
  localtime_r(&t, &local);
  ctx.timeSynced = app::nowEpoch() != 0;
  ctx.hour = ctx.timeSynced ? local.tm_hour : 12;
  ctx.minute = ctx.timeSynced ? local.tm_min : 0;

  const ai::Result res = ai::requestProfile(ctx);
  app::ControlEvent ev{};
  ev.type = app::EventType::NewProfile;
  ev.mode = ctx.mode;
  bool sendEvent = false;
  {
    app::StateLock lock;
    if (app::state.mode == ctx.mode && app::state.ai.autoEnabled) {
      sendEvent = true;
      const uint32_t doneMs = millis();
      aiHasRun = true;
      app::state.ai.latencyMs = res.latencyMs;
      if (res.ok) {
        aiBackoff.onSuccess();
        aiInitialDone = true;
        nextAiAllowedMs = doneMs + cfg::kAiPeriodMs;
        app::state.ai.status = ai_logic::AiStatus::Active;
        app::state.ai.updatedEpoch = app::nowEpoch();
        app::state.ai.lastError[0] = '\0';
        strncpy(app::state.ai.reason, res.profile.reason, sizeof(app::state.ai.reason) - 1);
        app::state.ai.reason[sizeof(app::state.ai.reason) - 1] = '\0';
        ev.profile = res.profile;
        ev.aiErrorFallback = false;
      } else {
        aiBackoff.onError();
        nextAiAllowedMs = doneMs + aiBackoff.nextRetryDelayMs(cfg::kAiPeriodMs, cfg::kAiRetryMinMs);
        app::state.ai.status = ai_logic::AiStatus::Error;
        strncpy(app::state.ai.lastError, res.error, sizeof(app::state.ai.lastError) - 1);
        app::state.ai.lastError[sizeof(app::state.ai.lastError) - 1] = '\0';
        const bool fallback = aiBackoff.shouldFallbackToRules(app::state.profile.fromAi);
        if (fallback) app::state.ai.reason[0] = '\0';
        ev.profile.fromAi = false;
        ev.aiErrorFallback = fallback;
        Serial.printf("[ai] unavailable (%s)%s\n", res.error,
                      fallback ? ", switching to rule-based profile" : ", keeping AI profile");
      }
    }
  }
  if (sendEvent) {
    xQueueSend(app::qControl, &ev, pdMS_TO_TICKS(100));
    app::requestTelemetryNow();
  }
}

void aiTask(void *) {
  // Keep the first request pending until Wi-Fi, time and sensor data are ready.
  app::requestAiProfile(ai_logic::AiTrigger::Startup, 0);
  for (;;) {
    maybeRunAi((xEventGroupGetBits(app::events) & app::kBitWifiUp) && timeValid());
    vTaskDelay(pdMS_TO_TICKS(200));
  }
}

void updateOnlineState(bool online) {
  if (online == wasOnline) return;
  if (online) {
    uint32_t downS = offlineSinceMs ? (millis() - offlineSinceMs) / 1000 : 0;
    if (offlineSinceMs) {
      app::raiseAlert("Cloud link restored after %u s, sending %u buffered readings",
                      static_cast<unsigned>(downS), static_cast<unsigned>(backlog.size()));
    }
  } else {
    offlineSinceMs = millis();
    Serial.println("[cloud] offline: buffering readings");
  }
  wasOnline = online;
  app::StateLock lock;
  app::state.cloudUp = online;
}

}  // namespace

void task(void *) {
  // E5: verify every endpoint against the CA bundle embedded in the firmware.
  // The EMQX certificate is issued by NPMplus/ACME; Google /
  // Discord use public roots too, so no PEM and no leaf fingerprint are needed.
#if defined(ALLOW_INSECURE_TLS)
  tls.setInsecure();
  Serial.println("[cloud] WARNING: ALLOW_INSECURE_TLS set, MQTT TLS without certificate check");
#else
  ca::useBuiltin(tls);
#endif
  tls.setHandshakeTimeout(10);
  mqtt.setServer(cfg::kMqttHost, cfg::kMqttPort);
  mqtt.setCallback(onMqttMessage);
  mqtt.setBufferSize(4096);  // must exceed the largest payload (the gw/state snapshot) plus header
  mqtt.setKeepAlive(cfg::kMqttKeepAliveSec);
  mqtt.setSocketTimeout(5);
  discordConfigured = alert_outbox::isValidDiscordWebhookUrl(DISCORD_WEBHOOK);
  if (DISCORD_WEBHOOK[0] != '\0' && !discordConfigured) {
    Serial.println("[cloud] DISCORD_WEBHOOK must start with https://, Discord alerts disabled");
  }
  if (ai::enabled() &&
      xTaskCreatePinnedToCore(aiTask, "lighting-ai", 14336, nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("[ai] Could not start worker, using rule-based profile");
  }

  for (;;) {
    bool wifiUp = ensureWifi();
    bool tlsReady = wifiUp && ensureTime();  // chain checks need a real clock
    bool mqttUp = tlsReady && ensureMqtt();
    updateOnlineState(mqttUp);
    if (mqttUp) mqtt.loop();

    // New readings from the nodes: publish now, or keep them for later.
    app::TelemetryRecord rec;
    while (xQueueReceive(app::qCloud, &rec, 0) == pdTRUE) {
      if (!(mqttUp && backlog.empty() && publishReading(rec))) backlog.push(rec);
    }
    if (mqttUp && !backlog.empty()) flushBacklog(10);  // a few per pass, keep MQTT responsive

    // Node heartbeats: publish the freshest ones on @msg/sdl/sensor/health and drop the rest.
    // If MQTT is down the queued ones are stale by the time it returns, and
    // @msg/sdl/gw/state carries the latest health values anyway.
    app::NodeSysRecord srec;
    while (xQueueReceive(app::qCloudSys, &srec, 0) == pdTRUE) {
      if (mqttUp) publishNodeHealth(srec);
    }

    // Node presence, retained on @msg/sdl/sensor/status: republish on any transition,
    // after a reconnect, and periodically so "ts" stays fresh.
    if (mqttUp) {
      const uint32_t sig = presenceSignature();
      if (presenceDue || sig != lastPresenceSig ||
          millis() - lastPresenceMs >= cfg::kPresencePeriodMs) {
        publishSensorStatus();
        lastPresenceSig = sig;
        lastPresenceMs = millis();
        presenceDue = false;
      }
    }

    if (mqttUp && millis() - lastStateMs > cfg::kStatePeriodMs) {
      lastStateMs = millis();
      publishState();
    }

    if (mqttUp && (xEventGroupGetBits(app::events) & app::kBitTelemetryDue) &&
        millis() - lastGwTelemetryMs >= 250) {
      xEventGroupClearBits(app::events, app::kBitTelemetryDue);
      gwTelemetryDue = true;
    }

    if (mqttUp && (gwTelemetryDue || millis() - lastGwTelemetryMs >= cfg::kGwTelemetryPeriodMs)) {
      gwTelemetryDue = false;
      lastGwTelemetryMs = millis();
      publishGatewayTelemetry();
    }

    handleAlerts(wifiUp && tlsReady, mqttUp);

    {
      app::StateLock lock;
      app::state.bufferedReadings = backlog.size();
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

}  // namespace cloud
