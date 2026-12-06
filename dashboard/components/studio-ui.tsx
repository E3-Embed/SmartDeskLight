"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Tone } from "@/lib/derive";
import { formatClockWithSeconds } from "@/lib/format";
import type { Alert } from "@/lib/types";

interface IconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
}

function svgProps(size: number, className: string | undefined, strokeWidth: number) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true as const,
  };
}

export function BrandLogo() {
  return (
    <div className="flex items-center gap-2.5">
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <path
          d="M7 5.5h10l3 6.5H4z"
          stroke="var(--ink)"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M6.5 14.5h11"
          stroke="var(--accent)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d="M12 12v7.5M8 19.5h8"
          stroke="var(--ink)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <span className="text-[16px] font-medium leading-none tracking-[-0.01em] text-ink">
        SmartDeskLight
      </span>
    </div>
  );
}

export function IconBook({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5z" />
      <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H19" />
    </svg>
  );
}

export function IconCode({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="m9 8-4 4 4 4" />
      <path d="m15 8 4 4-4 4" />
    </svg>
  );
}

export function IconPenTool({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="m12 19 7-7 3 3-7 7-3-3z" />
      <path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
      <path d="m2 2 7.586 7.586" />
      <circle cx="11" cy="11" r="2" />
    </svg>
  );
}

export function IconSun({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

export function IconMoon({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

export function IconLock({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7" />
    </svg>
  );
}

export function IconAlertTriangle({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M12 4 3.5 19h17z" />
      <path d="M12 9v4.5" />
      <circle cx="12" cy="16.5" r=".6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconCheck({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

export function IconX({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

export function IconBell({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M18 16H6l1.4-2.2V10a4.6 4.6 0 0 1 9.2 0v3.8z" />
      <path d="M10.3 19a2 2 0 0 0 3.4 0" />
    </svg>
  );
}

export function IconChevronDown({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function IconSliders({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="2" fill="var(--surface)" />
      <circle cx="15" cy="17" r="2" fill="var(--surface)" />
    </svg>
  );
}

export function IconMinus({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function IconPlus({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconLamp({ size = 16, className, strokeWidth = 1.5 }: IconProps) {
  return (
    <svg {...svgProps(size, className, strokeWidth)}>
      <path d="M7 5.5h10l3 6.5H4z" />
      <path d="M12 12v7.5M8 19.5h8" />
    </svg>
  );
}

const DOT_TONE: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  alert: "bg-alert",
  safe: "bg-safe",
  idle: "bg-muted",
};

export function StatusDot({
  tone = "idle",
  pulse = false,
}: {
  tone?: Tone;
  pulse?: boolean;
}) {
  return (
    <span
      className={`inline-block size-2 shrink-0 rounded-full ${DOT_TONE[tone]} ${
        pulse ? "animate-pulse motion-reduce:animate-none" : ""
      }`}
      aria-hidden="true"
    />
  );
}

const DIGIT_REEL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export function RollingNumber({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  const chars = Array.from(value);

  return (
    <span className={`relative inline-flex items-baseline ${className}`}>
      <span className="sr-only">{value}</span>
      <span aria-hidden="true" className="inline-flex items-baseline">
        {chars.map((char, index) => {
          const fromRight = chars.length - 1 - index;
          const digit = char >= "0" && char <= "9" ? Number(char) : null;

          if (digit == null) {
            return (
              <span key={`s-${fromRight}`} className="inline-block leading-[1.06]">
                {char}
              </span>
            );
          }

          return (
            <span
              key={`d-${fromRight}`}
              className="relative inline-flex items-baseline overflow-clip leading-[1.06]"
            >
              {/* Normal-flow anchor keeps exact tabular width and font baseline */}
              <span className="invisible select-none leading-[1.06]">{char}</span>
              <span
                className="pointer-events-none absolute inset-x-0 top-0 flex flex-col transition-transform duration-300"
                style={{
                  transform: `translateY(-${digit * 10}%)`,
                  transitionTimingFunction: "var(--ease)",
                }}
              >
                {DIGIT_REEL.map((n) => (
                  <span key={n} className="block leading-[1.06]">
                    {n}
                  </span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

export type Severity = "safe" | "alert" | "ok" | "info";

export function severity(text: string): Severity {
  const lower = text.toLowerCase();
  if (lower.includes("safe") || text.includes("หยุด")) return "safe";
  if (
    /(no data|ไม่มีข้อมูล|offline|ออฟไลน์|panic|dropped|timeout|ขัดข้อง|fault|error)/.test(
      lower,
    )
  ) {
    return "alert";
  }
  if (/(restored|กลับมา|resumed|back|online|flushed)/.test(lower)) return "ok";
  return "info";
}

const SEVERITY_META: Record<
  Severity,
  {
    label: string;
    text: string;
    border: string;
    icon: typeof IconAlertTriangle;
  }
> = {
  safe: {
    label: "Safe mode",
    text: "text-safe",
    border: "border-l-safe",
    icon: IconLock,
  },
  alert: {
    label: "Critical",
    text: "text-alert",
    border: "border-l-alert",
    icon: IconAlertTriangle,
  },
  ok: {
    label: "Restored",
    text: "text-ok",
    border: "border-l-ok",
    icon: IconCheck,
  },
  info: {
    label: "Notice",
    text: "text-warn",
    border: "border-l-warn",
    icon: IconBell,
  },
};

function subscribeTheme(callback: () => void) {
  window.addEventListener("sdl-theme", callback);
  return () => window.removeEventListener("sdl-theme", callback);
}

function themeSnapshot(): "dark" | "light" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function useTheme(): "dark" | "light" {
  return useSyncExternalStore(subscribeTheme, themeSnapshot, () => "light" as const);
}

export function ThemeToggle() {
  const theme = useTheme();

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("theme", next);
      window.history.replaceState(null, "", url);
      localStorage.setItem("sdl-theme-v2", next);
    } catch {
      // private mode
    }
    window.dispatchEvent(new Event("sdl-theme"));
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      className="focus-ring control-btn size-9 p-0 text-ink-secondary hover:text-ink"
    >
      {theme === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />}
    </button>
  );
}

export function AlertBanner({
  alert,
  onClose,
}: {
  alert: Alert;
  onClose: () => void;
}) {
  const level = severity(alert.text);
  const meta = SEVERITY_META[level];
  const Icon = meta.icon;

  return (
    <div
      className={`pointer-events-auto surface-card fade-in flex w-full items-start gap-3 border-control-border border-l-[3px] px-4 py-3 shadow-lg ${meta.border}`}
      role="status"
      aria-live="polite"
    >
      <span className={`mt-0.5 shrink-0 ${meta.text}`}>
        <Icon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-snug text-ink">{alert.text}</p>
        <p className="mt-1 flex items-center gap-2 text-[12px]">
          <span className={`font-medium ${meta.text}`}>{meta.label}</span>
          <span className="text-muted" aria-hidden="true">
            ·
          </span>
          <span className="num text-muted">{formatClockWithSeconds(alert.at)}</span>
        </p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss alert"
        className="focus-ring flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-raised hover:text-ink cursor-pointer"
      >
        <IconX size={15} />
      </button>
    </div>
  );
}

export type { ReactNode };
