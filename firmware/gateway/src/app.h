// Shared types, queues and state for the gateway tasks.
//
// Ownership rules (keep these in mind when answering "who writes what?"):
//   - EspNowRxTask writes node readings, SensorTask writes local sensor readings,
//     ControlTask writes lamp state and the active profile, CloudTask only reads.
//   - Every access to `app::state` goes through StateLock (a FreeRTOS mutex).
//   - Tasks talk to each other through queues; ISRs and radio callbacks only enqueue.
#pragma once
#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/event_groups.h>
#include <freertos/queue.h>
#include <freertos/semphr.h>

#include "ai_logic.h"
#include "config.h"
#include "message.h"

namespace app {

enum class Mode : uint8_t { Reading, Coding, Drawing };
const char *modeName(Mode m);
bool modeFromString(const char *s, Mode &out);

// Lighting target produced by the AI (or by the rule-based fallback).
struct Profile {
  float targetLux = 500.0f;
  uint16_t targetCct = 4000;
  bool filters[3] = {true, false, false};  // diffuser, ND, warm/CTO
  bool fromAi = false;
  char reason[ai_logic::kAiReasonMax] = "";
};

struct NodeState {
  bool used = false;
  uint8_t id = 0;
  uint32_t lastSeq = 0;
  uint32_t lastSeenMs = 0;  // last *telemetry* packet; ControlTask closes the loop on this
  uint32_t received = 0;    // unique packets (for packet delivery rate)
  uint32_t duplicates = 0;  // retries that arrived twice
  float lux = 0;
  uint16_t cct = 0;
  bool lostAlerted = false;

  // Self-reported health from SDL_MSG_SYS heartbeats. Kept separate from lastSeenMs on
  // purpose: a node that is alive but has no sensor data must not look like fresh lux.
  bool sysSeen = false;
  uint32_t lastSysMs = 0;
  bool pirPresent = false;  // filtered presence from the last heartbeat
  uint32_t uptimeS = 0;
  uint32_t freeHeap = 0;
  uint32_t minFreeHeap = 0;
  uint32_t txAttempts = 0;
  uint32_t txAcked = 0;
  uint8_t resetReason = 0;  // esp_reset_reason_t on the node
  uint8_t nodeChannel = 0;
  int16_t tempCdeg = 0;     // SoC temperature as reported by the node, 0.1 C units
};

// Which sensor currently sees someone. Stored as bits so the cloud can say "both".
enum PresenceSource : uint8_t {
  kPresencePir = 1u << 0,
  kPresenceToF = 1u << 1,
};

struct LocalSensors {
  uint16_t distMm = 0;
  bool distOk = false;       // last reading was a real target within range
  bool tofOk = false;        // VL53L0X is initialised and answering
  bool presence = false;     // fused PIR OR distance, with each sensor's hold time
  uint8_t presenceSrc = 0;   // PresenceSource bits
  uint32_t lastPresenceMs = 0;
  float busV = 0, currentMa = 0, powerMw = 0;
  bool inaOk = false;        // INA219 is initialised and the last read succeeded
  // Energy since boot, integrated from INA219 power. Indexed by app::Mode
  // (Reading, Coding, Drawing), so the report can quote power per mode.
  float energyWh = 0;
  float modeEnergyWh[3] = {0, 0, 0};
  uint32_t modeMs[3] = {0, 0, 0};
};

struct LampState {
  bool filters[3] = {false, false, false};
  uint8_t filterReady = 0;   // bit per filter in lamp::Filter order
  uint8_t filterManual = 0;
  uint8_t pwm = 0;
  bool safe = false;  // physical stop button is latched
  bool away = false;
  bool sensorReady = false;
  bool sensorOffline = false;
};

struct AiState {
  bool autoEnabled = true;  // user toggle (persisted in NVS)
  ai_logic::AiStatus status = ai_logic::AiStatus::Waiting;
  char reason[ai_logic::kAiReasonMax] = "";
  char lastError[ai_logic::kAiErrorMax] = "";
  uint32_t updatedEpoch = 0;
  uint32_t latencyMs = 0;
  float baseLux = 500.0f;
  uint32_t suggestions = 0;
  uint32_t accepted = 0;
  uint32_t adjusted = 0;
  uint32_t pendingTriggerMask = 0;
  uint32_t requestNotBeforeMs = 0;
  ai_logic::AiTrigger latestTrigger = ai_logic::AiTrigger::Startup;
};

struct State {
  NodeState nodes[cfg::kMaxNodes];
  LocalSensors local;
  LampState lamp;
  Profile profile;
  Mode mode = Mode::Reading;
  ai_logic::FeedbackLog<cfg::kFeedbackHistory> modeFeedback[3];
  int16_t prefPct = 0;
  AiState ai;
  bool cloudUp = false;
  uint32_t bufferedReadings = 0;
};

// ---- messages between tasks
enum class EventType : uint8_t {
  StopButton,
  SetMode,
  Feedback,
  ResetPreference,
  NewProfile,
  SetFilter,
  AutoFilters,
  SetAiAuto,
};
struct ControlEvent {
  EventType type;
  Mode mode;        // SetMode / NewProfile
  int8_t feedback;  // Feedback: +1 too bright, -1 too dim
  uint8_t filter;   // SetFilter: lamp::Filter index
  bool filterIn;
  bool aiAuto;           // SetAiAuto
  bool aiErrorFallback;  // NewProfile: true when consecutive errors require rule fallback
  Profile profile;       // NewProfile
};

struct TelemetryRecord {
  SdlTelemetry pkt;
  uint32_t epoch;  // gateway wall-clock time when received (0 if NTP not synced yet)
};

// A node health heartbeat plus the gateway's wall clock when it arrived. Not buffered while
// offline: a 2 s heartbeat has no value once it is minutes old, and the 10 s state snapshot
// already carries the latest health values.
struct NodeSysRecord {
  SdlSysStatus pkt;
  uint32_t epoch;
};

struct Alert {
  char text[cfg::kAlertTextMax];
};

// Event-group bits
constexpr EventBits_t kBitWifiUp = BIT0;
constexpr EventBits_t kBitMqttUp = BIT1;
constexpr EventBits_t kBitAiRequest = BIT2;
// Set once setup() has finished its first association attempt, so the status LED can tell
// "still trying to join" (white pulse) from "the attempt failed" (red blink).
constexpr EventBits_t kBitWifiTried = BIT3;
constexpr EventBits_t kBitTelemetryDue = BIT4;

extern State state;
extern SemaphoreHandle_t stateMutex;
extern QueueHandle_t qTelemetry;  // radio callback -> EspNowRxTask   (SdlTelemetry)
extern QueueHandle_t qNodeSys;    // radio callback -> EspNowRxTask   (SdlSysStatus)
extern QueueHandle_t qControl;    // ISR / cloud -> ControlTask       (ControlEvent)
extern QueueHandle_t qCloud;      // EspNowRxTask -> CloudTask        (TelemetryRecord)
extern QueueHandle_t qCloudSys;   // EspNowRxTask -> CloudTask        (NodeSysRecord)
extern QueueHandle_t qAlerts;     // any task -> CloudTask            (Alert)
extern EventGroupHandle_t events;

void init();  // create queues, mutex and event group (call once, before tasks start)

class StateLock {
 public:
  StateLock() { xSemaphoreTake(stateMutex, portMAX_DELAY); }
  ~StateLock() { xSemaphoreGive(stateMutex); }
  StateLock(const StateLock &) = delete;
  StateLock &operator=(const StateLock &) = delete;
};

void raiseAlert(const char *fmt, ...);
void requestAiProfile(ai_logic::AiTrigger trigger = ai_logic::AiTrigger::Manual,
                      uint32_t delayMs = 0);
void requestAiProfileLocked(ai_logic::AiTrigger trigger, uint32_t delayMs = 0);
void requestTelemetryNow();
uint32_t nowEpoch();  // 0 until NTP has synced

}  // namespace app
