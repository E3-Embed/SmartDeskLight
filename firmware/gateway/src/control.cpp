#include "control.h"

#include <Preferences.h>
#include <math.h>
#include <string.h>
#include <time.h>

#include "ai_client.h"
#include "ai_logic.h"
#include "lamp.h"

namespace control {
namespace {

app::Profile baseProfile;
bool glareShieldOn = false;
bool aiAuto = true;
float brightnessScale[3] = {1.0f, 1.0f, 1.0f};
Preferences brightnessPreferences;
bool preferencesReady = false;
ai_logic::AiAcceptanceTracker acceptance;

// Allow any valid base profile to reach the full target range through feedback.
constexpr float kMinBrightnessScale = cfg::kMinTargetLux / cfg::kMaxTargetLux;
constexpr float kMaxBrightnessScale = cfg::kMaxTargetLux / cfg::kMinTargetLux;

constexpr float clampf(float v, float lo, float hi) { return ai_logic::clampf(v, lo, hi); }

constexpr float scaledTargetLux(float baseLux, float scale) {
  return ai_logic::scaledTargetLux(baseLux, scale, cfg::kMinTargetLux, cfg::kMaxTargetLux);
}

constexpr float adjustedBrightnessScale(float scale, int8_t feedback) {
  return ai_logic::adjustedBrightnessScale(scale, feedback, cfg::kFeedbackStep,
                                           kMinBrightnessScale, kMaxBrightnessScale);
}

// A dimmer press below the lux floor still reduces the saved preference by 15%.
static_assert(scaledTargetLux(220.0f, adjustedBrightnessScale(1.0f, 1)) == 200.0f &&
                  scaledTargetLux(500.0f, adjustedBrightnessScale(1.0f, 1)) == 425.0f,
              "Clamping the target must not change the saved brightness preference");

int currentHour() {
  if (!app::nowEpoch()) return 12;  // unknown time -> assume daytime
  time_t t = time(nullptr);
  struct tm local;
  localtime_r(&t, &local);
  return local.tm_hour;
}

app::Profile ruleProfile(app::Mode mode) {
  app::Profile p;  // Reading uses 500 lx and the diffuser.
  if (mode == app::Mode::Coding) {
    p.targetLux = 300;
    p.targetCct = 4500;
    p.filters[lamp::kNd] = true;
  } else if (mode == app::Mode::Drawing) {
    p.targetLux = 700;
    p.targetCct = 5000;
  }
  p.fromAi = false;
  p.reason[0] = '\0';
  return p;
}

void selectProfile(const app::Profile &profile) {
  baseProfile = profile;
  baseProfile.targetLux = clampf(profile.targetLux, cfg::kMinTargetLux, cfg::kMaxTargetLux);
  if (profile.targetCct < 2500 || profile.targetCct > 6500) baseProfile.targetCct = 4000;
  glareShieldOn = profile.filters[lamp::kNd];
}

float preferredLux(app::Mode mode) {
  return scaledTargetLux(baseProfile.targetLux, brightnessScale[static_cast<unsigned>(mode)]);
}

app::Profile activeProfile(app::Mode mode) {
  const ai_logic::ResolvedProfile resolved = ai_logic::resolveActiveProfile(
      baseProfile.targetLux, baseProfile.targetCct, baseProfile.filters, baseProfile.fromAi,
      glareShieldOn, brightnessScale[static_cast<unsigned>(mode)], currentHour(),
      cfg::kWarmStartHour, cfg::kWarmEndHour, cfg::kMinTargetLux, cfg::kMaxTargetLux);
  app::Profile p;
  p.targetLux = resolved.targetLux;
  p.targetCct = resolved.targetCct;
  for (int i = 0; i < 3; i++) p.filters[i] = resolved.filters[i];
  p.fromAi = resolved.fromAi;
  if (p.fromAi) {
    strncpy(p.reason, baseProfile.reason, sizeof(p.reason) - 1);
    p.reason[sizeof(p.reason) - 1] = '\0';
  }
  return p;
}

void syncAiStateLocked(app::Mode mode) {
  app::state.prefPct = static_cast<int16_t>(
      ai_logic::preferencePercent(brightnessScale[static_cast<unsigned>(mode)]));
  app::state.ai.autoEnabled = aiAuto;
  app::state.ai.baseLux = baseProfile.targetLux;
  app::state.ai.suggestions = acceptance.suggestions;
  app::state.ai.accepted = acceptance.accepted;
  app::state.ai.adjusted = acceptance.adjusted;
}

void loadBrightnessPreferences() {
  preferencesReady = brightnessPreferences.begin("light_pref", false);
  if (!preferencesReady) {
    Serial.println("[control] Brightness preferences unavailable");
    return;
  }
  aiAuto = brightnessPreferences.getBool("ai_auto", true);
  for (unsigned i = 0; i < 3; i++) {
    const float scale = brightnessPreferences.getFloat(app::modeName(static_cast<app::Mode>(i)),
                                                      1.0f);
    if (isfinite(scale) && scale > 0.0f) {
      brightnessScale[i] = clampf(scale, kMinBrightnessScale, kMaxBrightnessScale);
    }
  }
}

struct Readings {
  bool nodeHasReading;
  bool nodeFresh;
  float lux;
  bool someoneThere;
};

Readings snapshot() {
  app::StateLock lock;
  Readings r{false, false, 0, true};
  uint32_t now = millis();
  for (const auto &n : app::state.nodes) {
    if (n.used && n.id == cfg::kPrimaryNodeId) {
      r.nodeHasReading = n.received > 0;
      r.nodeFresh = r.nodeHasReading && now - n.lastSeenMs <= cfg::kNodeStaleMs;
      r.lux = n.lux;
    }
  }
  const auto &l = app::state.local;
  // SensorTask seeds lastPresenceMs at boot and refreshes it while PIR or the distance
  // sensor sees someone, so the 5-minute away timer starts from the last real detection.
  r.someoneThere = l.lastPresenceMs == 0 /* sensor task not up yet */ ||
                   now - l.lastPresenceMs < cfg::kPresenceTimeoutMs;
  return r;
}

void resumeFilterControl() {
  const Readings r = snapshot();
  if (!r.nodeFresh || r.someoneThere) {
    lamp::resumeAutomatic();
    return;
  }

  app::Profile profile;
  {
    app::StateLock lock;
    if (app::state.lamp.safe) return;
    profile = activeProfile(app::state.mode);
  }
  // Away skips automatic filter updates, so restore the manual axes here.
  lamp::resumeAutomatic(profile.filters);
}

void handleSerialCommand(const char *command, unsigned length) {
  if (length == 1 && command[0] == 'm') {
    lamp::printServoStatus();
    return;
  }
  if (length == 1 && command[0] == 'a') {
    resumeFilterControl();
    Serial.println("[lamp] Motor control returned to automatic");
    return;
  }
  if (length != 2 || command[0] < '1' || command[0] > '3' ||
      (command[1] != 'c' && command[1] != 'f')) {
    Serial.println("Commands: 1c-3c center, 1f-3f open, m status, a automatic");
    return;
  }

  bool safe;
  {
    app::StateLock lock;
    safe = app::state.lamp.safe;
  }
  const Readings readings = snapshot();
  if (safe || (readings.nodeHasReading && !readings.nodeFresh)) {
    Serial.println("[lamp] Manual motor control unavailable in safe state");
    return;
  }
  lamp::moveServoManually(command[0] - '0', command[1] == 'c');
}

void serviceSerial() {
  static char command[2];
  static unsigned length = 0;
  // Bound the work so serial input cannot delay servo steps or queued STOP events.
  for (unsigned i = 0; i < 16; i++) {
    const int ch = Serial.read();
    if (ch < 0) return;
    if (ch == '\r' || ch == '\n') {
      if (!length) continue;
      handleSerialCommand(command, length);
      length = 0;
      return;
    }
    if (length < sizeof(command)) command[length] = static_cast<char>(ch);
    if (length <= sizeof(command)) length++;
  }
}

void handleEvent(const app::ControlEvent &ev) {
  switch (ev.type) {
    case app::EventType::StopButton: {
      bool nowSafe;
      {
        app::StateLock lock;
        app::state.lamp.safe = !app::state.lamp.safe;
        nowSafe = app::state.lamp.safe;
        if (!nowSafe && aiAuto && ai::enabled()) {
          app::requestAiProfileLocked(ai_logic::AiTrigger::Return, 0);
        }
      }
      if (nowSafe) {
        lamp::enterSafeState();
        app::raiseAlert("Stop button pressed: lamp in safe state");
      } else {
        app::raiseAlert("Stop released: automatic control resumed");
      }
      app::requestTelemetryNow();
      break;
    }
    case app::EventType::SetMode: {
      {
        app::StateLock lock;
        acceptance.onModeChanged(millis());
        app::state.mode = ev.mode;
        selectProfile(ruleProfile(ev.mode));
        app::state.ai.reason[0] = '\0';
        app::state.ai.lastError[0] = '\0';
        if (aiAuto && ai::enabled()) {
          app::state.ai.status = ai_logic::AiStatus::Waiting;
          app::requestAiProfileLocked(ai_logic::AiTrigger::Mode, 0);
        } else {
          app::state.ai.status = aiAuto ? ai_logic::AiStatus::Disabled : ai_logic::AiStatus::Paused;
        }
        syncAiStateLocked(ev.mode);
        app::state.profile = activeProfile(ev.mode);
      }
      app::requestTelemetryNow();
      Serial.printf("[control] mode -> %s\n", app::modeName(ev.mode));
      break;
    }
    case app::EventType::Feedback: {
      app::Mode mode;
      float savedScale = 1.0f;
      {
        app::StateLock lock;
        mode = app::state.mode;
        const unsigned idx = static_cast<unsigned>(mode);
        acceptance.onFeedback();
        app::state.modeFeedback[idx].push(ev.feedback, app::nowEpoch());
        float &stored = brightnessScale[idx];
        const float scale = adjustedBrightnessScale(stored, ev.feedback);
        if (scale != stored) {
          stored = scale;
          if (preferencesReady && !brightnessPreferences.putFloat(app::modeName(mode), scale)) {
            Serial.println("[control] Could not save brightness preference");
          }
        }
        savedScale = stored;
        if (aiAuto && ai::enabled()) {
          app::requestAiProfileLocked(ai_logic::AiTrigger::Feedback, cfg::kAiFeedbackDebounceMs);
        }
        syncAiStateLocked(mode);
        app::state.profile = activeProfile(mode);
      }
      app::requestTelemetryNow();
      Serial.printf("[control] %s feedback %+d -> preference %+d%%, target %.0f lux\n",
                    app::modeName(mode), ev.feedback, ai_logic::preferencePercent(savedScale),
                    preferredLux(mode));
      break;
    }
    case app::EventType::ResetPreference: {
      app::Mode mode;
      {
        app::StateLock lock;
        mode = app::state.mode;
        const unsigned idx = static_cast<unsigned>(mode);
        brightnessScale[idx] = 1.0f;
        if (preferencesReady && !brightnessPreferences.putFloat(app::modeName(mode), 1.0f)) {
          Serial.println("[control] Could not reset brightness preference");
        }
        app::state.modeFeedback[idx].clear();
        if (aiAuto && ai::enabled()) {
          app::requestAiProfileLocked(ai_logic::AiTrigger::Feedback, 0);
        }
        syncAiStateLocked(mode);
        app::state.profile = activeProfile(mode);
      }
      app::requestTelemetryNow();
      Serial.printf("[control] %s brightness preference reset\n", app::modeName(mode));
      break;
    }
    case app::EventType::SetAiAuto: {
      app::Mode mode;
      {
        app::StateLock lock;
        aiAuto = ev.aiAuto;
        if (preferencesReady && !brightnessPreferences.putBool("ai_auto", aiAuto)) {
          Serial.println("[control] Could not save ai_auto setting");
        }
        mode = app::state.mode;
        app::state.ai.lastError[0] = '\0';
        if (!aiAuto) {
          acceptance.onRuleFallback();
          selectProfile(ruleProfile(mode));
          app::state.ai.reason[0] = '\0';
          app::state.ai.pendingTriggerMask = 0;
          app::state.ai.requestNotBeforeMs = 0;
          xEventGroupClearBits(app::events, app::kBitAiRequest);
          app::state.ai.status = ai_logic::AiStatus::Paused;
        } else if (ai::enabled()) {
          app::state.ai.status = baseProfile.fromAi ? ai_logic::AiStatus::Active
                                                    : ai_logic::AiStatus::Waiting;
          app::requestAiProfileLocked(ai_logic::AiTrigger::Manual, 0);
        } else {
          app::state.ai.status = ai_logic::AiStatus::Disabled;
        }
        syncAiStateLocked(mode);
        app::state.profile = activeProfile(mode);
      }
      app::requestTelemetryNow();
      Serial.printf("[control] AI auto -> %s\n", aiAuto ? "on" : "off");
      break;
    }
    case app::EventType::NewProfile: {
      bool applied = false;
      app::Mode mode = ev.mode;
      {
        app::StateLock lock;
        if (ev.mode != app::state.mode || !aiAuto) break;
        if (ev.profile.fromAi) {
          selectProfile(ev.profile);
          acceptance.onAiApplied(millis());
          strncpy(app::state.ai.reason, baseProfile.reason, sizeof(app::state.ai.reason) - 1);
          app::state.ai.reason[sizeof(app::state.ai.reason) - 1] = '\0';
          applied = true;
        } else if (ev.aiErrorFallback && baseProfile.fromAi) {
          acceptance.onRuleFallback();
          selectProfile(ruleProfile(ev.mode));
          app::state.ai.reason[0] = '\0';
          applied = true;
        }
        syncAiStateLocked(ev.mode);
        app::state.profile = activeProfile(ev.mode);
      }
      if (applied) app::requestTelemetryNow();
      Serial.printf("[control] target %.0f lux (%s)\n", preferredLux(mode),
                    baseProfile.fromAi ? "AI" : "rules");
      break;
    }
    case app::EventType::SetFilter: {
      {
        app::StateLock lock;
        if (app::state.lamp.safe) break;
      }
      if (!snapshot().nodeFresh) break;
      if (!lamp::setManualFilter(static_cast<lamp::Filter>(ev.filter), ev.filterIn)) {
        app::raiseAlert("Filter unavailable: wait for startup or center the motor in Serial first");
      }
      break;
    }
    case app::EventType::AutoFilters:
      resumeFilterControl();
      break;
  }
}

}  // namespace

void task(void *) {
  loadBrightnessPreferences();
  {
    app::StateLock lock;
    selectProfile(ruleProfile(app::state.mode));
    if (!ai::enabled()) {
      app::state.ai.status = ai_logic::AiStatus::Disabled;
    } else if (!aiAuto) {
      app::state.ai.status = ai_logic::AiStatus::Paused;
    } else {
      app::state.ai.status = ai_logic::AiStatus::Waiting;
    }
    syncAiStateLocked(app::state.mode);
    app::state.profile = activeProfile(app::state.mode);
  }
  bool sensorFault = false;
  bool away = false;
  float pwmAcc = 0;  // fractional PWM so small corrections accumulate
  const uint32_t startedMs = millis();
  uint32_t lastControlMs = startedMs;

  for (;;) {
    const uint32_t elapsed = millis() - lastControlMs;
    uint32_t waitMs = elapsed < cfg::kControlPeriodMs ? cfg::kControlPeriodMs - elapsed : 0;
    // Service servo steps between lux updates. A queued STOP wakes the task immediately.
    if (lamp::busy() && waitMs > cfg::kServoStepMs) waitMs = cfg::kServoStepMs;
    app::ControlEvent ev;
    if (xQueueReceive(app::qControl, &ev, pdMS_TO_TICKS(waitMs)) == pdTRUE) {
      handleEvent(ev);
      while (xQueueReceive(app::qControl, &ev, 0) == pdTRUE) handleEvent(ev);
    }
    lamp::service();
    serviceSerial();

    const uint32_t now = millis();
    if (now - lastControlMs < cfg::kControlPeriodMs) continue;
    lastControlMs = now;

    const Readings r = snapshot();
    const bool sensorOffline =
        !r.nodeFresh && (r.nodeHasReading || now - startedMs > cfg::kNodeStaleMs);
    bool safe;
    app::Profile profile;
    {
      app::StateLock lock;
      auto &l = app::state.lamp;
      for (int i = 0; i < 3; i++) l.filters[i] = lamp::filters()[i];
      l.filterReady = lamp::readyFilterMask();
      l.filterManual = lamp::manualFilterMask();
      l.pwm = lamp::pwm();
      safe = l.safe;
      l.away = !safe && r.nodeFresh && !r.someoneThere;
      l.sensorReady = r.nodeFresh;
      l.sensorOffline = sensorOffline;
      acceptance.onTick(now, !safe && r.nodeFresh && r.someoneThere && baseProfile.fromAi);
      syncAiStateLocked(app::state.mode);
      profile = activeProfile(app::state.mode);
      app::state.profile = profile;
    }
    if (safe) continue;

    // Wait for the first reading. Enter safe light on the transition to sensor offline.
    if (!r.nodeFresh) {
      if (sensorOffline && !sensorFault) {
        sensorFault = true;
        lamp::enterSafeState();
        pwmAcc = lamp::pwm();
        app::raiseAlert("No data from sensor node %u: holding safe brightness", cfg::kPrimaryNodeId);
      }
      continue;
    }
    if (sensorFault) {
      sensorFault = false;
      app::raiseAlert("Sensor node %u back: closed loop resumed", cfg::kPrimaryNodeId);
    }

    // ---- nobody at the desk: switch the light off, ask the AI again when they return
    if (!r.someoneThere) {
      if (lamp::pwm() != 0) lamp::setPwm(0);
      pwmAcc = 0;
      if (!away) {
        away = true;
        Serial.println("[control] desk empty -> lamp off");
      }
      continue;
    }
    if (away) {
      away = false;
      if (aiAuto && ai::enabled()) {
        app::requestAiProfile(ai_logic::AiTrigger::Return, 0);
      }
    }

    // ---- closed loop: proportional step on PWM, filters from the profile
    if (static_cast<uint8_t>(pwmAcc + 0.5f) != lamp::pwm()) pwmAcc = lamp::pwm();  // after safe/away

    float error = profile.targetLux - r.lux;
    float tolerance = cfg::kLuxTolerance * profile.targetLux;
    if (fabsf(error) > tolerance) {
      pwmAcc += clampf(cfg::kKp * error, -cfg::kMaxPwmStep, cfg::kMaxPwmStep);
      pwmAcc = clampf(pwmAcc, 0, 255);
      lamp::setPwm(static_cast<uint8_t>(pwmAcc + 0.5f));

      if (lamp::pwm() == 255 && error > tolerance) glareShieldOn = false;
      if (lamp::pwm() == 0 && error < -tolerance) glareShieldOn = true;
    }
    profile.filters[lamp::kNd] = glareShieldOn;
    lamp::setFilters(profile.filters);  // rate-limited inside
  }
}

}  // namespace control
