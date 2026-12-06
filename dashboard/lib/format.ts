export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function formatLux(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

export function formatKelvin(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

export function formatWatts(milliWatts: number | null | undefined): string {
  if (milliWatts == null || !Number.isFinite(milliWatts)) return "—";
  return (milliWatts / 1000).toFixed(1);
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}%`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.floor(seconds);
  const day = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const min = Math.floor((s % 3600) / 60);
  if (day > 0) return `${day} วัน ${hr} ชม.`;
  if (hr > 0) return `${hr} ชม. ${min} น.`;
  if (min > 0) return `${min} น.`;
  return `${s} วิ`;
}

export function formatAgo(ms: number | null | undefined, now = Date.now()): string {
  if (ms == null) return "ยังไม่มีข้อมูล";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 2) return "เมื่อสักครู่";
  if (s < 60) return `${s} วิที่แล้ว`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} นาทีที่แล้ว`;
  return `${Math.floor(min / 60)} ชม.ที่แล้ว`;
}

export function formatClock(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatClockWithSeconds(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatChip(milliWatts: number | null | undefined): string {
  if (milliWatts == null || !Number.isFinite(milliWatts)) return "—";
  return milliWatts >= 1000 ? `${formatWatts(milliWatts)} W` : `${Math.round(milliWatts)} mW`;
}

export function modeLabel(mode: string | undefined): { th: string; en: string } {
  switch (mode) {
    case "coding":
      return { th: "เขียนโค้ด", en: "Coding" };
    case "drawing":
      return { th: "วาดรูป", en: "Drawing" };
    default:
      return { th: "อ่านหนังสือ", en: "Reading" };
  }
}

const KELVIN_STOPS: { k: number; rgb: [number, number, number] }[] = [
  { k: 2500, rgb: [242, 161, 74] },
  { k: 3500, rgb: [244, 190, 125] },
  { k: 4500, rgb: [242, 223, 194] },
  { k: 5500, rgb: [221, 232, 245] },
  { k: 6500, rgb: [184, 212, 244] },
];

const KELVIN_LIGHT_STOPS: { k: number; rgb: [number, number, number] }[] = [
  { k: 2500, rgb: [180, 83, 9] },
  { k: 3500, rgb: [154, 100, 16] },
  { k: 4500, rgb: [110, 99, 84] },
  { k: 5500, rgb: [52, 108, 166] },
  { k: 6500, rgb: [29, 95, 168] },
];

export function kelvinToColor(
  kelvin: number | null | undefined,
  theme: "dark" | "light" = "dark",
): string {
  if (kelvin == null || !Number.isFinite(kelvin) || kelvin <= 0) {
    return theme === "light" ? "#9c4206" : "#e59a3c";
  }
  const stops = theme === "light" ? KELVIN_LIGHT_STOPS : KELVIN_STOPS;
  const k = clamp(kelvin, 2500, 6500);
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (k <= b.k) {
      const t = (k - a.k) / (b.k - a.k);
      const r = Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * t);
      const g = Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * t);
      const bl = Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * t);
      return `rgb(${r}, ${g}, ${bl})`;
    }
  }
  const last = stops[stops.length - 1].rgb;
  return `rgb(${last[0]}, ${last[1]}, ${last[2]})`;
}

export function kelvinDescriptor(kelvin: number | null | undefined): string {
  if (kelvin == null || !Number.isFinite(kelvin) || kelvin <= 0) return "No reading";
  if (kelvin < 3300) return "Warm";
  if (kelvin < 4000) return "Warm white";
  if (kelvin < 4800) return "Neutral";
  return "Cool daylight";
}

interface GlowStop {
  k: number;
  core: [number, number, number];
  beam: [number, number, number];
  pool: [number, number, number];
}

const LAMP_GLOW_STOPS: GlowStop[] = [
  { k: 2500, core: [255, 243, 209], beam: [255, 178, 66], pool: [255, 166, 48] },
  { k: 3500, core: [255, 247, 224], beam: [255, 208, 96], pool: [255, 198, 78] },
  { k: 4500, core: [255, 251, 240], beam: [255, 228, 146], pool: [250, 218, 132] },
  { k: 5500, core: [255, 255, 255], beam: [216, 236, 255], pool: [196, 224, 255] },
  { k: 6500, core: [247, 251, 255], beam: [184, 218, 255], pool: [164, 206, 255] },
];

function lerpRgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

/** True luminous lamp bulb, light cone, and tabletop pool colors for illustration rendering. */
export function kelvinToLampGlow(kelvin: number | null | undefined): {
  core: string;
  beam: string;
  pool: string;
} {
  const validK = kelvin != null && Number.isFinite(kelvin) && kelvin > 0 ? kelvin : 3800;
  const k = clamp(validK, 2500, 6500);
  for (let i = 0; i < LAMP_GLOW_STOPS.length - 1; i += 1) {
    const a = LAMP_GLOW_STOPS[i];
    const b = LAMP_GLOW_STOPS[i + 1];
    if (k <= b.k) {
      const t = (k - a.k) / (b.k - a.k);
      return {
        core: lerpRgb(a.core, b.core, t),
        beam: lerpRgb(a.beam, b.beam, t),
        pool: lerpRgb(a.pool, b.pool, t),
      };
    }
  }
  const last = LAMP_GLOW_STOPS[LAMP_GLOW_STOPS.length - 1];
  return {
    core: lerpRgb(last.core, last.core, 0),
    beam: lerpRgb(last.beam, last.beam, 0),
    pool: lerpRgb(last.pool, last.pool, 0),
  };
}
