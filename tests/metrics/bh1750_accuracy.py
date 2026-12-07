#!/usr/bin/env python3
"""ความแม่นยำของ BH1750 เทียบกับเครื่องวัดแสงอ้างอิง จาก CSV ที่กรอกมือ

คอลัมน์ที่ต้องมี: ``ref_lux`` (เครื่องอ้างอิง), ``sensor_lux`` (BH1750)
คอลัมน์เสริม: ``level`` ชื่อระดับแสง (เช่น L1 หรือ 300) — ถ้าไม่มีจะจัดกลุ่มตามค่า ``ref_lux``
ที่เท่ากันพอดี จึงควรใส่ ``level`` เมื่อค่าอ้างอิงแต่ละครั้งต่างกันเล็กน้อย; ``note`` จะถูกข้ามไป

    error_pct = (sensor_lux - ref_lux) / ref_lux × 100

แม่แบบว่างอยู่ที่ tests/metrics/bh1750_template.csv
"""

from __future__ import annotations

import sys

import pandas as pd

import common

SAMPLE_FILE = "bh1750_readings.sample.csv"


def main() -> None:
    parser = common.base_parser(__doc__.splitlines()[0])
    parser.add_argument("--log", action="store_true", help="ใช้สเกล log ในกราฟ sensor เทียบ ref")
    args = parser.parse_args()

    if args.csv:
        if not args.csv.exists():
            common.die(f"ไม่พบไฟล์ {args.csv}")
        src = common.Source("csv", path=args.csv, out_dir=args.out or common.RESULTS_DIR)
    else:
        src = common.Source("sample", path=common.SAMPLE_DIR / SAMPLE_FILE,
                            out_dir=args.out or common.RESULTS_DIR / "sample")
        print(f"{'!' * 72}\nไม่ได้ระบุ --csv -> ใช้ {src.path.name}\n{common.SAMPLE_NOTICE}\n{'!' * 72}",
              file=sys.stderr)

    df = pd.read_csv(src.path, comment="#", skip_blank_lines=True)
    df.columns = [c.strip().lower() for c in df.columns]
    missing = [c for c in ("ref_lux", "sensor_lux") if c not in df.columns]
    if missing:
        common.die(f"{src.path} ไม่มีคอลัมน์ {', '.join(missing)}")
    for col in ("ref_lux", "sensor_lux"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    blank = df["ref_lux"].isna() | df["sensor_lux"].isna()
    if blank.any():
        print(f"ข้าม {int(blank.sum())} แถวที่ค่าว่างหรือไม่ใช่ตัวเลข", file=sys.stderr)
    df = df[~blank].copy()
    if (df["ref_lux"] <= 0).any():
        common.die("ref_lux ต้องมากกว่า 0 (หาร % error ด้วยค่านี้)")
    if df.empty:
        common.die(f"{src.path} ไม่มีแถวข้อมูล")

    if "level" in df.columns:
        df["level"] = df["level"].astype(str).str.strip()
    else:
        df["level"] = df["ref_lux"].map(lambda v: f"{v:g}")
    df["error_lux"] = df["sensor_lux"] - df["ref_lux"]
    df["error_pct"] = df["error_lux"] / df["ref_lux"] * 100.0
    df["abs_error_pct"] = df["error_pct"].abs()

    per_level = (
        df.groupby("level", sort=False)
        .agg(
            n=("ref_lux", "size"),
            ref_mean_lux=("ref_lux", "mean"),
            sensor_mean_lux=("sensor_lux", "mean"),
            sensor_std_lux=("sensor_lux", "std"),
            error_mean_pct=("error_pct", "mean"),
            error_min_pct=("error_pct", "min"),
            error_max_pct=("error_pct", "max"),
            abs_error_mean_pct=("abs_error_pct", "mean"),
        )
        .reset_index()
        .sort_values("ref_mean_lux")
        .reset_index(drop=True)
    )
    overall = pd.DataFrame(
        [
            {
                "level": "รวม",
                "n": len(df),
                "ref_mean_lux": float("nan"),
                "sensor_mean_lux": float("nan"),
                "sensor_std_lux": float("nan"),
                "error_mean_pct": df["error_pct"].mean(),
                "error_min_pct": df["error_pct"].min(),
                "error_max_pct": df["error_pct"].max(),
                "abs_error_mean_pct": df["abs_error_pct"].mean(),  # MAPE
            }
        ]
    )
    table = pd.concat([per_level, overall], ignore_index=True)

    print(f"แหล่งข้อมูล: {src.label()} | {len(df)} แถว {len(per_level)} ระดับแสง")
    common.print_table("% error ของ BH1750 ต่อระดับแสง", table)
    common.write_csv(src, df[["level", "ref_lux", "sensor_lux", "error_lux", "error_pct"]], "bh1750_readings.csv")
    common.write_csv(src, table, "bh1750_accuracy.csv")

    plt = common.setup_plot_style()

    fig, ax = plt.subplots(figsize=(4.8, 4.4))
    lo = min(df["ref_lux"].min(), df["sensor_lux"].min())
    hi = max(df["ref_lux"].max(), df["sensor_lux"].max())
    pad = (hi - lo) * 0.05 or 1.0
    line = [max(lo - pad, 0.5 if args.log else 0.0), hi + pad]
    ax.plot(line, line, color="#555555", linestyle="--", linewidth=0.9, label="y = x (ไม่มีความคลาดเคลื่อน)")
    ax.plot(df["ref_lux"], df["sensor_lux"], linestyle="none", marker="o", markerfacecolor="white",
            markeredgecolor="black", label="ค่าที่วัดได้")
    if args.log:
        ax.set_xscale("log")
        ax.set_yscale("log")
    ax.set_xlim(line)
    ax.set_ylim(line)
    ax.set_aspect("equal")
    ax.set_xlabel("ความสว่างจากเครื่องอ้างอิง (lux)")
    ax.set_ylabel("ความสว่างจาก BH1750 (lux)")
    ax.set_title("BH1750 เทียบเครื่องวัดแสงอ้างอิง")
    ax.legend(loc="upper left")
    common.save_figure(src, fig, "bh1750_scatter.png")
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(6.4, 3.6))
    x = range(len(per_level))
    lower = per_level["error_mean_pct"] - per_level["error_min_pct"]
    upper = per_level["error_max_pct"] - per_level["error_mean_pct"]
    ax.axhline(0, color="#555555", linewidth=0.8)
    ax.errorbar(x, per_level["error_mean_pct"], yerr=[lower, upper], fmt="o", color="black",
                markerfacecolor="white", capsize=4, elinewidth=0.9, label="ค่าเฉลี่ย (แท่ง = ต่ำสุด–สูงสุด)")
    labels = [f"{lvl}\n({ref:.0f} lux)" if lvl != f"{ref:g}" else f"{ref:.0f}"
              for lvl, ref in zip(per_level["level"], per_level["ref_mean_lux"])]
    ax.set_xticks(list(x), labels)
    ax.set_xlabel("ระดับแสงอ้างอิง (lux)")
    ax.set_ylabel("ความคลาดเคลื่อน (%)")
    ax.set_title(f"ความคลาดเคลื่อนของ BH1750 ต่อระดับแสง (MAPE {df['abs_error_pct'].mean():.2f} %)")
    ax.grid(axis="x", visible=False)
    ax.legend(loc="best")
    common.save_figure(src, fig, "bh1750_error_by_level.png")
    plt.close(fig)


if __name__ == "__main__":
    main()
