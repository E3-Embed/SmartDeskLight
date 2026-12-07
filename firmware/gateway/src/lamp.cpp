#include "lamp.h"

#include <Arduino.h>
#include <Preferences.h>
#include <string.h>

#include "config.h"

namespace lamp {
namespace {

constexpr uint8_t kLedChannel = 0;
// Channels 2 and 3 share timer 1. Channel 4 uses timer 2. The LED uses timer 0.
constexpr uint8_t kServoChannel[3] = {2, 3, 4};
constexpr uint32_t kServoPeriodUs = 1000000UL / cfg::kServoPwmHz;
constexpr Filter kMotorOrder[] = {kDiffuser, kWarm, kNd};
constexpr char kSettledPulseKey[] = "settled_us";

struct ServoAxis {
  uint16_t pulseUs = cfg::kServoCenterUs;
  uint16_t targetUs = cfg::kServoCenterUs;
  uint16_t settledUs = 0;
  uint32_t lastPulseMs = 0;
  bool ready = false;
  bool pulseKnown = false;
  bool active = false;
  bool startingUp = false;
  bool targetIn = false;
  bool manual = false;
  bool returnToCenter = false;
};

ServoAxis axes[3];
Preferences servoPositions;
uint16_t savedPulses[3] = {};
bool storageReady = false;
bool current[3] = {false, false, false};
uint32_t lastChangeMs = 0;
uint8_t duty = 0;

void loadSettledPulses() {
  storageReady = servoPositions.begin("servo_pos", false);
  if (!storageReady) {
    Serial.println("[lamp] NVS unavailable for servo positions");
    return;
  }
  if (servoPositions.isKey(kSettledPulseKey) &&
      servoPositions.getBytes(kSettledPulseKey, savedPulses, sizeof(savedPulses)) !=
          sizeof(savedPulses)) {
    memset(savedPulses, 0, sizeof(savedPulses));
    Serial.println("[lamp] Could not read saved servo positions");
  }
}

void saveSettledPulses() {
  if (!storageReady) return;
  uint16_t pulses[3];
  for (int i = 0; i < 3; i++) pulses[i] = axes[i].settledUs;
  if (memcmp(savedPulses, pulses, sizeof(pulses)) == 0) return;
  if (servoPositions.putBytes(kSettledPulseKey, pulses, sizeof(pulses)) == sizeof(pulses)) {
    memcpy(savedPulses, pulses, sizeof(pulses));
  } else {
    Serial.println("[lamp] Could not save settled servo positions");
  }
}

void writePulse(int i, uint16_t pulseUs) {
  const uint32_t duty = (pulseUs * (1UL << cfg::kServoPwmBits) + kServoPeriodUs / 2) /
                        kServoPeriodUs;
  ledcWrite(kServoChannel[i], duty);
}

void startServo(int i, uint32_t now) {
  auto &axis = axes[i];
  if (axis.active) return;
  writePulse(i, axis.pulseUs);
  axis.lastPulseMs = now;
  axis.active = true;
}

bool setTarget(int i, uint16_t pulseUs, bool in, uint32_t now) {
  auto &axis = axes[i];
  const uint16_t targetUs = constrain(pulseUs, cfg::kServoMinUs, cfg::kServoMaxUs);
  if (axis.targetUs == targetUs && (axis.active || axis.pulseUs == targetUs)) return false;
  axis.targetUs = targetUs;
  axis.targetIn = in;
  if (axis.pulseUs == targetUs) current[i] = in;
  startServo(i, now);
  return true;
}

}  // namespace

void begin() {
  ledcSetup(kLedChannel, cfg::kLedPwmFreqHz, cfg::kLedPwmBits);
  ledcAttachPin(cfg::kPinLedPwm, kLedChannel);
  setPwm(0);
  loadSettledPulses();
  for (int i = 0; i < 3; i++) {
    axes[i].ready = ledcSetup(kServoChannel[i], cfg::kServoPwmHz, cfg::kServoPwmBits) != 0;
    if (axes[i].ready) {
      ledcWrite(kServoChannel[i], 0);
    } else {
      Serial.printf("[lamp] PWM setup failed on GPIO %d\n", cfg::kPinServo[i]);
    }
  }
  // Duty changes latch on the next frame. Route the pins only after zero duty has latched.
  delay(kServoPeriodUs / 1000 + 1);
  for (int i = 0; i < 3; i++) {
    auto &axis = axes[i];
    const uint16_t saved = savedPulses[i];
    if (saved >= cfg::kServoMinUs && saved <= cfg::kServoMaxUs) {
      axis.settledUs = saved;
      axis.pulseUs = saved;
      axis.pulseKnown = true;
      current[i] = saved == cfg::kServoInUs;
    }
    if (!axis.ready) continue;
    ledcAttachPin(cfg::kPinServo[i], kServoChannel[i]);
    if (axis.pulseKnown) {
      axis.targetUs = constrain(cfg::kServoCenterApproachUs, cfg::kServoMinUs, cfg::kServoMaxUs);
      axis.returnToCenter = true;
      axis.startingUp = true;
      Serial.printf("[lamp] GPIO%d restored %u us\n", cfg::kPinServo[i],
                    static_cast<unsigned>(saved));
    } else {
      Serial.printf("[lamp] GPIO%d waiting for initial center command\n", cfg::kPinServo[i]);
    }
  }
  lastChangeMs = millis();
}

bool setFilters(const bool want[3], bool force) {
  const uint32_t now = millis();
  if (!force && now - lastChangeMs < cfg::kServoMinIntervalMs) return false;

  bool changed = false;
  for (int i = 0; i < 3; i++) {
    auto &axis = axes[i];
    if (!axis.ready || !axis.pulseKnown || (!force && (axis.manual || axis.startingUp))) continue;
    axis.startingUp = false;
    axis.returnToCenter = false;
    const uint16_t pulseUs = want[i] ? cfg::kServoInUs : cfg::kServoOutUs;
    changed |= setTarget(i, pulseUs, want[i], now);
  }
  if (!changed) return false;
  lastChangeMs = now;
  Serial.printf("[lamp] targets diffuser=%u nd=%u warm=%u us\n",
                axes[0].targetUs, axes[1].targetUs, axes[2].targetUs);
  return true;
}

void setPwm(uint8_t value) {
  duty = value;
  ledcWrite(kLedChannel, value);
}

uint8_t pwm() { return duty; }
const bool *filters() { return current; }

void enterSafeState() {
  resumeAutomatic();
  const bool allOut[3] = {false, false, false};
  setFilters(allOut, true);
  setPwm(cfg::kSafePwm);
}

bool busy() {
  for (const auto &axis : axes) {
    if (axis.active || axis.startingUp) return true;
  }
  return false;
}

void service() {
  const uint32_t now = millis();
  bool settled = false;
  for (int i = 0; i < 3; i++) {
    auto &axis = axes[i];
    if (axis.startingUp) startServo(i, now);
    if (!axis.active) continue;
    const uint32_t elapsed = now - axis.lastPulseMs;
    if (axis.returnToCenter && axis.pulseUs == axis.targetUs &&
        elapsed >= cfg::kServoCenterHoldMs) {
      axis.returnToCenter = false;
      setTarget(i, cfg::kServoInUs, true, now);
    }
    if (axis.pulseUs == axis.targetUs) {
      if (elapsed < cfg::kServoSettleMs) continue;
      // Let the last frame finish without disconnecting the signal midway through a pulse.
      ledcWrite(kServoChannel[i], 0);
      axis.active = false;
      axis.startingUp = false;
      axis.settledUs = axis.pulseUs;
      settled = true;
    } else if (elapsed >= cfg::kServoStepMs) {
      const int stepUs = axis.startingUp && axis.returnToCenter ? cfg::kServoStartupStepUs
                                                               : cfg::kServoStepUs;
      const int delta = static_cast<int>(axis.targetUs) - axis.pulseUs;
      axis.pulseUs += constrain(delta, -stepUs, stepUs);
      writePulse(i, axis.pulseUs);
      axis.lastPulseMs = now;
      if (axis.pulseUs == axis.targetUs) current[i] = axis.targetIn;
    }
  }
  if (settled) saveSettledPulses();
}

void moveServoManually(uint8_t motor, bool center) {
  const Filter i = kMotorOrder[motor - 1];
  auto &axis = axes[i];
  if (!axis.ready) {
    Serial.printf("Motor %u GPIO%d: PWM unavailable\n", static_cast<unsigned>(motor),
                  cfg::kPinServo[i]);
    return;
  }
  if (!axis.pulseKnown && !center) {
    Serial.printf("Motor %u: align the arm at center and send %uc first\n",
                  static_cast<unsigned>(motor), static_cast<unsigned>(motor));
    return;
  }
  const uint32_t now = millis();
  // The first center command confirms the arm was aligned to the default center pulse.
  axis.pulseKnown = true;
  axis.startingUp = false;
  axis.manual = true;
  axis.returnToCenter = center;
  const uint16_t pulseUs = center ? cfg::kServoCenterApproachUs : cfg::kServoOutUs;
  setTarget(i, pulseUs, false, now);
  startServo(i, now);
  if (axis.pulseUs == axis.targetUs) axis.lastPulseMs = now;
  Serial.printf("Motor %u GPIO%d: manual target=%d us\n", static_cast<unsigned>(motor),
                cfg::kPinServo[i], center ? cfg::kServoCenterUs : axis.targetUs);
}

void resumeAutomatic(const bool targets[3]) {
  const uint32_t now = millis();
  for (int i = 0; i < 3; i++) {
    auto &axis = axes[i];
    if (!axis.manual) continue;
    axis.manual = false;
    if (targets) {
      axis.returnToCenter = false;
      const bool in = targets[i];
      setTarget(i, in ? cfg::kServoInUs : cfg::kServoOutUs, in, now);
    }
  }
}

uint8_t readyFilterMask() {
  uint8_t mask = 0;
  for (int i = 0; i < 3; i++) {
    if (axes[i].ready && axes[i].pulseKnown && !axes[i].startingUp) mask |= 1U << i;
  }
  return mask;
}

uint8_t manualFilterMask() {
  uint8_t mask = 0;
  for (int i = 0; i < 3; i++) {
    if (axes[i].manual) mask |= 1U << i;
  }
  return mask;
}

bool setManualFilter(Filter filter, bool in) {
  if ((readyFilterMask() & (1U << filter)) == 0) return false;
  auto &axis = axes[filter];
  axis.manual = true;
  axis.returnToCenter = false;
  setTarget(filter, in ? cfg::kServoInUs : cfg::kServoOutUs, in, millis());
  return true;
}

void printServoStatus() {
  for (unsigned motor = 0; motor < 3; motor++) {
    const Filter i = kMotorOrder[motor];
    const auto &axis = axes[i];
    if (!axis.ready) {
      Serial.printf("Motor %u GPIO%d: PWM unavailable\n", motor + 1, cfg::kPinServo[i]);
      continue;
    }
    if (!axis.pulseKnown) {
      Serial.printf("Motor %u GPIO%d: PWM=OFF, initial center required\n", motor + 1,
                    cfg::kPinServo[i]);
      continue;
    }
    const char *mode = axis.startingUp ? "startup" : axis.manual ? "manual" : "auto";
    Serial.printf("Motor %u GPIO%d: last=%d us target=%d us saved=%d us PWM=%s mode=%s\n",
                  motor + 1, cfg::kPinServo[i], axis.pulseUs, axis.targetUs, savedPulses[i],
                  axis.active ? "ON" : "OFF", mode);
  }
}

}  // namespace lamp
