#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "ai_logic.h"
#include "alert_outbox.h"
#include "config.h"

namespace {

void testStatusAndTriggerNames() {
  assert(strcmp(ai_logic::aiStatusName(ai_logic::AiStatus::Disabled), "disabled") == 0);
  assert(strcmp(ai_logic::aiStatusName(ai_logic::AiStatus::Paused), "paused") == 0);
  assert(strcmp(ai_logic::aiStatusName(ai_logic::AiStatus::Waiting), "waiting") == 0);
  assert(strcmp(ai_logic::aiStatusName(ai_logic::AiStatus::Thinking), "thinking") == 0);
  assert(strcmp(ai_logic::aiStatusName(ai_logic::AiStatus::Active), "active") == 0);
  assert(strcmp(ai_logic::aiStatusName(ai_logic::AiStatus::Error), "error") == 0);

  assert(strcmp(ai_logic::aiTriggerName(ai_logic::AiTrigger::Startup), "startup") == 0);
  assert(strcmp(ai_logic::aiTriggerName(ai_logic::AiTrigger::Mode), "mode") == 0);
  assert(strcmp(ai_logic::aiTriggerName(ai_logic::AiTrigger::Feedback), "feedback") == 0);
  assert(strcmp(ai_logic::aiTriggerName(ai_logic::AiTrigger::Periodic), "periodic") == 0);
  assert(strcmp(ai_logic::aiTriggerName(ai_logic::AiTrigger::Manual), "manual") == 0);
  assert(strcmp(ai_logic::aiTriggerName(ai_logic::AiTrigger::Return), "return") == 0);
}

void testSanitizeText() {
  char buf[24];
  ai_logic::sanitizeText("  hello\n\tworld\x07!  ", buf, sizeof(buf));
  assert(strcmp(buf, "hello world!") == 0);

  ai_logic::sanitizeText("   \r\n\t ", buf, sizeof(buf));
  assert(strcmp(buf, "") == 0);

  ai_logic::sanitizeText(nullptr, buf, sizeof(buf));
  assert(strcmp(buf, "") == 0);

  char tiny[6];
  ai_logic::sanitizeText("Evening reading profile", tiny, sizeof(tiny));
  assert(strcmp(tiny, "Eveni") == 0);
}

void testExtractJsonObject() {
  size_t start = 0;
  size_t end = 0;

  const char *plain = "{\"target_lux\":450,\"filters\":[1,0,0]}";
  assert(ai_logic::extractJsonObject(plain, strlen(plain), start, end));
  assert(start == 0 && end == strlen(plain));

  const char *fenced = "```json\n  {\"target_lux\":320,\"reason\":\"a {braced} note\"}  \n```";
  assert(ai_logic::extractJsonObject(fenced, strlen(fenced), start, end));
  assert(strncmp(fenced + start, "{\"target_lux\":320,\"reason\":\"a {braced} note\"}",
                 end - start) == 0);

  const char *escapedQuote = "Here: {\"reason\":\"say \\\"hi\\\" } ok\",\"filters\":[1,1,0]} trailing";
  assert(ai_logic::extractJsonObject(escapedQuote, strlen(escapedQuote), start, end));
  assert(strncmp(escapedQuote + start, "{\"reason\":\"say \\\"hi\\\" } ok\",\"filters\":[1,1,0]}",
                 end - start) == 0);

  const char *withThink =
      "<think>Considering {lux: 400} before deciding.</think>\n"
      "```json\n{\"target_lux\":410,\"filters\":[1,0,0],\"reason\":\"after think\"}\n```";
  assert(ai_logic::extractJsonObject(withThink, strlen(withThink), start, end));
  assert(strncmp(withThink + start,
                 "{\"target_lux\":410,\"filters\":[1,0,0],\"reason\":\"after think\"}",
                 end - start) == 0);

  const char *unclosed = "{\"target_lux\":450";
  assert(!ai_logic::extractJsonObject(unclosed, strlen(unclosed), start, end));
  const char *noBraces = "no json here";
  assert(!ai_logic::extractJsonObject(noBraces, strlen(noBraces), start, end));
  assert(!ai_logic::extractJsonObject(nullptr, 0, start, end));
}

void testUrlAndConfigHelpers() {
  char url[192];
  assert(ai_logic::resolveChatCompletionsUrl("https://api.openai.com/v1", url, sizeof(url)));
  assert(strcmp(url, "https://api.openai.com/v1/chat/completions") == 0);

  assert(ai_logic::resolveChatCompletionsUrl("  https://openrouter.ai/api/v1/  ", url, sizeof(url)));
  assert(strcmp(url, "https://openrouter.ai/api/v1/chat/completions") == 0);

  assert(ai_logic::resolveChatCompletionsUrl(
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", url,
      sizeof(url)));
  assert(strcmp(url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions") ==
         0);

  assert(ai_logic::resolveChatCompletionsUrl("http://192.168.1.50:11434/v1/", url, sizeof(url)));
  assert(strcmp(url, "http://192.168.1.50:11434/v1/chat/completions") == 0);

  assert(!ai_logic::resolveChatCompletionsUrl("ftp://example.com/v1", url, sizeof(url)));
  assert(!ai_logic::resolveChatCompletionsUrl("https://", url, sizeof(url)));
  assert(!ai_logic::resolveChatCompletionsUrl("https://api.openai.com/v1", url, 16));

  assert(ai_logic::isAiConfigured("https://api.openai.com/v1/chat/completions", "sk-test"));
  assert(!ai_logic::isAiConfigured("https://api.openai.com/v1/chat/completions", ""));
  assert(ai_logic::isAiConfigured("http://192.168.1.50:11434/v1/chat/completions", ""));
  assert(!ai_logic::isAiConfigured("", "sk-test"));

  assert(ai_logic::isOpenRouterUrl("https://openrouter.ai/api/v1/chat/completions"));
  assert(ai_logic::isOpenRouterUrl("http://openrouter.ai/api/v1/chat/completions"));
  assert(ai_logic::isOpenRouterUrl("https://www.openrouter.ai/api/v1/chat/completions"));
  assert(!ai_logic::isOpenRouterUrl("https://api.openai.com/v1/chat/completions"));
  assert(!ai_logic::isOpenRouterUrl(""));
  assert(!ai_logic::isOpenRouterUrl(nullptr));

  // Legacy secrets.h (LLM_API_KEY only, no LLM_API_URL, no OPENROUTER_API_KEY) must NOT leak
  // a Gemini key to OpenRouter.
  const char *resolvedKey = nullptr;
  assert(!ai_logic::resolveAiProviderConfig(cfg::kAiEndpoint, "", "", "AIzaLegacyGeminiKey", url,
                                            sizeof(url), &resolvedKey));
  assert(strcmp(resolvedKey, "") == 0);

  // OpenRouter default requires OPENROUTER_API_KEY.
  assert(ai_logic::resolveAiProviderConfig(cfg::kAiEndpoint, "sk-or-v1-test", "",
                                           "AIzaLegacyGeminiKey", url, sizeof(url), &resolvedKey));
  assert(strcmp(url, cfg::kAiEndpoint) == 0);
  assert(strcmp(resolvedKey, "sk-or-v1-test") == 0);

  // Explicit LLM_API_URL uses LLM_API_KEY (e.g. Gemini OpenAI-compatible or OpenAI).
  assert(ai_logic::resolveAiProviderConfig(
      cfg::kAiEndpoint, "sk-or-v1-test",
      "https://generativelanguage.googleapis.com/v1beta/openai", "AIzaExplicitKey", url,
      sizeof(url), &resolvedKey));
  assert(strcmp(url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions") ==
         0);
  assert(strcmp(resolvedKey, "AIzaExplicitKey") == 0);

  // Explicit OpenRouter URL can fall back to OPENROUTER_API_KEY if LLM_API_KEY is empty.
  assert(ai_logic::resolveAiProviderConfig(cfg::kAiEndpoint, "sk-or-v1-test",
                                           "https://openrouter.ai/api/v1", "", url, sizeof(url),
                                           &resolvedKey));
  assert(strcmp(url, "https://openrouter.ai/api/v1/chat/completions") == 0);
  assert(strcmp(resolvedKey, "sk-or-v1-test") == 0);

  // Local LAN HTTP endpoint works without any API key.
  assert(ai_logic::resolveAiProviderConfig(cfg::kAiEndpoint, "", "http://192.168.1.50:11434/v1",
                                           "", url, sizeof(url), &resolvedKey));
  assert(strcmp(url, "http://192.168.1.50:11434/v1/chat/completions") == 0);
  assert(strcmp(resolvedKey, "") == 0);
}

void testFeedbackLogAndTime() {
  ai_logic::FeedbackLog<cfg::kFeedbackHistory> logs[3];

  logs[0].push(1, 1730300000UL);
  logs[0].push(-1, 1730300060UL);
  logs[0].push(1, 1730300120UL);
  logs[0].push(1, 1730300180UL);
  logs[0].push(-1, 1730300240UL);
  logs[0].push(1, 1730300300UL);  // pushes out oldest entry (cap = 5)

  assert(logs[0].count == 5);
  assert(logs[0].entries[0].value == 1 && logs[0].entries[0].epoch == 1730300300UL);
  assert(logs[0].entries[4].value == -1 && logs[0].entries[4].epoch == 1730300060UL);
  assert(logs[1].count == 0);  // per-mode isolation

  logs[0].clear();
  assert(logs[0].count == 0);
  assert(logs[0].entries[0].value == 0);

  char hm[6];
  assert(!ai_logic::formatLocalHm(0, cfg::kUtcOffsetSec, hm));
  assert(hm[0] == '\0');

  // 2024-10-30 14:40:00 UTC + 07:00 = 21:40 local
  assert(ai_logic::formatLocalHm(1730299200UL, cfg::kUtcOffsetSec, hm));
  assert(strcmp(hm, "21:40") == 0);
}

void testPreferenceAndActiveProfile() {
  constexpr float kMinScale = cfg::kMinTargetLux / cfg::kMaxTargetLux;
  constexpr float kMaxScale = cfg::kMaxTargetLux / cfg::kMinTargetLux;

  float scale = 1.0f;
  scale = ai_logic::adjustedBrightnessScale(scale, 1, cfg::kFeedbackStep, kMinScale, kMaxScale);
  assert(ai_logic::preferencePercent(scale) == -15);
  assert(fabsf(ai_logic::scaledTargetLux(500.0f, scale, cfg::kMinTargetLux, cfg::kMaxTargetLux) -
               425.0f) < 0.01f);

  scale = 1.0f;
  assert(ai_logic::preferencePercent(scale) == 0);

  const bool dayFilters[3] = {true, false, true};  // AI recommends warm in daytime
  const ai_logic::ResolvedProfile dayAi = ai_logic::resolveActiveProfile(
      500.0f, 3400, dayFilters, true, false, 1.0f, 14, cfg::kWarmStartHour, cfg::kWarmEndHour,
      cfg::kMinTargetLux, cfg::kMaxTargetLux);
  assert(dayAi.filters[2] == true);
  assert(dayAi.targetCct == 3400);

  const bool ruleFilters[3] = {true, false, false};
  const ai_logic::ResolvedProfile dayRules = ai_logic::resolveActiveProfile(
      500.0f, 4000, ruleFilters, false, false, 1.0f, 14, cfg::kWarmStartHour, cfg::kWarmEndHour,
      cfg::kMinTargetLux, cfg::kMaxTargetLux);
  assert(dayRules.filters[2] == false);
  assert(dayRules.targetCct == 4000);

  const ai_logic::ResolvedProfile nightRules = ai_logic::resolveActiveProfile(
      500.0f, 5000, ruleFilters, false, false, 1.0f, 22, cfg::kWarmStartHour, cfg::kWarmEndHour,
      cfg::kMinTargetLux, cfg::kMaxTargetLux);
  assert(nightRules.filters[2] == true);
  assert(nightRules.targetCct == 3000);

  const ai_logic::ResolvedProfile badCct = ai_logic::resolveActiveProfile(
      500.0f, 9000, ruleFilters, true, true, 1.0f, 10, cfg::kWarmStartHour, cfg::kWarmEndHour,
      cfg::kMinTargetLux, cfg::kMaxTargetLux);
  assert(badCct.targetCct == 4000);
  assert(badCct.filters[1] == true);
}

void testBackoff() {
  ai_logic::AiBackoff b;
  const uint32_t period = 300000UL;

  b.onError();
  assert(b.nextRetryDelayMs(period) == 15000UL);
  assert(b.shouldFallbackToRules(false) == true);   // no AI profile yet -> fallback immediately
  assert(b.shouldFallbackToRules(true) == false);   // single transient error keeps AI profile

  b.onError();
  assert(b.nextRetryDelayMs(period) == 30000UL);
  assert(b.shouldFallbackToRules(true) == true);    // 2nd consecutive error triggers fallback

  b.onError();
  assert(b.nextRetryDelayMs(period) == 60000UL);

  b.onError();
  assert(b.nextRetryDelayMs(period) == period);

  b.onSuccess();
  assert(b.consecutiveErrors == 0);

  // AiScheduler separates error backoff from periodic cadence: user requests preempt the
  // 5-minute periodic timer after success, but cannot bypass error backoff after 429/5xx.
  ai_logic::AiScheduler sched;
  assert(sched.canRun(100, true, 0, period));
  assert(sched.canRun(100, false, 0, period));

  sched.onSuccess(1000);
  assert(!sched.canRun(2000, false, 0, period));         // periodic waits 5 min
  assert(sched.canRun(2000, true, 0, period));           // user request runs immediately
  assert(!sched.canRun(2000, true, 3500, period));       // feedback debounce honored
  assert(sched.canRun(3500, true, 3500, period));
  assert(sched.canRun(301000, false, 0, period));        // periodic due after 5 min

  assert(sched.onError(5000, period, 15000UL) == 15000UL);
  assert(sched.isBackoffActive(5000));
  assert(!sched.canRun(6000, true, 0, period));          // Refresh/Mode/Feedback blocked during backoff
  assert(!sched.canRun(19999, true, 0, period));
  assert(!sched.canRun(19999, false, 0, period));
  assert(sched.canRun(20000, true, 0, period));          // queued user request runs once backoff ends
  assert(sched.canRun(20000, false, 0, period));         // automatic retry also runs once backoff ends

  // 2nd error backs off for 30 s, including across uint32_t rollover.
  assert(sched.onError(0xFFFFFF00UL, period, 15000UL) == 30000UL);
  assert(!sched.canRun(0xFFFFFFFFUL, true, 0, period));
  assert(!sched.canRun(29743UL, true, 0, period));
  assert(sched.canRun(29744UL, true, 0, period));
}

void testAcceptanceTracker() {
  ai_logic::AiAcceptanceTracker t;

  // 1) Accepted after 60 s when present & active without feedback
  t.onAiApplied(1000);
  t.onTick(30000, true);
  assert(t.accepted == 0);
  t.onTick(61000, false);  // away/fault does not count
  assert(t.accepted == 0);
  t.onTick(61000, true);
  assert(t.suggestions == 1 && t.accepted == 1 && t.adjusted == 0);

  // 2) Rapid 3x feedback burst on one AI suggestion counts once as adjusted
  t.onAiApplied(70000);
  t.onFeedback();
  t.onFeedback();
  t.onFeedback();
  t.onTick(200000, true);
  assert(t.suggestions == 2 && t.accepted == 1 && t.adjusted == 1);

  // 3) Mode switch >= 15 s counts accepted; instant switch < 15 s does not inflate
  t.onAiApplied(210000);
  t.onModeChanged(226000);  // 16 s -> accepted
  assert(t.suggestions == 3 && t.accepted == 2);

  t.onAiApplied(230000);
  t.onModeChanged(235000);  // 5 s -> not accepted
  assert(t.suggestions == 4 && t.accepted == 2);

  // 4) Rule fallback clears pending evaluation without counting accepted
  t.onAiApplied(240000);
  t.onRuleFallback();
  t.onTick(320000, true);
  assert(t.suggestions == 5 && t.accepted == 2 && t.adjusted == 1);
}

void testDiscordHelpers() {
  assert(alert_outbox::isValidDiscordWebhookUrl("https://discord.com/api/webhooks/123/abc"));
  assert(!alert_outbox::isValidDiscordWebhookUrl("http://discord.com/api/webhooks/123/abc"));
  assert(!alert_outbox::isValidDiscordWebhookUrl("https://"));
  assert(!alert_outbox::isValidDiscordWebhookUrl(""));
  assert(!alert_outbox::isValidDiscordWebhookUrl(nullptr));

  assert(alert_outbox::isDiscordSuccessHttp(200));
  assert(alert_outbox::isDiscordSuccessHttp(204));
  assert(!alert_outbox::isDiscordSuccessHttp(400));
  assert(!alert_outbox::isDiscordSuccessHttp(429));
  assert(!alert_outbox::isDiscordSuccessHttp(500));
  assert(!alert_outbox::isDiscordSuccessHttp(0));
  assert(!alert_outbox::isDiscordSuccessHttp(-1));

  assert(alert_outbox::isDiscordRetryableHttp(-1));
  assert(alert_outbox::isDiscordRetryableHttp(0));
  assert(alert_outbox::isDiscordRetryableHttp(408));
  assert(alert_outbox::isDiscordRetryableHttp(429));
  assert(alert_outbox::isDiscordRetryableHttp(500));
  assert(alert_outbox::isDiscordRetryableHttp(503));
  assert(!alert_outbox::isDiscordRetryableHttp(200));
  assert(!alert_outbox::isDiscordRetryableHttp(204));
  assert(!alert_outbox::isDiscordRetryableHttp(400));
  assert(!alert_outbox::isDiscordRetryableHttp(401));
  assert(!alert_outbox::isDiscordRetryableHttp(404));

  // HTTP 429 must apply Retry-After to the whole webhook even when the current alert is dropped.
  assert(alert_outbox::nextDiscordCooldownMs(429, true, 25000, 15000, 1000) == 25000);
  assert(alert_outbox::nextDiscordCooldownMs(429, false, 25000, 15000, 1000) == 25000);
  assert(alert_outbox::nextDiscordCooldownMs(503, true, 25000, 15000, 1000) == 15000);
  assert(alert_outbox::nextDiscordCooldownMs(503, false, 25000, 15000, 1000) == 1000);
  assert(alert_outbox::nextDiscordCooldownMs(400, false, 25000, 15000, 1000) == 1000);
}

void testParseRetryAfterMs() {
  const uint32_t def = 15000;
  const uint32_t minMs = 1000;
  const uint32_t maxMs = 60000;

  assert(alert_outbox::parseRetryAfterMs("5", def, minMs, maxMs) == 5000);
  assert(alert_outbox::parseRetryAfterMs("1.25", def, minMs, maxMs) == 1250);
  assert(alert_outbox::parseRetryAfterMs(" \t2.5\t ", def, minMs, maxMs) == 2500);
  assert(alert_outbox::parseRetryAfterMs("0.1", def, minMs, maxMs) == minMs);
  assert(alert_outbox::parseRetryAfterMs("120", def, minMs, maxMs) == maxMs);

  assert(alert_outbox::parseRetryAfterMs(nullptr, def, minMs, maxMs) == def);
  assert(alert_outbox::parseRetryAfterMs("", def, minMs, maxMs) == def);
  assert(alert_outbox::parseRetryAfterMs("0", def, minMs, maxMs) == def);
  assert(alert_outbox::parseRetryAfterMs("-3", def, minMs, maxMs) == def);
  assert(alert_outbox::parseRetryAfterMs("abc", def, minMs, maxMs) == def);
  assert(alert_outbox::parseRetryAfterMs("5s", def, minMs, maxMs) == def);
  assert(alert_outbox::parseRetryAfterMs("Wed, 21 Oct 2015 07:28:00 GMT", def, minMs, maxMs) ==
         def);
}

void testNodeTimeout() {
  assert(!alert_outbox::isNodeTimedOut(false, 0, false, 0, 50000, 30000));
  assert(!alert_outbox::isNodeTimedOut(true, 25000, false, 0, 50000, 30000));
  assert(!alert_outbox::isNodeTimedOut(true, 1000, true, 45000, 50000, 30000));
  assert(alert_outbox::isNodeTimedOut(true, 1000, true, 19000, 50000, 30000));
  assert(alert_outbox::isNodeTimedOut(false, 0, true, 20000, 50000, 30000));

  // Wraparound across uint32_t max (~49.7 days)
  const uint32_t last = 0xFFFFFF00UL;
  assert(!alert_outbox::isNodeTimedOut(true, last, false, 0, 100, 30000));
  assert(alert_outbox::isNodeTimedOut(true, last, false, 0, 30000, 30000));
}

void testCooldown() {
  alert_outbox::Cooldown cd;
  assert(cd.isReady(0));

  cd.arm(1000, 1500);
  assert(!cd.isReady(1000));
  assert(!cd.isReady(2499));
  assert(cd.isReady(2500));
  assert(cd.isReady(2600));

  cd.arm(0xFFFFFF00UL, 500);
  assert(!cd.isReady(0xFFFFFFFFUL));
  assert(!cd.isReady(243));
  assert(cd.isReady(244));

  cd.arm(5000, 10000);
  assert(!cd.isReady(6000));
  cd.reset();
  assert(cd.isReady(6000));
}

void testAlertOutbox() {
  alert_outbox::AlertOutbox<3, 32> box;
  assert(box.empty());
  assert(!box.push(nullptr, 100, true, true));
  assert(!box.push("", 100, true, true));
  assert(!box.push("ignored", 100, false, false));
  assert(box.empty());

  // 1) Boot/offline buffering + independent MQTT vs Discord completion
  assert(box.push("boot missing sensor", 100, true, true));
  assert(box.size() == 1);
  assert(box.nextMqttIndex() == 0);
  assert(box.nextDiscordIndex() == 0);

  // Simulate MQTT succeeding while Discord is still offline
  box.markMqttSent(0);
  assert(box.size() == 1);
  assert(box.nextMqttIndex() == 3);
  assert(box.nextDiscordIndex() == 0);

  // Now Discord succeeds -> entry is removed
  box.markDiscordSent(0);
  assert(box.empty());

  // 2) Discord transient retries up to maxAttempts, while MQTT hasn't been sent yet
  assert(box.push("transient alert", 200, true, true));
  assert(box.markDiscordFailed(0, true, 3) == true);
  assert(box.markDiscordFailed(0, true, 3) == true);
  assert(box.markDiscordFailed(0, true, 3) == false);  // 3rd attempt drops Discord
  assert(box.size() == 1);
  assert(box.nextDiscordIndex() == 3);
  assert(box.nextMqttIndex() == 0);  // still retained for MQTT
  box.markMqttSent(0);
  assert(box.empty());

  // 3) Permanent 4xx error drops Discord immediately
  assert(box.push("bad payload", 300, false, true));
  assert(box.markDiscordFailed(0, false, 3) == false);
  assert(box.empty());

  // 4) Capacity overflow drops oldest and tracks dropped()
  assert(box.push("a1", 400, true, false));
  assert(box.push("a2", 401, true, false));
  assert(box.push("a3", 402, true, false));
  assert(box.push("a4", 403, true, false));
  assert(box.size() == 3);
  assert(box.dropped() == 1);
  assert(strcmp(box.at(0)->text, "a2") == 0);
  assert(strcmp(box.at(2)->text, "a4") == 0);

  // 5) Expiration
  assert(box.push("recent", 1400, true, true));  // drops a2 (dropped == 2)
  assert(box.dropped() == 2);
  assert(box.pruneExpired(1402, 1000) == 0);
  assert(box.pruneExpired(1450, 1000) == 2);  // a3 (402) and a4 (403) expired, "recent" stays
  assert(box.expired() == 2);
  assert(box.size() == 1);
  assert(strcmp(box.at(0)->text, "recent") == 0);

  // 6) Expiration across uint32_t wraparound
  alert_outbox::AlertOutbox<2, 32> wrapBox;
  assert(wrapBox.push("older", 0xFFFFFF00UL, true, false));
  assert(wrapBox.push("newer", 0xFFFFFFF0UL, true, true));
  const uint32_t afterWrap50 = static_cast<uint32_t>(0xFFFFFFF0UL) + 50U;
  const uint32_t afterWrap745 = static_cast<uint32_t>(0xFFFFFF00UL) + 1001U;
  assert(wrapBox.pruneExpired(afterWrap50, 1000) == 0);
  assert(wrapBox.pruneExpired(afterWrap745, 1000) == 1);
  assert(wrapBox.expired() == 1);
  assert(wrapBox.size() == 1);
  assert(strcmp(wrapBox.at(0)->text, "newer") == 0);
}

}  // namespace

int main() {
  testStatusAndTriggerNames();
  testSanitizeText();
  testExtractJsonObject();
  testUrlAndConfigHelpers();
  testFeedbackLogAndTime();
  testPreferenceAndActiveProfile();
  testBackoff();
  testAcceptanceTracker();
  testDiscordHelpers();
  testParseRetryAfterMs();
  testNodeTimeout();
  testCooldown();
  testAlertOutbox();
  printf("gateway_ai_host: all tests passed\n");
  return 0;
}
