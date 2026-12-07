// Portable, host-testable Discord/MQTT alert outbox, cooldown, Retry-After parser,
// and secondary-node timeout helpers.
#pragma once

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

namespace alert_outbox {

inline bool isValidDiscordWebhookUrl(const char *url) {
  return url != nullptr && strncmp(url, "https://", 8) == 0 && url[8] != '\0';
}

inline bool isDiscordSuccessHttp(int code) { return code == 200 || code == 204; }

inline bool isDiscordRetryableHttp(int code) {
  return code <= 0 || code == 408 || code == 429 || code >= 500;
}

// Applies Discord's Retry-After to the whole webhook whenever HTTP 429 is returned, even if
// the failing alert is dropped after exhausting its retries.
inline uint32_t nextDiscordCooldownMs(int httpCode, bool willRetry, uint32_t retryAfterMs,
                                      uint32_t retryMs, uint32_t minIntervalMs) {
  if (httpCode == 429) return retryAfterMs;
  return willRetry ? retryMs : minIntervalMs;
}

inline uint32_t parseRetryAfterMs(const char *header, uint32_t defaultMs, uint32_t minMs,
                                  uint32_t maxMs) {
  if (minMs > maxMs) minMs = maxMs;
  if (!header) return defaultMs;

  const char *p = header;
  while (*p == ' ' || *p == '\t') ++p;
  if (*p < '0' || *p > '9') return defaultMs;

  char *end = nullptr;
  const double secs = strtod(p, &end);
  if (end == p) return defaultMs;
  while (*end == ' ' || *end == '\t') ++end;
  if (*end != '\0' || !isfinite(secs) || secs <= 0.0) return defaultMs;

  const double rawMs = ceil(secs * 1000.0);
  if (rawMs < static_cast<double>(minMs)) return minMs;
  if (rawMs > static_cast<double>(maxMs)) return maxMs;
  return static_cast<uint32_t>(rawMs);
}

inline bool isNodeTimedOut(bool hasTelemetry, uint32_t lastTelemetryMs, bool hasSys,
                           uint32_t lastSysMs, uint32_t nowMs, uint32_t timeoutMs) {
  if (!hasTelemetry && !hasSys) return false;
  const bool recentTel = hasTelemetry && (nowMs - lastTelemetryMs < timeoutMs);
  const bool recentSys = hasSys && (nowMs - lastSysMs < timeoutMs);
  return !recentTel && !recentSys;
}

struct Cooldown {
  bool active = false;
  uint32_t startMs = 0;
  uint32_t durationMs = 0;

  bool isReady(uint32_t nowMs) {
    if (!active) return true;
    if (nowMs - startMs >= durationMs) {
      active = false;
      return true;
    }
    return false;
  }

  void arm(uint32_t nowMs, uint32_t delayMs) {
    if (delayMs == 0) {
      active = false;
      return;
    }
    active = true;
    startMs = nowMs;
    durationMs = delayMs;
  }

  void reset() {
    active = false;
    startMs = 0;
    durationMs = 0;
  }
};

template <size_t Capacity, size_t TextMax>
class AlertOutbox {
 public:
  static_assert(Capacity > 0, "AlertOutbox Capacity must be positive");
  static_assert(TextMax > 1, "AlertOutbox TextMax must allow at least 1 character + NUL");

  struct Entry {
    char text[TextMax];
    uint32_t createdMs;
    bool needMqtt;
    bool needDiscord;
    uint8_t discordAttempts;
  };

  bool push(const char *text, uint32_t nowMs, bool needMqtt, bool needDiscord) {
    if (!text || text[0] == '\0' || (!needMqtt && !needDiscord)) return false;
    if (count_ == Capacity) {
      eraseAt(0);
      ++dropped_;
    }
    Entry &slot = items_[count_];
    strncpy(slot.text, text, TextMax - 1);
    slot.text[TextMax - 1] = '\0';
    slot.createdMs = nowMs;
    slot.needMqtt = needMqtt;
    slot.needDiscord = needDiscord;
    slot.discordAttempts = 0;
    ++count_;
    return true;
  }

  size_t pruneExpired(uint32_t nowMs, uint32_t maxAgeMs) {
    size_t removed = 0;
    size_t writeIdx = 0;
    for (size_t i = 0; i < count_; ++i) {
      if (nowMs - items_[i].createdMs > maxAgeMs) {
        ++removed;
        ++expired_;
      } else {
        if (writeIdx != i) items_[writeIdx] = items_[i];
        ++writeIdx;
      }
    }
    count_ = writeIdx;
    return removed;
  }

  size_t nextMqttIndex() const {
    for (size_t i = 0; i < count_; ++i) {
      if (items_[i].needMqtt) return i;
    }
    return Capacity;
  }

  size_t nextDiscordIndex() const {
    for (size_t i = 0; i < count_; ++i) {
      if (items_[i].needDiscord) return i;
    }
    return Capacity;
  }

  const Entry *at(size_t idx) const { return idx < count_ ? &items_[idx] : nullptr; }

  void markMqttSent(size_t idx) {
    if (idx >= count_) return;
    items_[idx].needMqtt = false;
    if (!items_[idx].needDiscord) eraseAt(idx);
  }

  void markDiscordSent(size_t idx) {
    if (idx >= count_) return;
    items_[idx].needDiscord = false;
    if (!items_[idx].needMqtt) eraseAt(idx);
  }

  bool markDiscordFailed(size_t idx, bool retryable, uint8_t maxAttempts) {
    if (idx >= count_) return false;
    ++items_[idx].discordAttempts;
    const bool keep = retryable && items_[idx].discordAttempts < maxAttempts;
    if (!keep) {
      items_[idx].needDiscord = false;
      if (!items_[idx].needMqtt) eraseAt(idx);
    }
    return keep;
  }

  size_t size() const { return count_; }
  bool empty() const { return count_ == 0; }
  uint32_t dropped() const { return dropped_; }
  uint32_t expired() const { return expired_; }

 private:
  void eraseAt(size_t idx) {
    if (idx >= count_) return;
    for (size_t i = idx + 1; i < count_; ++i) {
      items_[i - 1] = items_[i];
    }
    --count_;
  }

  Entry items_[Capacity]{};
  size_t count_ = 0;
  uint32_t dropped_ = 0;
  uint32_t expired_ = 0;
};

}  // namespace alert_outbox
