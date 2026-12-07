import { describe, expect, it } from "vitest";
import {
  formatAgo,
  formatClockWithSeconds,
  formatDuration,
  formatLux,
  formatPercent,
  formatWatts,
  kelvinDescriptor,
  kelvinToColor,
  kelvinToLampGlow,
} from "./format";
import { downsample } from "./history";
import type { Sample } from "./types";

describe("format", () => {
  it("formats lux and watts", () => {
    expect(formatLux(412.6)).toBe("413");
    expect(formatLux(null)).toBe("—");
    expect(formatWatts(3120)).toBe("3.1");
  });

  it("formats signed percentages", () => {
    expect(formatPercent(-3.24)).toBe("-3.2%");
    expect(formatPercent(12.04)).toBe("+12.0%");
    expect(formatPercent(null)).toBe("—");
  });

  it("formats durations in Thai units", () => {
    expect(formatDuration(45)).toBe("45 วิ");
    expect(formatDuration(125)).toBe("2 น.");
    expect(formatDuration(2 * 3600 + 14 * 60)).toBe("2 ชม. 14 น.");
    expect(formatDuration(2 * 86400 + 3 * 3600)).toBe("2 วัน 3 ชม.");
    expect(formatDuration(null)).toBe("—");
  });

  it("formats relative timestamps and clocks", () => {
    const now = 1_700_000_000_000;
    expect(formatAgo(null, now)).toBe("ยังไม่มีข้อมูล");
    expect(formatAgo(now - 500, now)).toBe("เมื่อสักครู่");
    expect(formatAgo(now - 24_000, now)).toBe("24 วิที่แล้ว");
    expect(formatAgo(now - 5 * 60_000, now)).toBe("5 นาทีที่แล้ว");
    expect(formatClockWithSeconds(new Date(2026, 10, 16, 9, 5, 3).getTime())).toBe("09:05:03");
  });

  it("interpolates Kelvin colors and descriptors", () => {
    expect(kelvinToColor(null)).toBe("#e59a3c");
    expect(kelvinToColor(2500)).toBe("rgb(242, 161, 74)");
    expect(kelvinToColor(4500)).toBe("rgb(242, 223, 194)");
    expect(kelvinToColor(6500)).toBe("rgb(184, 212, 244)");
    expect(kelvinToColor(null, "light")).toBe("#9c4206");
    expect(kelvinToColor(2500, "light")).toBe("rgb(180, 83, 9)");
    expect(kelvinToColor(4500, "light")).toBe("rgb(110, 99, 84)");
    expect(kelvinToColor(6500, "light")).toBe("rgb(29, 95, 168)");
    expect(kelvinDescriptor(3000)).toBe("Warm");
    expect(kelvinDescriptor(4200)).toBe("Neutral");
    expect(kelvinDescriptor(5200)).toBe("Cool daylight");
    expect(kelvinDescriptor(null)).toBe("No reading");
  });

  it("computes luminous lamp glow colors across Kelvin range", () => {
    expect(kelvinToLampGlow(2500)).toEqual({
      core: "rgb(255, 243, 209)",
      beam: "rgb(255, 178, 66)",
      pool: "rgb(255, 166, 48)",
    });
    expect(kelvinToLampGlow(4500)).toEqual({
      core: "rgb(255, 251, 240)",
      beam: "rgb(255, 228, 146)",
      pool: "rgb(250, 218, 132)",
    });
    expect(kelvinToLampGlow(6500)).toEqual({
      core: "rgb(247, 251, 255)",
      beam: "rgb(184, 218, 255)",
      pool: "rgb(164, 206, 255)",
    });
    expect(kelvinToLampGlow(null)).toEqual(kelvinToLampGlow(3800));
  });
});

describe("downsample", () => {
  it("averages samples into buckets", () => {
    const samples: Sample[] = [0, 1000, 2000, 3000].map((offset, index) => ({
      t: offset,
      lux: 100 + index * 10,
      cct: 4000,
      targetLux: 500,
      targetCct: 4000,
      pwm: 120,
    }));

    const result = downsample(samples, 2000);
    expect(result).toHaveLength(2);
    expect(result[0].lux).toBeCloseTo(105, 1);
    expect(result[1].lux).toBeCloseTo(125, 1);
  });

  it("returns an empty list for no samples", () => {
    expect(downsample([], 1000)).toEqual([]);
  });
});
