#!/usr/bin/env python3
"""อัตราส่งแพ็กเก็ตสำเร็จ (PDR) ของ ESP-NOW จาก heartbeat ของโหนด

ใช้ ``tx_acked`` / ``tx_attempts`` ใน ``public.sdl_sensor_health`` (docs/protocols.md):
ทั้งสองเป็นตัวนับสะสมฝั่งโหนดตั้งแต่บูต นับรวมการส่งซ้ำ จึงต้องหาผลต่างระหว่าง
heartbeat ที่ติดกันแล้วรวมเป็นรอบ (ค่าเริ่มต้น 5 นาที)::

    PDR ของรอบ = Σ Δtx_acked / Σ Δtx_attempts × 100 %

เมื่อโหนดรีบูต (ตัวนับหรือ uptime_s ลดลง) ผลต่างของแถวนั้นคือค่าตัวนับเอง
(นับตั้งแต่บูตใหม่) ไม่ใช้ ``sdl_sensor_telemetry`` เพราะตารางนั้นไม่มีตัวนับ
และไม่ใช้ ``n1_rx / n1_seq`` เพราะ ``seq`` เป็นตัวนับร่วมของทุกชนิดแพ็กเก็ต
"""

from __future__ import annotations

import pandas as pd

import common

TABLE = "sdl_sensor_health"


def deltas(df: pd.DataFrame) -> pd.DataFrame:
    """Per-heartbeat increments of the node's cumulative counters."""
    parts = []
    for node, g in df.groupby("node_id", sort=True):
        g = g.dropna(subset=["tx_acked", "tx_attempts"]).copy()
        d_ack = g["tx_acked"].diff()
        d_att = g["tx_attempts"].diff()
        reset = (d_ack < 0) | (d_att < 0)
        if "uptime_s" in g:
            reset |= g["uptime_s"].diff() < 0
        # After a reboot the counters restart at 0, so the row's own value is the increment.
        g["d_acked"] = d_ack.where(~reset, g["tx_acked"])
        g["d_attempts"] = d_att.where(~reset, g["tx_attempts"])
        g["reboot"] = reset
        # The first heartbeat has nothing before it inside the range.
        parts.append(g.iloc[1:])
    if not parts:
        return pd.DataFrame(columns=[*df.columns, "d_acked", "d_attempts", "reboot"])
    return pd.concat(parts, ignore_index=True)


def windows(d: pd.DataFrame, minutes: int) -> pd.DataFrame:
    d = d.copy()
    d["window_start"] = d["arrived"].dt.floor(f"{minutes}min")
    w = (
        d.groupby(["node_id", "window_start"], sort=True)
        .agg(
            heartbeats=("d_attempts", "size"),
            acked=("d_acked", "sum"),
            attempts=("d_attempts", "sum"),
            reboots=("reboot", "sum"),
        )
        .reset_index()
    )
    w["window_end"] = w["window_start"] + pd.Timedelta(minutes=minutes)
    w = w[w["attempts"] > 0].copy()
    w["pdr_pct"] = w["acked"] / w["attempts"] * 100.0
    return w[["node_id", "window_start", "window_end", "heartbeats", "acked", "attempts", "reboots", "pdr_pct"]]


def summarize(w: pd.DataFrame, src: common.Source, minutes: int) -> pd.DataFrame:
    rows = []
    groups = list(w.groupby("node_id", sort=True))
    if len(groups) > 1:
        groups.append(("ทุกโหนด", w))
    for node, g in groups:
        rows.append(
            {
                "node_id": node,
                "range": src.range_text(),
                "window_min": minutes,
                "windows": len(g),
                "pdr_mean_pct": g["pdr_pct"].mean(),
                "pdr_min_pct": g["pdr_pct"].min(),
                "pdr_max_pct": g["pdr_pct"].max(),
                "pdr_std_pct": g["pdr_pct"].std(ddof=1),
                "acked_total": g["acked"].sum(),
                "attempts_total": g["attempts"].sum(),
                "pdr_overall_pct": g["acked"].sum() / g["attempts"].sum() * 100.0,
                "reboots": int(g["reboots"].sum()),
            }
        )
    return pd.DataFrame(rows)


def plot(w: pd.DataFrame, src: common.Source, minutes: int) -> None:
    plt = common.setup_plot_style()
    fig, ax = plt.subplots(figsize=(7.0, 3.6))
    for i, (node, g) in enumerate(w.groupby("node_id", sort=True)):
        k = i % len(common.GREYS)
        mid = g["window_start"] + pd.Timedelta(minutes=minutes / 2)
        ax.plot(
            mid,
            g["pdr_pct"],
            color=common.GREYS[k],
            linestyle=common.LINESTYLES[k],
            marker=common.MARKERS[k],
            markerfacecolor="white",
            label=f"โหนด {node} (เฉลี่ย {g['pdr_pct'].mean():.2f} %)",
        )
    ax.set_ylabel("อัตราส่งแพ็กเก็ตสำเร็จ (%)")
    ax.set_title(f"อัตราส่งแพ็กเก็ตสำเร็จ ESP-NOW รอบละ {minutes} นาที (tx_acked / tx_attempts)")
    low = w["pdr_pct"].min()
    ax.set_ylim(max(0.0, min(low - 2.0, 95.0)), 100.5)
    common.time_axis(ax, src.tz)
    ax.legend(loc="lower left")
    common.save_figure(src, fig, "pdr.png")
    plt.close(fig)


def main() -> None:
    parser = common.base_parser(__doc__.splitlines()[0])
    common.add_range_args(parser)
    parser.add_argument("--window", type=int, default=5, help="ความยาวรอบ (นาที)")
    parser.add_argument("--node", help="เลือกเฉพาะโหนด เช่น N1")
    args = parser.parse_args()
    if args.window <= 0:
        common.die("--window ต้องมากกว่า 0")

    src = common.resolve_source(args, "sdl_sensor_health.sample.csv")
    df = common.load_table(src, TABLE, ["node_id", "tx_acked", "tx_attempts"], ["uptime_s"])
    common.close(src)
    if args.node:
        df = df[df["node_id"] == args.node]
    if df.empty:
        common.die(f"ไม่มีแถวใน {TABLE} ช่วง {src.range_text()}")

    w = windows(deltas(df), args.window)
    if w.empty:
        common.die("ไม่มีรอบที่มี tx_attempts เพิ่มขึ้น (ต้องมี heartbeat อย่างน้อย 2 แถวต่อโหนด)")
    summary = summarize(w, src, args.window)

    print(f"แหล่งข้อมูล: {src.label()} | ช่วง: {src.range_text()} | heartbeat {len(df)} แถว")
    common.print_table("สรุป PDR ต่อรอบ", summary)
    common.write_csv(src, w, "pdr_windows.csv")
    common.write_csv(src, summary, "pdr_summary.csv")
    plot(w, src, args.window)


if __name__ == "__main__":
    main()
