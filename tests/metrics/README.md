# สคริปต์คำนวณตัวชี้วัด (tests/metrics)

สคริปต์ Python ที่อ่านข้อมูลจริงจาก Postgres (ตารางที่ EMQX connector เขียน ดู
[`dashboard/db/schema.sql`](../../dashboard/db/schema.sql)) แล้วสรุปเป็นตาราง CSV และกราฟ PNG
สำหรับรายงาน ตามแผนใน [`tests/README.md`](../README.md)

| สคริปต์ | ตัวชี้วัด | ตารางที่อ่าน |
|---|---|---|
| `pdr.py` | อัตราส่งแพ็กเก็ตสำเร็จ `tx_acked / tx_attempts` รอบละ 5 นาที | `sdl_sensor_health` |
| `latency.py` | ความหน่วง `arrived − ts` (เกตเวย์ → DB) | `sdl_sensor_telemetry` (หรือ `sdl_sensor_health`, `sdl_gw_state`) |
| `power.py` | กำลังไฟโคม `lamp_mw` แยกตามโหมด | `sdl_gw_state` |
| `uptime.py` | ช่วงที่เกตเวย์ online ต่อเนื่อง ช่องว่างของข้อมูล และการรีบูต | `sdl_gw_state` (หรือ `sdl_gw_telemetry`) |
| `bh1750_accuracy.py` | % error ของ BH1750 เทียบเครื่องวัดแสงอ้างอิง | CSV ที่กรอกมือ |

ผลลัพธ์ทุกตัวเขียนลง `tests/results/` (ตั้งโฟลเดอร์อื่นได้ด้วย `--out`)
กราฟเป็นแบบรายงานวิชาการ คือพื้นขาว เส้นดำ/เทา มีชื่อแกนพร้อมหน่วย บันทึกที่ 300 dpi
ไฟล์ CSV บันทึกเป็น UTF-8 แบบมี BOM เพื่อให้ Excel เปิดภาษาไทยได้ถูก

## 1. ติดตั้ง (ครั้งแรกครั้งเดียว)

ต้องใช้ Python 3.10 ขึ้นไป รันทุกคำสั่งจากโฟลเดอร์รากของ repo

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r tests/metrics/requirements.txt
```

## 2. ตั้งค่าการเชื่อมต่อฐานข้อมูล

ใช้ connection string เดียวกับแดชบอร์ด (ดู `DATABASE_URL` ใน `dashboard/.env.local`)
ควรใช้ role ที่มีสิทธิ์ SELECT อย่างเดียว เพราะสคริปต์ไม่เขียนอะไรลง DB

```bash
export DATABASE_URL='postgres://<user>:<password>@<host>:5433/iot'
```

Windows PowerShell: `$env:DATABASE_URL = 'postgres://...'`

ถ้าไม่ได้ตั้ง `DATABASE_URL` สคริปต์จะใช้ข้อมูลตัวอย่างแทน (ดูหัวข้อ 5)

## 3. รันทีละตัวชี้วัด

ระบุช่วงเวลาด้วย `--from` และ `--to` (`--to` ไม่รวมจุดนั้น) เวลาที่ไม่ระบุ timezone ถือเป็นเวลาไทย
(`--tz Asia/Bangkok`) ถ้าไม่ใส่ทั้งคู่จะใช้ 24 ชั่วโมงล่าสุด ช่วงที่ใช้จริงจะถูกเขียนไว้ในคอลัมน์ `range`
ของไฟล์สรุปทุกไฟล์ ดูตัวเลือกทั้งหมดได้ด้วย `--help`

### 3.1 อัตราส่งแพ็กเก็ตสำเร็จ (PDR)

```bash
python3 tests/metrics/pdr.py --from "2026-12-01 08:00" --to "2026-12-02 08:00"
```

ตัวเลือก: `--window 5` ความยาวรอบ (นาที), `--node N1` เลือกโหนดเดียว

- `tx_acked` และ `tx_attempts` เป็นตัวนับสะสมฝั่งโหนดตั้งแต่บูต (นับรวมการส่งซ้ำ) สคริปต์จึงหาผลต่างระหว่าง
  heartbeat ที่ติดกัน แล้วรวมต่อรอบ: `PDR = ΣΔtx_acked / ΣΔtx_attempts × 100`
- ถ้าตัวนับหรือ `uptime_s` ลดลง (โหนดรีบูต) ผลต่างของแถวนั้นคือค่าตัวนับเอง และนับในคอลัมน์ `reboots`
- ช่วงที่ heartbeat ไม่ถึง DB ความพยายามที่ล้มเหลวยังถูกนับอยู่ในตัวนับของโหนด และจะไปรวมอยู่ในรอบของ heartbeat
  ถัดไปที่มาถึง
- ไม่ใช้ `n1_rx / n1_seq` เพราะ `seq` เป็นตัวนับร่วมของทุกชนิดแพ็กเก็ต (ดู [`docs/protocols.md`](../../docs/protocols.md))

ผลลัพธ์: `pdr_windows.csv` (ค่าต่อรอบ), `pdr_summary.csv` (ค่าเฉลี่ย/ต่ำสุด/สูงสุด/SD ของรอบ และ PDR รวม), `pdr.png`

### 3.2 ความหน่วง

```bash
python3 tests/metrics/latency.py --from "2026-12-01 08:00" --to "2026-12-02 08:00"
python3 tests/metrics/latency.py --source sensor_health --from "2026-12-01 08:00" --to "2026-12-02 08:00"
```

ตัวเลือก: `--source sensor_telemetry|sensor_health|gw_state`, `--node N1`, `--max 10` ตัดแถวที่เกิน 10 วินาที

ข้อควรรู้ก่อนเขียนลงรายงาน:

- `ts` คือนาฬิกา NTP ของเกตเวย์ตอนรับแพ็กเก็ตจากโหนด ส่วน `arrived` คือเวลาที่ Postgres บันทึกแถว
  ค่าที่ได้จึงเป็นความหน่วง **เกตเวย์ → MQTT → EMQX → DB** ไม่รวมช่วงโหนด → เกตเวย์ (ESP-NOW)
- `ts` เป็นจำนวนเต็มวินาที (ปัดทิ้ง) ความละเอียดของผลจึงเป็น 1 วินาที และค่าเฉลี่ยสูงกว่าจริงราว 0.5 วินาที
- ค่าติดลบ (`negative_n`) แปลว่านาฬิกาเกตเวย์กับเซิร์ฟเวอร์ไม่ตรงกัน แถวที่ `ts = 0` (ก่อน NTP sync)
  ถูกตัดทิ้งและนับใน `rows_without_ts`
- ข้อความที่เกตเวย์เก็บค้างตอนออฟไลน์แล้วส่งทีหลังจะมีความหน่วงสูงมาก ถ้าจะตัดออกด้วย `--max`
  ให้ระบุเกณฑ์ในรายงานด้วย (`rows_over_max` บอกว่าตัดไปกี่แถว)

ผลลัพธ์: `latency_<source>_summary.csv` (n, ค่าเฉลี่ย, ต่ำสุด, สูงสุด, p50, p95, SD),
`latency_<source>_hist.csv`, `latency_<source>_hist.png`, `latency_<source>_timeseries.png`

### 3.3 กำลังไฟของโคมแยกตามโหมด

```bash
python3 tests/metrics/power.py --from "2026-12-01 08:00" --to "2026-12-02 08:00"
python3 tests/metrics/power.py --exclude-standby --from "2026-12-01 08:00" --to "2026-12-02 08:00"
```

- แต่ละแถวคือ snapshot `gw/state` (~ทุก 10 วินาที) ค่าเฉลี่ยจึงเป็นค่าเฉลี่ยตามเวลาเมื่อ snapshot มาสม่ำเสมอ
- แถวที่ `ina_ok = 0` (INA219 ไม่ตอบ) ถูกตัดทิ้งถ้าตารางมีคอลัมน์นี้
- `--exclude-standby` ตัดแถวที่ `away = 1` หรือ `safe = 1` เพื่อดูเฉพาะตอนโคมทำงานตามโหมด

ผลลัพธ์: `power_by_mode.csv` (n, ค่าเฉลี่ย/ต่ำสุด/สูงสุด/SD/มัธยฐาน เป็น mW และค่าเฉลี่ยเป็น W),
`power_by_mode.png` (box plot), `power_timeseries.png`

### 3.4 Uptime ของเกตเวย์

```bash
python3 tests/metrics/uptime.py --from "2026-12-01 08:00" --to "2026-12-02 08:00"
```

ตัวเลือก: `--gap 30` ช่วงห่างระหว่างแถวที่ถือว่าข้อมูลขาด (วินาที), `--target-hours 24` เกณฑ์ทำงานต่อเนื่อง,
`--source gw_telemetry` ใช้ตาราง telemetry (~ทุก 1 วินาที ควรใช้ `--gap 10`)

- ช่วง online จบเมื่อข้อมูลหายเกิน `--gap` หรือ `uptime_s` ลดลง (รีบูต) คอลัมน์ `ended_by` บอกสาเหตุ
- ช่วงจาก `--from` ถึงแถวแรก และจากแถวสุดท้ายถึง `--to` นับเป็นช่องว่างด้วย
- วิธีนี้วัดว่า **ข้อมูลของเกตเวย์มาถึง DB** ต่อเนื่องหรือไม่ ถ้า EMQX หรือ DB ล่ม ก็จะเห็นเป็นช่องว่างเช่นกัน

ผลลัพธ์: `uptime_<source>_summary.csv` (ครอบคลุม %, ช่วงยาวสุด, จำนวนช่องว่าง/รีบูต, ผ่านเกณฑ์ 24 ชม. หรือไม่),
`uptime_<source>_segments.csv`, `uptime_<source>_gaps.csv`, `uptime_<source>.png`

### 3.5 ความแม่นยำของ BH1750

1. คัดลอกแม่แบบแล้วกรอกค่าที่วัดได้จริง (วัดซ้ำ ≥ 10 ครั้งต่อระดับแสง ตาม `tests/README.md`)

   ```bash
   cp tests/metrics/bh1750_template.csv tests/results/bh1750_readings_input.csv
   ```

   | คอลัมน์ | ต้องมี | ความหมาย |
   |---|---|---|
   | `level` | แนะนำ | ชื่อระดับแสง เช่น `L1` ถ้าไม่ใส่จะจัดกลุ่มตาม `ref_lux` ที่เท่ากันพอดี |
   | `ref_lux` | ✓ | ค่าจากเครื่องวัดแสงอ้างอิง (lux, > 0) |
   | `sensor_lux` | ✓ | ค่าจาก BH1750 ที่อ่านพร้อมกัน (lux) |
   | `note` | | หมายเหตุ สคริปต์ไม่ใช้ |

2. รัน

   ```bash
   python3 tests/metrics/bh1750_accuracy.py --csv tests/results/bh1750_readings_input.csv
   ```

   ใส่ `--log` ถ้าระดับแสงห่างกันมาก (เช่น 10–1000 lux)

`error_pct = (sensor_lux − ref_lux) / ref_lux × 100` ผลลัพธ์: `bh1750_accuracy.csv` (ต่อระดับแสงและแถว `รวม`
ที่มี MAPE ในคอลัมน์ `abs_error_mean_pct`), `bh1750_readings.csv`, `bh1750_scatter.png`, `bh1750_error_by_level.png`

## 4. เก็บข้อมูลดิบไว้คำนวณซ้ำ (ไม่บังคับ)

ทุกสคริปต์ที่อ่าน DB รับ `--csv` ที่ส่งออกจากตารางเดียวกันได้ ใช้เมื่ออยากให้ผลในรายงานคำนวณซ้ำได้
แม้ข้อมูลใน DB จะถูกลบไปแล้ว `tests/raw/` อยู่ใน `.gitignore` จึงไม่ถูก commit

```bash
mkdir -p tests/raw
psql "$DATABASE_URL" -c "\copy (SELECT * FROM public.sdl_sensor_health WHERE arrived >= '2026-12-01 08:00+07' AND arrived < '2026-12-02 08:00+07' ORDER BY arrived) TO 'tests/raw/sdl_sensor_health.csv' CSV HEADER"
python3 tests/metrics/pdr.py --csv tests/raw/sdl_sensor_health.csv
```

## 5. ทดลองรันด้วยข้อมูลตัวอย่าง (ไม่ต้องมี DB)

ไฟล์ใน `tests/metrics/sample/` เป็น **ข้อมูลตัวอย่างที่เขียนขึ้นเอง ไม่ใช่ผลการวัดจริง** มีไว้ตรวจว่าติดตั้งถูกและ
สคริปต์ทำงานได้เท่านั้น ค่าในไฟล์เป็นรูปแบบซ้ำที่ตั้งใจ ใช้วันที่ 2000-01-01 และทุกไฟล์มีบรรทัดหัว `# ข้อมูลตัวอย่าง (SAMPLE)`

```bash
unset DATABASE_URL
python3 tests/metrics/pdr.py
python3 tests/metrics/latency.py
python3 tests/metrics/power.py
python3 tests/metrics/uptime.py
python3 tests/metrics/bh1750_accuracy.py
```

เมื่อใช้ข้อมูลตัวอย่าง สคริปต์จะพิมพ์คำเตือน และแยกผลไว้ไม่ให้ปนกับผลจริง:

- เขียนลง `tests/results/sample/` (อยู่ใน `.gitignore`) และชื่อไฟล์ขึ้นต้นด้วย `SAMPLE_`
- ทุกไฟล์ CSV มีคอลัมน์แรก `data_source` = `SAMPLE ข้อมูลตัวอย่าง ไม่ใช่ผลจริง`
- ทุกกราฟมีลายน้ำ "ข้อมูลตัวอย่าง SAMPLE" และข้อความกำกับด้านบน

**ห้ามนำผลจากข้อมูลตัวอย่างไปใส่ในรายงาน**

## 6. ฟอนต์ภาษาไทยในกราฟ

สคริปต์เลือกฟอนต์ที่มีอักษรไทยให้เองตามลำดับ: TH Sarabun New, Sarabun, Noto Sans Thai, Noto Serif Thai,
Leelawadee UI, Tahoma, Sukhumvit Set, Thonburi, Loma, Garuda, … ถ้าไม่พบเลยจะเตือนและตัวหนังสือไทยจะเป็นกล่องสี่เหลี่ยม

- ใช้ฟอนต์ที่ต้องการ: `export SDL_THAI_FONT=/path/to/THSarabunNew.ttf`
- Linux: `sudo apt install fonts-thai-tlwg` หรือติดตั้ง Sarabun / Noto Sans Thai จาก Google Fonts
- ถ้าเพิ่งติดตั้งฟอนต์แล้วยังไม่เห็น ให้ลบแคชของ matplotlib: `rm -rf ~/.cache/matplotlib ~/.matplotlib`

## 7. ปัญหาที่พบบ่อย

| ข้อความ | สาเหตุ / วิธีแก้ |
|---|---|
| `ต่อ Postgres ไม่ได้` | ตรวจ `DATABASE_URL`, firewall ของพอร์ต 5433 หรือใช้ SSH tunnel แบบที่แดชบอร์ดใช้ |
| `ไม่พบตาราง public.…` | EMQX ยังไม่ได้สร้าง action ของ topic นั้น เช่น `sdl_gw_telemetry` |
| `ตาราง … ไม่มีคอลัมน์ …` | คอลัมน์ใน EMQX action ไม่ตรงชื่อ ข้อความ error จะแสดงคอลัมน์ที่มีอยู่จริง |
| `ไม่มีแถวใน … ช่วง …` | ช่วง `--from`/`--to` ไม่มีข้อมูล (ค่าเริ่มต้นคือ 24 ชั่วโมงล่าสุด) |
