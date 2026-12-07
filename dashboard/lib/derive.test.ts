import { describe, expect, it } from "vitest";
import { derive } from "./derive";
import { FILTERS, filterControlError, parseFilterCommand } from "./filters";
import type { PublicState, SensorState } from "./types";

const NOW = 1_700_000_000_000;

describe("filter controls", () => {
  it("keeps the display order separate from the hardware telemetry order", () => {
    const state = makeState({ gateway: { nd: 1, warm: 0, diffuser: 1, filter_ready: 7, filter_manual: 2 }, gatewayAt: NOW - 500 });
    const lamp = derive(state, NOW);
    expect(FILTERS.map(({ name, index, motor }) => [name, lamp.filters[index], motor])).toEqual([
      ["Glare shield", true, 3],
      ["Warm filter", false, 2],
      ["Soft diffuser", true, 1],
    ]);
    expect(lamp.filterReady).toBe(7);
    expect(lamp.filterManual).toBe(2);
    expect(filterControlError(lamp)).toBeNull();
    expect(filterControlError(derive({ ...state, gateway: { ...state.gateway, safe: 1 } }, NOW)))
      .toMatch(/Safety stop/);
  });

  it("requires an explicit boolean and accepts returning all filters to auto", () => {
    expect(parseFilterCommand({ filter: "nd", enabled: false })).toEqual({ filter: "nd", enabled: false });
    expect(parseFilterCommand({ filter: "auto" })).toEqual({ filter: "auto" });
    expect(parseFilterCommand({ filter: "nd", enabled: "false" })).toBeNull();
    expect(parseFilterCommand({ filter: "unknown", enabled: true })).toBeNull();
  });
});

function sensors(overrides: Partial<SensorState> = {}): SensorState {
  return {
    status: { ts: Math.floor(NOW / 1000), N1: "online" },
    statusAt: NOW - 2000,
    telemetry: { node_id: "N1", seq: 10, lux: 500, cct: 4000 },
    telemetryAt: NOW - 1000,
    health: { node_id: "N1", tx_acked: 990, tx_attempts: 1000 },
    healthAt: NOW - 1000,
    ...overrides,
  };
}

function makeState(overrides: Partial<PublicState> = {}): PublicState {
  return {
    source: "mock",
    link: "online",
    linkError: null,
    status: "online",
    statusAt: NOW - 1000,
    snapshot: {
      n1_lux: 500,
      n1_cct: 4000,
      n1_age_s: 0,
      n1_rx: 99,
      n1_seq: 100,
      presence: 1,
      dist_mm: 520,
      lamp_mW: 2600,
      pwm: 160,
      safe: 0,
      mode: "reading",
      target_lux: 500,
      target_cct: 4000,
      diffuser: 1,
      nd: 0,
      warm: 0,
      ai: 1,
      buffered: 0,
      dropped: 0,
      uptime_s: 120,
    },
    snapshotAt: NOW - 1000,
    gateway: {
      uptime_s: 120,
      heap: 168000,
      heap_min: 132000,
      rssi: -54,
      reset: "poweron",
      mode: "reading",
      safe: 0,
    },
    gatewayAt: NOW - 1000,
    sensors: sensors(),
    alerts: [],
    mockScenario: "normal",
    serverTime: NOW,
    ...overrides,
  };
}

describe("derive", () => {
  it("is steady inside the ±7% band", () => {
    const state = makeState({
      sensors: sensors({ telemetry: { node_id: "N1", lux: 520, cct: 4000 } }),
    });
    expect(derive(state, NOW).state).toBe("steady");
    expect(derive(state, NOW).inTolerance).toBe(true);
  });

  it.each([465, 535])("includes %i lx at the edge of the 500 lx tolerance band", (lux) => {
    const state = makeState({ sensors: sensors({ telemetry: { node_id: "N1", lux } }) });
    expect(derive(state, NOW).state).toBe("steady");
  });

  it("is adjusting outside the band", () => {
    const state = makeState({
      sensors: sensors({ telemetry: { node_id: "N1", lux: 400, cct: 4000 } }),
    });
    const derived = derive(state, NOW);
    expect(derived.state).toBe("adjusting");
    expect(derived.errorPct).toBeCloseTo(-20, 1);
  });

  it("reports away when presence is zero", () => {
    const state = makeState({ snapshot: { ...makeState().snapshot, presence: 0 } });
    expect(derive(state, NOW).state).toBe("away");
  });

  it("uses the gateway's five-minute away decision instead of a momentary loss of presence", () => {
    const gateway = { ...makeState().gateway, presence: 0, away: 0 };
    const state = makeState({ gateway, gatewayAt: NOW - 500 });
    expect(derive(state, NOW).state).toBe("steady");
    expect(derive({ ...state, gateway: { ...gateway, away: 1 } }, NOW).state).toBe("away");
  });

  it("uses newer gateway telemetry to clear a stale safety stop and show live targets", () => {
    const state = makeState({
      snapshot: { ...makeState().snapshot, safe: 1 },
      gateway: { ...makeState().gateway, safe: 0, target_lux: 520, diffuser: 0, nd: 1, warm: 1 },
      gatewayAt: NOW - 500,
    });
    expect(derive(state, NOW)).toMatchObject({
      state: "steady",
      targetLux: 520,
      filters: [false, true, true],
    });
  });

  it("prefers fresh gateway telemetry for presence and power", () => {
    const state = makeState({
      gateway: {
        ...makeState().gateway,
        presence: 0,
        presence_src: "none",
        lamp_mW: 120,
        energy_Wh: 1.25,
      },
      gatewayAt: NOW - 1000,
    });
    const derived = derive(state, NOW);
    expect(derived.state).toBe("away");
    expect(derived.presenceSource).toBe("none");
    expect(derived.powerMw).toBe(120);
    expect(derived.energyWh).toBe(1.25);
  });

  it("ignores stale gateway telemetry and falls back to the snapshot", () => {
    const state = makeState({
      gateway: { ...makeState().gateway, presence: 0, presence_src: "none" },
      gatewayAt: NOW - 60_000,
    });
    const derived = derive(state, NOW);
    expect(derived.presence).toBe(true);
    expect(derived.presenceSource).toBeNull();
  });

  it("surfaces gateway sensor health when the firmware reports it", () => {
    const state = makeState({
      gateway: { ...makeState().gateway, tof_ok: 0, ina_ok: 1, presence_src: "tof" },
    });
    const derived = derive(state, NOW);
    expect(derived.tofOk).toBe(false);
    expect(derived.inaOk).toBe(true);
    expect(derived.presenceSource).toBe("tof");
  });

  it("reports emergency before other states when safe is set", () => {
    const state = makeState({
      snapshot: { ...makeState().snapshot, safe: 1, presence: 0 },
    });
    expect(derive(state, NOW).state).toBe("emergency");
  });

  it("reports sensor fault when the node has been silent", () => {
    const state = makeState({
      snapshot: { ...makeState().snapshot, n1_age_s: 14 },
    });
    expect(derive(state, NOW).state).toBe("fault");
  });

  it("uses the gateway lux fault even if a buffered reading just arrived", () => {
    const state = makeState({ gateway: { sensor_ready: 0, sensor_offline: 1 } });
    expect(derive(state, NOW).state).toBe("fault");
    expect(derive({ ...state, gateway: { sensor_ready: 0, sensor_offline: 0 } }, NOW).state).toBe(
      "waiting",
    );
  });

  it("allows up to ten seconds between lux readings from an older gateway", () => {
    const state = makeState({ sensors: sensors({ telemetryAt: NOW - 10_000 }) });
    expect(derive(state, NOW).state).toBe("steady");
    expect(derive({ ...state, sensors: sensors({ telemetryAt: NOW - 10_001 }) }, NOW).state).toBe(
      "fault",
    );
  });

  it("reports sensor fault when the presence map says the node is offline", () => {
    const state = makeState({
      sensors: sensors({
        status: { ts: Math.floor(NOW / 1000), N1: "offline" },
        statusAt: NOW - 2000,
      }),
    });
    expect(derive(state, NOW).state).toBe("fault");
    expect(derive(state, NOW).nodeOnline).toBe(false);
  });

  it("ignores a stale presence map", () => {
    const state = makeState({
      sensors: sensors({
        status: { ts: 0, N1: "offline" },
        statusAt: NOW - 120_000,
      }),
    });
    expect(derive(state, NOW).state).toBe("steady");
  });

  it("reports stale when the snapshot and telemetry are both old", () => {
    const state = makeState({
      snapshotAt: NOW - 60_000,
      sensors: sensors({ telemetryAt: NOW - 30_000 }),
    });
    expect(derive(state, NOW).state).toBe("stale");
  });

  it("reports offline when the link drops or the Last Will says offline", () => {
    expect(derive(makeState({ link: "offline" }), NOW).state).toBe("offline");
    expect(derive(makeState({ status: "offline" }), NOW).state).toBe("offline");
  });

  it("reports Lamp offline after twelve seconds without gateway data, even with a live broker", () => {
    const state = makeState({ gatewayAt: NOW - 12_000, snapshotAt: NOW - 15_000 });
    expect(derive(state, NOW).state).toBe("steady");
    expect(derive({ ...state, gatewayAt: NOW - 12_001 }, NOW).state).toBe("offline");
  });

  it("computes the ESP-NOW success rate from node health", () => {
    const derived = derive(makeState(), NOW);
    expect(derived.successRate).toBeCloseTo(99, 0);
    expect(derived.filters).toEqual([true, false, false]);
    expect(derived.heap).toBe(168000);
    expect(derived.heapMin).toBe(132000);
    expect(derived.rssi).toBe(-54);
  });

  it("treats cct = 0 as no reading", () => {
    const state = makeState({
      snapshot: { ...makeState().snapshot, n1_cct: 0 },
      sensors: sensors({ telemetry: { node_id: "N1", lux: 500 } }),
    });
    expect(derive(state, NOW).cct).toBeNull();
  });

  it("waits until the first snapshot arrives", () => {
    const state = makeState({ snapshot: null, snapshotAt: null });
    expect(derive(state, NOW).state).toBe("waiting");
  });

  it("derives AI metadata, acceptance rate, and gateway-over-snapshot error clearing", () => {
    const state = makeState({
      snapshot: {
        ...makeState().snapshot,
        ai: 1,
        ai_auto: 1,
        ai_status: "error",
        ai_error: "HTTP 503",
        ai_reason: "",
        ai_ts: Math.floor((NOW - 30_000) / 1000),
        ai_ms: 1420,
        ai_base_lux: 500,
        pref_pct: -15,
        ai_suggestions: 5,
        ai_accepted: 4,
        ai_adjusted: 1,
      },
      snapshotAt: NOW - 5_000,
      gateway: {
        ...makeState().gateway,
        ai: 1,
        ai_auto: 1,
        ai_status: "active",
        ai_error: "",
        ai_reason: "Balanced reading light",
        ai_ts: Math.floor((NOW - 1_000) / 1000),
        ai_ms: 980,
        ai_base_lux: 500,
        pref_pct: -15,
        ai_suggestions: 6,
        ai_accepted: 4,
        ai_adjusted: 1,
      },
      gatewayAt: NOW - 1_000,
    });
    const derived = derive(state, NOW);
    expect(derived.aiAuto).toBe(true);
    expect(derived.aiStatus).toBe("active");
    expect(derived.aiError).toBeNull();
    expect(derived.aiReason).toBe("Balanced reading light");
    expect(derived.aiUpdatedAt).toBe(Math.floor((NOW - 1_000) / 1000) * 1000);
    expect(derived.aiLatencyMs).toBe(980);
    expect(derived.aiBaseLux).toBe(500);
    expect(derived.prefPct).toBe(-15);
    expect(derived.aiStats).toEqual({
      suggestions: 6,
      accepted: 4,
      adjusted: 1,
      acceptanceRate: 80,
    });
  });

  it("stays backward compatible with legacy snapshots without ai_* fields", () => {
    const legacy = derive(makeState(), NOW);
    expect(legacy.ai).toBe(true);
    expect(legacy.aiAuto).toBeNull();
    expect(legacy.aiStatus).toBe("active");
    expect(legacy.aiReason).toBeNull();
    expect(legacy.aiError).toBeNull();
    expect(legacy.prefPct).toBe(0);
    expect(legacy.aiStats.acceptanceRate).toBeNull();
  });
});
