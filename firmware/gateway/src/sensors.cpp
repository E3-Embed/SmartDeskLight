#include "sensors.h"

#include <VL53L0X.h>
#include <Wire.h>

#include "app.h"
#include "ina219.h"

// SensorTask owns the gateway's I2C bus. It polls VL53L0X and INA219 on a fixed cadence
// and combines ToF presence with the PIR status received from the primary node.
//
// A sensor that is absent at boot (or stops answering) is retried every kSensorRetryMs,
// which is what makes "unplug it and plug it back in" recover without a reboot.
namespace sensors {
namespace {

VL53L0X tof;
Ina219 ina(Wire);

bool tofReady = false;
bool inaReady = false;
bool tofMissingAlerted = false;
bool inaMissingAlerted = false;
uint32_t lastTofTryMs = 0;
uint32_t lastInaTryMs = 0;
uint8_t tofFails = 0;
uint8_t inaFails = 0;

uint32_t lastSensorDebugMs = 0;

// VL53L0X: a person closer than kPresenceDistanceMm, confirmed and then held briefly so a
// hand or a book crossing the beam does not flap presence.
bool tofCloseLatch = false;
uint32_t tofCloseSinceMs = 0;
uint32_t tofLastCloseMs = 0;
bool tofPresent = false;

uint32_t lastEnergyMs = 0;

bool initTof() {
  tof.setBus(&Wire);
  tof.setTimeout(50);  // ms; a missing part must not block the 200 ms loop
  if (!tof.init()) return false;
  tof.setMeasurementTimingBudget(33000);  // 33 ms is the library default; make it explicit
  tof.startContinuous(100);               // a fresh range every 100 ms
  return true;
}

bool initIna() { return ina.begin(cfg::kInaShuntOhms, cfg::kInaMaxCurrentA); }

// Same wording the cloud publishes in presence_src, so the serial log and the dashboard agree.
const char *presenceSourceName(uint8_t src) {
  const bool pir = (src & app::kPresencePir) != 0;
  const bool tof = (src & app::kPresenceToF) != 0;
  if (pir && tof) return "pir+tof";
  if (pir) return "pir";
  if (tof) return "tof";
  return "none";
}

// Returns true when a valid target was measured. Also updates tofPresent.
bool readTof(uint32_t now, uint16_t &mm) {
  if (!tofReady) {
    tofCloseLatch = false;
    if (tofPresent && now - tofLastCloseMs > cfg::kDistanceHoldMs) tofPresent = false;
    return false;
  }

  mm = tof.readRangeContinuousMillimeters();
  const bool timedOut = tof.timeoutOccurred();
  const bool valid = !timedOut && mm >= 30 && mm <= cfg::kDistanceValidMaxMm;

  if (timedOut) {
    if (++tofFails >= cfg::kSensorFailLimit) {
      tofFails = 0;
      tofReady = false;
      tofMissingAlerted = true;
      tof.stopContinuous();
      app::raiseAlert("VL53L0X stopped answering: re-initialising");
    }
  } else {
    tofFails = 0;
  }

  if (valid && mm <= cfg::kPresenceDistanceMm) {
    if (!tofCloseLatch) {
      tofCloseLatch = true;
      tofCloseSinceMs = now;
    }
    if (now - tofCloseSinceMs >= cfg::kDistanceConfirmMs) {
      tofPresent = true;
      tofLastCloseMs = now;
    }
  } else {
    tofCloseLatch = false;
  }
  if (tofPresent && now - tofLastCloseMs > cfg::kDistanceHoldMs) tofPresent = false;

  return valid;
}

}  // namespace

void begin() {
  Wire.begin(cfg::kPinSda, cfg::kPinScl, 400000);

  tofReady = initTof();
  inaReady = initIna();
  tofMissingAlerted = !tofReady;
  inaMissingAlerted = !inaReady;

  // Seed the away timer even if neither sensor has detected anyone since boot.
  const uint32_t now = millis();
  {
    app::StateLock lock;
    app::state.local.lastPresenceMs = now ? now : 1;
  }
  lastEnergyMs = now;

  Serial.printf("[sensors] VL53L0X %s, INA219 %s\n", tofReady ? "ok" : "MISSING",
                inaReady ? "ok" : "MISSING");
  if (!tofReady || !inaReady) {
    app::raiseAlert("Gateway sensor missing at boot (VL53L0X %s, INA219 %s)",
                    tofReady ? "ok" : "missing", inaReady ? "ok" : "missing");
  }
}

void task(void *) {
  TickType_t lastWake = xTaskGetTickCount();
  for (;;) {
    const uint32_t now = millis();

    // ---- retry sensors that are absent or gave up
    if (!tofReady && now - lastTofTryMs >= cfg::kSensorRetryMs) {
      lastTofTryMs = now;
      tofReady = initTof();
      if (tofReady && tofMissingAlerted) {
        tofMissingAlerted = false;
        app::raiseAlert("VL53L0X back online");
      }
      Serial.printf("[sensors] VL53L0X re-init %s\n", tofReady ? "ok" : "failed");
    }
    if (!inaReady && now - lastInaTryMs >= cfg::kSensorRetryMs) {
      lastInaTryMs = now;
      inaReady = initIna();
      if (inaReady && inaMissingAlerted) {
        inaMissingAlerted = false;
        app::raiseAlert("INA219 back online");
      }
      Serial.printf("[sensors] INA219 re-init %s\n", inaReady ? "ok" : "failed");
    }

    uint16_t mm = 0;
    const bool distOk = readTof(now, mm);

    // ---- INA219 -> volts / amps / watts, then integrate into Wh
    float v = 0, ma = 0, mw = 0;
    bool inaOk = false;
    if (inaReady) {
      inaOk = ina.read(v, ma, mw);
      if (!inaOk) {
        if (++inaFails >= cfg::kSensorFailLimit) {
          inaFails = 0;
          inaReady = false;
          inaMissingAlerted = true;
          app::raiseAlert("INA219 stopped answering: re-initialising");
        }
      } else {
        inaFails = 0;
      }
    }

    uint32_t dt = now - lastEnergyMs;
    lastEnergyMs = now;
    if (dt > cfg::kEnergyDtMaxMs) dt = cfg::kEnergyDtMaxMs;  // a blocking init is not a load

    uint8_t presenceSrc = tofPresent ? app::kPresenceToF : 0;
    {
      app::StateLock lock;
      const uint32_t presenceNow = millis();
      for (const auto &node : app::state.nodes) {
        if (node.used && node.id == cfg::kPrimaryNodeId && node.sysSeen && node.pirPresent &&
            presenceNow - node.lastSysMs < cfg::kNodeStaleMs) {
          presenceSrc |= app::kPresencePir;
          break;
        }
      }
      auto &s = app::state.local;
      s.distMm = distOk ? mm : 0;  // 0/8190 both mean "no target"; never hand those to the AI
      s.distOk = distOk;
      s.tofOk = tofReady;
      s.presence = presenceSrc != 0;
      s.presenceSrc = presenceSrc;
      if (s.presence) s.lastPresenceMs = presenceNow;
      s.inaOk = inaReady && inaOk;
      if (inaOk) {
        s.busV = v;
        s.currentMa = ma;
        s.powerMw = mw;
        const float wh = (mw / 1000.0f) * (static_cast<float>(dt) / 3600000.0f);
        int mode = static_cast<int>(app::state.mode);
        if (mode < 0 || mode > 2) mode = 0;
        s.energyWh += wh;
        s.modeEnergyWh[mode] += wh;
        s.modeMs[mode] += dt;
      } else {
        s.busV = 0;
        s.currentMa = 0;
        s.powerMw = 0;
      }
    }

    if (cfg::kSensorDebug && now - lastSensorDebugMs >= cfg::kSensorDebugPeriodMs) {
      lastSensorDebugMs = now;
      Serial.printf("[sens] tof=%d %umm pres=%d src=%s\n", distOk ? 1 : 0,
                    static_cast<unsigned>(mm), presenceSrc != 0 ? 1 : 0,
                    presenceSourceName(presenceSrc));
      if (inaOk) {
        Serial.printf("[ina219] %.3f V %.1f mA %.1f mW\n", v, ma, mw);
      } else {
        Serial.println("[ina219] no valid reading");
      }
    }

    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(cfg::kSensorPeriodMs));
  }
}

}  // namespace sensors
