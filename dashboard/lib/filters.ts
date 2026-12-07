import type { Derived } from "./derive";

// Display order is top to bottom. Index is the Gateway telemetry / servo order.
export const FILTERS = [
  { key: "nd", index: 1, motor: 3, name: "Glare shield" },
  { key: "warm", index: 2, motor: 2, name: "Warm filter" },
  { key: "diffuser", index: 0, motor: 1, name: "Soft diffuser" },
] as const;

export type FilterKey = (typeof FILTERS)[number]["key"];
export type FilterCommand = { filter: FilterKey; enabled: boolean } | { filter: "auto" };

export function parseFilterCommand(record: Record<string, unknown>): FilterCommand | null {
  if (record.filter === "auto") return { filter: "auto" };
  const filter = FILTERS.find(({ key }) => key === record.filter);
  return filter && typeof record.enabled === "boolean"
    ? { filter: filter.key, enabled: record.enabled }
    : null;
}

export function filterControlError(derived: Derived): string | null {
  switch (derived.state) {
    case "offline":
      return "Lamp offline";
    case "emergency":
      return "Release Safety stop to test filters";
    case "fault":
    case "stale":
    case "waiting":
      return "Waiting for live sensor readings";
  }
  return derived.filterReady == null ? "Filter controls require updated Gateway firmware" : null;
}
