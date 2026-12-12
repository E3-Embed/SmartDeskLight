# การเชื่อมแดชบอร์ดกับ MQTT และ PostgreSQL

เอกสารนี้สรุปว่าแดชบอร์ด (`dashboard/`, Next.js) รับข้อมูลจากเกตเวย์อย่างไร ทั้งค่าสดผ่าน EMQX
และประวัติจาก PostgreSQL ให้ตรงกับโค้ดใน `dashboard/lib/` และ `firmware/gateway/src/config.h`
วิธีติดตั้งและ deploy อยู่ใน [`dashboard/README.md`](../dashboard/README.md)
รายละเอียดฟิลด์ทุกตัวอยู่ใน [`docs/protocols.md`](protocols.md)

## 1. ภาพรวม

```text
เกตเวย์ --MQTTS 8883--> EMQX --rule engine / PostgreSQL connector--> PostgreSQL
                          |                                            |
                          | MQTT subscribe @msg/sdl/# (ค่าสด)            | SELECT (ประวัติ)
                          v                                            v
                    Next.js server  --SSE (/api/stream)-->  เบราว์เซอร์
                          |
                          +--MQTT publish @msg/sdl/cmd--> EMQX --> เกตเวย์
```

- ค่าสด: server ของแดชบอร์ด subscribe `@msg/sdl/#` (`TOPIC_WILDCARD` ใน `lib/topics.ts`) แล้วส่งต่อให้เบราว์เซอร์ผ่าน SSE ที่ `/api/stream`
- ประวัติ: `/api/history?range=30m|2h` อ่าน PostgreSQL แบบอ่านอย่างเดียว (`lib/db.ts`) แดชบอร์ด **ไม่เขียน** DB เอง
  ถ้าไม่ได้ตั้ง `DATABASE_URL` หรือต่อไม่ได้ จะใช้ ring buffer ในหน่วยความจำ 2 ชั่วโมงแทน
- คำสั่ง: `/api/cmd` publish JSON ไปที่ `@msg/sdl/cmd` (`TOPIC_CMD`, `lib/source/mqtt.ts`)
  - โหมดและ feedback: QoS 1 และเก็บเข้าคิวฝั่ง server เมื่อเกตเวย์ยังไม่พร้อม แล้วส่งต่อตามลำดับ
  - คำสั่ง AI (`refresh` / `auto` / `off`): QoS 1 ส่งทันที ไม่เข้าคิว
  - คำสั่งทดสอบฟิลเตอร์: QoS 0 ส่งทันที ไม่เข้าคิว

## 2. Topic

ชื่อ topic ทั้งหมดมาจาก `cfg::kTopic*` ใน `config.h` และแดชบอร์ดนิยามชุดเดียวกันไว้ใน `lib/topics.ts`

| Topic | ทิศทาง | ความถี่ | ข้อมูล |
|---|---|---|---|
| `@msg/sdl/gw/telemetry` | เกตเวย์ → คลาวด์ | ~1 s (`kGwTelemetryPeriodMs`) | สุขภาพเกตเวย์ (Wi-Fi, heap, NTP, reset) + ค่าสดของ VL53L0X / INA219 |
| `@msg/sdl/gw/state` | เกตเวย์ → คลาวด์ | ~10 s (`kStatePeriodMs`) | snapshot ของโคม + ค่าล่าสุดของทุกโหนด (flat JSON มี `ts`) |
| `@msg/sdl/gw/status` | เกตเวย์ → คลาวด์ | retained | `"online"` / `"offline"` (MQTT Last Will) |
| `@msg/sdl/sensor/telemetry` | เกตเวย์ → คลาวด์ | ~1 s | ค่าที่วัดได้ของโหนด (`lux, r, g, b, c, cct`) แยกด้วย `node_id` |
| `@msg/sdl/sensor/health` | เกตเวย์ → คลาวด์ | 2 s | heartbeat ของโหนด (`uptime_s, heap, temp_c, reset, tx_acked, tx_attempts`) |
| `@msg/sdl/sensor/status` | เกตเวย์ → คลาวด์ | retained, เขียนซ้ำทุก 30 s | presence map `{"ts":…,"N1":"online"}` |
| `@msg/sdl/cmd` | แดชบอร์ด → เกตเวย์ | ตามคำสั่ง | โหมด, feedback, ทดสอบฟิลเตอร์, สั่ง AI |
| `@msg/sdl/alert` | เกตเวย์ → คลาวด์ | เมื่อมีเหตุการณ์ | ข้อความแจ้งเตือน (plain text) — เกตเวย์ส่ง Discord webhook เองด้วย |

ชื่อ topic ที่มี `@` และ `/` ต้องใส่ double quotes ใน rule SQL ของ EMQX

## 3. Payload ตัวอย่าง

### `@msg/sdl/sensor/telemetry`

```json
{"node_id":"N1","seq":1849,"ts":1794992723,"node_ms":1235500,
 "lux":15.83333,"r":237,"g":289,"b":264,"c":749,"cct":5675}
```

- `ts` เป็น epoch **วินาที** ตามนาฬิกา NTP ของเกตเวย์ตอนรับแพ็กเก็ต (ไม่มีฟิลด์นี้ก่อน NTP sync)
- `cct = 0` แปลว่าไม่มีค่าที่เชื่อถือได้ (มืด/อิ่มตัว/อ่านสีไม่ได้)
- ส่งเฉพาะเมื่ออ่าน BH1750 สำเร็จ

### `@msg/sdl/sensor/health`

```json
{"node_id":"N1","seq":1850,"ts":1794992723,"node_ms":1235512,
 "uptime_s":1235,"heap":280324,"heap_min":279588,"wifi_ch":1,
 "reset":"poweron","temp_c":43.7,"tx_acked":1846,"tx_attempts":1858}
```

อัตราส่งแพ็กเก็ตสำเร็จที่แดชบอร์ดแสดง (`lib/derive.ts`) คิดจาก `tx_acked / tx_attempts`

### `@msg/sdl/gw/state`

ตัวอย่างเต็มพร้อมฟิลด์ AI และฟิลเตอร์อยู่ใน [`docs/protocols.md`](protocols.md#สถานะโคม) หมายเหตุสำหรับแดชบอร์ด:

- `ts` = epoch วินาทีของเกตเวย์ (0 จนกว่า NTP จะ sync)
- `n<id>_age_s` = อายุของค่าที่วัดได้ล่าสุด, `n<id>_sys_age_s` = อายุของ heartbeat ล่าสุด
- `presence` รวม PIR ของ Sensor Node หลักกับ VL53L0X ของเกตเวย์ โดย `presence_src` บอกแหล่งที่ตรวจพบ
- `safe` = สถานะปลอดภัยของโคม, `buffered` / `dropped` = สถานะบัฟเฟอร์เก็บแล้วส่งต่อ

### `@msg/sdl/alert`

ข้อความ plain text เช่น `Stop button pressed: lamp in safe state`
parser ของแดชบอร์ด (`lib/parse.ts`) รับทั้ง plain text และ `{"text":…}`

### `@msg/sdl/cmd`

```json
{"mode":"reading"}
{"feedback":"too_bright"}
{"feedback":"reset"}
{"filter":"nd","enabled":true}
{"filter":"auto"}
{"ai":"refresh"}
```

รายการคำสั่งทั้งหมดอยู่ใน [`docs/protocols.md`](protocols.md#คำสั่งทดสอบฟิลเตอร์)

## 4. PostgreSQL

EMQX PostgreSQL connector เป็นเจ้าของตารางและเพิ่มหนึ่งแถวต่อหนึ่งข้อความ MQTT
schema ของสองตารางที่กราฟใช้อยู่ใน [`dashboard/db/schema.sql`](../dashboard/db/schema.sql) (ใช้สร้างสำเนาบนเครื่องได้)

| ตาราง | มาจาก topic | แดชบอร์ดใช้ |
|---|---|---|
| `public.sdl_sensor_telemetry` | `@msg/sdl/sensor/telemetry` | เส้น lux / cct ของกราฟย้อนหลัง |
| `public.sdl_gw_state` | `@msg/sdl/gw/state` | เส้นเป้าหมาย `target_lux` / `target_cct` และ `pwm` (เวลา = `arrived`) |
| `public.sdl_gw_telemetry` | `@msg/sdl/gw/telemetry` | ยังไม่ใช้ |
| `public.sdl_sensor_health` | `@msg/sdl/sensor/health` | ยังไม่ใช้ |
| `public.sdl_sensor_status` | `@msg/sdl/sensor/status` | ยังไม่ใช้ |

query ใน `lib/db.ts` (ย่อ):

```sql
-- ค่าที่วัดได้: ใช้ ts ของเกตเวย์ ถ้าเป็น 0/ว่าง ใช้เวลา arrived แทน
SELECT COALESCE(NULLIF(ts, 0), EXTRACT(EPOCH FROM arrived)::bigint) AS epoch_s, lux, cct
  FROM public.sdl_sensor_telemetry
 WHERE node_id = $1 AND lux IS NOT NULL
   AND COALESCE(NULLIF(ts, 0), EXTRACT(EPOCH FROM arrived)::bigint) >= $2
 ORDER BY epoch_s ASC
 LIMIT 20000;

-- เป้าหมาย/PWM: ผูกกับค่าที่วัดได้ด้วย snapshot ล่าสุดที่เวลาไม่เกินแต่ละจุด (mergeTargets)
SELECT EXTRACT(EPOCH FROM arrived)::bigint AS epoch_s, target_lux, target_cct, pwm
  FROM public.sdl_gw_state
 WHERE arrived >= to_timestamp($1)
 ORDER BY arrived ASC
 LIMIT 5000;
```

ถ้าไม่มีตาราง `sdl_gw_state` กราฟยังแสดงได้ แต่ไม่มีเส้นเป้าหมาย/PWM
ควรใช้ role ที่มีสิทธิ์ SELECT อย่างเดียวใน `DATABASE_URL`

## 5. สิทธิ์ใน EMQX

user ของแดชบอร์ดต้องมี:

| Action | Topic |
|---|---|
| Subscribe | `@msg/sdl/#` |
| Publish | `@msg/sdl/cmd` |

## 6. พฤติกรรมที่ต้องรู้

- `@msg/sdl/gw/state` **ไม่ retained** — หน้าที่เพิ่งเปิดต้องรอสูงสุด ~10 วินาที (มีสถานะ "รอข้อมูล")
- `@msg/sdl/gw/status` และ `@msg/sdl/sensor/status` **retained** — ได้ค่าล่าสุดทันทีที่ subscribe
- `@msg/sdl/sensor/telemetry` อาจเงียบไปช่วงหนึ่งถ้า BH1750 อ่านไม่สำเร็จ แต่ `@msg/sdl/sensor/health` ยังมาตามรอบ
- `@msg/sdl/sensor/status` บอกแค่ว่าโหนดยังมีชีวิต ไม่ได้แปลว่ามีค่า lux ใหม่ ต้องดู `n1_age_s` ใน `gw/state` ประกอบ
- ถ้าเกตเวย์ออฟไลน์ ค่า `online` ใน `@msg/sdl/sensor/status` จะค้างอยู่ ให้เชื่อเฉพาะเมื่อ `@msg/sdl/gw/status` เป็น `online` หรือเทียบ `ts` กับเวลาปัจจุบัน
- ใน CSV ที่ export จาก DB ช่อง `topic` อาจขึ้นต้นด้วย `'` (Excel บังคับเป็น text) — topic จริงบน MQTT ไม่มี apostrophe

## 7. ทดสอบเร็วๆ

```bash
cd dashboard
pnpm probe        # ต้องเห็น ✓ ครบ 6 topic: gw/status, sensor/status, gw/telemetry, sensor/telemetry, sensor/health, gw/state
curl http://localhost:3000/api/health
curl "http://localhost:3000/api/history?range=30m"
```

ตรวจ DB:

```sql
SELECT node_id, to_timestamp(ts), lux, cct
  FROM public.sdl_sensor_telemetry
 ORDER BY arrived DESC
 LIMIT 10;
```

---

[← กลับไปที่ README](../README.th.md)
