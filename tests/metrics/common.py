"""Shared helpers for the metric scripts in tests/metrics/.

Every script reads one of three sources, in this order:

1. ``--csv PATH``      a CSV export of the table (same column names as Postgres)
2. ``DATABASE_URL``    the Postgres that the EMQX connector writes (read-only)
3. sample/*.csv        hand-written SAMPLE data, only so the script can be tried
                       without a database. Results from it go to
                       tests/results/sample/, file names start with ``SAMPLE_``
                       and every graph carries a watermark: they are not
                       measurements and must never go into the report.
"""

from __future__ import annotations

import argparse
import os
import sys
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path

import pandas as pd

METRICS_DIR = Path(__file__).resolve().parent
TESTS_DIR = METRICS_DIR.parent
SAMPLE_DIR = METRICS_DIR / "sample"
RESULTS_DIR = TESTS_DIR / "results"

DEFAULT_TZ = "Asia/Bangkok"
DEFAULT_RANGE = timedelta(hours=24)

SAMPLE_NOTICE = "ข้อมูลตัวอย่าง (SAMPLE) — ไม่ใช่ผลการวัดจริง ห้ามใช้ในรายงาน"

# Tables the EMQX PostgreSQL connector writes (see dashboard/db/schema.sql).
TABLES = (
    "sdl_sensor_telemetry",
    "sdl_sensor_health",
    "sdl_gw_state",
    "sdl_gw_telemetry",
)


# --------------------------------------------------------------------------- CLI


def base_parser(description: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=description,
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--csv",
        type=Path,
        help="อ่านจากไฟล์ CSV แทน Postgres (คอลัมน์ชื่อเดียวกับตาราง)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        help="โฟลเดอร์ผลลัพธ์ (ค่าเริ่มต้น tests/results/ หรือ tests/results/sample/ เมื่อใช้ข้อมูลตัวอย่าง)",
    )
    return parser


def add_range_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--from",
        dest="start",
        help="เวลาเริ่ม เช่น '2026-12-01 08:00' (ไม่ใส่ timezone = ใช้ --tz); "
        "ค่าเริ่มต้นกับ DB คือ 24 ชั่วโมงก่อน --to",
    )
    parser.add_argument(
        "--to",
        dest="end",
        help="เวลาสิ้นสุด (ไม่รวมจุดนี้); ค่าเริ่มต้นกับ DB คือเวลาปัจจุบัน",
    )
    parser.add_argument("--tz", default=DEFAULT_TZ, help="timezone ของเวลาที่ป้อนและแกนกราฟ")


def die(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    sys.exit(2)


# ------------------------------------------------------------------------ source


@dataclass
class Source:
    kind: str  # "db" | "csv" | "sample"
    path: Path | None = None
    out_dir: Path = RESULTS_DIR
    start: pd.Timestamp | None = None
    end: pd.Timestamp | None = None
    tz: str = DEFAULT_TZ
    _conn: object = field(default=None, repr=False)

    @property
    def is_sample(self) -> bool:
        return self.kind == "sample"

    def label(self) -> str:
        if self.kind == "db":
            return "postgres"
        if self.kind == "csv":
            return f"csv:{self.path}"
        return f"SAMPLE:{self.path.name}"

    def out_path(self, name: str) -> Path:
        self.out_dir.mkdir(parents=True, exist_ok=True)
        return self.out_dir / (f"SAMPLE_{name}" if self.is_sample else name)

    def range_text(self) -> str:
        fmt = "%Y-%m-%d %H:%M:%S %Z"
        start = self.start.strftime(fmt) if self.start is not None else "ต้นข้อมูล"
        end = self.end.strftime(fmt) if self.end is not None else "ท้ายข้อมูล"
        return f"{start} ถึง {end}"


def _parse_time(text: str | None, tz: str) -> pd.Timestamp | None:
    if not text:
        return None
    try:
        ts = pd.Timestamp(text)
    except ValueError:
        die(f"อ่านเวลา '{text}' ไม่ได้ ใช้รูปแบบ 'YYYY-MM-DD HH:MM'")
    return ts.tz_localize(tz) if ts.tzinfo is None else ts.tz_convert(tz)


def resolve_source(args: argparse.Namespace, sample_file: str) -> Source:
    tz = getattr(args, "tz", DEFAULT_TZ)
    start = _parse_time(getattr(args, "start", None), tz)
    end = _parse_time(getattr(args, "end", None), tz)

    if args.csv:
        if not args.csv.exists():
            die(f"ไม่พบไฟล์ {args.csv}")
        src = Source("csv", path=args.csv, out_dir=args.out or RESULTS_DIR)
    elif os.environ.get("DATABASE_URL"):
        src = Source("db", out_dir=args.out or RESULTS_DIR)
        if end is None:
            end = pd.Timestamp.now(tz=tz).floor("s")
        if start is None:
            start = end - DEFAULT_RANGE
    else:
        path = SAMPLE_DIR / sample_file
        src = Source("sample", path=path, out_dir=args.out or RESULTS_DIR / "sample")
        banner = "!" * 72
        print(
            f"{banner}\n"
            f"ไม่พบ DATABASE_URL และไม่ได้ระบุ --csv -> ใช้ {path.relative_to(TESTS_DIR.parent)}\n"
            f"{SAMPLE_NOTICE}\n"
            f"{banner}",
            file=sys.stderr,
        )

    if start is not None and end is not None and start >= end:
        die("--from ต้องมาก่อน --to")
    src.start, src.end, src.tz = start, end, tz
    return src


def _connect():
    try:
        import psycopg
    except ImportError:
        die("ต้องติดตั้ง psycopg ก่อน: pip install -r tests/metrics/requirements.txt")
    try:
        return psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=10)
    except Exception as exc:  # noqa: BLE001 - show the driver's message as is
        die(f"ต่อ Postgres ไม่ได้: {exc}")


def table_columns(conn, table: str) -> set[str]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s",
            (table,),
        )
        return {row[0] for row in cur.fetchall()}


def load_table(
    src: Source,
    table: str,
    required: list[str],
    optional: list[str] | None = None,
) -> pd.DataFrame:
    """Rows of ``table`` inside the source's time range, sorted by ``arrived``.

    ``arrived`` (when the DB stored the row) is the time axis: ``ts`` from the
    gateway is 0 until NTP syncs and is absent on some rows.
    """
    optional = optional or []
    wanted = ["arrived", *required]

    if src.kind == "db":
        if table not in TABLES:
            die(f"ไม่รู้จักตาราง {table}")
        conn = src._conn or _connect()
        src._conn = conn
        cols = table_columns(conn, table)
        if not cols:
            die(f"ไม่พบตาราง public.{table} ในฐานข้อมูล")
        missing = [c for c in wanted if c not in cols]
        if missing:
            die(f"ตาราง {table} ไม่มีคอลัมน์ {', '.join(missing)} (มี: {', '.join(sorted(cols))})")
        select = wanted + [c for c in optional if c in cols]
        # Column names come from information_schema above, never from user input.
        sql = (
            f"SELECT {', '.join(select)} FROM public.{table} "
            "WHERE arrived >= %s AND arrived < %s ORDER BY arrived"
        )
        with conn.cursor() as cur:
            cur.execute(sql, (src.start.to_pydatetime(), src.end.to_pydatetime()))
            names = [d.name for d in cur.description]
            df = pd.DataFrame(cur.fetchall(), columns=names)
    else:
        df = pd.read_csv(src.path, comment="#", skip_blank_lines=True)
        df.columns = [c.strip().lower() for c in df.columns]
        missing = [c for c in wanted if c not in df.columns]
        if missing:
            die(f"{src.path} ไม่มีคอลัมน์ {', '.join(missing)}")
        df = df[wanted + [c for c in optional if c in df.columns]]

    df["arrived"] = pd.to_datetime(df["arrived"], utc=True).dt.tz_convert(src.tz)
    if src.kind != "db":
        if src.start is not None:
            df = df[df["arrived"] >= src.start]
        if src.end is not None:
            df = df[df["arrived"] < src.end]
    for col in df.columns:
        if col not in ("arrived", "node_id", "mode", "device", "reset"):
            df[col] = pd.to_numeric(df[col], errors="coerce")
    return df.sort_values("arrived").reset_index(drop=True)


# ------------------------------------------------------------------------ output


def write_csv(src: Source, df: pd.DataFrame, name: str) -> Path:
    path = src.out_path(name)
    out = df.copy()
    for col in out.columns:
        if isinstance(out[col].dtype, pd.DatetimeTZDtype):
            out[col] = out[col].dt.strftime("%Y-%m-%d %H:%M:%S%z")
    if src.is_sample:
        out.insert(0, "data_source", "SAMPLE ข้อมูลตัวอย่าง ไม่ใช่ผลจริง")
    # utf-8-sig so Excel opens Thai text correctly.
    out.to_csv(path, index=False, encoding="utf-8-sig", float_format="%.4f")
    print(f"เขียน {path}")
    return path


def print_table(title: str, df: pd.DataFrame) -> None:
    print(f"\n{title}")
    with pd.option_context("display.width", 160, "display.max_columns", 30):
        print(df.to_string(index=False, float_format=lambda v: f"{v:.3f}"))


# ------------------------------------------------------------------------- plots

THAI_FONT_CANDIDATES = (
    "TH Sarabun New",
    "Sarabun",
    "Noto Sans Thai",
    "Noto Serif Thai",
    "Leelawadee UI",
    "Tahoma",
    "Sukhumvit Set",
    "Thonburi",
    "Loma",
    "Garuda",
    "Waree",
    "Norasi",
    "Arial Unicode MS",
)

# Black / grey only, told apart by line style and marker for print.
GREYS = ("#000000", "#555555", "#888888", "#aaaaaa")
LINESTYLES = ("-", "--", "-.", ":")
MARKERS = ("o", "s", "^", "D")


def _has_thai(path: str) -> bool:
    from matplotlib.ft2font import FT2Font

    try:
        return 0x0E01 in FT2Font(path).get_charmap()
    except Exception:  # noqa: BLE001 - unreadable font files are skipped
        return False


def find_thai_font() -> str | None:
    from matplotlib import font_manager as fm

    custom = os.environ.get("SDL_THAI_FONT")
    if custom:
        if not Path(custom).exists():
            die(f"SDL_THAI_FONT ชี้ไปที่ไฟล์ที่ไม่มีอยู่: {custom}")
        fm.fontManager.addfont(custom)
        return fm.FontProperties(fname=custom).get_name()

    by_name: dict[str, str] = {}
    for entry in fm.fontManager.ttflist:
        by_name.setdefault(entry.name, entry.fname)
    for name in THAI_FONT_CANDIDATES:
        if name in by_name and _has_thai(by_name[name]):
            return name
    for name, fname in sorted(by_name.items()):
        if not name.startswith((".", "Last Resort")) and _has_thai(fname):
            return name
    return None


def setup_plot_style():
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    font = find_thai_font()
    if font is None:
        print(
            "warning: ไม่พบฟอนต์ที่มีอักษรไทย ตัวหนังสือไทยในกราฟจะเป็นกล่องสี่เหลี่ยม "
            "ติดตั้ง Sarabun หรือ Noto Sans Thai หรือตั้ง SDL_THAI_FONT=/path/font.ttf",
            file=sys.stderr,
        )
    families = [font, "DejaVu Sans"] if font else ["DejaVu Sans"]
    # TH Sarabun New draws small at a given point size.
    size = 15 if font == "TH Sarabun New" else 10.5

    plt.rcParams.update(
        {
            "font.family": families,
            "font.size": size,
            "axes.titlesize": size + 1,
            "axes.labelsize": size,
            "axes.unicode_minus": False,
            "figure.facecolor": "white",
            "axes.facecolor": "white",
            "savefig.facecolor": "white",
            "axes.edgecolor": "black",
            "axes.linewidth": 0.8,
            "axes.grid": True,
            "axes.axisbelow": True,
            "grid.color": "#cccccc",
            "grid.linestyle": ":",
            "grid.linewidth": 0.6,
            "axes.prop_cycle": matplotlib.cycler(color=list(GREYS)),
            "lines.linewidth": 1.2,
            "lines.markersize": 4,
            "xtick.color": "black",
            "ytick.color": "black",
            "xtick.direction": "in",
            "ytick.direction": "in",
            "legend.frameon": True,
            "legend.edgecolor": "black",
            "legend.fancybox": False,
            "legend.framealpha": 1.0,
            "savefig.dpi": 300,
            "savefig.bbox": "tight",
        }
    )
    return plt


def time_axis(ax, tz: str) -> None:
    import matplotlib.dates as mdates

    locator = mdates.AutoDateLocator(minticks=4, maxticks=8)
    formatter = mdates.ConciseDateFormatter(locator, tz=tz)
    ax.xaxis.set_major_locator(locator)
    ax.xaxis.set_major_formatter(formatter)
    ax.set_xlabel(f"เวลา ({tz})")


def save_figure(src: Source, fig, name: str) -> Path:
    if src.is_sample:
        fig.text(
            0.5,
            0.5,
            "ข้อมูลตัวอย่าง\nSAMPLE",
            ha="center",
            va="center",
            fontsize=40,
            color="#000000",
            alpha=0.08,
            rotation=20,
            transform=fig.transFigure,
            zorder=100,
        )
        # Above the title so it never collides with axis labels; bbox="tight" keeps it in frame.
        fig.text(0.5, 1.0, SAMPLE_NOTICE, fontsize=8, color="#555555", ha="center", va="bottom",
                 transform=fig.transFigure)
    path = src.out_path(name)
    fig.savefig(path)
    print(f"เขียน {path}")
    return path


def close(src: Source) -> None:
    if src._conn is not None:
        src._conn.close()
