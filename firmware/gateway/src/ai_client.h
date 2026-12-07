// AI component (M4): asks an LLM for a lighting profile over HTTPS.
// The answer is only a suggestion: ControlTask clamps it and the
// closed loop on measured lux decides the final PWM.
#pragma once
#include "app.h"

namespace ai {

struct Context {
  float lux;
  uint16_t cct;
  uint16_t distMm;
  bool distOk;
  bool presence;
  app::Mode mode;
  bool filters[3];
  uint8_t filterManual;
  uint8_t pwm;
  float currentTargetLux;
  float baseTargetLux;
  int16_t prefPct;
  int hour;
  int minute;
  bool timeSynced;
  ai_logic::AiTrigger trigger;
  ai_logic::FeedbackEntry feedback[cfg::kFeedbackHistory];
  uint8_t feedbackCount;
};

struct Result {
  bool ok = false;
  app::Profile profile;
  uint32_t latencyMs = 0;
  char error[ai_logic::kAiErrorMax] = "";
};

bool enabled();

// Blocking HTTPS call (a few seconds). Returns Result.ok = false with an error summary on
// any network / parse error; the caller then keeps or falls back to the rule-based profile.
Result requestProfile(const Context &ctx);

}  // namespace ai
