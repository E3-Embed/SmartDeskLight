import {
  type CommandPayload,
  drainServerCommands,
  enqueueServerCommand,
  peekServerCommandSummary,
  type QueuedCommandsSummary,
  serverCommandBuffer,
} from "./command-buffer";
import { FILTERS, type FilterCommand } from "./filters";
import {
  applyMessage,
  raiseAlert,
  seedSamples,
  setLink,
  setQueuedCommands,
  setScenario,
} from "./store";
import {
  NODE_ID,
  TOPIC_GATEWAY_STATE,
  TOPIC_GATEWAY_STATUS,
  TOPIC_GATEWAY_TELEMETRY,
  TOPIC_SENSOR_HEALTH,
  TOPIC_SENSOR_STATUS,
  TOPIC_SENSOR_TELEMETRY,
} from "./topics";
import type { MockScenario, Mode, Sample } from "./types";

interface Sim {
  scenario: MockScenario;
  mode: Mode;
  targetLux: number;
  targetCct: number;
  lux: number;
  cct: number;
  pwm: number;
  presence: boolean;
  safe: boolean;
  filters: [boolean, boolean, boolean];
  filterManual: number;
  uptime: number;
  rx: number;
  seq: number;
  buffered: number;
  dropped: number;
  powerMw: number;
  energyWh: number;
  tick: number;
  dirty: boolean;
  lastGatewayAt: number;
  lastStateAt: number;
  lastHealthAt: number;
  lastStatusAt: number;
  rng: () => number;
  alertsSent: Set<string>;
}

interface Global {
  __sdlMockSim?: Sim;
  __sdlMockTimer?: ReturnType<typeof setInterval>;
  __sdlMockSeeded?: boolean;
}

const globalRef = globalThis as unknown as Global;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ruleProfile(mode: Mode, hour: number) {
  let targetLux = 500;
  let targetCct = 4000;
  let filters: [boolean, boolean, boolean] = [true, false, false];
  if (mode === "coding") {
    targetLux = 300;
    targetCct = 4500;
    filters = [true, true, false];
  } else if (mode === "drawing") {
    targetLux = 700;
    targetCct = 5000;
    filters = [true, false, false];
  }
  if (hour >= 20 || hour < 6) {
    targetCct = 3000;
    filters = [filters[0], filters[1], true];
  }
  return { targetLux, targetCct, filters };
}

function newSim(): Sim {
  const hour = new Date().getHours();
  const profile = ruleProfile("reading", hour);
  return {
    scenario: "normal",
    mode: "reading",
    targetLux: profile.targetLux,
    targetCct: profile.targetCct,
    lux: profile.targetLux - 18,
    cct: profile.targetCct - 90,
    pwm: 168,
    presence: true,
    safe: false,
    filters: profile.filters,
    filterManual: 0,
    uptime: 4160,
    rx: 40218,
    seq: 40304,
    buffered: 0,
    dropped: 0,
    powerMw: 2700,
    energyWh: 0.42,
    tick: 0,
    dirty: true,
    lastGatewayAt: 0,
    lastStateAt: 0,
    lastHealthAt: 0,
    lastStatusAt: 0,
    rng: mulberry32(20261116),
    alertsSent: new Set(),
  };
}

function noise(sim: Sim, amplitude: number): number {
  return (sim.rng() - 0.5) * 2 * amplitude;
}

function statePayload(sim: Sim) {
  return JSON.stringify({
    device: "sdl-gateway",
    n1_lux: Number((sim.lux + noise(sim, 1.5)).toFixed(1)),
    n1_cct: Math.round(sim.cct),
    n1_age_s: sim.scenario === "fault" ? Math.round(30 + sim.tick) : 0,
    n1_rx: sim.rx,
    n1_seq: sim.seq,
    n1_up_s: sim.uptime,
    n1_heap: 280_320,
    n1_temp_c: 43.7,
    n1_sys_age_s: sim.scenario === "fault" ? 30 : 1,
    dist_mm: sim.presence ? Math.round(530 + noise(sim, 35)) : 0,
    dist_ok: sim.presence ? 1 : 0,
    tof_ok: 1,
    presence: sim.presence ? 1 : 0,
    presence_src: sim.presence ? "pir+tof" : "none",
    lamp_mW: Math.round(sim.powerMw),
    bus_V: Number((12.04 + noise(sim, 0.03)).toFixed(2)),
    current_mA: Math.round(sim.powerMw / 12.04),
    ina_ok: 1,
    energy_Wh: Number(sim.energyWh.toFixed(3)),
    diffuser: sim.filters[0] ? 1 : 0,
    nd: sim.filters[1] ? 1 : 0,
    warm: sim.filters[2] ? 1 : 0,
    filter_ready: 0b111,
    filter_manual: sim.filterManual,
    pwm: Math.round(sim.pwm),
    safe: sim.safe ? 1 : 0,
    mode: sim.mode,
    target_lux: Math.round(sim.targetLux),
    target_cct: Math.round(sim.targetCct),
    ai: 1,
    buffered: sim.buffered,
    dropped: sim.dropped,
    heap: 168_400 - (sim.tick % 40) * 120,
    uptime_s: sim.uptime,
  });
}

function gatewayPayload(sim: Sim, reset = "poweron") {
  return JSON.stringify({
    device: "sdl-gateway",
    uptime_s: sim.uptime,
    wifi_up: sim.scenario === "offline" ? 0 : 1,
    wifi_code: sim.scenario === "offline" ? 6 : 3,
    rssi: Math.round(-54 + noise(sim, 6)),
    wifi_ch: 6,
    ip: "192.168.1.42",
    mqtt_fails: sim.scenario === "offline" ? 4 : 0,
    ntp: 1,
    time: Math.floor(Date.now() / 1000),
    heap: 168_400 - (sim.tick % 40) * 120,
    heap_min: 132_880,
    temp_c: Number((48.2 + noise(sim, 1.1)).toFixed(1)),
    reset,
    nodes: 1,
    mode: sim.mode,
    safe: sim.safe ? 1 : 0,
    pwm: Math.round(sim.pwm),
    dist_mm: sim.presence ? Math.round(530 + noise(sim, 35)) : 0,
    dist_ok: sim.presence ? 1 : 0,
    tof_ok: 1,
    presence: sim.presence ? 1 : 0,
    presence_src: sim.presence ? "pir+tof" : "none",
    lamp_mW: Math.round(sim.powerMw),
    bus_V: Number((12.04 + noise(sim, 0.03)).toFixed(2)),
    current_mA: Math.round(sim.powerMw / 12.04),
    ina_ok: 1,
    energy_Wh: Number(sim.energyWh.toFixed(3)),
    buffered: sim.buffered,
    dropped: sim.dropped,
  });
}

function sensorPayload(sim: Sim) {
  return JSON.stringify({
    node_id: NODE_ID,
    seq: sim.seq,
    ts: Math.floor(Date.now() / 1000),
    node_ms: sim.uptime * 1000,
    lux: Number(sim.lux.toFixed(1)),
    r: 40212,
    g: 39680,
    b: 36110,
    c: 13890,
    cct: Math.round(sim.cct),
  });
}

function healthPayload(sim: Sim) {
  return JSON.stringify({
    node_id: NODE_ID,
    seq: sim.seq,
    ts: Math.floor(Date.now() / 1000),
    node_ms: sim.uptime * 1000,
    uptime_s: sim.uptime,
    heap: 280_320,
    heap_min: 279_588,
    wifi_ch: 1,
    reset: "poweron",
    temp_c: 43.7,
    tx_acked: sim.rx,
    tx_attempts: sim.seq,
  });
}

function statusPayload(sim: Sim) {
  return JSON.stringify({
    ts: Math.floor(Date.now() / 1000),
    [NODE_ID]: sim.scenario === "fault" ? "offline" : "online",
  });
}

function once(sim: Sim, key: string, text: string) {
  if (sim.alertsSent.has(key)) return;
  sim.alertsSent.add(key);
  raiseAlert(text);
}

function publishState(sim: Sim) {
  applyMessage(TOPIC_GATEWAY_STATE, statePayload(sim));
  sim.lastStateAt = Date.now();
  sim.dirty = false;
}

function publishGateway(sim: Sim, reset = "poweron") {
  applyMessage(TOPIC_GATEWAY_TELEMETRY, gatewayPayload(sim, reset));
  sim.lastGatewayAt = Date.now();
}

function publishTelemetry(sim: Sim) {
  applyMessage(TOPIC_SENSOR_TELEMETRY, sensorPayload(sim));
}

function publishHealth(sim: Sim) {
  applyMessage(TOPIC_SENSOR_HEALTH, healthPayload(sim));
  sim.lastHealthAt = Date.now();
}

function publishStatus(sim: Sim) {
  applyMessage(TOPIC_SENSOR_STATUS, statusPayload(sim));
  sim.lastStatusAt = Date.now();
}

function advance(sim: Sim) {
  sim.tick += 1;
  sim.uptime += 1;
  sim.seq += 1;
  sim.energyWh += sim.powerMw / 1000 / 3600;  // one tick is one second
  if (sim.rng() > 0.002) sim.rx += 1;

  if (sim.scenario === "fault") {
    return;
  }

  if (sim.scenario === "away") {
    sim.presence = false;
    sim.pwm = Math.max(0, sim.pwm - 18);
    sim.lux = Math.max(0, sim.lux - 24);
    sim.powerMw = 260 + sim.pwm * 14.6;
    if (sim.pwm === 0) sim.lux = Math.max(0, sim.lux - 4);
    return;
  }

  sim.presence = true;

  if (sim.scenario === "safe") {
    sim.safe = true;
    sim.pwm = 128;
    sim.filters = [false, false, false];
    sim.lux += (520 - sim.lux) * 0.18;
    sim.cct += (3900 - sim.cct) * 0.1;
    sim.powerMw = 260 + sim.pwm * 14.6;
    return;
  }

  sim.safe = false;
  const error = sim.targetLux - sim.lux;
  sim.pwm += Math.max(-12, Math.min(12, error * 0.08));
  sim.pwm = Math.max(0, Math.min(255, sim.pwm));
  sim.lux += Math.max(-30, Math.min(30, error * 0.12)) + noise(sim, 2.2);
  sim.lux = Math.max(0, sim.lux);
  const cctError = sim.targetCct - sim.cct;
  sim.cct += Math.max(-70, Math.min(70, cctError * 0.12)) + noise(sim, 12);
  sim.powerMw = 260 + sim.pwm * 14.6;
}

function loop() {
  const sim = globalRef.__sdlMockSim;
  if (!sim) return;

  if (sim.scenario === "offline") return;

  advance(sim);

  if (sim.scenario !== "fault") {
    publishTelemetry(sim);
  }

  const now = Date.now();
  if (sim.dirty || now - sim.lastStateAt >= 10_000) publishState(sim);
  if (now - sim.lastGatewayAt >= 2_000) publishGateway(sim);
  if (now - sim.lastHealthAt >= 2_000) publishHealth(sim);
  if (now - sim.lastStatusAt >= 30_000) publishStatus(sim);

  if (sim.scenario === "fault") {
    once(
      sim,
      "fault",
      "Sensor node N1 timeout: holding safe output",
    );
  }
  if (sim.scenario === "safe") {
    once(sim, "safe", "Stop button pressed: lamp in safe state");
  }
}

function seedHistory(sim: Sim) {
  if (globalRef.__sdlMockSeeded) return;
  globalRef.__sdlMockSeeded = true;

  const now = Date.now();
  const samples: Sample[] = [];
  const rng = mulberry32(99173);
  for (let i = 720; i >= 1; i -= 1) {
    const t = now - i * 10_000;
    const ageMin = (now - t) / 60_000;
    const targetLux = ageMin > 38 ? 300 : 500;
    const targetCct = ageMin > 38 ? 4500 : 4000;
    const wave = Math.sin(i / 11) * 14 + Math.cos(i / 7) * 5;
    const lux = targetLux + wave + (rng() - 0.5) * 8;
    const pwm = Math.max(
      0,
      Math.min(255, Math.round(96 + (targetLux - 300) * 0.22 + Math.sin(i / 9) * 5)),
    );
    samples.push({
      t,
      lux: Number(lux.toFixed(1)),
      cct: Math.round(targetCct + Math.cos(i / 9) * 110 + (rng() - 0.5) * 40),
      targetLux,
      targetCct,
      pwm,
    });
  }
  seedSamples(samples);
}

export function startMock(): void {
  if (globalRef.__sdlMockTimer) return;

  const sim = globalRef.__sdlMockSim ?? newSim();
  globalRef.__sdlMockSim = sim;

  seedHistory(sim);
  setLink("online");
  applyMessage(TOPIC_GATEWAY_STATUS, "online");
  publishState(sim);
  publishGateway(sim);
  publishTelemetry(sim);
  publishHealth(sim);
  publishStatus(sim);
  setScenario(sim.scenario);

  globalRef.__sdlMockTimer = setInterval(loop, 1000);
}

export function setMockScenario(next: MockScenario): void {
  const sim = globalRef.__sdlMockSim;
  if (!sim) return;

  const previous = sim.scenario;
  const wasOffline = previous === "offline" && next !== "offline";
  sim.scenario = next;
  setScenario(next);

  if (wasOffline) {
    setLink("online");
    applyMessage(TOPIC_GATEWAY_STATUS, "online");
    sim.buffered = 0;
    raiseAlert("Cloud connection restored: buffered readings flushed");
  }
  if (next === "offline") {
    setLink("offline", "Simulated: gateway disconnected");
    applyMessage(TOPIC_GATEWAY_STATUS, "offline");
  }
  if (next === "fault") {
    sim.alertsSent.delete("fault");
    sim.filterManual = 0;
    sim.filters = [false, false, false];
  }
  if (next === "safe") {
    sim.alertsSent.delete("safe");
    sim.safe = true;
    sim.presence = true;
    sim.pwm = 128;
    sim.filters = [false, false, false];
    sim.filterManual = 0;
  }
  if (next === "away") {
    sim.presence = false;
    sim.safe = false;
  }
  if (next === "reboot") {
    sim.uptime = 0;
    sim.rx = 0;
    sim.seq = 0;
    sim.energyWh = 0;
    sim.safe = false;
    sim.presence = true;
    sim.pwm = 0;
    sim.filterManual = 0;
    const profile = ruleProfile(sim.mode, new Date().getHours());
    sim.targetLux = profile.targetLux;
    sim.targetCct = profile.targetCct;
    sim.filters = profile.filters;
    sim.alertsSent.clear();
    raiseAlert("Gateway restarted (panic) — uptime reset to 0");
    publishGateway(sim, "panic");
    sim.scenario = "normal";
    setScenario("normal");
    sim.dirty = true;
    publishState(sim);
    flushMockBuffer(wasOffline);
    return;
  }
  if (next === "normal") {
    const profile = ruleProfile(sim.mode, new Date().getHours());
    sim.safe = false;
    sim.presence = true;
    sim.targetLux = profile.targetLux;
    sim.targetCct = profile.targetCct;
    sim.filters = profile.filters;
    sim.filterManual = 0;
    sim.alertsSent.clear();
    sim.lux = Math.max(40, sim.lux);
  }
  sim.dirty = true;
  publishState(sim);
  publishGateway(sim);
  flushMockBuffer(wasOffline);
}

function flushMockBuffer(wasOffline: boolean): void {
  if (!wasOffline || serverCommandBuffer().isEmpty()) return;
  const payloads = drainServerCommands();
  for (const payload of payloads) {
    mockCommand(payload);
  }
  setQueuedCommands(peekServerCommandSummary());
}

export function mockScenario(): MockScenario {
  return globalRef.__sdlMockSim?.scenario ?? "normal";
}

export function sendOrBufferMockCmd(command: CommandPayload): {
  queued: boolean;
  queue: QueuedCommandsSummary;
} {
  const sim = globalRef.__sdlMockSim;
  if (!sim || sim.scenario === "offline") {
    const queue = enqueueServerCommand(command);
    setQueuedCommands(queue);
    return { queued: true, queue };
  }
  mockCommand(command);
  return { queued: false, queue: peekServerCommandSummary() };
}

export function mockCommand(command: { mode?: Mode; feedback?: "too_bright" | "too_dim" }): boolean {
  const sim = globalRef.__sdlMockSim;
  if (!sim) return false;

  if (command.mode) {
    const profile = ruleProfile(command.mode, new Date().getHours());
    sim.mode = command.mode;
    sim.targetLux = profile.targetLux;
    sim.targetCct = profile.targetCct;
    for (const { index } of FILTERS) {
      if (sim.filterManual & (1 << index)) profile.filters[index] = sim.filters[index];
    }
    sim.filters = profile.filters;
  }

  if (command.feedback) {
    const factor = command.feedback === "too_bright" ? 0.85 : 1.15;
    sim.targetLux = Math.round(
      Math.max(200, Math.min(750, sim.targetLux * factor)),
    );
  }

  sim.dirty = true;
  publishState(sim);
  publishGateway(sim);
  return true;
}

export function mockFilterCommand(command: FilterCommand): boolean {
  const sim = globalRef.__sdlMockSim;
  if (!sim || sim.safe || sim.scenario === "offline" || sim.scenario === "fault") return false;

  if (command.filter === "auto") {
    sim.filterManual = 0;
    sim.filters = ruleProfile(sim.mode, new Date().getHours()).filters;
  } else {
    const filter = FILTERS.find(({ key }) => key === command.filter);
    if (!filter) return false;
    sim.filterManual |= 1 << filter.index;
    sim.filters[filter.index] = command.enabled;
  }
  publishState(sim);
  publishGateway(sim);
  return true;
}
