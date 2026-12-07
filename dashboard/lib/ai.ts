import type { Derived, Tone } from "./derive";
import type { AiStatus } from "./types";

export type AiCommand =
  | { ai: "refresh" }
  | { ai: "auto" }
  | { ai: "off" }
  | { feedback: "reset" };

export interface PendingAiCommand {
  command: AiCommand;
  beforeUpdatedAt: number | null;
  beforeSuggestions: number;
}

export function isAiCommandConfirmed(pending: PendingAiCommand, derived: Derived): boolean {
  const { command } = pending;
  if ("feedback" in command) {
    return derived.prefPct === 0;
  }
  if (command.ai === "off") {
    return derived.aiAuto === false;
  }
  if (command.ai === "auto") {
    return derived.aiAuto === true;
  }
  return (
    derived.aiStatus === "thinking" ||
    derived.aiUpdatedAt !== pending.beforeUpdatedAt ||
    derived.aiStats.suggestions !== pending.beforeSuggestions
  );
}

export function parseAiCommand(record: Record<string, unknown>): AiCommand | null {
  if (record.ai === "refresh") return { ai: "refresh" };
  if (record.ai === "auto") return { ai: "auto" };
  if (record.ai === "off") return { ai: "off" };
  if (record.feedback === "reset") return { feedback: "reset" };
  return null;
}

export function aiControlError(derived: Derived, command?: AiCommand): string | null {
  if (derived.state === "offline") return "Lamp offline";
  if (derived.state === "emergency") return "Release Safety stop to adjust AI";
  if (derived.aiAuto == null) return "AI controls require updated Gateway firmware";

  if (command && "ai" in command) {
    if ((command.ai === "refresh" || command.ai === "auto") && derived.aiStatus === "disabled") {
      return "AI API key is not configured on the gateway";
    }
    if (command.ai === "refresh" && !derived.aiAuto) {
      return "AI auto-adjust is paused";
    }
    if (command.ai === "auto" || command.ai === "off") {
      return null;
    }
  }

  if (
    derived.state === "fault" ||
    derived.state === "stale" ||
    derived.state === "waiting"
  ) {
    return "Waiting for live sensor readings";
  }

  return null;
}

const AI_STATUS_META: Record<AiStatus, { en: string; th: string; tone: Tone }> = {
  active: { en: "Adaptive AI", th: "AI ทำงาน", tone: "ok" },
  thinking: { en: "Thinking…", th: "AI กำลังคิด…", tone: "warn" },
  waiting: { en: "Standby", th: "รอข้อมูล AI", tone: "idle" },
  paused: { en: "Paused · Rules", th: "พัก AI · กฎสำรอง", tone: "idle" },
  error: { en: "Rule fallback", th: "AI ขัดข้อง", tone: "alert" },
  disabled: { en: "Rules only", th: "ไม่มีคีย์ AI", tone: "idle" },
};

export function aiStatusMeta(status: AiStatus): { en: string; th: string; tone: Tone } {
  return AI_STATUS_META[status];
}
