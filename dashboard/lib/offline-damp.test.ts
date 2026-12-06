import { describe, expect, it } from "vitest";
import { derive } from "./derive";
import {
  OFFLINE_DAMP_MAX_MS,
  OFFLINE_DAMP_MIN_STRIKES,
  OFFLINE_DAMP_MS,
  createOfflineTracker,
  resolveDampedConnection,
  updateOfflineTracker,
} from "./offline-damp";
import type { PublicState } from "./types";

const T0 = 1_700_000_000_000;

function makeState(overrides: Partial<PublicState> = {}): PublicState {
  return {
    source: "mqtt",
    link: "online",
    linkError: null,
    status: "online",
    statusAt: T0 - 5000,
    snapshot: {
      n1_lux: 500,
      n1_cct: 4000,
      n1_age_s: 0,
      presence: 1,
      pwm: 160,
      safe: 0,
      mode: "reading",
      target_lux: 500,
      target_cct: 4000,
      diffuser: 1,
      nd: 0,
      warm: 0,
      ai: 1,
    },
    snapshotAt: T0 - 1000,
    gateway: {
      presence: 1,
      lamp_mW: 2400,
      mode: "reading",
      safe: 0,
    },
    gatewayAt: T0 - 1000,
    sensors: {
      status: { ts: Math.floor(T0 / 1000), N1: "online" },
      statusAt: T0 - 1000,
      telemetry: { node_id: "N1", lux: 500, cct: 4000 },
      telemetryAt: T0 - 1000,
      health: null,
      healthAt: null,
    },
    alerts: [],
    mockScenario: null,
    serverTime: T0,
    ...overrides,
  };
}

const EMPTY_STATE: PublicState = {
  source: "mock",
  link: "connecting",
  linkError: null,
  status: null,
  statusAt: null,
  snapshot: null,
  snapshotAt: null,
  gateway: null,
  gatewayAt: null,
  sensors: {
    status: null,
    statusAt: null,
    telemetry: null,
    telemetryAt: null,
    health: null,
    healthAt: null,
  },
  alerts: [],
  mockScenario: null,
  serverTime: 0,
};

describe("offline-damp", () => {
  it("damps transient MQTT/gateway drops below the threshold and preserves lastGoodState", () => {
    const good = makeState();
    let tracker = updateOfflineTracker(createOfflineTracker(), good, "open", T0);

    const dropped = makeState({ link: "offline", status: "offline", statusAt: T0 + 1000 });
    tracker = updateOfflineTracker(tracker, dropped, "open", T0 + 1000);

    const mid = resolveDampedConnection(tracker, dropped, EMPTY_STATE, "open", T0 + OFFLINE_DAMP_MS - 500);
    expect(mid.rawOffline).toBe(true);
    expect(mid.confirmedOffline).toBe(false);
    expect(mid.connectionPhase).toBe("reconnecting");
    expect(mid.effectiveState.link).toBe("online");
    expect(derive(mid.effectiveState, T0 + 2000).state).toBe("steady");
  });

  it("confirms offline once MQTT/gateway stays disconnected for OFFLINE_DAMP_MS", () => {
    const good = makeState();
    let tracker = updateOfflineTracker(createOfflineTracker(), good, "open", T0);

    const dropped = makeState({ link: "offline", status: "offline", statusAt: T0 + 1000 });
    tracker = updateOfflineTracker(tracker, dropped, "open", T0 + 1000);

    const late = resolveDampedConnection(tracker, dropped, EMPTY_STATE, "open", T0 + 1000 + OFFLINE_DAMP_MS);
    expect(late.confirmedOffline).toBe(true);
    expect(late.connectionPhase).toBe("offline");
    expect(derive(late.effectiveState, T0 + 1000 + OFFLINE_DAMP_MS).state).toBe("offline");
  });

  it("requires both duration and minimum strikes for SSE-only disconnects (or hits max ceiling)", () => {
    const good = makeState();
    let tracker = updateOfflineTracker(createOfflineTracker(), good, "open", T0);

    // 2 SSE errors within 13s: elapsed >= 12s, but strikes < 3 => still reconnecting
    tracker = updateOfflineTracker(tracker, good, "closed", T0 + 1000, true);
    tracker = updateOfflineTracker(tracker, good, "closed", T0 + 6000, true);
    const twoStrikes = resolveDampedConnection(tracker, good, EMPTY_STATE, "closed", T0 + 1000 + OFFLINE_DAMP_MS);
    expect(twoStrikes.confirmedOffline).toBe(false);
    expect(twoStrikes.connectionPhase).toBe("reconnecting");

    // 3rd SSE error => confirmed offline
    tracker = updateOfflineTracker(tracker, good, "closed", T0 + 1000 + OFFLINE_DAMP_MS, true);
    expect(tracker.sseFailures).toBe(OFFLINE_DAMP_MIN_STRIKES);
    const threeStrikes = resolveDampedConnection(tracker, good, EMPTY_STATE, "closed", T0 + 1000 + OFFLINE_DAMP_MS);
    expect(threeStrikes.confirmedOffline).toBe(true);
    expect(threeStrikes.connectionPhase).toBe("offline");
    expect(threeStrikes.effectiveState.link).toBe("offline");

    // Even with only 1 strike, hitting OFFLINE_DAMP_MAX_MS confirms offline
    let ceilingTracker = updateOfflineTracker(createOfflineTracker(), good, "open", T0);
    ceilingTracker = updateOfflineTracker(ceilingTracker, good, "closed", T0 + 1000, true);
    const maxHit = resolveDampedConnection(ceilingTracker, good, EMPTY_STATE, "closed", T0 + 1000 + OFFLINE_DAMP_MAX_MS);
    expect(maxHit.confirmedOffline).toBe(true);
    expect(maxHit.connectionPhase).toBe("offline");
  });

  it("resets offlineSince and sseFailures upon recovery before threshold", () => {
    const good = makeState();
    let tracker = updateOfflineTracker(createOfflineTracker(), good, "open", T0);
    tracker = updateOfflineTracker(tracker, good, "closed", T0 + 1000, true);
    tracker = updateOfflineTracker(tracker, good, "closed", T0 + 4000, true);
    expect(tracker.sseFailures).toBe(2);
    expect(tracker.offlineSince).toBe(T0 + 1000);

    tracker = updateOfflineTracker(tracker, good, "open", T0 + 5000);
    expect(tracker.offlineSince).toBeNull();
    expect(tracker.sseFailures).toBe(0);
    const recovered = resolveDampedConnection(tracker, good, EMPTY_STATE, "open", T0 + 5000);
    expect(recovered.connectionPhase).toBe("online");
    expect(recovered.confirmedOffline).toBe(false);
  });

  it("confirms offline immediately on load if retained gateway status has been offline past threshold", () => {
    const alreadyOffline = makeState({
      link: "online",
      status: "offline",
      statusAt: T0 - OFFLINE_DAMP_MS - 5000,
    });
    const tracker = updateOfflineTracker(createOfflineTracker(), alreadyOffline, "open", T0);
    const res = resolveDampedConnection(tracker, alreadyOffline, EMPTY_STATE, "open", T0);
    expect(res.confirmedOffline).toBe(true);
    expect(res.connectionPhase).toBe("offline");
  });

  it("bypasses damping immediately when mock scenario is offline", () => {
    const mockOffline = makeState({
      source: "mock",
      mockScenario: "offline",
      link: "offline",
      status: "offline",
      statusAt: T0,
    });
    const tracker = updateOfflineTracker(createOfflineTracker(), mockOffline, "open", T0);
    const res = resolveDampedConnection(tracker, mockOffline, EMPTY_STATE, "open", T0);
    expect(res.confirmedOffline).toBe(true);
    expect(res.connectionPhase).toBe("offline");
  });
});
