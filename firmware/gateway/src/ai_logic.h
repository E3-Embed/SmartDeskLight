// Portable, host-testable AI state machine, JSON extraction, feedback log,
// backoff, acceptance tracking, and active-profile resolution.
#pragma once

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

namespace ai_logic {

enum class AiStatus : uint8_t { Disabled, Paused, Waiting, Thinking, Active, Error };

inline const char *aiStatusName(AiStatus s) {
  switch (s) {
    case AiStatus::Disabled: return "disabled";
    case AiStatus::Paused:   return "paused";
    case AiStatus::Waiting:  return "waiting";
    case AiStatus::Thinking: return "thinking";
    case AiStatus::Active:   return "active";
    case AiStatus::Error:    return "error";
    default:                 return "waiting";
  }
}

enum class AiTrigger : uint8_t { Startup, Mode, Feedback, Periodic, Manual, Return };

inline const char *aiTriggerName(AiTrigger t) {
  switch (t) {
    case AiTrigger::Startup:  return "startup";
    case AiTrigger::Mode:     return "mode";
    case AiTrigger::Feedback: return "feedback";
    case AiTrigger::Periodic: return "periodic";
    case AiTrigger::Manual:   return "manual";
    case AiTrigger::Return:   return "return";
    default:                  return "manual";
  }
}

constexpr size_t kAiReasonMax = 96;
constexpr size_t kAiErrorMax = 40;

// Trims whitespace and collapses control characters/runs of whitespace into single spaces.
inline void sanitizeText(const char *src, char *dst, size_t dstSize) {
  if (!dst || dstSize == 0) return;
  dst[0] = '\0';
  if (!src) return;

  size_t out = 0;
  bool needSpace = false;
  for (size_t i = 0; src[i] != '\0' && out + 1 < dstSize; ++i) {
    const unsigned char ch = static_cast<unsigned char>(src[i]);
    if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
      if (out > 0) needSpace = true;
      continue;
    }
    if (ch < 0x20 || ch == 0x7F) continue;
    if (needSpace) {
      if (out + 2 >= dstSize) break;
      dst[out++] = ' ';
      needSpace = false;
    }
    dst[out++] = static_cast<char>(ch);
  }
  dst[out] = '\0';
}

// Locates the first balanced top-level JSON object `{ ... }` in `raw[0..len)`,
// tolerating `<think>...</think>` reasoning blocks, leading whitespace, and markdown fences.
inline bool extractJsonObject(const char *raw, size_t len, size_t &startOut, size_t &endOut) {
  startOut = 0;
  endOut = 0;
  if (!raw || len == 0) return false;

  size_t i = 0;
  static const char kThinkEnd[] = "</think>";
  const size_t kThinkEndLen = sizeof(kThinkEnd) - 1;
  if (len >= kThinkEndLen) {
    for (size_t pos = len - kThinkEndLen;; --pos) {
      if (memcmp(raw + pos, kThinkEnd, kThinkEndLen) == 0) {
        i = pos + kThinkEndLen;
        break;
      }
      if (pos == 0) break;
    }
  }
  while (i < len && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n')) {
    ++i;
  }
  if (i + 2 < len && raw[i] == '`' && raw[i + 1] == '`' && raw[i + 2] == '`') {
    i += 3;
    while (i < len && raw[i] != '\n' && raw[i] != '\r' && raw[i] != '{') ++i;
    while (i < len && (raw[i] == '\r' || raw[i] == '\n' || raw[i] == ' ' || raw[i] == '\t')) {
      ++i;
    }
  }

  while (i < len && raw[i] != '{') ++i;
  if (i >= len) return false;

  const size_t objStart = i;
  int depth = 0;
  bool inString = false;
  bool escaped = false;
  for (; i < len; ++i) {
    const char ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch == '\\') {
        escaped = true;
      } else if (ch == '"') {
        inString = false;
      }
      continue;
    }
    if (ch == '"') {
      inString = true;
    } else if (ch == '{') {
      ++depth;
    } else if (ch == '}') {
      --depth;
      if (depth == 0) {
        startOut = objStart;
        endOut = i + 1;
        return true;
      }
      if (depth < 0) return false;
    }
  }
  return false;
}

inline bool isHttpsUrl(const char *url) { return url && strncmp(url, "https://", 8) == 0; }

inline bool isHttpUrl(const char *url) { return url && strncmp(url, "http://", 7) == 0; }

inline bool isOpenRouterUrl(const char *url) {
  return url && (strncmp(url, "https://openrouter.ai/", 22) == 0 ||
                 strncmp(url, "http://openrouter.ai/", 21) == 0 ||
                 strncmp(url, "https://www.openrouter.ai/", 26) == 0);
}

inline bool hasNonWhitespace(const char *s) {
  if (!s) return false;
  for (; *s != '\0'; ++s) {
    if (*s != ' ' && *s != '\t' && *s != '\r' && *s != '\n') return true;
  }
  return false;
}

inline bool isAiConfigured(const char *url, const char *apiKey) {
  if (isHttpsUrl(url)) return hasNonWhitespace(apiKey);
  if (isHttpUrl(url)) return true;
  return false;
}

inline bool resolveChatCompletionsUrl(const char *input, char *out, size_t outSize) {
  if (!out || outSize == 0) return false;
  out[0] = '\0';
  if (!input) return false;

  size_t start = 0;
  size_t len = strlen(input);
  while (start < len &&
         (input[start] == ' ' || input[start] == '\t' || input[start] == '\r' ||
          input[start] == '\n')) {
    ++start;
  }
  while (len > start &&
         (input[len - 1] == ' ' || input[len - 1] == '\t' || input[len - 1] == '\r' ||
          input[len - 1] == '\n')) {
    --len;
  }

  const char *trimmed = input + start;
  size_t tlen = len - start;
  size_t minLen = 0;
  if (tlen > 8 && strncmp(trimmed, "https://", 8) == 0) {
    minLen = 8;
  } else if (tlen > 7 && strncmp(trimmed, "http://", 7) == 0) {
    minLen = 7;
  } else {
    return false;
  }

  while (tlen > minLen && trimmed[tlen - 1] == '/') --tlen;
  if (tlen <= minLen) return false;

  static const char kSuffix[] = "/chat/completions";
  const size_t kSuffixLen = sizeof(kSuffix) - 1;
  const bool hasSuffix =
      tlen >= kSuffixLen && memcmp(trimmed + (tlen - kSuffixLen), kSuffix, kSuffixLen) == 0;

  const size_t needed = tlen + (hasSuffix ? 0 : kSuffixLen) + 1;
  if (needed > outSize) return false;

  memcpy(out, trimmed, tlen);
  if (!hasSuffix) {
    memcpy(out + tlen, kSuffix, kSuffixLen);
    out[tlen + kSuffixLen] = '\0';
  } else {
    out[tlen] = '\0';
  }
  return true;
}

// Resolves endpoint URL and API key without leaking a legacy Gemini LLM_API_KEY to OpenRouter.
// - If `llmApiUrl` is explicitly set, uses that endpoint with `llmApiKey` (falling back to
//   `openRouterKey` only when the explicit URL points to OpenRouter).
// - Otherwise uses `defaultEndpoint` (OpenRouter) ONLY when `openRouterKey` is set.
inline bool resolveAiProviderConfig(const char *defaultEndpoint, const char *openRouterKey,
                                    const char *llmApiUrl, const char *llmApiKey, char *urlOut,
                                    size_t urlOutSize, const char **apiKeyOut) {
  if (apiKeyOut) *apiKeyOut = "";
  if (!urlOut || urlOutSize == 0) return false;
  urlOut[0] = '\0';

  if (hasNonWhitespace(llmApiUrl)) {
    if (!resolveChatCompletionsUrl(llmApiUrl, urlOut, urlOutSize)) return false;
    const char *key = "";
    if (hasNonWhitespace(llmApiKey)) {
      key = llmApiKey;
    } else if (isOpenRouterUrl(urlOut) && hasNonWhitespace(openRouterKey)) {
      key = openRouterKey;
    }
    if (apiKeyOut) *apiKeyOut = key;
    return isAiConfigured(urlOut, key);
  }

  if (!hasNonWhitespace(openRouterKey)) return false;
  if (!resolveChatCompletionsUrl(defaultEndpoint, urlOut, urlOutSize)) return false;
  if (apiKeyOut) *apiKeyOut = openRouterKey;
  return isAiConfigured(urlOut, openRouterKey);
}

struct FeedbackEntry {
  int8_t value = 0;    // +1 too bright, -1 too dim
  uint32_t epoch = 0;  // 0 if NTP not synced yet
};

template <size_t N>
struct FeedbackLog {
  FeedbackEntry entries[N]{};
  uint8_t count = 0;

  void push(int8_t value, uint32_t epoch) {
    for (size_t i = N - 1; i > 0; --i) entries[i] = entries[i - 1];
    entries[0].value = value;
    entries[0].epoch = epoch;
    if (count < N) ++count;
  }

  void clear() {
    for (size_t i = 0; i < N; ++i) {
      entries[i].value = 0;
      entries[i].epoch = 0;
    }
    count = 0;
  }
};

inline bool formatLocalHm(uint32_t epoch, long utcOffsetSec, char out[6]) {
  if (!out) return false;
  out[0] = '\0';
  if (epoch == 0) return false;

  const int64_t shifted = static_cast<int64_t>(epoch) + static_cast<int64_t>(utcOffsetSec);
  int64_t secOfDay = shifted % 86400;
  if (secOfDay < 0) secOfDay += 86400;
  const int hour = static_cast<int>(secOfDay / 3600);
  const int minute = static_cast<int>((secOfDay % 3600) / 60);
  snprintf(out, 6, "%02d:%02d", hour, minute);
  return true;
}

constexpr float clampf(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }

constexpr float scaledTargetLux(float baseLux, float scale, float minLux, float maxLux) {
  return clampf(baseLux * scale, minLux, maxLux);
}

constexpr float adjustedBrightnessScale(float scale, int8_t feedback, float step, float minScale,
                                        float maxScale) {
  return clampf(scale * (1.0f - static_cast<float>(feedback) * step), minScale, maxScale);
}

inline int preferencePercent(float scale) {
  return static_cast<int>(lroundf((scale - 1.0f) * 100.0f));
}

struct ResolvedProfile {
  float targetLux = 500.0f;
  uint16_t targetCct = 4000;
  bool filters[3] = {true, false, false};
  bool fromAi = false;
};

inline ResolvedProfile resolveActiveProfile(float baseLux, uint16_t baseCct,
                                            const bool baseFilters[3], bool fromAi,
                                            bool glareShieldOn, float brightnessScale, int hour,
                                            int warmStartHour, int warmEndHour, float minLux,
                                            float maxLux) {
  ResolvedProfile out;
  out.targetLux = scaledTargetLux(baseLux, brightnessScale, minLux, maxLux);
  out.filters[0] = baseFilters[0];
  out.filters[1] = glareShieldOn;

  const bool nightWarm = hour >= warmStartHour || hour < warmEndHour;
  out.filters[2] = nightWarm || (fromAi && baseFilters[2]);

  uint16_t cct = (baseCct < 2500 || baseCct > 6500) ? 4000 : baseCct;
  if (nightWarm && (!fromAi || cct > 3500)) {
    cct = 3000;
  } else if (out.filters[2] && cct > 3500) {
    cct = 3200;
  }
  out.targetCct = cct;
  out.fromAi = fromAi;
  return out;
}

struct AiBackoff {
  uint8_t consecutiveErrors = 0;

  uint32_t nextRetryDelayMs(uint32_t periodMs, uint32_t baseRetryMs = 15000UL) const {
    if (consecutiveErrors <= 1) return baseRetryMs < periodMs ? baseRetryMs : periodMs;
    if (consecutiveErrors == 2) return (baseRetryMs * 2UL) < periodMs ? (baseRetryMs * 2UL) : periodMs;
    if (consecutiveErrors == 3) return (baseRetryMs * 4UL) < periodMs ? (baseRetryMs * 4UL) : periodMs;
    return periodMs;
  }

  void onSuccess() { consecutiveErrors = 0; }

  void onError() {
    if (consecutiveErrors < 255) ++consecutiveErrors;
  }

  bool shouldFallbackToRules(bool hasAiProfile) const {
    return !hasAiProfile || consecutiveErrors >= 2;
  }
};

// Separates error/rate-limit backoff from normal periodic cadence so user-triggered requests
// (Refresh / Mode / Feedback) can preempt the 5-minute periodic timer after a success, but still
// honor backoff after HTTP 429/5xx/network errors while staying queued until backoff expires.
struct AiScheduler {
  AiBackoff backoff;
  bool hasSuccess = false;
  uint32_t lastSuccessMs = 0;
  bool retryPending = false;
  uint32_t backoffStartMs = 0;
  uint32_t backoffDurationMs = 0;

  bool isBackoffActive(uint32_t nowMs) const {
    return retryPending && (nowMs - backoffStartMs < backoffDurationMs);
  }

  bool canRun(uint32_t nowMs, bool requested, uint32_t requestNotBeforeMs,
              uint32_t periodMs) const {
    if (isBackoffActive(nowMs)) return false;
    if (requested) {
      if (requestNotBeforeMs != 0 && static_cast<int32_t>(nowMs - requestNotBeforeMs) < 0) {
        return false;
      }
      return true;
    }
    if (retryPending) return true;
    if (!hasSuccess) return true;
    return (nowMs - lastSuccessMs) >= periodMs;
  }

  void onSuccess(uint32_t nowMs) {
    backoff.onSuccess();
    hasSuccess = true;
    lastSuccessMs = nowMs;
    retryPending = false;
    backoffStartMs = 0;
    backoffDurationMs = 0;
  }

  uint32_t onError(uint32_t nowMs, uint32_t periodMs, uint32_t baseRetryMs) {
    backoff.onError();
    retryPending = true;
    backoffStartMs = nowMs;
    backoffDurationMs = backoff.nextRetryDelayMs(periodMs, baseRetryMs);
    return backoffDurationMs;
  }
};

struct AiAcceptanceTracker {
  static constexpr uint32_t kAcceptHoldMs = 60000UL;
  static constexpr uint32_t kMinModeHoldMs = 15000UL;

  uint32_t suggestions = 0;
  uint32_t accepted = 0;
  uint32_t adjusted = 0;
  bool pendingEval = false;
  bool evalAdjusted = false;
  uint32_t evalStartMs = 0;

  void finalizePending() {
    if (pendingEval && !evalAdjusted) ++accepted;
    pendingEval = false;
    evalAdjusted = false;
  }

  void onAiApplied(uint32_t nowMs) {
    finalizePending();
    ++suggestions;
    pendingEval = true;
    evalAdjusted = false;
    evalStartMs = nowMs;
  }

  void onFeedback() {
    if (pendingEval && !evalAdjusted) {
      evalAdjusted = true;
      ++adjusted;
    }
  }

  void onRuleFallback() {
    pendingEval = false;
    evalAdjusted = false;
  }

  void onModeChanged(uint32_t nowMs) {
    if (pendingEval && !evalAdjusted && (nowMs - evalStartMs >= kMinModeHoldMs)) {
      finalizePending();
      return;
    }
    pendingEval = false;
    evalAdjusted = false;
  }

  void onTick(uint32_t nowMs, bool activeAndPresent) {
    if (pendingEval && !evalAdjusted && activeAndPresent && (nowMs - evalStartMs >= kAcceptHoldMs)) {
      ++accepted;
      pendingEval = false;
    }
  }
};

}  // namespace ai_logic
