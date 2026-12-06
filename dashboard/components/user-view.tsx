"use client";

import Link from "next/link";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { formatQueuedSummary } from "@/lib/command-buffer";
import { derive, type Derived, type Tone } from "@/lib/derive";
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
  updateOfflineTracker,
} from "@/lib/offline-damp";
import { useCommandSender } from "@/lib/use-command-sender";
import type { Alert, Mode, PublicState } from "@/lib/types";
import {
  AlertBanner,
  BrandLogo,
  IconAlertTriangle,
  IconBook,
  IconCheck,
  IconCode,
  IconLamp,
  IconLock,
  IconMinus,
  IconPenTool,
  IconPlus,
  IconSliders,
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
  spec: string;
  icon: typeof IconBook;
}[] = [
  {
    id: "reading",
    name: "Reading",
    description: "Balanced light for books",
    spec: "500 lx · 4,000 K",
    icon: IconBook,
  },
  {
    id: "coding",
    name: "Coding",
    description: "Reduced glare for screen work",
    spec: "300 lx · 4,500 K",
    icon: IconCode,
  },
  {
    id: "drawing",
    name: "Drawing",
    description: "Bright daylight for fine detail",
    spec: "700 lx · 5,000 K",
    icon: IconPenTool,
  },
];

const LENSES = [
  {
    key: "diffuser",
    name: "Soft diffuser",
    benefit: "Even, gentle spread",
  },
  {
    key: "nd",
    name: "Glare shield",
    benefit: "Cuts screen glare",
  },
  {
    key: "warm",
    name: "Warm filter",
    benefit: "Evening comfort",
  },
] as const;

function userStatusMeta(derived: Derived): {
  label: string;
  tone: Tone;
  pulse?: boolean;
} {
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
      return { label: "Reconnecting", tone: "warn" };
    case "offline":
      return { label: "Lamp offline", tone: "alert" };
    default:
      return { label: "Connecting", tone: "warn", pulse: true };
  }
}

function comfortDescriptor(derived: Derived): string {
  if (derived.state === "offline") return "Offline";
  if (!derived.presence) return "Auto-dimmed while away";
  if (derived.lux == null) return "Measuring desk light";
  if (derived.lux < 120) return "Low ambient light";
  if (derived.lux < 380) return "Soft screen-friendly light";
  if (derived.lux < 580) return "Balanced reading light";
  return "Bright studio light";
}

function activeLensSummary(filters: [boolean, boolean, boolean]): string {
  const names = LENSES.filter((_, idx) => filters[idx]).map((lens) => lens.name);
  return names.length > 0 ? names.join(" · ") : "Direct beam";
}

function DeskLampVisual({ derived }: { derived: Derived }) {
  const gradId = useId().replace(/:/g, "");
  const theme = useTheme();
  const effectiveCct = (derived.cct ?? derived.targetCct) - (derived.filters[2] ? 650 : 0);
  const glow = kelvinToLampGlow(effectiveCct);
  const isLit = derived.state !== "offline" && derived.pwm > 0;
  const ndFactor = derived.filters[1] ? 0.8 : 1;
  const beamStrength = isLit ? clamp(derived.pwm / 255, 0.14, 1) * ndFactor : 0;
  const beamBlur = derived.filters[0] ? 4.5 : 2.2;

  const isOffline = derived.state === "offline";
  const isEmergency = derived.state === "emergency";
  const isFault = derived.state === "fault";
  const isAway = derived.state === "away";

  const glassStyles =
    theme === "light"
      ? [
          { fill: "rgba(255, 255, 255, 0.62)", stroke: "rgba(113, 113, 122, 0.72)" },
          { fill: "rgba(63, 63, 70, 0.24)", stroke: "rgba(39, 39, 42, 0.72)" },
          { fill: "rgba(245, 158, 11, 0.26)", stroke: "rgba(180, 83, 9, 0.78)" },
        ]
      : [
          { fill: "rgba(255, 255, 255, 0.22)", stroke: "rgba(228, 228, 231, 0.72)" },
          { fill: "rgba(161, 161, 170, 0.28)", stroke: "rgba(161, 161, 170, 0.72)" },
          { fill: "rgba(245, 158, 11, 0.28)", stroke: "rgba(229, 154, 60, 0.85)" },
        ];

  const activeYByLens: (number | null)[] = [null, null, null];
  let activeSlot = 0;
  for (let i = 0; i < 3; i += 1) {
    if (derived.filters[i]) {
      activeYByLens[i] = 76 + activeSlot * 6.5;
      activeSlot += 1;
    }
  }

  return (
    <svg
      viewBox="0 0 280 200"
      className="h-[196px] w-full select-none"
      role="img"
      aria-label={`SmartDeskLight lamp illustration: ${
        isOffline
          ? "lamp offline"
          : isEmergency
            ? "safety stop active"
            : isLit
              ? `illuminated at ${Math.round(derived.pwmPct)}% output`
              : "standby"
      }`}
    >
      <defs>
        <linearGradient id={`lampCone-${gradId}`} x1="0" y1="0" x2="0" y2="1">
          <stop
            offset="0%"
            stopColor={glow.beam}
            stopOpacity={beamStrength * (theme === "light" ? 0.44 : 0.42)}
          />
          <stop offset="55%" stopColor={glow.beam} stopOpacity={beamStrength * 0.2} />
          <stop offset="100%" stopColor={glow.beam} stopOpacity={0.01} />
        </linearGradient>
        <linearGradient id={`lampCore-${gradId}`} x1="0" y1="0" x2="0" y2="1">
          <stop
            offset="0%"
            stopColor={glow.core}
            stopOpacity={beamStrength * (theme === "light" ? 0.52 : 0.34)}
          />
          <stop offset="100%" stopColor={glow.core} stopOpacity={0} />
        </linearGradient>
        <radialGradient id={`lampPool-${gradId}`} cx="50%" cy="50%" r="50%">
          <stop
            offset="0%"
            stopColor={glow.pool}
            stopOpacity={beamStrength * (theme === "light" ? 0.35 : 0.38)}
          />
          <stop offset="100%" stopColor={glow.pool} stopOpacity={0} />
        </radialGradient>
        <radialGradient id={`lampMouth-${gradId}`} cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor={glow.core} stopOpacity={0.95} />
          <stop offset="70%" stopColor={glow.beam} stopOpacity={0.6} />
          <stop offset="100%" stopColor={glow.beam} stopOpacity={0.2} />
        </radialGradient>
        <filter
          id={`userBeamBlur-${gradId}`}
          x="-30%"
          y="-10%"
          width="160%"
          height="130%"
        >
          <feGaussianBlur stdDeviation={beamBlur} />
        </filter>
        <clipPath id={`userDeskClip-${gradId}`}>
          <rect x="0" y="68" width="280" height="108" />
        </clipPath>
      </defs>

      {/* Desk horizon */}
      <line
        x1="16"
        y1="176"
        x2="264"
        y2="176"
        stroke="var(--control-border)"
        strokeWidth="1"
      />

      <g opacity={isOffline ? 0.28 : 1}>
        {/* Illuminated desk pool */}
        <ellipse
          cx="164"
          cy="176"
          rx="68"
          ry="6.5"
          fill={`url(#lampPool-${gradId})`}
        />

        {/* Feathered warm light cone + core */}
        <g clipPath={`url(#userDeskClip-${gradId})`}>
          <polygon
            points="134,68 194,68 232,176 96,176"
            fill={`url(#lampCone-${gradId})`}
            filter={`url(#userBeamBlur-${gradId})`}
          />
          <polygon
            points="146,68 182,68 206,176 122,176"
            fill={`url(#lampCore-${gradId})`}
          />
        </g>

        {/* Low-profile base */}
        <rect
          x="42"
          y="168"
          width="52"
          height="8"
          rx="3"
          fill="var(--surface)"
          stroke="var(--control-border-strong)"
          strokeWidth="1"
        />

        {/* Slender 2-segment architect arm */}
        <path
          d="M68 168 L54 112"
          fill="none"
          stroke="var(--ink-secondary)"
          strokeWidth="3.8"
          strokeLinecap="round"
        />
        <path
          d="M54 112 L138 44 H150"
          fill="none"
          stroke="var(--ink-secondary)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Articulated joint */}
        <circle
          cx="54"
          cy="112"
          r="3.5"
          fill="var(--surface)"
          stroke="var(--ink-secondary)"
          strokeWidth="1.4"
        />

        {/* Compact tapered lamp shade */}
        <rect
          x="150"
          y="32"
          width="28"
          height="10"
          rx="2.5"
          fill="var(--surface)"
          stroke="var(--control-border-strong)"
          strokeWidth="1.1"
        />
        <path
          d="M148 42 H180 L196 68 H132 Z"
          fill="var(--surface)"
          stroke="var(--control-border-strong)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />

        {/* Glowing elliptical shade opening + bulb core */}
        <ellipse
          cx="164"
          cy="68"
          rx="32"
          ry="5"
          fill={isLit ? `url(#lampMouth-${gradId})` : "var(--inset)"}
          stroke="var(--control-border-strong)"
          strokeWidth="1"
        />
        <ellipse
          cx="164"
          cy="67"
          rx="14"
          ry="2.5"
          fill={isLit ? glow.core : "var(--muted)"}
          opacity={isLit ? 0.96 : 0.3}
        />

        {/* Sleek elliptical optical glass lenses beneath shade mouth when engaged */}
        {[0, 1, 2].map((idx) => {
          const engaged = derived.filters[idx];
          const cy = activeYByLens[idx] ?? 68;
          const glass = glassStyles[idx];
          return (
            <ellipse
              key={idx}
              cx="164"
              cy={cy}
              rx="25"
              ry="3.5"
              fill={glass.fill}
              stroke={glass.stroke}
              strokeWidth="0.9"
              style={{
                transform: engaged ? "translateY(0px)" : "translateY(-6px)",
                opacity: engaged ? 1 : 0,
                transition:
                  "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          );
        })}
      </g>

      {/* In-diagram Offline emblem */}
      {isOffline ? (
        <g>
          <rect
            x="96"
            y="86"
            width="158"
            height="52"
            rx="8"
            fill="var(--surface)"
            stroke="var(--alert)"
            strokeOpacity="1"
            strokeWidth="1"
          />
          <path
            d="M110 104l14 14M111.5 109a7.5 7.5 0 0 1 9.5-1.8M114.5 113.5a4 4 0 0 1 4.5 0"
            fill="none"
            stroke="var(--alert)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="117" cy="117.5" r="1" fill="var(--alert)" />
          <text
            x="134"
            y="108"
            fill="var(--ink)"
            fontSize="12"
            fontFamily="var(--font-sans)"
            fontWeight="500"
          >
            Lamp offline
          </text>
          <text
            x="134"
            y="124"
            fill="var(--muted)"
            fontSize="11.5"
            fontFamily="var(--font-sans)"
          >
            Check power &amp; Wi-Fi
          </text>
        </g>
      ) : null}

      {/* In-diagram Safety Stop emblem */}
      {isEmergency ? (
        <g>
          <rect
            x="96"
            y="86"
            width="158"
            height="52"
            rx="8"
            fill="var(--surface)"
            stroke="var(--safe)"
            strokeOpacity="1"
            strokeWidth="1"
          />
          <rect
            x="110"
            y="110"
            width="12"
            height="8"
            rx="1.5"
            fill="none"
            stroke="var(--safe)"
            strokeWidth="1.5"
          />
          <path
            d="M113 110v-2.5a3 3 0 0 1 6 0v2.5"
            fill="none"
            stroke="var(--safe)"
            strokeWidth="1.5"
          />
          <text
            x="132"
            y="108"
            fill="var(--ink)"
            fontSize="12"
            fontFamily="var(--font-sans)"
            fontWeight="500"
          >
            Safety stop
          </text>
          <text
            x="132"
            y="124"
            fill="var(--muted)"
            fontSize="11.5"
            fontFamily="var(--font-sans)"
          >
            Press lamp button
          </text>
        </g>
      ) : null}

      {/* In-diagram Sensor Fault emblem */}
      {isFault ? (
        <g>
          <rect
            x="104"
            y="112"
            width="140"
            height="46"
            rx="8"
            fill="var(--surface)"
            stroke="var(--warn)"
            strokeOpacity="1"
            strokeWidth="1"
          />
          <text
            x="174"
            y="131"
            textAnchor="middle"
            fill="var(--ink)"
            fontSize="12"
            fontFamily="var(--font-sans)"
            fontWeight="500"
          >
            Sensor offline
          </text>
          <text
            x="174"
            y="146"
            textAnchor="middle"
            fill="var(--muted)"
            fontSize="11.5"
            fontFamily="var(--font-sans)"
          >
            Holding steady light
          </text>
        </g>
      ) : null}

      {/* Quiet Standby label */}
      {isAway ? (
        <text
          x="166"
          y="164"
          textAnchor="middle"
          fill="var(--muted)"
          fontSize="12"
          fontFamily="var(--font-sans)"
        >
          Standby · Desk clear
        </text>
      ) : null}
    </svg>
  );
}

export function UserApp() {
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
        // ignore a malformed frame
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

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  if (!mounted) {
    return <div className="user-shell min-h-dvh bg-bg" aria-busy="true" />;
  }

  const statusMeta = userStatusMeta(derived);
  const headerTone: Tone =
    damped.connectionPhase === "offline"
      ? "alert"
      : damped.connectionPhase === "reconnecting"
        ? "warn"
        : damped.connectionPhase === "online"
          ? "ok"
          : "warn";
  const headerLabel =
    damped.connectionPhase === "offline"
      ? "Offline"
      : damped.connectionPhase === "reconnecting"
        ? "Reconnecting"
        : damped.connectionPhase === "online"
          ? "Online"
          : "Connecting";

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
    {
      label: "Reading",
      wh: state?.snapshot?.energy_reading_Wh,
    },
    {
      label: "Coding",
      wh: state?.snapshot?.energy_coding_Wh,
    },
    {
      label: "Drawing",
      wh: state?.snapshot?.energy_drawing_Wh,
    },
  ];
  const totalModeWh = modeEnergy.reduce(
    (sum, item) => sum + (typeof item.wh === "number" && item.wh > 0 ? item.wh : 0),
    0,
  );

  return (
    <div className="user-shell flex min-h-dvh flex-col bg-bg text-ink">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-inset">
        <div className="mx-auto flex h-14 w-full max-w-[1280px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">
            <BrandLogo />
            <span className="hidden h-4 w-px bg-hairline sm:inline-block" aria-hidden="true" />
            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-ink-secondary">
              <StatusDot
                tone={headerTone}
                pulse={headerLabel === "Connecting" || headerLabel === "Reconnecting"}
              />
              <span className="truncate">{headerLabel}</span>
              {state?.source === "mock" ? (
                <span className="num hidden rounded-md border border-control-border bg-raised px-1.5 py-0.5 text-[12px] text-muted sm:inline">
                  Demo
                </span>
              ) : null}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/user2"
              aria-label="Open studio lamp view"
              title="Open studio lamp view"
              className="focus-ring control-btn size-9 p-0 text-[13px] sm:w-auto sm:px-3"
            >
              <IconLamp size={15} className="text-muted" />
              <span className="hidden sm:inline">Studio</span>
            </Link>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- cross-root-layout navigation into (console) */}
            <a
              href="/"
              aria-label="Open engineering console"
              title="Open engineering console"
              className="focus-ring control-btn size-9 p-0 text-[13px] sm:w-auto sm:px-3"
            >
              <IconSliders size={15} className="text-muted" />
              <span className="hidden sm:inline">Console</span>
            </a>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Main App Content */}
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-5 px-4 py-5 sm:px-6 sm:py-6">
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
          {/* Left Column: Live Lamp Stage + Warmth & Optics */}
          <div className="flex flex-col gap-5 lg:col-span-7">
            {/* Hero Lamp Stage */}
            <section className="surface-card p-5 sm:p-6">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[13px] font-medium">
                  <StatusDot tone={statusMeta.tone} pulse={statusMeta.pulse} />
                  <span className="text-ink">{statusMeta.label}</span>
                </div>
                <span className="text-[12px] text-muted">
                  {derived.ai ? "Adaptive AI" : "Auto schedule"}
                </span>
              </div>

              <div
                className={`mt-4 grid grid-cols-1 items-center gap-4 rounded-xl border bg-inset p-5 transition-colors sm:grid-cols-12 ${
                  derived.state === "offline" || derived.state === "fault"
                    ? "border-alert/80"
                    : derived.state === "emergency"
                      ? "border-safe/80"
                      : "border-hairline"
                }`}
              >
                <div className="min-w-0 sm:col-span-5">
                  <p className="text-[12px] text-muted">Desk brightness</p>
                  <p className="mt-1.5 flex items-baseline gap-1.5">
                    <RollingNumber
                      value={formatLux(derived.lux)}
                      className="num text-[44px] font-medium leading-none tracking-[-0.02em] text-ink"
                    />
                    <span className="text-[14px] text-muted">lx</span>
                  </p>
                  <p className="mt-2.5 text-[13px] text-ink-secondary">
                    {comfortDescriptor(derived)}
                  </p>
                  <div className="mt-4 space-y-1 text-[12px] text-muted">
                    <p className="num">Target {formatLux(derived.targetLux)} lx</p>
                    <p className="num">
                      Output {Math.round(derived.pwmPct)}% · {formatKelvin(derived.cct)} K
                    </p>
                  </div>
                </div>

                <div className="sm:col-span-7">
                  <DeskLampVisual derived={derived} />
                </div>
              </div>

              {/* 3-Part Desk Atmosphere Strip */}
              <div className="mt-4 grid grid-cols-1 gap-3 border-t border-hairline pt-4 sm:grid-cols-3">
                <div className="min-w-0">
                  <p className="text-[12px] text-muted">Presence</p>
                  <p className="mt-0.5 text-[14px] font-medium text-ink">
                    {derived.presence ? "At desk" : "Desk clear"}
                  </p>
                  <p className="num mt-0.5 text-[12px] text-muted">
                    {derived.presence
                      ? derived.distanceMm
                        ? `${Math.round(derived.distanceMm / 10)} cm away`
                        : "Auto-on active"
                      : "Standby dimming"}
                  </p>
                </div>

                <div className="min-w-0">
                  <p className="text-[12px] text-muted">Light shaping</p>
                  <p className="mt-0.5 truncate text-[14px] font-medium text-ink">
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

                <div className="min-w-0">
                  <p className="text-[12px] text-muted">Power draw</p>
                  <p className="num mt-0.5 text-[14px] font-medium text-ink">
                    {formatWatts(derived.powerMw)} W
                  </p>
                  <p className="num mt-0.5 text-[12px] text-muted">
                    {derived.energyWh != null
                      ? `${derived.energyWh.toFixed(2)} Wh session`
                      : "Live reading"}
                  </p>
                </div>
              </div>
            </section>

            {/* Light Warmth & Active Lenses */}
            <section className="surface-card p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-[16px] font-medium text-ink">Light warmth</h2>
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

              <div className="relative mt-3 h-6" aria-hidden="true">
                {KELVIN_TICKS.map((k, idx) => (
                  <span
                    key={k}
                    className={`absolute top-0 w-px ${
                      idx % 2 === 0 ? "h-2 bg-control-border-strong" : "h-1 bg-control-border"
                    }`}
                    style={{
                      left: `${((k - KELVIN_MIN) / (KELVIN_MAX - KELVIN_MIN)) * 100}%`,
                    }}
                  />
                ))}
                <div
                  className="absolute inset-x-0 top-2.5 h-2 rounded-full border border-control-border"
                  style={{
                    background: "var(--kelvin-gradient)",
                  }}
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

              <div className="mt-4 grid grid-cols-1 gap-2.5 border-t border-hairline pt-4 sm:grid-cols-3">
                {LENSES.map((lens, idx) => {
                  const active = derived.filters[idx];
                  return (
                    <div
                      key={lens.key}
                      className={`rounded-lg border px-3 py-2.5 transition-colors ${
                        active
                          ? "border-control-border-strong bg-raised"
                          : "border-hairline bg-inset"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-[13px] font-medium text-ink">
                          <StatusDot tone={active ? "warn" : "idle"} />
                          {lens.name}
                        </span>
                        <span
                          className={`num text-[12px] font-medium ${
                            active ? "text-accent" : "text-muted"
                          }`}
                        >
                          {active ? "Active" : "Off"}
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] text-muted">{lens.benefit}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Right Column: Scenes, Comfort Stepper, Energy */}
          <div className="flex flex-col gap-5 lg:col-span-5">
            {/* Lighting Scene */}
            <section className="surface-card p-5">
              <h2 className="text-[16px] font-medium text-ink">Lighting scene</h2>
              <p className="mt-1 text-[13px] text-ink-secondary">
                Tailored brightness and optics for your task
              </p>

              <div className="mt-4 flex flex-col gap-2">
                {SCENES.map((scene) => {
                  const isQueued = queued.mode === scene.id;
                  const active = (queued.mode ?? derived.mode) === scene.id;
                  const isPending = pendingMode === scene.id;
                  const Icon = scene.icon;
                  return (
                    <button
                      key={scene.id}
                      type="button"
                      onClick={() => sendMode(scene.id)}
                      aria-pressed={active}
                      aria-busy={isPending}
                      className={`focus-ring flex min-h-[68px] w-full items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.99] ${
                        active
                          ? "border-ink bg-ink text-bg"
                          : "border-control-border bg-inset text-ink hover:border-control-border-strong hover:bg-raised"
                      }`}
                    >
                      <span className="flex min-w-0 items-start gap-3">
                        <span
                          className={`mt-0.5 flex size-5 shrink-0 items-center justify-center ${
                            active ? "text-bg" : "text-ink-secondary"
                          }`}
                        >
                          <Icon size={16} />
                        </span>
                        <span className="min-w-0">
                          <span
                            className={`block text-[14px] font-medium ${
                              active ? "text-bg" : "text-ink"
                            }`}
                          >
                            {scene.name}
                          </span>
                          <span
                            className={`mt-0.5 block text-[12px] font-normal ${
                              active ? "text-bg/80" : "text-muted"
                            }`}
                          >
                            {scene.description}
                          </span>
                        </span>
                      </span>

                      <span className="flex shrink-0 items-center gap-2 pl-2">
                        {isQueued ? (
                          <span className="text-[12px] font-medium text-bg/90">Queued</span>
                        ) : isPending ? (
                          <span
                            className={`text-[12px] ${active ? "text-bg/85" : "text-accent"}`}
                          >
                            Applying…
                          </span>
                        ) : (
                          <>
                            <span
                              className={`num hidden text-[12px] sm:inline ${
                                active ? "text-bg/80" : "text-muted"
                              }`}
                            >
                              {scene.spec}
                            </span>
                            <span className="flex size-4 items-center justify-center">
                              {active ? <IconCheck size={16} className="text-bg" /> : null}
                            </span>
                          </>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Brightness Comfort Stepper */}
            <section className="surface-card p-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[16px] font-medium text-ink">Brightness target</h2>
                <span className="num text-[12px] text-muted">200–750 lx</span>
              </div>

              <div className="mt-4 flex h-12 items-stretch overflow-hidden rounded-xl border border-control-border bg-surface">
                <button
                  type="button"
                  onClick={() => sendFeedback("too_bright")}
                  aria-label="Dimmer (−15% target)"
                  title="Dimmer (−15% target)"
                  className="focus-ring flex w-14 shrink-0 items-center justify-center border-r border-hairline text-ink-secondary transition-colors hover:bg-raised hover:text-ink active:bg-inset"
                >
                  <IconMinus size={16} />
                </button>

                <div className="flex min-w-0 flex-1 items-baseline justify-center gap-1.5 self-center px-3">
                  <span className="text-[12px] text-muted">Target</span>
                  <span className="num text-[18px] font-medium tracking-tight text-ink">
                    {formatLux(derived.targetLux)}
                  </span>
                  <span className="text-[12px] text-muted">lx</span>
                </div>

                <button
                  type="button"
                  onClick={() => sendFeedback("too_dim")}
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
                  {[300, 500, 700].map((notchLux) => {
                    const pct = ((notchLux - 200) / (750 - 200)) * 100;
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

              <p className="mt-3 min-h-[34px] text-[12px] leading-snug text-muted">
                {queued.count > 0 ? (
                  <span className="text-ink-secondary">
                    Queued: {formatQueuedSummary(queued)} · sends when lamp is ready
                  </span>
                ) : (
                  "Tap − or + to nudge your target by 15% and teach adaptive mode"
                )}
              </p>
              <span className="sr-only" aria-live="polite">
                {queued.count > 0
                  ? `${queued.count} queued control${queued.count === 1 ? "" : "s"} waiting for lamp`
                  : ""}
              </span>
            </section>

            {/* Energy Usage & Physical Safety */}
            <section className="surface-card p-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[16px] font-medium text-ink">Energy usage</h2>
                <span className="num text-[13px] text-ink-secondary">
                  {formatWatts(derived.powerMw)} W now
                </span>
              </div>

              <div className="mt-3 flex items-baseline justify-between rounded-lg border border-hairline bg-inset px-3.5 py-2.5">
                <span className="text-[13px] text-ink-secondary">Session total</span>
                <span className="num text-[18px] font-medium text-ink">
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

              <div className="mt-4 flex items-start gap-2 border-t border-hairline pt-3 text-[12px] text-muted">
                <IconLock size={14} className="mt-0.5 shrink-0" />
                <p className="leading-snug">
                  Press the physical button on the lamp base for instant safety stop
                </p>
              </div>
            </section>
          </div>
        </div>
      </main>

      {toast || alertToast ? (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[calc(100vw-2rem)] max-w-[380px] flex-col gap-2">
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
