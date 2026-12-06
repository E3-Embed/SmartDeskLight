import type { Feedback, Mode, QueuedCommandsSummary } from "./types";

export type { Feedback, QueuedCommandsSummary };

export interface CommandPayload {
  mode?: Mode;
  feedback?: Feedback;
}

export const MAX_BUFFERED_FEEDBACK = 6;

export const EMPTY_QUEUE_SUMMARY: QueuedCommandsSummary = {
  count: 0,
  mode: null,
  feedback: [],
  updatedAt: null,
};

const MODE_LABELS: Record<Mode, string> = {
  reading: "Reading",
  coding: "Coding",
  drawing: "Drawing",
};

/**
 * Compact command queue for offline / reconnecting intervals.
 *
 * Latest mode switch supersedes earlier pending mode changes and clears any
 * stale brightness nudges meant for the prior scene. Opposing brightness taps
 * cancel one another out, and net nudges are capped cleanly within firmware's
 * 8-slot hardware control queue.
 */
export class CommandBuffer {
  private mode: Mode | null = null;
  private feedback: Feedback[] = [];
  private updatedAt: number | null = null;

  enqueue(command: CommandPayload, now = Date.now()): QueuedCommandsSummary {
    let changed = false;

    if (command.mode) {
      this.mode = command.mode;
      this.feedback = [];
      changed = true;
    }

    if (command.feedback) {
      const last = this.feedback[this.feedback.length - 1];
      if (last && last !== command.feedback) {
        this.feedback.pop();
        changed = true;
      } else if (this.feedback.length < MAX_BUFFERED_FEEDBACK) {
        this.feedback.push(command.feedback);
        changed = true;
      }
    }

    const total = (this.mode ? 1 : 0) + this.feedback.length;
    if (total === 0) {
      this.updatedAt = null;
    } else if (changed || this.updatedAt == null) {
      this.updatedAt = now;
    }

    return this.summary();
  }

  summary(): QueuedCommandsSummary {
    return {
      count: (this.mode ? 1 : 0) + this.feedback.length,
      mode: this.mode,
      feedback: [...this.feedback],
      updatedAt: this.updatedAt,
    };
  }

  isEmpty(): boolean {
    return this.mode == null && this.feedback.length === 0;
  }

  drain(): CommandPayload[] {
    const out: CommandPayload[] = [];
    if (this.mode) out.push({ mode: this.mode });
    for (const fb of this.feedback) {
      out.push({ feedback: fb });
    }
    this.mode = null;
    this.feedback = [];
    this.updatedAt = null;
    return out;
  }

  prepend(payloads: CommandPayload[], now = Date.now()): QueuedCommandsSummary {
    const newer = this.drain();
    for (const cmd of payloads) {
      this.enqueue(cmd, now);
    }
    for (const cmd of newer) {
      this.enqueue(cmd, now);
    }
    return this.summary();
  }

  clear(): QueuedCommandsSummary {
    this.mode = null;
    this.feedback = [];
    this.updatedAt = null;
    return this.summary();
  }
}

interface CommandBufferGlobal {
  __sdlCommandBuffer?: CommandBuffer;
}

const globalRef = globalThis as unknown as CommandBufferGlobal;

export function serverCommandBuffer(): CommandBuffer {
  if (!globalRef.__sdlCommandBuffer) {
    globalRef.__sdlCommandBuffer = new CommandBuffer();
  }
  return globalRef.__sdlCommandBuffer;
}

export function enqueueServerCommand(
  command: CommandPayload,
  now = Date.now(),
): QueuedCommandsSummary {
  return serverCommandBuffer().enqueue(command, now);
}

export function drainServerCommands(): CommandPayload[] {
  return serverCommandBuffer().drain();
}

export function requeueServerCommands(
  payloads: CommandPayload[],
  now = Date.now(),
): QueuedCommandsSummary {
  return serverCommandBuffer().prepend(payloads, now);
}

export function peekServerCommandSummary(): QueuedCommandsSummary {
  return serverCommandBuffer().summary();
}

export function resetServerCommandBuffer(): void {
  globalRef.__sdlCommandBuffer?.clear();
}

export function mergeQueueSummaries(
  server: QueuedCommandsSummary | undefined | null,
  client: QueuedCommandsSummary | undefined | null,
): QueuedCommandsSummary {
  const s = server ?? EMPTY_QUEUE_SUMMARY;
  const c = client ?? EMPTY_QUEUE_SUMMARY;
  if (s.count === 0 && c.count === 0) return EMPTY_QUEUE_SUMMARY;

  const merged = new CommandBuffer();
  if (s.mode) merged.enqueue({ mode: s.mode }, s.updatedAt ?? 0);
  for (const fb of s.feedback) merged.enqueue({ feedback: fb }, s.updatedAt ?? 0);
  if (c.mode) merged.enqueue({ mode: c.mode }, c.updatedAt ?? 0);
  for (const fb of c.feedback) merged.enqueue({ feedback: fb }, c.updatedAt ?? 0);

  const out = merged.summary();
  const latestAt = Math.max(s.updatedAt ?? 0, c.updatedAt ?? 0);
  return {
    ...out,
    updatedAt: out.count > 0 && latestAt > 0 ? latestAt : null,
  };
}

export function formatQueuedSummary(summary: QueuedCommandsSummary): string {
  const parts: string[] = [];
  if (summary.mode) {
    parts.push(MODE_LABELS[summary.mode]);
  }
  if (summary.feedback.length > 0) {
    const dirLabel = summary.feedback[0] === "too_dim" ? "brighter" : "dimmer";
    parts.push(`${summary.feedback.length}× ${dirLabel}`);
  }
  return parts.join(" · ");
}
