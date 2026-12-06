import type { PublicState } from "./types";

/** Sustained backend/gateway offline duration required before showing offline. */
export const OFFLINE_DAMP_MS = 12_000;
/** Minimum consecutive SSE disconnect events required before timing out SSE-only drops. */
export const OFFLINE_DAMP_MIN_STRIKES = 3;
/** Maximum wait for SSE-only disconnects if browser retries are delayed. */
export const OFFLINE_DAMP_MAX_MS = 18_000;

export type LiveStreamStatus = "connecting" | "open" | "closed";
export type ConnectionPhase = "connecting" | "online" | "reconnecting" | "offline";

export interface OfflineTracker {
  offlineSince: number | null;
  sseFailures: number;
  lastGoodState: PublicState | null;
}

export interface DampedResult {
  effectiveState: PublicState;
  connectionPhase: ConnectionPhase;
  confirmedOffline: boolean;
  rawOffline: boolean;
}

export function createOfflineTracker(): OfflineTracker {
  return {
    offlineSince: null,
    sseFailures: 0,
    lastGoodState: null,
  };
}

/** True whenever the live SSE stream or reported MQTT/gateway link signals a disconnect. */
export function isRawBackendOffline(
  state: PublicState | null,
  live: LiveStreamStatus,
): boolean {
  return (
    live === "closed" ||
    state?.link === "offline" ||
    state?.link === "error" ||
    state?.status === "offline"
  );
}

/**
 * Advances the offline damping tracker from EventSource callbacks (`onopen`, `init`, `update`,
 * `onerror`). Backdates `offlineSince` when the gateway was already marked offline before load.
 */
export function updateOfflineTracker(
  prev: OfflineTracker,
  state: PublicState | null,
  live: LiveStreamStatus,
  now = Date.now(),
  isSseError = false,
): OfflineTracker {
  if (live === "open" && state != null && !isRawBackendOffline(state, live)) {
    return {
      offlineSince: null,
      sseFailures: 0,
      lastGoodState: state,
    };
  }

  if (isRawBackendOffline(state, live)) {
    let offlineSince = prev.offlineSince;
    if (offlineSince == null) {
      if (state?.status === "offline" && state.statusAt != null) {
        offlineSince = Math.min(now, state.statusAt);
      } else {
        offlineSince = now;
      }
    }
    const sseFailures = isSseError ? prev.sseFailures + 1 : prev.sseFailures;
    return {
      offlineSince,
      sseFailures,
      lastGoodState: prev.lastGoodState,
    };
  }

  return prev;
}

/**
 * Filters brief backend/SSE blips into a quiet `"reconnecting"` phase while holding the last good
 * lamp telemetry so the diagram and readings do not flash offline prematurely.
 */
export function resolveDampedConnection(
  tracker: OfflineTracker,
  state: PublicState | null,
  emptyState: PublicState,
  live: LiveStreamStatus,
  now = Date.now(),
): DampedResult {
  if (state == null && live === "connecting") {
    return {
      effectiveState: emptyState,
      connectionPhase: "connecting",
      confirmedOffline: false,
      rawOffline: false,
    };
  }

  const rawOffline = isRawBackendOffline(state, live);

  // Allow instant preview when explicitly testing the mock "offline" scenario.
  if (state?.source === "mock" && state.mockScenario === "offline") {
    return {
      effectiveState: state,
      connectionPhase: "offline",
      confirmedOffline: true,
      rawOffline: true,
    };
  }

  if (!rawOffline) {
    return {
      effectiveState: state ?? emptyState,
      connectionPhase: state && live === "open" ? "online" : "connecting",
      confirmedOffline: false,
      rawOffline: false,
    };
  }

  const since = tracker.offlineSince ?? now;
  const elapsed = Math.max(0, now - since);
  const sseOnly =
    live === "closed" &&
    state?.link !== "offline" &&
    state?.link !== "error" &&
    state?.status !== "offline";

  const confirmedOffline = sseOnly
    ? (elapsed >= OFFLINE_DAMP_MS &&
        tracker.sseFailures >= OFFLINE_DAMP_MIN_STRIKES) ||
      elapsed >= OFFLINE_DAMP_MAX_MS
    : elapsed >= OFFLINE_DAMP_MS;

  if (confirmedOffline) {
    const base = state ?? tracker.lastGoodState ?? emptyState;
    const effectiveState =
      live === "closed" ? { ...base, link: "offline" as const } : base;
    return {
      effectiveState,
      connectionPhase: "offline",
      confirmedOffline: true,
      rawOffline: true,
    };
  }

  const held = tracker.lastGoodState ?? state ?? emptyState;
  return {
    effectiveState: {
      ...held,
      link: "online",
      status: held.status === "offline" ? "online" : held.status,
    },
    connectionPhase: "reconnecting",
    confirmedOffline: false,
    rawOffline: true,
  };
}
