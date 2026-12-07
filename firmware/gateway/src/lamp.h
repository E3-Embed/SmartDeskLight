// Lamp actuation: three servo-driven flip filters + LED PWM.
// After begin() in setup, only ControlTask calls these functions.
#pragma once
#include <stdint.h>

namespace lamp {

enum Filter : uint8_t { kDiffuser = 0, kNd = 1, kWarm = 2 };

void begin();

// Sets new targets. Rate-limited unless `force` is set (safe state).
// Returns true if a target changed.
bool setFilters(const bool want[3], bool force = false);

void setPwm(uint8_t duty);
uint8_t pwm();
const bool *filters();

// Folds all filters out and sets the LED to medium brightness.
void enterSafeState();

// Call at kServoStepMs while busy. Releases PWM after the target settles.
bool busy();
void service();
void printServoStatus();
void moveServoManually(uint8_t motor, bool center);  // Motor numbers 1–3.
bool setManualFilter(Filter filter, bool in);
uint8_t readyFilterMask();
uint8_t manualFilterMask();
// With targets, restores manually overridden axes immediately.
void resumeAutomatic(const bool targets[3] = nullptr);

}  // namespace lamp
