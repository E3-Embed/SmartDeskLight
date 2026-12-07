#!/usr/bin/env python3
"""ความหน่วงจากเกตเวย์ถึงฐานข้อมูล: เทียบ ts ในแพ็กเก็ตกับเวลาที่ DB บันทึก (arrived)

    latency = arrived - ts   (วินาที)

- ``ts`` ใน ``sdl_sensor_telemetry`` / ``sdl_sensor_health`` คือนาฬิกา NTP ของเกตเวย์
  ตอนรับแพ็กเก็ตจากโหนด (firmware/gateway/src/cloud.cpp); ใน ``sdl_gw_state`` คือเวลาที่สร้าง snapshot
  ค่าที่ได้จึงครอบคลุม เกตเวย์ → MQTT → EMQX → Postgres (ไม่รวมช่วงโหนด → เกตเวย์)
- ``ts`` เป็นจำนวนเต็มวินาที (ปัดทิ้ง) ความละเอียดจึงเป็น 1 วินาที และค่าที่วัดได้สูงกว่าจริง
  เฉลี่ยราว 0.5 วินาที ค่าติดลบเกิดได้จากนาฬิกาเกตเวย์กับเซิร์ฟเวอร์ไม่ตรงกัน
- แถวที่ ``ts`` เป็น 0/ว่าง (ก่อน NTP sync) ถูกตัดทิ้ง
- ข้อความที่เกตเวย์เก็บค้างตอนออฟไลน์แล้วส่งทีหลังจะมี latency สูง ใช้ ``--max`` ตัดออกถ้าต้องการ
"""

from __future__ import annotations

import numpy as np
import pandas as pd

import common

SOURCES = {
    "sensor_telemetry": "sdl_sensor_telemetry",
    "sensor_health": "sdl_sensor_health",
    "gw_state": "sdl_gw_state",
}


def stats(values: pd.Series) -> dict:
    return {
        "n": int(values.size),
        "mean_s": values.mean(),
        "min_s": values.min(),
        "max_s": values.max(),
        "p50_s": values.quantile(0.50),
        "p95_s": values.quantile(0.95),
        "std_s": values.std(ddof=1),
        "negative_n": int((values < 0).sum()),
    }


def main() -> None:
    parser = common.base_parser(__doc__.splitlines()[0])
    common.add_range_args(parser)
    parser.add_argument(
        "--source",
        choices=sorted(SOURCES),
        default="sensor_telemetry",
        help="ตารางที่ใช้วัด",
    )
    parser.add_argument("--node", help="เลือกเฉพาะโหนด เช่น N1 (ตาราง sensor_*)")
    parser.add_argument("--max", type=float, help="ตัดแถวที่ latency เกินค่านี้ (วินาที) ออก")
    args = parser.parse_args()

    table = SOURCES[args.source]
    src = common.resolve_source(args, f"{table}.sample.csv")
    has_node = args.source != "gw_state"
    required = ["ts", "node_id"] if has_node else ["ts"]
    df = common.load_table(src, table, required)
    common.close(src)
    if args.node and has_node:
        df = df[df["node_id"] == args.node]

    total = len(df)
    df = df[df["ts"].notna() & (df["ts"] > 0)].copy()
    no_ts = total - len(df)
    arrived_s = (df["arrived"] - pd.Timestamp(0, tz="UTC")).dt.total_seconds()
    df["latency_s"] = arrived_s - df["ts"].astype(float)
    excluded = 0
    if args.max is not None:
        keep = df["latency_s"] <= args.max
        excluded = int((~keep).sum())
        df = df[keep]
    if df.empty:
        common.die(f"ไม่มีแถวที่มี ts ใน {table} ช่วง {src.range_text()}")

    rows = []
    groups = list(df.groupby("node_id", sort=True)) if has_node else []
    if len(groups) != 1:
        groups.append(("ทั้งหมด", df))
    for name, g in groups:
        rows.append(
            {
                "table": table,
                "node_id": name,
                "range": src.range_text(),
                **stats(g["latency_s"]),
                "rows_without_ts": no_ts,
                "rows_over_max": excluded,
            }
        )
    summary = pd.DataFrame(rows)

    print(f"แหล่งข้อมูล: {src.label()} | ตาราง: {table} | ช่วง: {src.range_text()}")
    common.print_table("สรุปความหน่วง (วินาที)", summary)
    common.write_csv(src, summary, f"latency_{args.source}_summary.csv")

    # Histogram counts per bin, so the graph can be redrawn without the raw rows.
    lat = df["latency_s"]
    width = 1.0 if lat.max() - lat.min() > 5 else 0.25
    edges = np.arange(np.floor(lat.min()), np.ceil(lat.max()) + width, width)
    if len(edges) < 2:
        edges = np.array([lat.min() - width / 2, lat.min() + width / 2])
    counts, edges = np.histogram(lat, bins=edges)
    hist = pd.DataFrame({"bin_from_s": edges[:-1], "bin_to_s": edges[1:], "count": counts})
    common.write_csv(src, hist, f"latency_{args.source}_hist.csv")

    plt = common.setup_plot_style()
    s = summary.iloc[-1]

    fig, ax = plt.subplots(figsize=(6.4, 3.6))
    ax.hist(lat, bins=edges, color="#bbbbbb", edgecolor="black", linewidth=0.6)
    ax.axvline(s["mean_s"], color="black", linestyle="-", label=f"ค่าเฉลี่ย {s['mean_s']:.2f} s")
    ax.axvline(s["p95_s"], color="black", linestyle="--", label=f"P95 {s['p95_s']:.2f} s")
    ax.set_xlabel("ความหน่วง arrived − ts (วินาที)")
    ax.set_ylabel("จำนวนแพ็กเก็ต")
    ax.set_title(f"การกระจายความหน่วง เกตเวย์ → ฐานข้อมูล ({table}, n = {int(s['n'])})")
    ax.legend(loc="best")
    common.save_figure(src, fig, f"latency_{args.source}_hist.png")
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(7.0, 3.4))
    ax.plot(df["arrived"], lat, linestyle="none", marker=".", markersize=2.5, color="black")
    ax.axhline(s["p95_s"], color="#555555", linestyle="--", linewidth=0.9, label=f"P95 {s['p95_s']:.2f} s")
    ax.set_ylabel("ความหน่วง (วินาที)")
    ax.set_title(f"ความหน่วงตามเวลา ({table})")
    common.time_axis(ax, src.tz)
    ax.legend(loc="upper right")
    common.save_figure(src, fig, f"latency_{args.source}_timeseries.png")
    plt.close(fig)


if __name__ == "__main__":
    main()
