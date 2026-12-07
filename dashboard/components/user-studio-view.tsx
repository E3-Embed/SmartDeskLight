"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  aiControlError,
  aiStatusMeta,
  isAiCommandConfirmed,
  type AiCommand,
  type PendingAiCommand,
} from "@/lib/ai";
import { formatQueuedSummary } from "@/lib/command-buffer";
import { derive, type Derived, type Tone } from "@/lib/derive";
import { FILTERS } from "@/lib/filters";
import {
  clamp,
  formatKelvin,
  formatLux,
  formatWatts,
  kelvinDescriptor,
  kelvinToColor,
  kelvinToLampGlow,
} from "@/lib/format";
import {
  createOfflineTracker,
  resolveDampedConnection,
  type ConnectionPhase,
  updateOfflineTracker,
} from "@/lib/offline-damp";
import { useCommandSender } from "@/lib/use-command-sender";
import type { Alert, Mode, PublicState, QueuedCommandsSummary } from "@/lib/types";
import { FilterControls } from "./filter-controls";
import {
  AlertBanner,
  BrandLogo,
  IconAlertTriangle,
  IconBook,
  IconCheck,
  IconChevronDown,
  IconCode,
  IconLock,
  IconMinus,
  IconPenTool,
  IconPlus,
  IconX,
  RollingNumber,
  severity,
  StatusDot,
  ThemeToggle,
  useTheme,
} from "./studio-ui";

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

const KELVIN_MIN = 2500;
const KELVIN_MAX = 6500;
const KELVIN_TICKS = [2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500];

const SCENES: {
  id: Mode;
  name: string;
  description: string;
  lux: number;
  k: number;
  spec: string;
  icon: typeof IconBook;
}[] = [
  {
    id: "reading",
    name: "Reading",
    description: "Balanced light for books",
    lux: 500,
    k: 4000,
    spec: "500 lx · 4,000 K",
    icon: IconBook,
  },
  {
    id: "coding",
    name: "Coding",
    description: "Reduced glare for screen work",
    lux: 300,
    k: 4500,
    spec: "300 lx · 4,500 K",
    icon: IconCode,
  },
  {
    id: "drawing",
    name: "Drawing",
    description: "Bright daylight for fine detail",
    lux: 700,
    k: 5000,
    spec: "700 lx · 5,000 K",
    icon: IconPenTool,
  },
];

const LUX_MIN = 200;
const LUX_MAX = 750;
const PRESET_NOTCHES = [300, 500, 700];

const LENSES = FILTERS.map((filter, position) => ({ ...filter, labelY: 136 + position * 24 }));

function studioStatusMeta(
  derived: Derived,
  phase: ConnectionPhase,
): { label: string; tone: Tone; pulse?: boolean } {
  if (phase === "offline") return { label: "Lamp offline", tone: "alert" };
  if (phase === "reconnecting") return { label: "Reconnecting", tone: "warn", pulse: true };
  if (phase === "connecting") return { label: "Connecting", tone: "warn", pulse: true };

  switch (derived.state) {
    case "steady":
      return { label: "Auto-balanced", tone: "ok" };
    case "adjusting":
      return { label: "Adjusting light", tone: "warn" };
    case "away":
      return { label: "Standby · Desk clear", tone: "idle" };
    case "emergency":
      return { label: "Safety stop active", tone: "safe" };
    case "fault":
      return { label: "Sensor offline · Steady mode", tone: "alert" };
    case "stale":
      return { label: "Reconnecting", tone: "warn", pulse: true };
    default:
      return { label: "Auto-balanced", tone: "ok" };
  }
}

function comfortDescriptor(derived: Derived, phase: ConnectionPhase): string {
  if (phase === "offline") return "Connection lost · Holding last reading";
  if (phase === "reconnecting") return "Reconnecting to lamp…";
  if (!derived.presence) return "Auto-dimmed while desk is clear";
  if (derived.lux == null) return "Measuring desk light";
  if (derived.lux < 120) return "Low ambient light";
  if (derived.lux < 380) return "Soft screen-friendly light";
  if (derived.lux < 580) return "Balanced reading light";
  return "Bright studio light";
}

function activeLensSummary(filters: [boolean, boolean, boolean]): string {
  const names = LENSES.filter((lens) => filters[lens.index]).map((lens) => lens.name);
  return names.length > 0 ? names.join(" · ") : "Direct beam";
}

function StudioLampStage({
  derived,
  confirmedOffline,
}: {
  derived: Derived;
  confirmedOffline: boolean;
}) {
  const gradId = useId().replace(/:/g, "");
  const theme = useTheme();
  const effectiveCct = (derived.cct ?? derived.targetCct) - (derived.filters[2] ? 650 : 0);
  const glow = kelvinToLampGlow(effectiveCct);
  const isLit = !confirmedOffline && derived.pwm > 0;
  const ndFactor = derived.filters[1] ? 0.8 : 1;
  const beamStrength = isLit ? clamp(derived.pwm / 255, 0.14, 1) * ndFactor : 0;
  const beamBlur = derived.filters[0] ? 7 : 3.5;

  const isEmergency = !confirmedOffline && derived.state === "emergency";
  const isFault = !confirmedOffline && derived.state === "fault";
  const isAway = !confirmedOffline && derived.state === "away";

  const surfaceFootprintText = confirmedOffline
    ? "Link offline · Last state preserved"
    : isAway
      ? "Standby · Desk clear"
      : derived.distanceMm
        ? `Desk zone · ${Math.round(derived.distanceMm / 10)} cm subject distance`
        : "Desk zone · Illuminated plane";

  const glassStyles =
    theme === "light"
      ? [
          {
            fill: "rgba(255, 255, 255, 0.62)",
            stroke: "rgba(113, 113, 122, 0.72)",
            swatchFill: "rgba(228, 228, 231, 0.75)",
            swatchStroke: "rgba(82, 82, 91, 0.8)",
          },
          {
            fill: "rgba(63, 63, 70, 0.24)",
            stroke: "rgba(39, 39, 42, 0.72)",
            swatchFill: "rgba(82, 82, 91, 0.34)",
            swatchStroke: "rgba(39, 39, 42, 0.85)",
          },
          {
            fill: "rgba(245, 158, 11, 0.26)",
            stroke: "rgba(180, 83, 9, 0.78)",
            swatchFill: "rgba(245, 158, 11, 0.34)",
            swatchStroke: "rgba(156, 66, 6, 0.88)",
          },
        ]
      : [
          {
            fill: "rgba(255, 255, 255, 0.22)",
            stroke: "rgba(228, 228, 231, 0.72)",
            swatchFill: "rgba(255, 255, 255, 0.24)",
            swatchStroke: "rgba(228, 228, 231, 0.72)",
          },
          {
            fill: "rgba(161, 161, 170, 0.28)",
            stroke: "rgba(161, 161, 170, 0.72)",
            swatchFill: "rgba(161, 161, 170, 0.34)",
            swatchStroke: "rgba(182, 182, 188, 0.78)",
          },
          {
            fill: "rgba(245, 158, 11, 0.28)",
            stroke: "rgba(229, 154, 60, 0.85)",
            swatchFill: "rgba(245, 158, 11, 0.32)",
            swatchStroke: "rgba(229, 154, 60, 0.88)",
          },
        ];

  const activeYByLens: (number | null)[] = [null, null, null];
  let activeSlot = 0;
  for (let i = 0; i < LENSES.length; i += 1) {
    if (derived.filters[LENSES[i].index]) {
      activeYByLens[i] = 146 + activeSlot * 11;
      activeSlot += 1;
    }
  }

  return (
    <div className="relative flex w-full flex-col items-center justify-center py-1 sm:py-2">
      <svg
        viewBox="0 0 640 360"
        className="h-auto max-h-[460px] w-full max-w-[900px] select-none"
        role="img"
        aria-label={`SmartDeskLight architectural elevation: ${
          confirmedOffline
            ? "lamp offline"
            : isEmergency
              ? "safety stop active"
              : isLit
                ? `illuminated at ${Math.round(derived.pwmPct)}% output, ${formatKelvin(derived.cct)} kelvin`
                : "standby"
        }`}
      >
        <defs>
          <linearGradient id={`beamGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop
              offset="0%"
              stopColor={glow.beam}
              stopOpacity={beamStrength * (theme === "light" ? 0.46 : 0.44)}
            />
            <stop
              offset="52%"
              stopColor={glow.beam}
              stopOpacity={beamStrength * 0.22}
            />
            <stop offset="100%" stopColor={glow.beam} stopOpacity={beamStrength * 0.02} />
          </linearGradient>

          <linearGradient id={`coreGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop
              offset="0%"
              stopColor={glow.core}
              stopOpacity={beamStrength * (theme === "light" ? 0.55 : 0.36)}
            />
            <stop offset="100%" stopColor={glow.core} stopOpacity={0} />
          </linearGradient>

          <radialGradient id={`poolGrad-${gradId}`} cx="50%" cy="50%" r="50%">
            <stop
              offset="0%"
              stopColor={glow.pool}
              stopOpacity={beamStrength * (theme === "light" ? 0.36 : 0.38)}
            />
            <stop
              offset="65%"
              stopColor={glow.pool}
              stopOpacity={beamStrength * 0.14}
            />
            <stop offset="100%" stopColor={glow.pool} stopOpacity={0} />
          </radialGradient>

          <radialGradient id={`shadeGlow-${gradId}`} cx="50%" cy="45%" r="55%">
            <stop offset="0%" stopColor={glow.core} stopOpacity={0.95} />
            <stop offset="65%" stopColor={glow.beam} stopOpacity={0.6} />
            <stop offset="100%" stopColor={glow.beam} stopOpacity={0.2} />
          </radialGradient>

          <filter
            id={`beamBlur-${gradId}`}
            x="-30%"
            y="-10%"
            width="160%"
            height="130%"
          >
            <feGaussianBlur stdDeviation={beamBlur} />
          </filter>

          <filter
            id={`bulbBlur-${gradId}`}
            x="-40%"
            y="-40%"
            width="180%"
            height="180%"
          >
            <feGaussianBlur stdDeviation="5" />
          </filter>

          <clipPath id={`deskPlaneClip-${gradId}`}>
            <rect x="0" y="132" width="640" height="184" />
          </clipPath>
        </defs>

        {/* Full-canvas desk horizon & architectural end ticks */}
        <line
          x1="24"
          y1="316"
          x2="616"
          y2="316"
          stroke="var(--control-border)"
          strokeWidth="1"
        />
        <line
          x1="24"
          y1="312"
          x2="24"
          y2="320"
          stroke="var(--control-border)"
          strokeWidth="1"
        />
        <line
          x1="616"
          y1="312"
          x2="616"
          y2="320"
          stroke="var(--control-border)"
          strokeWidth="1"
        />

        {/* Mechanical & optical assembly (dims quietly only after confirmed offline) */}
        <g opacity={confirmedOffline ? 0.25 : 1}>
          {/* Soft contact shadow under weighted base */}
          <ellipse
            cx="158"
            cy="316"
            rx="46"
            ry="3"
            fill="var(--ink)"
            opacity={theme === "light" ? 0.08 : 0.3}
          />

          {/* Warm radial tabletop light pool */}
          <ellipse
            cx="314"
            cy="316"
            rx="134"
            ry="12"
            fill={`url(#poolGrad-${gradId})`}
          />

          {/* Natural feathered lamp light cone + bright inner core */}
          <g clipPath={`url(#deskPlaneClip-${gradId})`}>
            <polygon
              points="262,132 366,132 446,316 182,316"
              fill={`url(#beamGrad-${gradId})`}
              filter={`url(#beamBlur-${gradId})`}
            />
            <polygon
              points="284,132 344,132 394,316 234,316"
              fill={`url(#coreGrad-${gradId})`}
            />
          </g>

          {/* Subtle center presence dot on desk pool when occupied */}
          {!confirmedOffline && derived.presence ? (
            <circle
              cx="314"
              cy="316"
              r="3"
              fill="var(--ok)"
              stroke="var(--bg)"
              strokeWidth="1.5"
            />
          ) : null}

          {/* Low-profile weighted desk base */}
          <rect
            x="116"
            y="304"
            width="84"
            height="12"
            rx="5"
            fill="var(--surface)"
            stroke="var(--control-border-strong)"
            strokeWidth="1.2"
          />
          <rect
            x="146"
            y="297"
            width="24"
            height="7"
            rx="2"
            fill="var(--raised)"
            stroke="var(--control-border)"
            strokeWidth="1"
          />

          {/* Slender 2-segment articulated architect arm */}
          <path
            d="M158 297 L128 186"
            fill="none"
            stroke="var(--ink-secondary)"
            strokeWidth="5.5"
            strokeLinecap="round"
          />
          <path
            d="M128 186 L264 84 H290"
            fill="none"
            stroke="var(--ink-secondary)"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Elbow pivot bearing */}
          <circle
            cx="128"
            cy="186"
            r="6"
            fill="var(--surface)"
            stroke="var(--ink-secondary)"
            strokeWidth="1.75"
          />
          <circle cx="128" cy="186" r="2" fill="var(--ink-secondary)" />

          {/* Wrist swivel pin */}
          <circle
            cx="264"
            cy="84"
            r="4.5"
            fill="var(--surface)"
            stroke="var(--ink-secondary)"
            strokeWidth="1.5"
          />

          {/* Compact tapered desk-lamp shade & top cap */}
          <rect
            x="292"
            y="64"
            width="44"
            height="18"
            rx="4"
            fill="var(--surface)"
            stroke="var(--control-border-strong)"
            strokeWidth="1.25"
          />
          <line
            x1="300"
            y1="70"
            x2="328"
            y2="70"
            stroke="var(--hairline-strong)"
            strokeWidth="1"
          />
          <line
            x1="300"
            y1="76"
            x2="328"
            y2="76"
            stroke="var(--hairline-strong)"
            strokeWidth="1"
          />
          <path
            d="M288 82 H340 L370 132 H258 Z"
            fill="var(--surface)"
            stroke="var(--control-border-strong)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />

          {/* 3D Elliptical glowing shade mouth + luminous bulb core */}
          <ellipse
            cx="314"
            cy="132"
            rx="56"
            ry="9"
            fill={isLit ? `url(#shadeGlow-${gradId})` : "var(--inset)"}
            stroke="var(--control-border-strong)"
            strokeWidth="1.2"
          />
          {isLit ? (
            <ellipse
              cx="314"
              cy="131"
              rx="36"
              ry="7"
              fill={glow.beam}
              opacity={beamStrength * 0.72}
              filter={`url(#bulbBlur-${gradId})`}
            />
          ) : null}
          <ellipse
            cx="314"
            cy="130"
            rx="24"
            ry="4.5"
            fill={isLit ? glow.core : "var(--muted)"}
            opacity={isLit ? 0.96 : 0.3}
          />

          {/* Sleek elliptical optical glass lenses (slide down under shade ONLY when active) */}
          {LENSES.map((lens, idx) => {
            const engaged = derived.filters[lens.index];
            const activeY = activeYByLens[idx];
            const cy = activeY ?? 132;
            const glass = glassStyles[lens.index];
            return (
              <g
                key={lens.key}
                style={{
                  transform: engaged ? "translateY(0px)" : "translateY(-10px)",
                  opacity: engaged ? 1 : 0,
                  transition:
                    "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              >
                <ellipse
                  cx="314"
                  cy={cy}
                  rx="46"
                  ry="6"
                  fill={glass.fill}
                  stroke={glass.stroke}
                  strokeWidth="1.1"
                />
                <path
                  d={`M 278 ${cy - 2} Q 314 ${cy - 5} 350 ${cy - 2}`}
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.6)"
                  strokeWidth="1"
                  strokeLinecap="round"
                />
              </g>
            );
          })}
        </g>

        {/* Clean right-side Optics legend (leader hairlines appear ONLY for engaged lenses) */}
        <g className="hidden sm:inline">
          {LENSES.map((lens, idx) => {
            const engaged = derived.filters[lens.index];
            const activeY = activeYByLens[idx];
            const glass = glassStyles[lens.index];
            const swatchY = lens.labelY - 4;
            return (
              <g key={`${lens.key}-callout`}>
                {!confirmedOffline && engaged && activeY != null ? (
                  <path
                    d={`M 364 ${activeY} C 392 ${activeY}, 404 ${swatchY}, 431 ${swatchY}`}
                    fill="none"
                    stroke="var(--hairline-strong)"
                    strokeWidth="1"
                  />
                ) : null}
                <circle
                  cx="442"
                  cy={swatchY}
                  r="5.5"
                  fill={!confirmedOffline && engaged ? glass.swatchFill : "none"}
                  stroke={
                    !confirmedOffline && engaged
                      ? glass.swatchStroke
                      : "var(--control-border)"
                  }
                  strokeWidth="1.2"
                />
                <text
                  x="456"
                  y={lens.labelY}
                  fill={!confirmedOffline && engaged ? "var(--ink)" : "var(--ink-secondary)"}
                  fontSize="12.5"
                  fontFamily="var(--font-sans)"
                  fontWeight={!confirmedOffline && engaged ? "500" : "400"}
                >
                  {lens.name}
                </text>
                <text
                  x="596"
                  y={lens.labelY}
                  textAnchor="end"
                  fill={
                    confirmedOffline
                      ? "var(--muted)"
                      : engaged
                        ? "var(--accent)"
                        : "var(--muted)"
                  }
                  fontSize="12.5"
                  fontFamily="var(--font-mono)"
                  fontWeight="500"
                >
                  {confirmedOffline ? "—" : engaged ? "Active" : "Off"}
                </text>
              </g>
            );
          })}
        </g>

        {/* Quiet architectural desk annotation below horizon */}
        <text
          x="314"
          y="346"
          textAnchor="middle"
          fill="var(--muted)"
          fontSize="12.5"
          fontFamily="var(--font-mono)"
        >
          {surfaceFootprintText}
        </text>

        {/* In-diagram Offline placard (shown ONLY after damped threshold passes) */}
        {confirmedOffline ? (
          <g>
            <rect
              x="206"
              y="192"
              width="216"
              height="62"
              rx="10"
              fill="var(--surface)"
              stroke="var(--alert)"
              strokeOpacity="1"
              strokeWidth="1.2"
            />
            <path
              d="M224 213l16 16M226 219a9 9 0 0 1 11-2M229.5 224a4.8 4.8 0 0 1 5.2 0"
              fill="none"
              stroke="var(--alert)"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            <circle cx="232" cy="228.5" r="1.2" fill="var(--alert)" />
            <text
              x="254"
              y="218"
              fill="var(--ink)"
              fontSize="14"
              fontFamily="var(--font-sans)"
              fontWeight="500"
            >
              Lamp offline
            </text>
            <text
              x="254"
              y="237"
              fill="var(--muted)"
              fontSize="12.5"
              fontFamily="var(--font-sans)"
            >
              Check power &amp; Wi-Fi
            </text>
          </g>
        ) : null}

        {/* In-diagram Safety Stop placard */}
        {isEmergency ? (
          <g>
            <rect
              x="206"
              y="192"
              width="216"
              height="62"
              rx="10"
              fill="var(--surface)"
              stroke="var(--safe)"
              strokeOpacity="1"
              strokeWidth="1.2"
            />
            <rect
              x="224"
              y="221"
              width="14"
              height="10"
              rx="2"
              fill="none"
              stroke="var(--safe)"
              strokeWidth="1.6"
            />
            <path
              d="M227.5 221v-3a3.5 3.5 0 0 1 7 0v3"
              fill="none"
              stroke="var(--safe)"
              strokeWidth="1.6"
            />
            <text
              x="250"
              y="218"
              fill="var(--ink)"
              fontSize="14"
              fontFamily="var(--font-sans)"
              fontWeight="500"
            >
              Safety stop
            </text>
            <text
              x="250"
              y="237"
              fill="var(--muted)"
              fontSize="12.5"
              fontFamily="var(--font-sans)"
            >
              Press lamp button
            </text>
          </g>
        ) : null}

        {/* In-diagram Sensor Fault placard */}
        {isFault ? (
          <g>
            <rect
              x="210"
              y="196"
              width="208"
              height="56"
              rx="10"
              fill="var(--surface)"
              stroke="var(--warn)"
              strokeOpacity="1"
              strokeWidth="1.2"
            />
            <text
              x="314"
              y="220"
              textAnchor="middle"
              fill="var(--ink)"
              fontSize="14"
              fontFamily="var(--font-sans)"
              fontWeight="500"
            >
              Sensor offline
            </text>
            <text
              x="314"
              y="238"
              textAnchor="middle"
              fill="var(--muted)"
              fontSize="12.5"
              fontFamily="var(--font-sans)"
            >
              Holding steady light
            </text>
          </g>
        ) : null}
      </svg>
    </div>
  );
}

function formatRelativeEn(ms: number | null | undefined, now: number): string | null {
  if (ms == null) return null;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function aiSummaryCopy(derived: Derived): string {
  if (derived.aiStatus === "error") {
    const err = derived.aiError ? ` (${derived.aiError})` : "";
    return derived.ai
      ? `AI unavailable${err} · keeping last AI profile`
      : `AI unavailable${err} · using rule fallback`;
  }
  if (derived.aiReason) return derived.aiReason;
  if (derived.aiStatus === "disabled") return "Gateway has no AI API key · using local schedule";
  if (derived.aiStatus === "paused") return "Paused · using local activity schedule";
  if (derived.aiStatus === "thinking") return "Evaluating desk lux, color & feedback…";
  return "Waiting for initial AI profile";
}

interface ControlsPanelProps {
  derived: Derived;
  now: number;
  pendingMode: Mode | null;
  aiBusy: boolean;
  queued: QueuedCommandsSummary;
  targetComfortRatio: number;
  modeEnergy: { label: string; wh: number | undefined }[];
  totalModeWh: number;
  onMode: (mode: Mode) => void;
  onFeedback: (feedback: "too_bright" | "too_dim") => void;
  onAiCommand: (command: AiCommand) => void;
  showMobileNavLinks?: boolean;
}

function ControlsPanelContent({
  derived,
  now,
  pendingMode,
  aiBusy,
  queued,
  targetComfortRatio,
  modeEnergy,
  totalModeWh,
  onMode,
  onFeedback,
  onAiCommand,
  showMobileNavLinks = false,
}: ControlsPanelProps) {
  const effectiveMode = queued.mode ?? derived.mode;
  const activeScene = SCENES.find((s) => s.id === effectiveMode) ?? SCENES[0];
  const aiMeta = aiStatusMeta(derived.aiStatus);
  const toggleCommand: AiCommand = derived.aiAuto ? { ai: "off" } : { ai: "auto" };
  const toggleBlocked = aiControlError(derived, toggleCommand);
  const refreshBlocked = aiControlError(derived, { ai: "refresh" });
  const resetBlocked = aiControlError(derived, { feedback: "reset" });
  const updatedRel = formatRelativeEn(derived.aiUpdatedAt, now);

  return (
    <div className="flex flex-1 flex-col">
      {/* Section 1: Lighting Scene */}
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[14px] font-medium text-ink">Lighting scene</h2>
          <span className="text-[12px] text-muted">{aiMeta.en}</span>
        </div>

        <div
          role="group"
          aria-label="Lighting scene"
          className="mt-3 grid grid-cols-3 gap-1 rounded-xl border border-control-border bg-inset p-1"
        >
          {SCENES.map((scene) => {
            const isQueued = queued.mode === scene.id;
            const active = effectiveMode === scene.id;
            const isPending = pendingMode === scene.id;
            const Icon = scene.icon;
            return (
              <button
                key={scene.id}
                type="button"
                onClick={() => onMode(scene.id)}
                aria-pressed={active}
                aria-busy={isPending}
                className={`focus-ring flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-[9px] px-2 py-2.5 text-center transition-[background-color,color,transform] duration-150 active:scale-[0.985] ${
                  active
                    ? "bg-ink text-bg"
                    : "text-ink-secondary hover:bg-raised hover:text-ink"
                }`}
              >
                <Icon size={17} className="shrink-0" />
                <span className="text-[13px] font-medium leading-tight">{scene.name}</span>
                <span
                  className={`num text-[11px] leading-tight ${
                    active ? "text-bg/80" : "text-muted"
                  }`}
                >
                  {isQueued ? "Queued" : isPending ? "Applying…" : `${scene.lux} lx`}
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-baseline justify-between gap-2 text-[12px] text-muted">
          <span>{activeScene.description}</span>
          <span className="num shrink-0">{formatKelvin(activeScene.k)} K target</span>
        </div>

        {/* Adaptive AI status & controls */}
        <div className="mt-4 rounded-xl border border-control-border bg-surface px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-ink">
              <StatusDot
                tone={aiMeta.tone}
                pulse={derived.aiStatus === "thinking" || aiBusy}
              />
              <span className="truncate">Adaptive AI</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => onAiCommand(toggleCommand)}
                disabled={aiBusy || toggleBlocked != null}
                title={toggleBlocked ?? (derived.aiAuto ? "Switch to rules only" : "Enable AI auto-adjust")}
                className={`focus-ring rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  derived.aiAuto
                    ? "border-control-border-strong bg-raised text-ink hover:bg-inset"
                    : "border-control-border bg-surface text-muted hover:text-ink"
                }`}
              >
                {derived.aiAuto == null ? "AI · Legacy" : derived.aiAuto ? "AI On" : "Rules only"}
              </button>
              <button
                type="button"
                onClick={() => onAiCommand({ ai: "refresh" })}
                disabled={aiBusy || refreshBlocked != null}
                title={refreshBlocked ?? "Ask AI to re-evaluate now"}
                className="focus-ring rounded-md border border-control-border bg-surface px-2 py-1 text-[11.5px] font-medium text-ink-secondary transition-colors hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
              >
                {derived.aiStatus === "thinking" || aiBusy ? "Thinking…" : "Refresh"}
              </button>
            </div>
          </div>

          <p className="mt-2 text-[12.5px] leading-snug text-ink-secondary">
            {aiSummaryCopy(derived)}
          </p>

          {(derived.aiBaseLux != null ||
            derived.aiLatencyMs != null ||
            derived.aiStats.acceptanceRate != null ||
            updatedRel != null) ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
              {derived.aiBaseLux != null ? (
                <span className="num">Base {formatLux(derived.aiBaseLux)} lx</span>
              ) : null}
              {derived.aiLatencyMs != null ? (
                <span className="num">· {(derived.aiLatencyMs / 1000).toFixed(1)}s</span>
              ) : null}
              {derived.aiStats.acceptanceRate != null ? (
                <span className="num">· {derived.aiStats.acceptanceRate}% accepted</span>
              ) : null}
              {updatedRel != null ? <span className="num">· {updatedRel}</span> : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Section 2: Brightness Target */}
      <div className="mt-6 border-t border-hairline pt-6">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[14px] font-medium text-ink">Brightness target</h3>
          <div className="flex items-center gap-2 text-[12px]">
            {derived.prefPct !== 0 ? (
              <span className="flex items-center gap-1.5">
                <span className="num text-ink-secondary">
                  {derived.prefPct > 0 ? `+${derived.prefPct}%` : `${derived.prefPct}%`} saved
                </span>
                <button
                  type="button"
                  onClick={() => onAiCommand({ feedback: "reset" })}
                  disabled={aiBusy || resetBlocked != null}
                  title={resetBlocked ?? "Reset brightness preference for this scene"}
                  className="focus-ring rounded px-1 py-0.5 text-[11px] font-medium text-muted underline underline-offset-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Reset
                </button>
              </span>
            ) : null}
            <span className="num text-muted">200–750 lx</span>
          </div>
        </div>

        <div className="mt-3 flex h-12 items-stretch overflow-hidden rounded-xl border border-control-border bg-surface">
          <button
            type="button"
            onClick={() => onFeedback("too_bright")}
            aria-label="Dimmer (−15% target)"
            title="Dimmer (−15% target)"
            className="focus-ring flex w-14 shrink-0 items-center justify-center border-r border-hairline text-ink-secondary transition-colors hover:bg-raised hover:text-ink active:bg-inset"
          >
            <IconMinus size={16} />
          </button>

          <div className="flex min-w-0 flex-1 items-baseline justify-center gap-1 self-center px-3">
            <span className="num text-[18px] font-medium tracking-tight text-ink">
              {formatLux(derived.targetLux)}
            </span>
            <span className="text-[12px] text-muted">lx</span>
          </div>

          <button
            type="button"
            onClick={() => onFeedback("too_dim")}
            aria-label="Brighter (+15% target)"
            title="Brighter (+15% target)"
            className="focus-ring flex w-14 shrink-0 items-center justify-center border-l border-hairline text-ink-secondary transition-colors hover:bg-raised hover:text-ink active:bg-inset"
          >
            <IconPlus size={16} />
          </button>
        </div>

        <div className="mt-3">
          <div className="relative h-2 w-full overflow-hidden rounded-full border border-control-border bg-inset">
            <div
              className="h-full w-full origin-left bg-accent transition-transform duration-300"
              style={{
                transform: `scaleX(${targetComfortRatio})`,
                transitionTimingFunction: "var(--ease)",
              }}
            />
            {PRESET_NOTCHES.map((notchLux) => {
              const pct = ((notchLux - LUX_MIN) / (LUX_MAX - LUX_MIN)) * 100;
              return (
                <span
                  key={notchLux}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 w-px bg-surface/85"
                  style={{ left: `${pct.toFixed(2)}%` }}
                />
              );
            })}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[12px] text-muted">
            <span>Soft · 200 lx</span>
            <span>Studio · 750 lx</span>
          </div>
        </div>

        <p className="mt-2.5 min-h-[18px] text-[12px] text-muted">
          {queued.count > 0 ? (
            <span className="text-ink-secondary">
              Queued: {formatQueuedSummary(queued)} · sends when lamp is ready
            </span>
          ) : (
            "Tap − or + to adjust by 15% · saved per scene & sent to AI"
          )}
        </p>
        <span className="sr-only" aria-live="polite">
          {queued.count > 0
            ? `${queued.count} queued control${queued.count === 1 ? "" : "s"} waiting for lamp`
            : ""}
        </span>
      </div>

      {/* Section 3: Energy & Safety */}
      <div className="mt-6 border-t border-hairline pt-6 lg:mt-auto">
        <div className="flex items-baseline justify-between text-[13px]">
          <span className="text-ink-secondary">Session energy</span>
          <span className="num font-medium text-ink">
            {derived.energyWh != null ? `${derived.energyWh.toFixed(2)} Wh` : "—"}
          </span>
        </div>

        {totalModeWh >= 0.01 ? (
          <div className="mt-3 space-y-2">
            {modeEnergy.map((entry) => {
              const wh = typeof entry.wh === "number" && entry.wh > 0 ? entry.wh : 0;
              const ratio = clamp(wh / totalModeWh, 0, 1);
              return (
                <div key={entry.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-ink-secondary">{entry.label}</span>
                    <span className="num text-muted">{wh.toFixed(2)} Wh</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full border border-control-border bg-inset">
                    <div
                      className="h-full w-full origin-left bg-accent transition-transform duration-300"
                      style={{
                        transform: `scaleX(${ratio})`,
                        transitionTimingFunction: "var(--ease)",
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="mt-4 flex items-start gap-2 text-[12px] text-muted">
          <IconLock size={14} className="mt-0.5 shrink-0" />
          <p className="leading-snug">
            Press the physical lamp button for instant safety stop
          </p>
        </div>

        {showMobileNavLinks ? (
          <div className="mt-4 flex items-center gap-4 border-t border-hairline pt-3.5">
            <a
              href="/console"
              className="focus-ring rounded text-[13px] font-medium text-ink-secondary hover:text-ink"
            >
              Engineering console
            </a>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function UserStudioApp() {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const theme = useTheme();

  const [now, setNow] = useState(() => Date.now());
  const [state, setState] = useState<PublicState | null>(null);
  const [live, setLive] = useState<"connecting" | "open" | "closed">("connecting");
  const [offlineTracker, setOfflineTracker] = useState(createOfflineTracker);
  const latestStateRef = useRef<PublicState | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "alert" } | null>(null);
  const [alertToast, setAlertToast] = useState<Alert | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [aiSubmitting, setAiSubmitting] = useState(false);
  const [pendingAi, setPendingAi] = useState<PendingAiCommand | null>(null);

  const sheetTriggerRef = useRef<HTMLButtonElement>(null);
  const sheetCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mounted) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    let lastAlertId: string | null = null;
    const source = new EventSource("/api/stream");

    source.onopen = () => {
      setLive("open");
      setOfflineTracker((prev) =>
        updateOfflineTracker(prev, latestStateRef.current, "open", Date.now()),
      );
    };

    source.addEventListener("init", (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as {
          state: PublicState;
        };
        latestStateRef.current = data.state;
        setState(data.state);
        lastAlertId = data.state.alerts[0]?.id ?? null;
        setLive("open");
        setOfflineTracker((prev) =>
          updateOfflineTracker(prev, data.state, "open", Date.now()),
        );
      } catch {
        setLive("closed");
        setOfflineTracker((prev) =>
          updateOfflineTracker(prev, latestStateRef.current, "closed", Date.now(), true),
        );
      }
    });

    source.addEventListener("update", (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as {
          state: PublicState;
        };
        latestStateRef.current = data.state;
        setState(data.state);
        setOfflineTracker((prev) =>
          updateOfflineTracker(prev, data.state, "open", Date.now()),
        );
        const latest = data.state.alerts[0];
        if (latest && latest.id !== lastAlertId) {
          lastAlertId = latest.id;
          setAlertToast(latest);
        }
      } catch {
        // ignore malformed frame
      }
    });

    source.onerror = () => {
      setLive("closed");
      setOfflineTracker((prev) =>
        updateOfflineTracker(prev, latestStateRef.current, "closed", Date.now(), true),
      );
    };

    return () => source.close();
  }, [mounted]);

  useEffect(() => {
    if (!sheetOpen) return;
    sheetCloseRef.current?.focus();
    const opener = sheetTriggerRef.current;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSheetOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      opener?.focus();
    };
  }, [sheetOpen]);

  useEffect(() => {
    if (!alertToast) return;
    const level = severity(alertToast.text);
    if (level === "alert" || level === "safe") return;
    const timer = setTimeout(() => setAlertToast(null), 7000);
    return () => clearTimeout(timer);
  }, [alertToast]);

  const damped = useMemo(
    () => resolveDampedConnection(offlineTracker, state, EMPTY_STATE, live, now),
    [offlineTracker, state, live, now],
  );
  const derived = useMemo(() => derive(damped.effectiveState, now), [damped.effectiveState, now]);

  const { pendingMode, queued, sendMode, sendFeedback } = useCommandSender({
    derivedMode: derived.mode,
    serverQueued: state?.queuedCommands,
    connectionOpen: live === "open",
    onToast: setToast,
  });

  const aiConfirmed = pendingAi != null && isAiCommandConfirmed(pendingAi, derived);
  const aiBusy = aiSubmitting || pendingAi != null;

  useEffect(() => {
    if (!pendingAi) return;
    const timer = window.setTimeout(() => {
      setPendingAi(null);
      if (!aiConfirmed) {
        setToast({ text: "Gateway did not confirm the AI command", tone: "alert" });
        return;
      }
      const { command } = pendingAi;
      if ("feedback" in command) {
        setToast({ text: "Reset brightness preference for this scene", tone: "ok" });
      } else if (command.ai === "off") {
        setToast({ text: "AI paused · using local schedule", tone: "ok" });
      } else if (command.ai === "auto") {
        setToast({ text: "Adaptive AI enabled", tone: "ok" });
      } else {
        setToast({ text: "AI is updating the lighting profile", tone: "ok" });
      }
    }, aiConfirmed ? 0 : 8_000);
    return () => window.clearTimeout(timer);
  }, [pendingAi, aiConfirmed]);

  const sendAiCommand = useCallback(
    async (command: AiCommand) => {
      setAiSubmitting(true);
      try {
        const response = await fetch("/api/cmd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command),
          signal: AbortSignal.timeout(5_000),
        });
        const result = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };
        if (!response.ok || !result.ok) {
          setToast({ text: result.error ?? "AI command failed", tone: "alert" });
          return;
        }
        setPendingAi({
          command,
          beforeUpdatedAt: derived.aiUpdatedAt,
          beforeSuggestions: derived.aiStats.suggestions,
        });
      } catch {
        setToast({ text: "Could not reach lamp server", tone: "alert" });
      } finally {
        setAiSubmitting(false);
      }
    },
    [derived.aiStats.suggestions, derived.aiUpdatedAt],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  if (!mounted) {
    return <div className="user-shell min-h-dvh bg-bg" aria-busy="true" />;
  }

  const statusMeta = studioStatusMeta(derived, damped.connectionPhase);
  const activeScene = SCENES.find((s) => s.id === (queued.mode ?? derived.mode)) ?? SCENES[0];
  const ActiveSceneIcon = activeScene.icon;
  const targetComfortRatio = clamp((derived.targetLux - 200) / 550, 0.04, 1);

  const cctMarkerPct =
    derived.cct != null
      ? clamp(((derived.cct - KELVIN_MIN) / (KELVIN_MAX - KELVIN_MIN)) * 100, 0, 100)
      : null;
  const cctTargetPct = clamp(
    ((derived.targetCct - KELVIN_MIN) / (KELVIN_MAX - KELVIN_MIN)) * 100,
    0,
    100,
  );

  const modeEnergy = [
    { label: "Reading", wh: state?.snapshot?.energy_reading_Wh },
    { label: "Coding", wh: state?.snapshot?.energy_coding_Wh },
    { label: "Drawing", wh: state?.snapshot?.energy_drawing_Wh },
  ];
  const totalModeWh = modeEnergy.reduce(
    (sum, item) => sum + (typeof item.wh === "number" && item.wh > 0 ? item.wh : 0),
    0,
  );

  const presenceHeroValue = damped.confirmedOffline
    ? "Offline"
    : derived.presence
      ? "At desk"
      : "Away";
  const presenceTone: Tone = damped.confirmedOffline
    ? "alert"
    : derived.presence
      ? "ok"
      : "idle";

  return (
    <div className="user-shell flex min-h-dvh flex-col bg-bg text-ink">
      {/* Sticky Minimal Header */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-bg">
        <div className="mx-auto flex h-14 w-full max-w-[1680px] items-center justify-between gap-3 px-4 sm:px-8">
          <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
            <BrandLogo />
            <span className="hidden h-4 w-px bg-hairline sm:inline-block" aria-hidden="true" />
            <span
              className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-ink-secondary"
              title={statusMeta.label}
            >
              <StatusDot tone={statusMeta.tone} pulse={statusMeta.pulse} />
              <span className="sr-only sm:not-sr-only sm:truncate">{statusMeta.label}</span>
              {state?.source === "mock" ? (
                <span className="num hidden rounded-md border border-control-border bg-raised px-1.5 py-0.5 text-[12px] text-muted sm:inline">
                  Demo
                </span>
              ) : null}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <nav aria-label="Workspace views" className="hidden items-center gap-4 sm:flex">
              <a
                href="/console"
                className="focus-ring rounded text-[13px] font-medium text-muted transition-colors hover:text-ink"
              >
                Console
              </a>
            </nav>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Open Non-Card Split Body */}
      <div className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col lg:flex-row">
        {/* Main Canvas: Paired Hero Metrics + Monumental Lamp + Bottom Spec Strip */}
        <main className="flex min-w-0 flex-1 flex-col justify-between gap-4 px-4 pt-6 pb-24 sm:px-8 sm:pt-8 lg:px-10 lg:py-8">
          {/* Top Paired Monumental Readouts (Lux + Presence at identical scale) */}
          <section
            aria-label="Current desk lighting and presence"
            className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-0"
          >
            {/* Desk Brightness */}
            <div className="min-w-0 sm:pr-8">
              <p className="text-[13px] text-muted">
                Desk brightness · {activeScene.name}
              </p>
              <div className="mt-2 flex items-baseline gap-2">
                <RollingNumber
                  value={formatLux(derived.lux)}
                  className="num text-[44px] font-medium leading-none tracking-[-0.03em] text-ink xl:text-[56px]"
                />
                <span className="text-[16px] text-muted">lx</span>
              </div>
              <p className="mt-2 text-[13px] text-ink-secondary">
                {comfortDescriptor(derived, damped.connectionPhase)}
                <span className="text-muted"> · </span>
                <span className="num text-ink">Target {formatLux(derived.targetLux)} lx</span>
              </p>
            </div>

            {/* Desk Presence */}
            <div className="min-w-0 sm:border-l sm:border-hairline sm:pl-8">
              <p className="flex items-center gap-2 text-[13px] text-muted">
                <StatusDot tone={presenceTone} />
                <span>Desk presence</span>
              </p>
              <div className="mt-2 flex items-baseline gap-2.5">
                <span className="text-[44px] font-medium leading-none tracking-[-0.03em] text-ink xl:text-[56px]">
                  {presenceHeroValue}
                </span>
              </div>
              <p className="mt-2 text-[13px] text-ink-secondary">
                {damped.confirmedOffline ? (
                  <>Last known: {derived.presence ? "At desk" : "Desk clear"}</>
                ) : derived.presence ? (
                  <>
                    {derived.distanceMm ? (
                      <>
                        <span className="num font-medium text-ink">
                          {Math.round(derived.distanceMm / 10)} cm
                        </span>{" "}
                        away ·{" "}
                      </>
                    ) : null}
                    Auto-on active
                  </>
                ) : (
                  "Desk clear · Auto-dim standby"
                )}
              </p>
            </div>
          </section>

          {/* Main Attraction: Architectural Lamp Elevation */}
          <section aria-label="Lamp optical diagram" className="my-auto w-full">
            <FilterControls derived={derived} />
            <StudioLampStage
              derived={derived}
              confirmedOffline={damped.confirmedOffline}
            />
          </section>

          {/* Bottom Hairline Spec Strip (3 Columns, Zero Cards) */}
          <section
            aria-label="Warmth, optics, and power summary"
            className="border-t border-hairline pt-5"
          >
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-12 sm:items-end">
              {/* Light Warmth Rail */}
              <div className="sm:col-span-6 lg:col-span-7">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-medium text-ink">Light warmth</span>
                    <span
                      className="inline-block size-2.5 rounded-full border border-control-border"
                      style={{ backgroundColor: kelvinToColor(derived.cct, theme) }}
                      aria-hidden="true"
                    />
                    <span className="text-[13px] text-ink-secondary">
                      {kelvinDescriptor(derived.cct)}
                    </span>
                  </div>
                  <p className="num text-[13px] text-muted">
                    <span className="font-medium text-ink">{formatKelvin(derived.cct)} K</span>
                    {" · "}Target {formatKelvin(derived.targetCct)} K
                  </p>
                </div>

                <div className="relative mt-2.5 h-6" aria-hidden="true">
                  {KELVIN_TICKS.map((k, idx) => (
                    <span
                      key={k}
                      className={`absolute top-0 w-px ${
                        idx % 2 === 0
                          ? "h-2 bg-control-border-strong"
                          : "h-1 bg-control-border"
                      }`}
                      style={{
                        left: `${((k - KELVIN_MIN) / (KELVIN_MAX - KELVIN_MIN)) * 100}%`,
                      }}
                    />
                  ))}
                  <div
                    className="absolute inset-x-0 top-2.5 h-2 rounded-full border border-control-border"
                    style={{ background: "var(--kelvin-gradient)" }}
                  />
                  <div className="pointer-events-none absolute inset-x-0 top-4.5 h-1.5">
                    <div
                      className="h-full w-full transition-transform duration-300"
                      style={{
                        transform: `translateX(${cctTargetPct - 50}%)`,
                        transitionTimingFunction: "var(--ease)",
                      }}
                    >
                      <span className="mx-auto block size-1.5 rotate-45 bg-ink-secondary" />
                    </div>
                  </div>
                  {cctMarkerPct != null ? (
                    <div className="pointer-events-none absolute inset-x-0 top-1.5 h-4">
                      <div
                        className="h-full w-full transition-transform duration-300"
                        style={{
                          transform: `translateX(${cctMarkerPct - 50}%)`,
                          transitionTimingFunction: "var(--ease)",
                        }}
                      >
                        <span className="mx-auto block h-4 w-[3px] rounded-full bg-ink shadow-[0_0_0_1.5px_var(--surface)]" />
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center justify-between text-[12px] text-muted">
                  <span>Warm · 2,500 K</span>
                  <span>Natural · 4,500 K</span>
                  <span>Daylight · 6,500 K</span>
                </div>
              </div>

              {/* Light shaping */}
              <div className="min-w-0 sm:col-span-3">
                <p className="text-[12px] text-muted">Light shaping</p>
                <p className="mt-1 truncate text-[15px] font-medium text-ink">
                  {(() => {
                    const count = derived.filters.filter(Boolean).length;
                    if (count === 0) return "Direct beam";
                    return count === 1 ? "1 optic active" : `${count} optics active`;
                  })()}
                </p>
                <p className="mt-0.5 truncate text-[12px] text-muted">
                  {activeLensSummary(derived.filters)}
                </p>
              </div>

              {/* Power & Output */}
              <div className="min-w-0 sm:col-span-3 sm:text-right lg:col-span-2">
                <p className="text-[12px] text-muted">Power draw</p>
                <p className="num mt-1 text-[15px] font-medium text-ink">
                  {formatWatts(derived.powerMw)} W
                </p>
                <p className="num mt-0.5 text-[12px] text-muted">
                  Output {Math.round(derived.pwmPct)}%
                  {derived.energyWh != null ? ` · ${derived.energyWh.toFixed(2)} Wh` : ""}
                </p>
              </div>
            </div>
          </section>
        </main>

        {/* Desktop Right Side Control Rail (Open Non-Card Split via Single Hairline) */}
        <aside
          aria-label="Lamp controls"
          className="hidden shrink-0 flex-col border-l border-hairline bg-bg px-6 py-7 lg:flex lg:w-[344px] xl:w-[376px] 2xl:w-[404px]"
        >
          <ControlsPanelContent
            derived={derived}
            now={now}
            pendingMode={pendingMode}
            aiBusy={aiBusy}
            queued={queued}
            targetComfortRatio={targetComfortRatio}
            modeEnergy={modeEnergy}
            totalModeWh={totalModeWh}
            onMode={sendMode}
            onFeedback={sendFeedback}
            onAiCommand={sendAiCommand}
          />
        </aside>
      </div>

      {/* Mobile / Tablet Bottom Control Dock */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-bg px-4 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] lg:hidden">
        <div className="mx-auto flex max-w-[680px] items-center gap-2">
          <button
            type="button"
            onClick={() => sendFeedback("too_bright")}
            aria-label="Dimmer (−15%)"
            title="Dimmer (−15%)"
            className="focus-ring control-btn size-11 shrink-0 p-0"
          >
            <IconMinus size={16} />
          </button>

          <button
            type="button"
            onClick={() => sendFeedback("too_dim")}
            aria-label="Brighter (+15%)"
            title="Brighter (+15%)"
            className="focus-ring control-btn size-11 shrink-0 p-0"
          >
            <IconPlus size={16} />
          </button>

          <button
            ref={sheetTriggerRef}
            type="button"
            onClick={() => setSheetOpen(true)}
            aria-expanded={sheetOpen}
            aria-haspopup="dialog"
            className="focus-ring control-btn h-11 min-w-0 flex-1 justify-between px-3.5 text-[13px]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <ActiveSceneIcon size={15} className="shrink-0 text-ink-secondary" />
              <span className="truncate font-medium text-ink">{activeScene.name}</span>
              <span className="num hidden shrink-0 text-[12px] text-muted sm:inline">
                {queued.count > 0
                  ? `· ${queued.count} queued`
                  : `· ${formatLux(derived.targetLux)} lx`}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 pl-2 text-ink-secondary">
              <span>Controls</span>
              <IconChevronDown size={14} className="rotate-180 text-muted" />
            </span>
          </button>
        </div>
      </div>

      {/* Mobile Slide-Up Controls Sheet */}
      {sheetOpen ? (
        <div
          className="fixed inset-0 z-40 bg-black/55 lg:hidden"
          onClick={() => setSheetOpen(false)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Lamp controls"
            onClick={(event) => event.stopPropagation()}
            className="fade-in fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t border-control-border bg-surface px-5 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-xl"
          >
            <div className="mb-4 flex items-center justify-between border-b border-hairline pb-3">
              <span className="text-[15px] font-medium text-ink">Controls</span>
              <button
                ref={sheetCloseRef}
                type="button"
                onClick={() => setSheetOpen(false)}
                aria-label="Close controls"
                className="focus-ring control-btn size-9 p-0 text-muted hover:text-ink"
              >
                <IconX size={16} />
              </button>
            </div>

            <ControlsPanelContent
              derived={derived}
              now={now}
              pendingMode={pendingMode}
              aiBusy={aiBusy}
              queued={queued}
              targetComfortRatio={targetComfortRatio}
              modeEnergy={modeEnergy}
              totalModeWh={totalModeWh}
              onMode={sendMode}
              onFeedback={sendFeedback}
              onAiCommand={sendAiCommand}
              showMobileNavLinks
            />
          </div>
        </div>
      ) : null}

      {/* Non-Shifting Floating Toast Stack (cleared above mobile bottom dock) */}
      {toast || alertToast ? (
        <div className="pointer-events-none fixed bottom-20 right-4 z-50 flex w-[calc(100vw-2rem)] max-w-[380px] flex-col gap-2 lg:bottom-4">
          {alertToast ? (
            <AlertBanner alert={alertToast} onClose={() => setAlertToast(null)} />
          ) : null}
          {toast ? (
            <div
              className={`pointer-events-auto surface-card fade-in flex items-center gap-2.5 border-control-border border-l-[3px] px-4 py-2.5 text-[13px] font-medium shadow-lg ${
                toast.tone === "ok" ? "border-l-ok text-ink" : "border-l-alert text-ink"
              }`}
              role="status"
              aria-live="polite"
            >
              {toast.tone === "ok" ? (
                <IconCheck size={15} className="shrink-0 text-ok" />
              ) : (
                <IconAlertTriangle size={15} className="shrink-0 text-alert" />
              )}
              <span>{toast.text}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
