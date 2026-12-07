"use client";

import { useEffect, useState } from "react";
import type { Derived } from "@/lib/derive";
import { FILTERS, filterControlError, type FilterCommand } from "@/lib/filters";

export function FilterControls({ derived }: { derived: Derived }) {
  const [pending, setPending] = useState<FilterCommand | null>(null);
  const [error, setError] = useState<string | null>(null);
  const blocked = filterControlError(derived);
  const pendingFilter = FILTERS.find(({ key }) => key === pending?.filter);
  const confirmed = pending?.filter === "auto"
    ? derived.filterManual === 0
    : pending && pendingFilter &&
      (derived.filterManual & (1 << pendingFilter.index)) !== 0 &&
      derived.filters[pendingFilter.index] === pending.enabled;

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      if (!confirmed) setError("Gateway did not confirm the filter command");
    }, confirmed ? 0 : 8_000);
    return () => window.clearTimeout(timer);
  }, [pending, confirmed]);

  async function send(command: FilterCommand) {
    setError(null);
    setPending(command);
    try {
      const response = await fetch("/api/cmd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error ?? "Filter command failed");
      }
    } catch (cause) {
      setPending((current) => current === command ? null : current);
      setError(cause instanceof Error ? cause.message : "Filter command failed");
    }
  }

  return (
    <section aria-label="Filter test">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted">Filter test</h2>
        <button
          type="button"
          onClick={() => void send({ filter: "auto" })}
          disabled={!!blocked || !!pending || derived.filterManual === 0}
          className="rounded-md px-2 py-1 text-xs font-medium text-ink underline underline-offset-4 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending?.filter === "auto" ? "Resuming…" : "Resume Auto"}
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {FILTERS.map(({ key, index, motor, name }) => {
          const active = derived.filters[index];
          const manual = (derived.filterManual & (1 << index)) !== 0;
          const ready = ((derived.filterReady ?? 0) & (1 << index)) !== 0;
          return (
            <button
              key={key}
              type="button"
              aria-label={name}
              aria-pressed={active}
              aria-busy={pending?.filter === key}
              disabled={!!blocked || !!pending || !ready}
              onClick={() => void send({ filter: key, enabled: !active })}
              className={`min-w-0 rounded-lg border px-2 py-2 text-left text-ink transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                active ? "border-amber-500/60 bg-amber-500/10" : "border-current/15 hover:bg-current/5"
              }`}
            >
              <span className="block text-xs font-medium">{name}</span>
              <span className="block text-[11px] text-muted">
                {pending?.filter === key
                  ? "Applying…"
                  : !ready && !blocked ? `Startup / Serial ${motor}c`
                  : `${active ? "In" : "Out"} · ${manual ? "Manual" : "Auto"}`}
              </span>
            </button>
          );
        })}
      </div>
      {error || blocked ? (
        <p role="status" className="mt-1.5 text-xs text-muted">{error ?? blocked}</p>
      ) : null}
    </section>
  );
}
