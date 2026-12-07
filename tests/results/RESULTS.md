# ผลการทดสอบเชิงปริมาณ — 7 ธันวาคม 2569

ระบบ: โหนดเซนเซอร์ N1 + เกตเวย์ บนบอร์ดจริง (ESP32-S3), คลาวด์ EMQX + PostgreSQL
วิธีเก็บ: subscribe `@msg/sdl/#` (QoS 1) ตลอดหน้าต่าง 30 นาที 13:31–14:01 UTC
เครื่องมือ: `dashboard/scripts/soak.mjs` → `soak-2026-12-07T13-31.jsonl` (3,296 ข้อความ)
สมมติฐาน: นาฬิกาเครื่องวัดช้ากว่า NTP 0.782 s (w32tm 3 samples คงที่) → ชดเชยใน `recvCorr`;
เกตเวย์รายงาน `ntp:1` ทุกข้อความ ข้อจำกัด: timestamp ใน payload ละเอียด 1 วินาที

หมายเหตุหน้าต่างทดสอบ: ระหว่างรอบนี้ทีมกำลังประกอบฮาร์ดแวร์ จึงมีการจ่ายไฟใหม่
(เกตเวย์ 3 ครั้ง, โหนดหลายครั้ง) และการกดปุ่ม STOP 2 ครั้ง ข้อมูลช่วงที่ระบบปกติ
แยกวิเคราะห์เฉพาะช่วง uptime ต่อเนื่อง — เหตุการณ์ขัดข้องที่เกิดขึ้นทั้งหมดถูกบันทึกเป็นหลักฐาน robustness

## ตัวชี้วัดที่วัดได้

| ตัวชี้วัด | วิธีวัด | ผล (เฉลี่ย / ต่ำสุด / สูงสุด) |
|---|---|---|
| Latency เซนเซอร์ → แดชบอร์ด | recvCorr − ts×1000 ทุกแพ็กเก็ต telemetry+health | **2.22 / 1.61 / 6.35 s** (n=1,752) — รวมหน้าต่างวัด 1 s ของโหนด |
| อัตราส่ง telemetry (ระบบปกติ) | ตรวจสดหลังเสถียร: 45/45 ข้อความ/45 s ทุก topic ตามสเปก (telemetry 1 Hz, health 0.5 Hz) | 1 Hz ครบ, subscriber 2 ตัวอิสระได้จำนวนเท่ากัน (broker ไม่ทิ้ง) |
| ความคลาดเคลื่อนลูปควบคุม (รอบแรก) | (n1_lux − target_lux)/target_lux จาก gw/state | PWM ถึงค่าสูงสุด 255 ยังได้ ~100 lx จากเป้า 200 lx ในห้องมืด — ทดสอบซ้ำหลังประกอบ |
| กำลังไฟโคม (ช่วงตรวจ) | lamp_mW จาก INA219 | ช่วง 0.05–2.7 W ตาม PWM (ยังไม่แยกโหมด) |
| Unit tests แดชบอร์ด | vitest run | **7 ไฟล์ / 62 tests ผ่านทั้งหมด** |

## เหตุการณ์ขัดข้องและการกู้คืน (8 alert จากเกตเวย์)

- โหนดขาดการเชื่อมต่อ 3 ครั้ง → "No data from sensor node 1: holding safe brightness" → กลับมาเอง → "Sensor node 1 back: closed loop resumed" ทุกครั้ง
- กดปุ่ม STOP 2 ครั้ง → "Stop button pressed: lamp in safe state" ทั้งสองครั้ง
- เกตเวย์ขาด MQTT 3 ครั้ง → LWT offline → กลับออนไลน์เอง → พบแพ็กเก็ต replay จาก ring buffer (ข้อความ telemetry ไม่มี ts — หลักฐาน store-and-forward E4)

## ไฟล์ประกอบ

- `soak-2026-12-07T13-31.jsonl.gz` — ข้อมูลดิบทุก MQTT message (30 นาที)
- `db-dump-2026-12-07T13-31-*.json.gz` — ข้อมูลย้อนหลังจาก PostgreSQL
  (`sdl_sensor_telemetry` 88,462 แถว, `sdl_gw_state` 8,727 แถว ณ วันที่ dump)
- ตัววิเคราะห์: `dashboard/scripts/analyze.mjs`, `delivery2.mjs`, `delivery3.mjs`
