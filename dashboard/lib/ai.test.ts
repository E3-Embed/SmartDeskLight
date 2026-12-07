import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiControlError, aiStatusMeta, isAiCommandConfirmed, parseAiCommand } from "./ai";
import { derive } from "./derive";
import { mockAiCommand, mockCommand, setMockScenario, startMock } from "./mock";
import { snapshot } from "./store";
import type { PublicState } from "./types";

const NOW = 1_700_000_000_000;

interface MockGlobal {
  __sdlMockSim?: unknown;
  __sdlMockTimer?: ReturnType<typeof setInterval>;
  __sdlMockSeeded?: boolean;
}

function resetMockState() {
  const g = globalThis as unknown as MockGlobal;
  if (g.__sdlMockTimer) {
    clearInterval(g.__sdlMockTimer);
    g.__sdlMockTimer = undefined;
  }
  g.__sdlMockSim = undefined;
  g.__sdlMockSeeded = undefined;
}

function baseState(overrides: Partial<PublicState> = {}): PublicState {
  return {
    source: "mock",
    link: "online",
    linkError: null,
    status: "online",
    statusAt: NOW - 500,
    snapshot: {
      n1_lux: 480,
      n1_cct: 4000,
      n1_age_s: 0,
      presence: 1,
      pwm: 150,
      safe: 0,
      mode: "reading",
      target_lux: 500,
      target_cct: 4000,
      ai: 1,
      ai_auto: 1,
      ai_status: "active",
      sensor_ready: 1,
      sensor_offline: 0,
    },
    snapshotAt: NOW - 500,
    gateway: {
      mode: "reading",
      safe: 0,
      ai: 1,
      ai_auto: 1,
      ai_status: "active",
      sensor_ready: 1,
      sensor_offline: 0,
    },
    gatewayAt: NOW - 500,
    sensors: {
      status: { ts: Math.floor(NOW / 1000), N1: "online" },
      statusAt: NOW - 1000,
      telemetry: { node_id: "N1", lux: 480, cct: 4000 },
      telemetryAt: NOW - 500,
      health: null,
      healthAt: null,
    },
    alerts: [],
    mockScenario: "normal",
    serverTime: NOW,
    ...overrides,
  };
}

describe("AI command helpers", () => {
  it("parses valid AI and preference reset commands only", () => {
    expect(parseAiCommand({ ai: "refresh" })).toEqual({ ai: "refresh" });
    expect(parseAiCommand({ ai: "auto" })).toEqual({ ai: "auto" });
    expect(parseAiCommand({ ai: "off" })).toEqual({ ai: "off" });
    expect(parseAiCommand({ feedback: "reset" })).toEqual({ feedback: "reset" });
    expect(parseAiCommand({ ai: "unknown" })).toBeNull();
    expect(parseAiCommand({ feedback: "too_bright" })).toBeNull();
  });

  it("enforces safety, connectivity, and disabled/paused guards", () => {
    const active = derive(baseState(), NOW);
    expect(aiControlError(active, { ai: "refresh" })).toBeNull();

    const paused = derive(
      baseState({
        snapshot: { ...baseState().snapshot, ai_auto: 0, ai_status: "paused" },
        gateway: { ...baseState().gateway, ai_auto: 0, ai_status: "paused" },
      }),
      NOW,
    );
    expect(aiControlError(paused, { ai: "refresh" })).toMatch(/paused/i);
    expect(aiControlError(paused, { ai: "auto" })).toBeNull();

    const disabled = derive(
      baseState({
        snapshot: { ...baseState().snapshot, ai_status: "disabled" },
        gateway: { ...baseState().gateway, ai_status: "disabled" },
      }),
      NOW,
    );
    expect(aiControlError(disabled, { ai: "refresh" })).toMatch(/API key/i);
    expect(aiControlError(disabled, { ai: "auto" })).toMatch(/API key/i);

    const safe = derive(
      baseState({
        snapshot: { ...baseState().snapshot, safe: 1 },
        gateway: { ...baseState().gateway, safe: 1 },
      }),
      NOW,
    );
    expect(aiControlError(safe, { ai: "refresh" })).toMatch(/Safety stop/);

    const legacy = derive(
      baseState({
        snapshot: { ...baseState().snapshot, ai_auto: undefined, ai_status: undefined },
        gateway: { ...baseState().gateway, ai_auto: undefined, ai_status: undefined },
      }),
      NOW,
    );
    expect(legacy.aiAuto).toBeNull();
    expect(aiControlError(legacy, { ai: "off" })).toMatch(/updated Gateway firmware/i);
    expect(aiControlError(legacy, { ai: "auto" })).toMatch(/updated Gateway firmware/i);
    expect(aiControlError(legacy, { ai: "refresh" })).toMatch(/updated Gateway firmware/i);
    expect(aiControlError(legacy, { feedback: "reset" })).toMatch(/updated Gateway firmware/i);
  });

  it("confirms AI commands only from gateway telemetry state", () => {
    const active = derive(baseState(), NOW);
    const paused = derive(
      baseState({
        snapshot: { ...baseState().snapshot, ai_auto: 0, ai_status: "paused" },
        gateway: { ...baseState().gateway, ai_auto: 0, ai_status: "paused" },
      }),
      NOW,
    );
    const thinking = derive(
      baseState({
        snapshot: { ...baseState().snapshot, ai_status: "thinking" },
        gateway: { ...baseState().gateway, ai_status: "thinking" },
      }),
      NOW,
    );
    const updated = derive(
      baseState({
        snapshot: { ...baseState().snapshot, ai_ts: Math.floor(NOW / 1000), ai_suggestions: 2 },
        gateway: { ...baseState().gateway, ai_ts: Math.floor(NOW / 1000), ai_suggestions: 2 },
      }),
      NOW,
    );
    const biased = derive(
      baseState({
        snapshot: { ...baseState().snapshot, pref_pct: -15 },
        gateway: { ...baseState().gateway, pref_pct: -15 },
      }),
      NOW,
    );

    expect(
      isAiCommandConfirmed({ command: { ai: "off" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, active),
    ).toBe(false);
    expect(
      isAiCommandConfirmed({ command: { ai: "off" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, paused),
    ).toBe(true);
    expect(
      isAiCommandConfirmed({ command: { ai: "auto" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, paused),
    ).toBe(false);
    expect(
      isAiCommandConfirmed({ command: { ai: "auto" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, active),
    ).toBe(true);
    expect(
      isAiCommandConfirmed({ command: { ai: "refresh" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, active),
    ).toBe(false);
    expect(
      isAiCommandConfirmed({ command: { ai: "refresh" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, thinking),
    ).toBe(true);
    expect(
      isAiCommandConfirmed({ command: { ai: "refresh" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, updated),
    ).toBe(true);
    expect(
      isAiCommandConfirmed({ command: { feedback: "reset" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, biased),
    ).toBe(false);
    expect(
      isAiCommandConfirmed({ command: { feedback: "reset" }, beforeUpdatedAt: null, beforeSuggestions: 0 }, active),
    ).toBe(true);
  });

  it("maps every AI status to English and Thai metadata", () => {
    expect(aiStatusMeta("active")).toMatchObject({ en: "Adaptive AI", tone: "ok" });
    expect(aiStatusMeta("thinking")).toMatchObject({ en: "Thinking…", tone: "warn" });
    expect(aiStatusMeta("error")).toMatchObject({ en: "Rule fallback", tone: "alert" });
    expect(aiStatusMeta("paused").tone).toBe("idle");
    expect(aiStatusMeta("disabled").tone).toBe("idle");
    expect(aiStatusMeta("waiting").tone).toBe("idle");
  });
});

describe("mock AI simulator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMockState();
    startMock();
  });

  afterEach(() => {
    resetMockState();
    vi.useRealTimers();
  });

  it("scales per-mode preference, adapts filters via AI, and supports reset/pause/resume", () => {
    expect(mockCommand({ feedback: "too_bright" })).toBe(true);
    let d = derive(snapshot());
    expect(d.prefPct).toBe(-15);
    expect(d.targetLux).toBe(425);
    expect(d.aiStatus).toBe("thinking");

    vi.advanceTimersByTime(700);
    d = derive(snapshot());
    expect(d.aiStatus).toBe("active");
    expect(d.ai).toBe(true);
    expect(d.filters[1]).toBe(true); // ND glare shield engaged after too_bright
    expect(d.aiReason).toBeTruthy();

    expect(mockAiCommand({ feedback: "reset" })).toBe(true);
    vi.advanceTimersByTime(700);
    d = derive(snapshot());
    expect(d.prefPct).toBe(0);
    expect(d.targetLux).toBe(500);

    expect(mockAiCommand({ ai: "off" })).toBe(true);
    d = derive(snapshot());
    expect(d.aiAuto).toBe(false);
    expect(d.aiStatus).toBe("paused");
    expect(d.ai).toBe(false);
    expect(mockAiCommand({ ai: "refresh" })).toBe(false);

    expect(mockAiCommand({ ai: "auto" })).toBe(true);
    vi.advanceTimersByTime(700);
    d = derive(snapshot());
    expect(d.aiAuto).toBe(true);
    expect(d.aiStatus).toBe("active");

    setMockScenario("fault");
    expect(mockAiCommand({ ai: "refresh" })).toBe(false);
  });
});
