"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CommandBuffer,
  type CommandPayload,
  EMPTY_QUEUE_SUMMARY,
  mergeQueueSummaries,
} from "./command-buffer";
import type { Feedback, Mode, QueuedCommandsSummary } from "./types";

interface ToastMessage {
  text: string;
  tone: "ok" | "alert";
}

interface UseCommandSenderOptions {
  derivedMode: Mode;
  serverQueued?: QueuedCommandsSummary | null;
  connectionOpen: boolean;
  onToast: (toast: ToastMessage) => void;
  confirmedModeText?: string;
  timeoutModeText?: string;
  dimmerToastText?: string;
  brighterToastText?: string;
}

const PENDING_TIMEOUT_MS = 15_000;
const CLIENT_RETRY_MS = 3_000;

export function useCommandSender({
  derivedMode,
  serverQueued,
  connectionOpen,
  onToast,
  confirmedModeText = "Scene updated",
  timeoutModeText = "Lamp didn't respond within 15s",
  dimmerToastText = "Adjusted dimmer (−15%)",
  brighterToastText = "Adjusted brighter (+15%)",
}: UseCommandSenderOptions) {
  const outboxRef = useRef(new CommandBuffer());
  const flushingRef = useRef(false);
  const [clientQueued, setClientQueued] = useState<QueuedCommandsSummary>(EMPTY_QUEUE_SUMMARY);
  const [pending, setPending] = useState<{ value: Mode; at: number } | null>(null);

  const queued = useMemo(
    () => mergeQueueSummaries(serverQueued, clientQueued),
    [serverQueued, clientQueued],
  );

  // Confirm live mode changes when telemetry matches the requested scene.
  useEffect(() => {
    if (!pending) return;
    if (derivedMode !== pending.value) return;
    const timer = setTimeout(() => {
      setPending(null);
      onToast({ text: confirmedModeText, tone: "ok" });
    }, 350);
    return () => clearTimeout(timer);
  }, [confirmedModeText, derivedMode, onToast, pending]);

  // Timeout applies only to direct live mode requests (queued switches wait patiently).
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      setPending(null);
      onToast({ text: timeoutModeText, tone: "alert" });
    }, PENDING_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [onToast, pending, timeoutModeText]);

  // Announce when buffered commands finish flushing to the lamp.
  const prevQueuedCountRef = useRef(0);
  useEffect(() => {
    const prevCount = prevQueuedCountRef.current;
    prevQueuedCountRef.current = queued.count;
    if (prevCount > 0 && queued.count === 0) {
      const timer = setTimeout(() => {
        onToast({ text: "Queued controls sent to lamp", tone: "ok" });
      }, 0);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [onToast, queued.count]);

  const flushClientOutbox = useCallback(async () => {
    if (flushingRef.current || outboxRef.current.isEmpty()) return;
    flushingRef.current = true;
    try {
      const payloads = outboxRef.current.drain();
      setClientQueued(outboxRef.current.summary());

      for (let i = 0; i < payloads.length; i++) {
        try {
          const response = await fetch("/api/cmd", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payloads[i]),
          });
          if (!response.ok && response.status >= 500) {
            outboxRef.current.prepend(payloads.slice(i));
            setClientQueued(outboxRef.current.summary());
            break;
          }
        } catch {
          outboxRef.current.prepend(payloads.slice(i));
          setClientQueued(outboxRef.current.summary());
          break;
        }
      }
    } finally {
      flushingRef.current = false;
    }
  }, []);

  // Retry client-side buffered commands whenever SSE connects, network returns, or on a short interval.
  useEffect(() => {
    if (clientQueued.count === 0) return;

    const triggerFlush = () => {
      void flushClientOutbox();
    };

    const initialTimer = connectionOpen ? setTimeout(triggerFlush, 50) : null;
    const interval = setInterval(triggerFlush, CLIENT_RETRY_MS);
    window.addEventListener("online", triggerFlush);

    return () => {
      if (initialTimer) clearTimeout(initialTimer);
      clearInterval(interval);
      window.removeEventListener("online", triggerFlush);
    };
  }, [clientQueued.count, connectionOpen, flushClientOutbox]);

  const postCommand = useCallback(
    async (
      payload: CommandPayload,
    ): Promise<{ delivered: boolean; queued: boolean }> => {
      try {
        const response = await fetch("/api/cmd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (response.status >= 500) {
          outboxRef.current.enqueue(payload);
          setClientQueued(outboxRef.current.summary());
          return { delivered: false, queued: true };
        }

        const data = (await response.json()) as {
          ok: boolean;
          queued?: boolean;
          error?: string;
        };

        if (!response.ok || !data.ok) {
          onToast({ text: data.error ?? "Invalid command", tone: "alert" });
          return { delivered: false, queued: false };
        }

        return { delivered: true, queued: Boolean(data.queued) };
      } catch {
        outboxRef.current.enqueue(payload);
        setClientQueued(outboxRef.current.summary());
        return { delivered: false, queued: true };
      }
    },
    [onToast],
  );

  const sendMode = useCallback(
    async (mode: Mode) => {
      setPending({ value: mode, at: Date.now() });
      const result = await postCommand({ mode });
      if (result.queued) {
        setPending(null);
        onToast({ text: "Queued · sends when lamp is ready", tone: "ok" });
      } else if (!result.delivered) {
        setPending(null);
      }
    },
    [onToast, postCommand],
  );

  const sendFeedback = useCallback(
    async (feedback: Feedback) => {
      const result = await postCommand({ feedback });
      if (result.queued) {
        onToast({ text: "Queued · sends when lamp is ready", tone: "ok" });
      } else if (result.delivered) {
        onToast({
          text: feedback === "too_bright" ? dimmerToastText : brighterToastText,
          tone: "ok",
        });
      }
    },
    [brighterToastText, dimmerToastText, onToast, postCommand],
  );

  return {
    pendingMode: pending?.value ?? null,
    queued,
    sendMode,
    sendFeedback,
  };
}
