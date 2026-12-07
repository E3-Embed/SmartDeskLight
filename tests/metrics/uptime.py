#!/usr/bin/env python3
"""ช่วงที่เกตเวย์ online ต่อเนื่องและช่องว่างของข้อมูล

ดูจากเวลาที่ DB ได้รับแถวของเกตเวย์ (ค่าเริ่มต้น ``sdl_gw_state`` ซึ่งมาประมาณทุก 10 วินาที):

- ช่วงห่างระหว่างสองแถวที่ติดกันเกิน ``--gap`` วินาที = ช่องว่าง (เกตเวย์ offline หรือข้อมูลไม่ถึง DB)
- ``uptime_s`` ลดลง = เกตเวย์รีบูต แม้ไม่มีช่องว่าง ก็ถือว่าจบช่วง online
- ช่วงตั้งแต่ ``--from`` ถึงแถวแรก และแถวสุดท้ายถึง ``--to`` นับเป็นช่องว่างด้วย

ค่า ``--gap`` ควรมากกว่าคาบการส่งของตาราง (gw_state ~10 s, gw_telemetry ~1 s) อย่างน้อย 3 เท่า
ค่าเริ่มต้น 30 วินาทีตรงกับ MQTT keepalive ที่ broker ใช้ตัดสินว่าเกตเวย์ offline
"""

from __future__ import annotations

import pandas as pd

import common

SOURCES = {"gw_state": "sdl_gw_state", "gw_telemetry": "sdl_gw_telemetry"}


def main() -> None:
    parser = common.base_parser(__doc__.splitlines()[0])
    common.add_range_args(parser)
    parser.add_argument("--source", choices=sorted(SOURCES), default="gw_state", help="ตารางของเกตเวย์")
    parser.add_argument("--gap", type=float, default=30.0, help="ช่วงห่างที่ถือว่าข้อมูลขาด (วินาที)")
    parser.add_argument("--target-hours", type=float, default=24.0, help="เกณฑ์ทำงานต่อเนื่อง (ชั่วโมง)")
    args = parser.parse_args()
    if args.gap <= 0:
        common.die("--gap ต้องมากกว่า 0")

    table = SOURCES[args.source]
    src = common.resolve_source(args, f"{table}.sample.csv")
    df = common.load_table(src, table, [], ["uptime_s"])
    common.close(src)
    if df.empty:
        common.die(f"ไม่มีแถวใน {table} ช่วง {src.range_text()}")

    t = df["arrived"]
    step = t.diff().dt.total_seconds()
    is_gap = step > args.gap
    reboot = df["uptime_s"].diff() < 0 if "uptime_s" in df else pd.Series(False, index=df.index)
    new_segment = (is_gap | reboot).fillna(False)
    seg_id = new_segment.cumsum()

    segments = (
        df.assign(seg=seg_id)
        .groupby("seg")
        .agg(start=("arrived", "first"), end=("arrived", "last"), rows=("arrived", "size"))
        .reset_index(drop=True)
    )
    segments["duration_s"] = (segments["end"] - segments["start"]).dt.total_seconds()
    segments["duration_h"] = segments["duration_s"] / 3600.0
    # Why each segment ended: the reason is on the first row of the following segment.
    starts = df.index[new_segment]
    reasons = [
        "gap+reboot" if is_gap.loc[i] and reboot.loc[i] else "reboot" if reboot.loc[i] else "gap"
        for i in starts
    ]
    segments["ended_by"] = reasons + ["end_of_range"]

    gaps = pd.DataFrame(
        {
            "gap_start": t.shift(1)[is_gap].to_numpy(),
            "gap_end": t[is_gap].to_numpy(),
            "duration_s": step[is_gap].to_numpy(),
            "reboot_after": reboot[is_gap].to_numpy(),
        }
    )
    # Edges of the requested range count as missing data too.
    edges = []
    range_start = src.start if src.start is not None else t.iloc[0]
    range_end = src.end if src.end is not None else t.iloc[-1]
    if (t.iloc[0] - range_start).total_seconds() > args.gap:
        edges.append({"gap_start": range_start, "gap_end": t.iloc[0],
                      "duration_s": (t.iloc[0] - range_start).total_seconds(), "reboot_after": False})
    if (range_end - t.iloc[-1]).total_seconds() > args.gap:
        edges.append({"gap_start": t.iloc[-1], "gap_end": range_end,
                      "duration_s": (range_end - t.iloc[-1]).total_seconds(), "reboot_after": False})
    if edges:
        gaps = pd.concat([gaps, pd.DataFrame(edges)], ignore_index=True)
    for col in ("gap_start", "gap_end"):
        gaps[col] = pd.to_datetime(gaps[col], utc=True).dt.tz_convert(src.tz)
    gaps = gaps.sort_values("gap_start").reset_index(drop=True)
    gaps["duration_min"] = gaps["duration_s"] / 60.0

    span_s = (range_end - range_start).total_seconds()
    online_s = segments["duration_s"].sum()
    longest = segments.loc[segments["duration_s"].idxmax()]
    summary = pd.DataFrame(
        [
            {
                "table": table,
                "range": f"{range_start:%Y-%m-%d %H:%M:%S %Z} ถึง {range_end:%Y-%m-%d %H:%M:%S %Z}",
                "gap_threshold_s": args.gap,
                "rows": len(df),
                "span_h": span_s / 3600.0,
                "online_h": online_s / 3600.0,
                "coverage_pct": online_s / span_s * 100.0 if span_s > 0 else float("nan"),
                "segments": len(segments),
                "longest_segment_h": longest["duration_h"],
                "longest_start": longest["start"].strftime("%Y-%m-%d %H:%M:%S%z"),
                "longest_end": longest["end"].strftime("%Y-%m-%d %H:%M:%S%z"),
                "gaps": len(gaps),
                "gap_total_min": gaps["duration_s"].sum() / 60.0,
                "gap_longest_min": gaps["duration_s"].max() / 60.0 if len(gaps) else 0.0,
                "reboots": int(reboot.sum()),
                f"meets_{args.target_hours:g}h": bool(longest["duration_h"] >= args.target_hours),
            }
        ]
    )

    print(f"แหล่งข้อมูล: {src.label()} | ตาราง: {table} | เกณฑ์ช่องว่าง > {args.gap:g} s")
    common.print_table("สรุป uptime", summary.drop(columns=["range"]))
    common.print_table("ช่วง online", segments)
    if len(gaps):
        common.print_table("ช่องว่างของข้อมูล", gaps)
    common.write_csv(src, summary, f"uptime_{args.source}_summary.csv")
    common.write_csv(src, segments, f"uptime_{args.source}_segments.csv")
    common.write_csv(src, gaps, f"uptime_{args.source}_gaps.csv")

    plt = common.setup_plot_style()
    import matplotlib.dates as mdates

    fig, ax = plt.subplots(figsize=(7.4, 2.2))
    bars = [(mdates.date2num(s), mdates.date2num(e) - mdates.date2num(s)) for s, e in zip(segments["start"], segments["end"])]
    ax.broken_barh(bars, (0.3, 0.4), facecolors="black", label="online (มีข้อมูล)")
    gap_bars = [(mdates.date2num(s), mdates.date2num(e) - mdates.date2num(s)) for s, e in zip(gaps["gap_start"], gaps["gap_end"])]
    if gap_bars:
        ax.broken_barh(gap_bars, (0.3, 0.4), facecolors="white", edgecolors="#555555", hatch="////",
                       linewidth=0.6, label=f"ช่องว่าง > {args.gap:g} s")
    reboot_times = t[reboot]
    if len(reboot_times):
        ax.plot(reboot_times, [0.85] * len(reboot_times), linestyle="none", marker="v", color="black",
                markersize=6, label="รีบูต")
    ax.set_ylim(0, 1.1)
    ax.set_yticks([])
    ax.grid(axis="y", visible=False)
    ax.set_xlim(mdates.date2num(range_start), mdates.date2num(range_end))
    ax.set_title(
        f"ช่วงที่เกตเวย์ online ({table}) · ครอบคลุม {summary.at[0, 'coverage_pct']:.2f} % · "
        f"ยาวสุด {longest['duration_h']:.2f} ชม."
    )
    common.time_axis(ax, src.tz)
    ax.legend(loc="center left", bbox_to_anchor=(1.01, 0.5), frameon=False)
    common.save_figure(src, fig, f"uptime_{args.source}.png")
    plt.close(fig)


if __name__ == "__main__":
    main()
