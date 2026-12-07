import { clamp } from "./format";
import { NODE_ID, SENSOR_STATUS_FRESH_S } from "./topics";
import type { AiStatus, Mode, PublicState } from "./types";

export type LampState =
  | "waiting"
  | "steady"
  | "adjusting"
  | "away"
  | "emergency"
  | "fault"
  | "stale"
  | "offline";

export type Tone = "ok" | "warn" | "alert" | "safe" | "idle";

export type PresenceSource = "pir" | "tof" | "pir+tof" | "none";

export interface StateMeta {
  th: string;
  en: string;
  tone: Tone;
}

export const STATE_META: Record<LampState, StateMeta> = {
  waiting: { th: "รอข้อมูล", en: "Waiting", tone: "idle" },
  steady: { th: "นิ่งแล้ว", en: "Steady", tone: "ok" },
  adjusting: { th: "กำลังปรับแสง", en: "Adjusting light", tone: "warn" },
  away: { th: "ไม่มีคนที่โต๊ะ", en: "Away", tone: "idle" },
  emergency: { th: "หยุดเพื่อความปลอดภัย", en: "Safety stop", tone: "safe" },
  fault: { th: "เซนเซอร์ออฟไลน์", en: "Sensor offline", tone: "alert" },
  stale: { th: "ข้อมูลเก่า", en: "Stale", tone: "warn" },
  offline: { th: "โคมไฟออฟไลน์", en: "Lamp offline", tone: "alert" },
};

export const TOLERANCE_PCT = 7;
export const STALE_SNAPSHOT_MS = 45_000;
export const STALE_TELEMETRY_MS = 6_000;
export const NODE_FAULT_AGE_S = 10;
export const LAMP_OFFLINE_MS = 12_000;

export interface Derived {
  state: LampState;
  meta: StateMeta;
  mode: Mode;
  lux: number | null;
  cct: number | null;
  targetLux: number;
  targetCct: number;
  pwm: number;
  pwmPct: number;
  powerMw: number | null;
  powerW: number | null;
  energyWh: number | null;
  voltage: number | null;
  currentMa: number | null;
  presence: boolean;
  presenceSource: PresenceSource | null;
  safe: boolean;
  ai: boolean;
  aiAuto: boolean | null;
  aiStatus: AiStatus;
  aiReason: string | null;
  aiError: string | null;
  aiUpdatedAt: number | null;
  aiLatencyMs: number | null;
  aiBaseLux: number | null;
  prefPct: number;
  aiStats: {
    suggestions: number;
    accepted: number;
    adjusted: number;
    acceptanceRate: number | null;
  };
  distanceMm: number | null;
  distOk: boolean;
  tofOk: boolean | null;
  inaOk: boolean | null;
  errorPct: number | null;
  inTolerance: boolean;
  successRate: number | null;
  nodeOnline: boolean;
  rgb: { r: number | null; g: number | null; b: number | null; c: number | null };
  buffered: number;
  dropped: number;
  uptimeS: number | null;
  heap: number | null;
  heapMin: number | null;
  rssi: number | null;
  reset: string | null;
  filters: [boolean, boolean, boolean];
  filterReady: number | null;
  filterManual: number;
  lastSeenAt: number | null;
}

const MODE_VALUES: Mode[] = ["reading", "coding", "drawing"];
const PRESENCE_SOURCES: PresenceSource[] = ["pir", "tof", "pir+tof", "none"];
const AI_STATUS_VALUES: AiStatus[] = [
  "disabled",
  "paused",
  "waiting",
  "thinking",
  "active",
  "error",
];

export function asAiStatus(value: unknown): AiStatus | null {
  return AI_STATUS_VALUES.includes(value as AiStatus) ? (value as AiStatus) : null;
}

export function asMode(value: unknown): Mode {
  return MODE_VALUES.includes(value as Mode) ? (value as Mode) : "reading";
}

export function asPresenceSource(value: unknown): PresenceSource | null {
  return PRESENCE_SOURCES.includes(value as PresenceSource)
    ? (value as PresenceSource)
    : null;
}

/** The retained presence map only counts while the gateway is alive. */
export function nodeOnline(state: PublicState, now = Date.now()): boolean {
  const { status, statusAt, telemetryAt } = state.sensors;
  const fresh = statusAt != null && now - statusAt < SENSOR_STATUS_FRESH_S * 1000;
  if (fresh && status && status[NODE_ID] === "offline") return false;
  if (state.status === "offline") return false;
  if (state.sensors.telemetry == null) return false;
  return telemetryAt != null && now - telemetryAt <= NODE_FAULT_AGE_S * 1000;
}

export function derive(state: PublicState, now = Date.now()): Derived {
  const snapshot = state.snapshot;
  const gateway = state.gateway;
  const { telemetry, health } = state.sensors;

  const rawCct = telemetry?.cct ?? snapshot?.n1_cct;
  const lux = telemetry?.lux ?? snapshot?.n1_lux ?? null;
  const cct = rawCct != null && rawCct > 0 ? rawCct : null;
  // Keep old snapshots useful if running a gateway without live control fields.
  const gatewayFresh =
    state.gatewayAt != null && now - state.gatewayAt <= STALE_TELEMETRY_MS;
  const liveGateway = gatewayFresh ? gateway : null;
  const control = liveGateway && (state.gatewayAt ?? 0) > (state.snapshotAt ?? 0)
    ? { ...snapshot, ...liveGateway }
    : { ...liveGateway, ...snapshot };
  const targetLux = control.target_lux ?? 500;
  const targetCct = control.target_cct ?? 4000;
  const pwm = clamp(control.pwm ?? 0, 0, 255);
  const presence = (liveGateway?.presence ?? snapshot?.presence) !== 0;
  const presenceSource = asPresenceSource(
    liveGateway?.presence_src ?? snapshot?.presence_src,
  );
  const rawDistance = liveGateway?.dist_mm ?? snapshot?.dist_mm;
  const distanceMm = rawDistance ? rawDistance : null;
  const distOkRaw = liveGateway?.dist_ok ?? snapshot?.dist_ok;
  const distOk = distOkRaw != null ? distOkRaw === 1 : distanceMm != null;
  const tofOkRaw = liveGateway?.tof_ok ?? snapshot?.tof_ok;
  const tofOk = tofOkRaw == null ? null : tofOkRaw === 1;
  const inaOkRaw = liveGateway?.ina_ok ?? snapshot?.ina_ok;
  const inaOk = inaOkRaw == null ? null : inaOkRaw === 1;
  const energyWhRaw = liveGateway?.energy_Wh ?? snapshot?.energy_Wh;
  const energyWh = typeof energyWhRaw === "number" ? energyWhRaw : null;
  const safe = control.safe === 1;

  const snapshotAge = state.snapshotAt == null ? Infinity : now - state.snapshotAt;
  const telemetryAge = state.sensors.telemetryAt == null ? Infinity : now - state.sensors.telemetryAt;
  const nodeAge = snapshot?.n1_age_s ?? 0;
  const lastGatewayAt = Math.max(state.snapshotAt ?? 0, state.gatewayAt ?? 0);
  const online = nodeOnline(state, now);

  const errorPct =
    lux != null && targetLux > 0 ? ((lux - targetLux) / targetLux) * 100 : null;
  const inTolerance = lux != null && targetLux > 0 &&
    Math.abs(lux - targetLux) <= (targetLux * TOLERANCE_PCT) / 100;

  let lampState: LampState;
  if (state.link === "offline" || state.link === "error" || state.status === "offline" ||
      (lastGatewayAt > 0 && now - lastGatewayAt > LAMP_OFFLINE_MS)) {
    lampState = "offline";
  } else if (safe) {
    lampState = "emergency";
  } else if (control.sensor_offline === 1) {
    lampState = "fault";
  } else if (!snapshot && control.sensor_ready == null) {
    lampState = "waiting";
  } else if (control.sensor_offline == null && snapshotAge > STALE_SNAPSHOT_MS &&
             telemetryAge > NODE_FAULT_AGE_S * 1000) {
    lampState = "stale";
  } else if (control.sensor_offline == null && (!online || nodeAge > NODE_FAULT_AGE_S)) {
    lampState = "fault";
  } else if (control.sensor_ready === 0 || lux == null) {
    lampState = "waiting";
  } else if ((control.away ?? Number(!presence)) === 1) {
    lampState = "away";
  } else if (inTolerance) {
    lampState = "steady";
  } else {
    lampState = "adjusting";
  }

  const attempts = health?.tx_attempts ?? 0;
  const acked = health?.tx_acked ?? 0;
  const successRate =
    attempts > 0
      ? clamp((acked / attempts) * 100, 0, 100)
      : (snapshot?.n1_seq ?? 0) > 0
        ? clamp(((snapshot?.n1_rx ?? 0) / (snapshot?.n1_seq ?? 1)) * 100, 0, 100)
        : null;

  const powerMw = liveGateway?.lamp_mW ?? snapshot?.lamp_mW ?? null;
  const voltage = liveGateway?.bus_V ?? snapshot?.bus_V ?? null;
  const currentMa = liveGateway?.current_mA ?? snapshot?.current_mA ?? null;

  const ai = control.ai === 1;
  const aiAuto = typeof control.ai_auto === "number" ? control.ai_auto === 1 : null;
  const aiStatus =
    asAiStatus(control.ai_status) ??
    (aiAuto === false ? "paused" : ai ? "active" : "waiting");
  const aiReason =
    typeof control.ai_reason === "string" && control.ai_reason.trim().length > 0
      ? control.ai_reason.trim()
      : null;
  const aiError =
    typeof control.ai_error === "string" && control.ai_error.trim().length > 0
      ? control.ai_error.trim()
      : null;
  const aiUpdatedAt =
    typeof control.ai_ts === "number" && control.ai_ts > 0 ? control.ai_ts * 1000 : null;
  const aiLatencyMs =
    typeof control.ai_ms === "number" && control.ai_ms > 0 ? control.ai_ms : null;
  const aiBaseLux =
    typeof control.ai_base_lux === "number" && control.ai_base_lux > 0
      ? control.ai_base_lux
      : null;
  const prefPct =
    typeof control.pref_pct === "number" && Number.isFinite(control.pref_pct)
      ? Math.round(control.pref_pct)
      : 0;
  const suggestions =
    typeof control.ai_suggestions === "number" && control.ai_suggestions >= 0
      ? Math.round(control.ai_suggestions)
      : 0;
  const accepted =
    typeof control.ai_accepted === "number" && control.ai_accepted >= 0
      ? Math.round(control.ai_accepted)
      : 0;
  const adjusted =
    typeof control.ai_adjusted === "number" && control.ai_adjusted >= 0
      ? Math.round(control.ai_adjusted)
      : 0;
  const decided = accepted + adjusted;
  const acceptanceRate =
    suggestions > 0 && decided > 0 ? clamp(Math.round((accepted / decided) * 100), 0, 100) : null;

  return {
    state: lampState,
    meta: STATE_META[lampState],
    mode: asMode(control.mode ?? gateway?.mode),
    lux,
    cct,
    targetLux,
    targetCct,
    pwm,
    pwmPct: (pwm / 255) * 100,
    powerMw,
    powerW: powerMw == null ? null : powerMw / 1000,
    energyWh,
    voltage,
    currentMa,
    presence,
    presenceSource,
    safe,
    ai,
    aiAuto,
    aiStatus,
    aiReason,
    aiError,
    aiUpdatedAt,
    aiLatencyMs,
    aiBaseLux,
    prefPct,
    aiStats: {
      suggestions,
      accepted,
      adjusted,
      acceptanceRate,
    },
    distanceMm,
    distOk,
    tofOk,
    inaOk,
    errorPct,
    inTolerance,
    successRate,
    nodeOnline: online,
    rgb: {
      r: telemetry?.r ?? null,
      g: telemetry?.g ?? null,
      b: telemetry?.b ?? null,
      c: telemetry?.c ?? null,
    },
    buffered: snapshot?.buffered ?? gateway?.buffered ?? 0,
    dropped: snapshot?.dropped ?? gateway?.dropped ?? 0,
    uptimeS: gateway?.uptime_s ?? snapshot?.uptime_s ?? health?.uptime_s ?? null,
    heap: gateway?.heap ?? health?.heap ?? snapshot?.heap ?? null,
    heapMin: gateway?.heap_min ?? health?.heap_min ?? null,
    rssi: gateway?.rssi ?? null,
    reset: typeof gateway?.reset === "string" ? gateway.reset : null,
    filters: [
      control.diffuser === 1,
      control.nd === 1,
      control.warm === 1,
    ],
    filterReady: typeof control.filter_ready === "number" ? control.filter_ready : null,
    filterManual: typeof control.filter_manual === "number" ? control.filter_manual : 0,
    lastSeenAt: Math.max(lastGatewayAt, state.sensors.telemetryAt ?? 0) || null,
  };
}
