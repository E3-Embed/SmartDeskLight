import { beforeEach, describe, expect, it } from "vitest";
import {
  CommandBuffer,
  EMPTY_QUEUE_SUMMARY,
  formatQueuedSummary,
  MAX_BUFFERED_FEEDBACK,
  mergeQueueSummaries,
  resetServerCommandBuffer,
} from "./command-buffer";
import { sendOrBufferMockCmd, setMockScenario, startMock } from "./mock";
import { snapshot as readState } from "./store";

beforeEach(() => {
  const g = globalThis as unknown as {
    __sdlStore?: unknown;
    __sdlMockSim?: unknown;
    __sdlMockTimer?: ReturnType<typeof setInterval>;
    __sdlCommandBuffer?: unknown;
  };
  if (g.__sdlMockTimer) {
    clearInterval(g.__sdlMockTimer);
    g.__sdlMockTimer = undefined;
  }
  g.__sdlStore = undefined;
  g.__sdlMockSim = undefined;
  g.__sdlCommandBuffer = undefined;
  resetServerCommandBuffer();
});

describe("CommandBuffer", () => {
  it("keeps the latest mode and clears stale prior feedback", () => {
    const buffer = new CommandBuffer();
    buffer.enqueue({ feedback: "too_dim" }, 100);
    buffer.enqueue({ mode: "coding" }, 200);
    buffer.enqueue({ mode: "drawing" }, 300);

    expect(buffer.summary()).toEqual({
      count: 1,
      mode: "drawing",
      feedback: [],
      updatedAt: 300,
    });
    expect(buffer.drain()).toEqual([{ mode: "drawing" }]);
    expect(buffer.isEmpty()).toBe(true);
  });

  it("preserves mode before subsequent feedback adjustments", () => {
    const buffer = new CommandBuffer();
    buffer.enqueue({ mode: "drawing" }, 100);
    buffer.enqueue({ feedback: "too_dim" }, 200);
    buffer.enqueue({ feedback: "too_dim" }, 300);

    const summary = buffer.summary();
    expect(summary.count).toBe(3);
    expect(formatQueuedSummary(summary)).toBe("Drawing · 2× brighter");
    expect(buffer.drain()).toEqual([
      { mode: "drawing" },
      { feedback: "too_dim" },
      { feedback: "too_dim" },
    ]);
  });

  it("cancels opposing brightness taps cleanly", () => {
    const buffer = new CommandBuffer();
    buffer.enqueue({ feedback: "too_dim" }, 100);
    buffer.enqueue({ feedback: "too_bright" }, 200);

    expect(buffer.summary()).toEqual(EMPTY_QUEUE_SUMMARY);
    expect(buffer.isEmpty()).toBe(true);
  });

  it("caps consecutive feedback steps at MAX_BUFFERED_FEEDBACK", () => {
    const buffer = new CommandBuffer();
    for (let i = 0; i < MAX_BUFFERED_FEEDBACK + 4; i++) {
      buffer.enqueue({ feedback: "too_bright" }, 100 + i);
    }

    const summary = buffer.summary();
    expect(summary.count).toBe(MAX_BUFFERED_FEEDBACK);
    expect(summary.feedback).toHaveLength(MAX_BUFFERED_FEEDBACK);
    expect(formatQueuedSummary(summary)).toBe(`${MAX_BUFFERED_FEEDBACK}× dimmer`);
  });

  it("prepends remaining payloads before newer queued commands", () => {
    const buffer = new CommandBuffer();
    buffer.enqueue({ feedback: "too_dim" }, 200);
    buffer.prepend([{ mode: "coding" }, { feedback: "too_dim" }], 150);

    expect(buffer.drain()).toEqual([
      { mode: "coding" },
      { feedback: "too_dim" },
      { feedback: "too_dim" },
    ]);
  });

  it("merges server and client queue summaries using buffer semantics", () => {
    const merged = mergeQueueSummaries(
      { count: 2, mode: "reading", feedback: ["too_dim"], updatedAt: 100 },
      { count: 1, mode: "coding", feedback: [], updatedAt: 200 },
    );
    expect(merged).toEqual({
      count: 1,
      mode: "coding",
      feedback: [],
      updatedAt: 200,
    });
    expect(formatQueuedSummary(merged)).toBe("Coding");
  });
});

describe("Offline command buffering & auto-flush in mock simulator", () => {
  it("buffers commands while offline and flushes them in order when back online", () => {
    startMock();
    setMockScenario("offline");

    const r1 = sendOrBufferMockCmd({ mode: "drawing" });
    const r2 = sendOrBufferMockCmd({ feedback: "too_dim" });
    const r3 = sendOrBufferMockCmd({ feedback: "too_dim" });

    expect(r1.queued).toBe(true);
    expect(r2.queued).toBe(true);
    expect(r3.queued).toBe(true);
    expect(r3.queue.count).toBe(3);
    expect(readState().queuedCommands).toMatchObject({
      count: 3,
      mode: "drawing",
      feedback: ["too_dim", "too_dim"],
    });

    setMockScenario("normal");

    const stateAfter = readState();
    expect(stateAfter.queuedCommands?.count).toBe(0);
    expect(stateAfter.snapshot?.mode).toBe("drawing");
    expect(stateAfter.snapshot?.target_lux).toBeGreaterThan(700);
  });
});
