#include "ai_client.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ca_bundle.h"
#include "secrets.h"

#ifndef OPENROUTER_API_KEY
#define OPENROUTER_API_KEY ""
#endif

#ifndef LLM_API_KEY
#define LLM_API_KEY ""
#endif

#ifndef LLM_API_URL
#define LLM_API_URL ""
#endif

#ifndef LLM_MODEL
#define LLM_MODEL ""
#endif

namespace ai {
namespace {

const char *kSystemPrompt =
    "You control a smart desk lamp for a university student. It has three physical filters "
    "that can each be in or out of the light path: diffuser (less glare), ND (dimmer / glare "
    "shield), warm/CTO (less blue light). The gateway fine-tunes brightness with PWM to reach "
    "target_lux multiplied by the user's saved brightness_pref_pct for this activity. "
    "Recommend the lighting for the situation below. Keep target_lux between 200 and 750 and "
    "target_cct between 2700 and 6500. Keep target_lux independent of brightness_pref_pct so "
    "the gateway does not double-count preference; use feedback history (newest first) to adapt "
    "filters and glare control. The gateway enforces the warm filter from 20:00 to 06:00, and "
    "you may enable warm earlier when ambient light is cool or eye comfort benefits. Reply with "
    "JSON only: {\"target_lux\": int, \"target_cct\": int, \"filters\": [diffuser, nd, warm] as "
    "0 or 1, \"reason\": \"concise explanation under 70 chars\"}.";

String buildSituation(const Context &c) {
  JsonDocument doc;
  doc["activity"] = app::modeName(c.mode);
  doc["trigger"] = ai_logic::aiTriggerName(c.trigger);
  doc["hour"] = c.hour;
  doc["minute"] = c.minute;
  doc["time_synced"] = c.timeSynced;
  doc["desk_lux"] = static_cast<int>(lroundf(c.lux));
  if (c.cct > 0) doc["desk_cct"] = c.cct;
  if (c.distOk) doc["user_distance_mm"] = c.distMm;
  doc["user_present"] = c.presence;
  JsonArray f = doc["current_filters"].to<JsonArray>();
  for (bool on : c.filters) f.add(on ? 1 : 0);
  if (c.filterManual != 0) doc["manual_filter_mask"] = c.filterManual;
  doc["current_pwm"] = c.pwm;
  doc["current_target_lux"] = static_cast<int>(lroundf(c.currentTargetLux));
  doc["base_target_lux"] = static_cast<int>(lroundf(c.baseTargetLux));
  doc["brightness_pref_pct"] = c.prefPct;

  JsonArray fb = doc["feedback"].to<JsonArray>();
  for (int i = 0; i < c.feedbackCount; i++) {
    const auto &entry = c.feedback[i];
    if (entry.value == 0) continue;
    JsonObject item = fb.add<JsonObject>();
    char hm[6];
    if (ai_logic::formatLocalHm(entry.epoch, cfg::kUtcOffsetSec, hm)) {
      item["t"] = hm;
    }
    item["v"] = entry.value > 0 ? "too_bright" : "too_dim";
  }

  String s;
  serializeJson(doc, s);
  return s;
}

void setError(Result &res, const char *msg) {
  ai_logic::sanitizeText(msg, res.error, sizeof(res.error));
}

bool resolvedProvider(char *urlOut, size_t urlOutSize, const char *&apiKeyOut) {
  return ai_logic::resolveAiProviderConfig(cfg::kAiEndpoint, OPENROUTER_API_KEY, LLM_API_URL,
                                           LLM_API_KEY, urlOut, urlOutSize, &apiKeyOut);
}

const char *resolvedModel() {
  return (LLM_MODEL[0] != '\0') ? LLM_MODEL : cfg::kAiModel;
}

String buildRequestBody(const char *model, const String &situation, bool includeResponseFormat,
                        bool includeMaxTokens, bool includeReasoning) {
  JsonDocument req;
  req["model"] = model;
  req["stream"] = false;
  req["messages"][0]["role"] = "system";
  req["messages"][0]["content"] = kSystemPrompt;
  req["messages"][1]["role"] = "user";
  req["messages"][1]["content"] = String("Situation: ") + situation;
  if (includeMaxTokens) {
    req["max_tokens"] = cfg::kAiMaxTokens;
  }
  if (includeResponseFormat) {
    req["response_format"]["type"] = "json_object";
  }
  if (includeReasoning) {
    // OpenRouter reasoning models (e.g. deepseek-v4.1-flash) consume max_tokens on thinking
    // unless reasoning is disabled, which also keeps latency ~1-2 s.
    req["reasoning"]["enabled"] = false;
  }
  String body;
  serializeJson(req, body);
  return body;
}

bool postChatCompletions(const char *url, const char *apiKey, const String &body, int &codeOut,
                         String &payloadOut, String &errOut) {
  // Declare transports before HTTPClient so HTTPClient is destroyed first and ~HTTPClient()
  // never dereferences a destroyed transport pointer.
  WiFiClient plain;
  WiFiClientSecure tls;
  HTTPClient http;
  bool begun = false;
  if (ai_logic::isHttpsUrl(url)) {
#if defined(ALLOW_INSECURE_TLS)
    tls.setInsecure();  // development only: build with -DALLOW_INSECURE_TLS
#else
    ca::useBuiltin(tls);
#endif
    begun = http.begin(tls, url);
  } else {
    begun = http.begin(plain, url);
  }
  if (!begun) {
    codeOut = 0;
    return false;
  }

  http.setTimeout(15000);
  http.addHeader("Content-Type", "application/json");
  if (apiKey && apiKey[0] != '\0') {
    http.addHeader("Authorization", String("Bearer ") + apiKey);
  }
  if (ai_logic::isOpenRouterUrl(url)) {
    http.addHeader("HTTP-Referer", cfg::kAiAppUrl);
    http.addHeader("X-Title", cfg::kAiAppTitle);
  }

  codeOut = http.POST(body);
  if (codeOut == 200) {
    payloadOut = http.getString();
  } else if (codeOut > 0) {
    payloadOut = http.getString().substring(0, 160);
  } else {
    errOut = http.errorToString(codeOut);
  }
  http.end();
  return true;
}

String extractMessageText(JsonObject msg) {
  if (msg["content"].is<const char *>()) {
    return String(msg["content"].as<const char *>());
  }
  if (msg["content"].is<JsonArray>()) {
    String combined;
    for (JsonVariant item : msg["content"].as<JsonArray>()) {
      if (!item.is<JsonObject>()) continue;
      JsonObject part = item.as<JsonObject>();
      if (part["thought"] | false) continue;
      const char *type = part["type"] | "text";
      if (strcmp(type, "text") != 0 && strcmp(type, "output_text") != 0) continue;
      const char *text = part["text"];
      if (text) combined += text;
    }
    return combined;
  }
  return "";
}

}  // namespace

bool enabled() {
  char url[192];
  const char *apiKey = "";
  const bool ok = resolvedProvider(url, sizeof(url), apiKey);
  if (!ok && ai_logic::hasNonWhitespace(LLM_API_KEY) && !ai_logic::hasNonWhitespace(LLM_API_URL)) {
    static bool warnedLegacyKey = false;
    if (!warnedLegacyKey) {
      warnedLegacyKey = true;
      Serial.println("[ai] LLM_API_KEY ignored without LLM_API_URL: set OPENROUTER_API_KEY for "
                     "OpenRouter or set LLM_API_URL for another provider");
    }
  }
  return ok;
}

Result requestProfile(const Context &ctx) {
  Result res;
  char url[192];
  const char *apiKey = "";
  if (!resolvedProvider(url, sizeof(url), apiKey)) {
    setError(res, "no API key");
    return res;
  }

  const char *model = resolvedModel();
  const String situation = buildSituation(ctx);
  const uint32_t t0 = millis();

  const bool useOpenRouter = ai_logic::isOpenRouterUrl(url);
  int code = 0;
  String payload;
  String netErr;
  if (!postChatCompletions(url, apiKey, buildRequestBody(model, situation, true, true, useOpenRouter),
                           code, payload, netErr)) {
    setError(res, "TLS init failed");
    return res;
  }

  // Some OpenAI-compatible providers/models reject response_format, reasoning, or max_tokens with HTTP 400.
  if (code == 400) {
    const bool dropMaxTokens = payload.indexOf("max_tokens") >= 0;
    payload = "";
    netErr = "";
    if (!postChatCompletions(url, apiKey,
                             buildRequestBody(model, situation, false, !dropMaxTokens, false),
                             code, payload, netErr)) {
      res.latencyMs = millis() - t0;
      setError(res, "TLS init failed");
      return res;
    }
  }
  res.latencyMs = millis() - t0;

  if (code != 200) {
    if (code <= 0) {
      setError(res, code == HTTPC_ERROR_READ_TIMEOUT ? "timeout" : "network error");
      Serial.printf("[ai] network error %d (%s)\n", code, netErr.c_str());
    } else if (code == 402) {
      setError(res, "HTTP 402 credits");
      Serial.printf("[ai] HTTP 402 %s\n", payload.c_str());
    } else {
      char buf[24];
      snprintf(buf, sizeof(buf), "HTTP %d", code);
      setError(res, buf);
      Serial.printf("[ai] HTTP %d %s\n", code, payload.c_str());
    }
    return res;
  }

  JsonDocument resp;
  if (deserializeJson(resp, payload)) {
    setError(res, "bad response JSON");
    return res;
  }

  if (!resp["error"].isNull()) {
    const char *errMsg = resp["error"]["message"] | "provider error";
    setError(res, errMsg);
    Serial.printf("[ai] provider error: %s\n", errMsg);
    return res;
  }

  JsonObject msg = resp["choices"][0]["message"];
  if (msg.isNull()) {
    setError(res, "empty response");
    return res;
  }

  const String text = extractMessageText(msg);
  if (text.length() == 0) {
    if (msg["refusal"].is<const char *>()) {
      setError(res, "model refused");
    } else {
      setError(res, "empty response");
    }
    return res;
  }

  size_t objStart = 0;
  size_t objEnd = 0;
  if (!ai_logic::extractJsonObject(text.c_str(), text.length(), objStart, objEnd)) {
    setError(res, "missing JSON object");
    return res;
  }

  JsonDocument ans;
  if (deserializeJson(ans, text.c_str() + objStart, objEnd - objStart)) {
    setError(res, "bad model JSON");
    return res;
  }
  if (!ans["target_lux"].is<float>() || !ans["filters"].is<JsonArray>()) {
    setError(res, "incomplete JSON");
    return res;
  }

  res.profile.targetLux = ans["target_lux"].as<float>();
  if (!isfinite(res.profile.targetLux)) {
    setError(res, "invalid target_lux");
    return res;
  }
  res.profile.targetCct = ans["target_cct"] | 4000;
  JsonArray f = ans["filters"];
  if (f.size() != 3) {
    setError(res, "invalid filters array");
    return res;
  }
  for (int i = 0; i < 3; i++) {
    if (f[i].is<bool>()) {
      res.profile.filters[i] = f[i].as<bool>();
    } else if (f[i].is<int>()) {
      const int filter = f[i].as<int>();
      if (filter != 0 && filter != 1) {
        setError(res, "invalid filter value");
        return res;
      }
      res.profile.filters[i] = filter == 1;
    } else {
      setError(res, "invalid filter type");
      return res;
    }
  }
  res.profile.fromAi = true;
  ai_logic::sanitizeText(ans["reason"] | "", res.profile.reason, sizeof(res.profile.reason));
  res.ok = true;
  Serial.printf("[ai] %s %u ms -> %.0f lux, %u K, filters %d%d%d, %s\n", model,
                static_cast<unsigned>(res.latencyMs), res.profile.targetLux,
                res.profile.targetCct, res.profile.filters[0], res.profile.filters[1],
                res.profile.filters[2], res.profile.reason);
  return res;
}

}  // namespace ai
