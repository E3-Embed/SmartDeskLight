#!/usr/bin/env python3
"""กำลังไฟฟ้าของโคม (lamp_mW จาก INA219) แยกตามโหมด จาก public.sdl_gw_state

แต่ละแถวคือ snapshot ของเกตเวย์ (~ทุก 10 วินาที) ที่มี ``mode`` และ ``lamp_mw``
ค่าเฉลี่ยต่อโหมดจึงเป็นค่าเฉลี่ยของ snapshot ซึ่งเท่ากับค่าเฉลี่ยตามเวลาเมื่อ snapshot มาสม่ำเสมอ

- แถวที่ ``ina_ok = 0`` (INA219 ไม่ตอบ) ถูกตัดทิ้งถ้าตารางมีคอลัมน์นี้
- ``--exclude-standby`` ตัดแถวที่ ``away = 1`` (Standby เพราะไม่มีคน) หรือ ``safe = 1`` ออก
  เพื่อดูเฉพาะกำลังไฟขณะโคมทำงานตามโหมด
"""

from __future__ import annotations

import pandas as pd

import common

TABLE = "sdl_gw_state"


def main() -> None:
    parser = common.base_parser(__doc__.splitlines()[0])
    common.add_range_args(parser)
    parser.add_argument(
        "--exclude-standby",
        action="store_true",
        help="ตัดแถว away=1 / safe=1 ออก",
    )
    args = parser.parse_args()

    src = common.resolve_source(args, f"{TABLE}.sample.csv")
    df = common.load_table(src, TABLE, ["mode", "lamp_mw"], ["ina_ok", "away", "safe", "pwm"])
    common.close(src)

    total = len(df)
    df = df[df["lamp_mw"].notna() & df["mode"].notna() & (df["mode"].astype(str) != "")]
    dropped_ina = 0
    if "ina_ok" in df:
        bad = df["ina_ok"] == 0
        dropped_ina = int(bad.sum())
        df = df[~bad]
    dropped_standby = 0
    if args.exclude_standby:
        standby = pd.Series(False, index=df.index)
        for col in ("away", "safe"):
            if col in df:
                standby |= df[col] == 1
        dropped_standby = int(standby.sum())
        df = df[~standby]
    if df.empty:
        common.die(f"ไม่มีแถวที่มี mode และ lamp_mw ใน {TABLE} ช่วง {src.range_text()}")

    summary = (
        df.groupby("mode", sort=True)["lamp_mw"]
        .agg(n="size", mean_mW="mean", min_mW="min", max_mW="max", std_mW="std", p50_mW="median")
        .reset_index()
    )
    summary["mean_W"] = summary["mean_mW"] / 1000.0
    summary.insert(1, "range", src.range_text())
    summary["exclude_standby"] = args.exclude_standby

    print(
        f"แหล่งข้อมูล: {src.label()} | ช่วง: {src.range_text()} | ใช้ {len(df)}/{total} แถว "
        f"(ตัด ina_ok=0 {dropped_ina}, standby {dropped_standby})"
    )
    common.print_table("กำลังไฟของโคมแยกตามโหมด (mW)", summary)
    common.write_csv(src, summary, "power_by_mode.csv")

    plt = common.setup_plot_style()
    modes = list(summary["mode"])
    data = [df.loc[df["mode"] == m, "lamp_mw"].to_numpy() for m in modes]

    fig, ax = plt.subplots(figsize=(6.4, 3.8))
    ax.boxplot(
        data,
        tick_labels=modes,
        widths=0.4,
        showfliers=True,
        boxprops={"color": "black", "linewidth": 0.9},
        whiskerprops={"color": "black", "linewidth": 0.9},
        capprops={"color": "black", "linewidth": 0.9},
        medianprops={"color": "black", "linewidth": 1.4},
        flierprops={"marker": "o", "markersize": 3, "markerfacecolor": "white", "markeredgecolor": "#555555"},
    )
    ax.plot(
        range(1, len(modes) + 1),
        summary["mean_mW"],
        linestyle="none",
        marker="D",
        markersize=5,
        markerfacecolor="white",
        markeredgecolor="black",
        label="ค่าเฉลี่ย",
    )
    # Label each box above its top whisker so the text never covers the data.
    for x, (mean, top, n) in enumerate(zip(summary["mean_mW"], summary["max_mW"], summary["n"]), start=1):
        ax.annotate(f"เฉลี่ย {mean:,.0f} mW\nn = {n}", (x, top), xytext=(0, 6), textcoords="offset points",
                    ha="center", va="bottom", fontsize="small")
    ax.margins(y=0.15)
    ax.set_xlabel("โหมด")
    ax.set_ylabel("กำลังไฟฟ้าของโคม (mW)")
    ax.set_title("กำลังไฟฟ้าของโคมแยกตามโหมด (INA219)")
    ax.grid(axis="x", visible=False)
    ax.legend(loc="upper left")
    common.save_figure(src, fig, "power_by_mode.png")
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(7.0, 3.4))
    ax.plot(df["arrived"], df["lamp_mw"], color="black", linewidth=0.8, marker=".", markersize=2)
    ax.set_ylabel("กำลังไฟฟ้าของโคม (mW)")
    ax.set_title("กำลังไฟฟ้าของโคมตามเวลา")
    common.time_axis(ax, src.tz)
    common.save_figure(src, fig, "power_timeseries.png")
    plt.close(fig)


if __name__ == "__main__":
    main()
