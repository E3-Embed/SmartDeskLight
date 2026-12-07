# เฟิร์มแวร์เกตเวย์ (ESP32 B)

ผู้รับผิดชอบ: นรินธร ยางงาม — Embedded Developer (Gateway & Cloud)

เกตเวย์รับค่าจากโหนดเซนเซอร์ผ่าน ESP-NOW อ่านเซนเซอร์ของตัวเอง ควบคุมโคมไฟแบบวงปิด และสื่อสารกับ EMQX (self-hosted) ผ่าน MQTTS, OpenRouter (LLM) และ Discord ผ่าน HTTPS

## Task

`setup()` ใน `src/main.cpp` สร้าง task 5 ตัวแรกในตาราง ส่วน `lighting-ai` สร้างโดย CloudTask และ `sim` สร้างเฉพาะเมื่อเปิดโหนดจำลอง

| Task | Priority | Core | ไฟล์ | หน้าที่ |
|---|:-:|:-:|---|---|
| `ControlTask` | 4 | 1 | `src/control.cpp` | เหตุการณ์ปุ่มหยุด, สถานะปลอดภัย, ควบคุมแบบวงปิดจาก lux ที่วัดได้ (ฟิลเตอร์ + PWM) |
| `EspNowRxTask` | 3 | 1 | `src/espnow_link.cpp` | ดึงแพ็กเก็ต ESP-NOW, ตัดแพ็กเก็ตซ้ำด้วย `(node_id, seq)`, ตารางโหนด |
| `SensorTask` | 2 | 1 | `src/sensors.cpp` | อ่าน VL53L0X และ INA219 ทุก 200 ms รวมผลระยะกับ PIR ที่ส่งมาใน heartbeat ของโหนดหลัก และเริ่มเซนเซอร์ที่หลุดใหม่ทุก 5 วินาที |
| `CloudTask` | 1 | 0 | `src/cloud.cpp` | Wi-Fi, NTP, MQTTS, เก็บแล้วส่งต่อ, state snapshot, คำสั่ง, การแจ้งเตือน (ไม่สร้างเมื่อ `kLocalLinkTest = true`) |
| `StatusLedTask` | 1 | 1 | `src/status_led.cpp` | LED RGB บนบอร์ด (WS2812 GPIO48): ขาวกะพริบครั้งเดียว=บูต, ขาวค่อยๆ สว่าง=กำลังต่อ Wi-Fi, แดง=ต่อ Wi-Fi ไม่ได้, ฟ้า=รอ NTP, เหลือง=รอ MQTT, ม่วงแดง=โหนดเงียบ, ม่วง=โหนดยังอยู่แต่ยังไม่มีค่าที่วัดได้, เขียว=ปกติ, น้ำเงิน=สถานะปลอดภัย |
| `lighting-ai` | 1 | 0 | `src/cloud.cpp`, `src/ai_client.cpp` | สร้างโดย CloudTask เมื่อตั้งคีย์ AI: ส่งคำขอ HTTPS ไปยัง OpenRouter (`cfg::kAiModel`) แยกจากงาน MQTT |
| `sim` | 1 | 1 | `src/espnow_link.cpp` | โหนดจำลอง สร้างเฉพาะเมื่อ `cfg::kSimulatedNodes > 0` |
| `loop()` | 1 | 1 | `src/main.cpp` | LED สถานะภายนอก GPIO2 (ติดค้าง = เชื่อมคลาวด์ได้, กะพริบ = ออฟไลน์) |

**เหตุผลของ priority:** ความปลอดภัยและการควบคุมต้องไม่รอเครือข่าย `ControlTask` จึงสูงสุด รองลงมาคือ `EspNowRxTask` เพื่อไม่ให้คิววิทยุ 32 ช่องล้น เซนเซอร์อ่านเป็นรอบและไม่เร่งด่วน ส่วนงานคลาวด์ (TLS, HTTP) อาจบล็อกได้หลายวินาที จึงต่ำสุดและแยกไปทำงานบน core 0 ตัวเดียว

**การสื่อสารระหว่าง task (E1):**

| กลไก | จาก → ไป | ข้อมูลที่ส่ง |
|---|---|---|
| คิว `qTelemetry` | callback ของ ESP-NOW → EspNowRxTask | แพ็กเก็ต `SdlTelemetry` |
| คิว `qNodeSys` | callback ของ ESP-NOW → EspNowRxTask | heartbeat `SdlSysStatus` พร้อมสถานะ PIR |
| คิว `qCloud` | EspNowRxTask → CloudTask | ค่าที่อ่านใหม่ + เวลาที่ได้รับ |
| คิว `qCloudSys` | EspNowRxTask → CloudTask | heartbeat ของโหนด + เวลาที่ได้รับ |
| คิว `qControl` | ISR ปุ่มหยุด, CloudTask → ControlTask | หยุด, โหมด, feedback, โปรไฟล์ใหม่จาก AI |
| คิว `qAlerts` | ทุก task → CloudTask | ข้อความแจ้งเตือนสำหรับ Discord / MQTT |
| event group `events` | CloudTask ↔ task อื่น | Wi-Fi พร้อม, MQTT พร้อม, "ขอโปรไฟล์จาก AI" |
| mutex `stateMutex` | ทุก task | `app::state` ที่ใช้ร่วมกัน (ผ่าน `StateLock`) |

## ไฟล์

| ไฟล์ | หน้าที่ |
|---|---|
| `src/config.h` | ขา, เวลา, ค่าเกนการควบคุม, topic ของ MQTT — แก้ค่าเหล่านี้ที่นี่ที่เดียว |
| `src/app.h/.cpp` | ชนิดข้อมูลที่ใช้ร่วมกัน, คิว, mutex, event group, `raiseAlert()` |
| `src/ca_bundle.h` | ผูก CA bundle ที่ฝังมากับ ESP32 เข้ากับ `WiFiClientSecure` (รองรับทั้ง core 2.x และ 3.x) |
| `src/ina219.h/.cpp` | **ไดรเวอร์ INA219 ที่เขียนเอง** ระดับรีจิสเตอร์ (E8) |
| `src/lamp.h/.cpp` | เซอร์โวฟิลเตอร์ (จำกัดมุม, จำกัดความถี่, timeout ปลด servo) และ PWM ของ LED |
| `src/espnow_link.h/.cpp` | รับ ESP-NOW + ตอบ ACK, ตารางโหนด, โหนดจำลอง |
| `src/sensors.h/.cpp` | SensorTask |
| `src/control.h/.cpp` | ControlTask, โปรไฟล์ตามกฎ, จำกัดค่าที่ได้จาก AI |
| `src/ai_logic.h` | state machine, backoff, acceptance tracker, JSON extraction และ active profile ที่ทดสอบบน host ได้ |
| `src/ai_client.h/.cpp` | ส่งคำขอไปยัง OpenRouter `/chat/completions` (รูปแบบ OpenAI-compatible) และแปลง JSON |
| `src/alert_outbox.h` | คิวแจ้งเตือน Discord/MQTT, cooldown, อ่าน `Retry-After` และ timeout ของโหนดรอง (ทดสอบบน host ได้) |
| `src/cloud.h/.cpp` | CloudTask: MQTTS, backlog, state snapshot, คำสั่ง, Discord |
| `src/ring_buffer.h` | FIFO ขนาดคงที่สำหรับเก็บแล้วส่งต่อ |
| `src/status_led.h/.cpp` | LED RGB บนบอร์ด แสดงสถานะลิงก์และสถานะปลอดภัย |
| `src/wifi_link.h/.cpp` | ตัวจัดการ Wi-Fi แบบแยก task — ตอนนี้ถูก comment ไว้ทั้งไฟล์และไม่ได้คอมไพล์ใช้งาน |

## ลูปควบคุม

ทุก 200 ms `ControlTask` จะ:

1. จัดการเหตุการณ์ในคิว (ปุ่มหยุดสลับสถานะปลอดภัย; โหมด / feedback / โปรไฟล์จาก AI เปลี่ยนค่าเป้าหมาย)
2. **สถานะปลอดภัย** (กดปุ่มหยุด) → พับฟิลเตอร์ออก, LED ระดับกลาง, ไม่ขยับอย่างอื่น
3. **Sensor offline** เมื่อไม่มีค่า lux ที่ใช้ได้จากโหนด 1 เกิน 10 วินาที ฟิลเตอร์ไป OUT และ LED ค้างประมาณ 50% ก่อนกลับมาคุมอัตโนมัติเมื่อมีค่าล่าสุด
4. **ไม่มีคนที่โต๊ะ** (PIR ไม่พบการเคลื่อนไหวและ VL53L0X ไม่เห็นระยะใกล้กว่า `kPresenceDistanceMm` ต่อเนื่อง 5 นาที) → ปิด LED และขอโปรไฟล์จาก AI ใหม่เมื่อมีคนกลับมา
5. กรณีปกติ ขยับฟิลเตอร์ตามโปรไฟล์ โดยรับเป้าหมายใหม่ได้ทุก 10 วินาที แล้วปรับ PWM แบบ proportional ด้วย `pwm += clamp(Kp × (target − lux), ±12)` และคงค่าไว้เมื่อค่าคลาดเคลื่อนอยู่ในช่วง ±7 % ของเป้าหมาย

Gateway บันทึกพัลส์ล่าสุดของแต่ละมอเตอร์ลง NVS หลังค้างที่เป้าหมายครบ 700 ms และหยุดส่ง PWM เมื่อเปิดครั้งถัดไป ControlTask ใช้ค่าที่บันทึกเป็นพัลส์แรก แล้วไล่ไปที่ 1400 µs ทีละ 2 µs ทุก 20 ms ค้าง 200 ms จากนั้นกลับ 1500 µs ทีละ 10 µs ทุก 20 ms การขยับตามปกติยังใช้ขั้นละไม่เกิน 10 µs ทุก 20 ms ที่ PWM 50 Hz

ตัวที่ยังไม่มีพัลส์ที่ใช้ได้จะรอโดยปิด PWM ให้จัดแขนไว้ตรงกลางที่เทียบกับ 1500 µs แล้วส่ง `1c`, `2c` หรือ `3c` ของตัวนั้นเพื่อเริ่มและบันทึกค่าแรก เมื่อทดสอบเสร็จให้ส่ง `a` เพื่อคืนการควบคุมอัตโนมัติ ค่าที่บันทึกอาจคลาดจากตำแหน่งจริงถ้าไฟดับระหว่างขยับหรือแขนถูกขยับตอนปิดไฟ

พิมพ์คำสั่งใน Serial Monitor ที่ 115200 baud แล้วกด Enter แทน `n` ด้วย `1` (Diffusion ขา `16`), `2` (CTO ขา `17`) หรือ `3` (ND ขา `18`)

| คำสั่ง | ผล |
|---|---|
| `nc` | ไล่ไป 1400 µs ค้าง 200 ms แล้วเข้ากลางที่ 1500 µs |
| `nf` | ไล่ไปตำแหน่ง OUT ที่ตั้งไว้ของมอเตอร์ตัวนั้น |
| `m` | ดูพัลส์ล่าสุด เป้าหมาย พัลส์ที่บันทึกไว้ สถานะ PWM และโหมดของมอเตอร์แต่ละตัว |
| `a` | คืนมอเตอร์ทุกตัวให้โหมดอัตโนมัติ |

คำสั่งขยับทาง Serial พักการควบคุมอัตโนมัติเฉพาะมอเตอร์ที่เลือก ปุ่ม STOP และการเข้าสู่สถานะ Sensor offline จะยกเลิกการสั่งมือและสั่ง OUT ตามโหมดปลอดภัย

ฟิลเตอร์ทุกชั้นใช้ **IN = 1500 µs** และ **OUT = 2500 µs** โหนดเซนเซอร์ส่งค่า lux ที่โต๊ะและสถานะ PIR ผ่าน ESP-NOW ส่วน Gateway เลือกตำแหน่งฟิลเตอร์และระดับ LED

| โหมด | ค่าเริ่มต้น | ฟิลเตอร์ตามกฎช่วงกลางวัน |
|---|---:|---|
| Reading | 500 lx | Soft diffuser |
| Coding | 300 lx | Soft diffuser และ Glare shield |
| Drawing | 700 lx | Soft diffuser |

Warm filter เข้าระหว่าง 20:00–06:00 ตามเวลาไทยเมื่อซิงก์เวลาแล้ว ปุ่ม Too bright คูณตัวคูณความชอบเดิมด้วย 0.85 และ Too dim คูณด้วย 1.15 โดยบันทึกตัวคูณแยกตามโหมดใน NVS ค่าเป้าหมายที่ใช้ควบคุมคือค่าเป้าหมายพื้นฐานคูณด้วยความชอบ โดยจำกัดผลไว้ที่ 200–750 lx

ถ้าตั้งคีย์ OpenRouter (โมเดลตาม `cfg::kAiModel` ใน `config.h`) หรือ endpoint แบบ OpenAI-compatible อื่น ระบบขอโปรไฟล์ครั้งแรกเมื่อโคมอยู่ในโหมดใช้งาน เชื่อมต่อ Wi-Fi ซิงก์เวลาแล้ว และได้รับค่าแสงสดจาก Sensor Node จากนั้นขอทุก 5 นาทีขณะใช้งาน รวมถึงเมื่อเปลี่ยนโหมด ได้รับ feedback (debounce 1.5 วินาทีเพื่อรวมการกดถี่ๆ เป็นคำขอเดียว) หรือสั่ง `{"ai":"refresh"}` ประวัติ feedback แยกตามโหมดพร้อมเวลา (`HH:MM`) และใช้เพื่อเลือกฟิลเตอร์ ส่วน Gateway นำตัวคูณความชอบไปใช้กับค่าเป้าหมายพื้นฐานและบันทึกสถานะ AI เปิด/พัก (`ai_auto`) ไว้ใน NVS หากคำขอ AI ล้มเหลวจะถอยเวลาลองใหม่แบบ backoff (`15s → 30s → 60s → 5m`) และสลับไปใช้กฎในเครื่องเมื่อพลาดต่อเนื่อง พร้อมนับอัตราการยอมรับคำแนะนำ (`ai_suggestions`, `ai_accepted`, `ai_adjusted`) Auto Glare Shield จะถอด ND เมื่อ PWM อยู่ที่ 100% แล้วยังมืดเกินช่วงยอมรับ และใส่ ND เมื่อ PWM อยู่ที่ 0% แล้วยังสว่างเกินช่วงยอมรับ

## Embedded Engineering Depth ในเฟิร์มแวร์นี้

| หัวข้อ | อยู่ที่ | สิ่งที่ต้องแสดงตอนเดโม |
|---|---|---|
| E1 RTOS | `main.cpp`, `app.h` | 5 task ใน `main.cpp` + `lighting-ai`, priority, queue, mutex, event group |
| E2 Interrupt | `main.cpp` `onStopButton()` | ISR ทำแค่ debounce และส่งเหตุการณ์ ส่วน `ControlTask` เป็นผู้ทำงานจริง |
| E4 Reliable comms | `espnow_link.cpp`, `cloud.cpp`, `ring_buffer.h` | ACK + ตัวนับแพ็กเก็ตซ้ำ; ถอด Wi-Fi แล้วค่าจะถูกเก็บในบัฟเฟอร์ (`buffered` ใน `@msg/sdl/gw/state`) จากนั้นส่งต่อตามลำดับ |
| E5 Security | `cloud.cpp` `ensureMqtt()`, `ca_bundle.h`, `ai_client.cpp` | MQTTS พอร์ต 8883 ตรวจใบรับรองของ broker ด้วย CA bundle ที่ฝังมากับ ESP32 (`ca::useBuiltin()`) **ก่อน**ส่ง token; รอ NTP ให้ตรงก่อนทุกครั้งเพราะการตรวจลูกโซ่ใช้เวลาระบบ; ข้อมูลลับอยู่ใน `secrets.h` ที่ git ไม่ติดตามเท่านั้น |
| E8 Own driver | `ina219.cpp` | คณิตศาสตร์การ calibrate, การอ่านรีจิสเตอร์; เทียบกับมัลติมิเตอร์ / logic analyzer |

## การตั้งค่า

1. **บรอคเกอร์ MQTT:** โปรเจกต์ใช้ EMQX ที่รันเอง (`infra/docker-compose.yml`) มี NPMplus เป็นตัว terminate TLS ที่พอร์ต 8883 ตั้ง host ใน `cfg::kMqttHost` (`src/config.h`) และใส่ username / password ของ device ใน `include/secrets.h` (คัดลอกจาก `secrets.example.h`) — มาโครใน `secrets.h` ยังชื่อ `NETPIE_TOKEN` (username) / `NETPIE_SECRET` (password) เพื่อให้ไฟล์ secrets เดิมใช้ต่อได้ แต่ค่าเป็นบัญชีของ EMQX ส่วน client id คือ `cfg::kDeviceName` (`sdl-gateway`)
2. **ตรวจใบรับรอง (E5):** NPMplus ออกใบรับรองด้วย ACME ซึ่งต่อลูกโซ่ถึง root สาธารณะที่มีอยู่ใน CA bundle ที่ฝังมากับ Arduino core เฟิร์มแวร์จึงเรียก `ca::useBuiltin()` ไม่ต้องมีไฟล์ PEM หรือ pin fingerprint ตรวจเองได้ด้วย
   `openssl s_client -connect gw.embed.rachatat.com:8883 -servername gw.embed.rachatat.com </dev/null | openssl x509 -noout -issuer`
   การตรวจลูกโซ่ใช้เวลาระบบเทียบวันหมดอายุ เกตเวย์จึงรอ NTP ซิงก์สำเร็จก่อนเปิด TLS ทุกครั้ง (ถ้าไม่สำเร็จใน 60 วินาทีจะตั้ง SNTP ใหม่)
3. **AI (OpenRouter / OpenAI-compatible):** ใส่คีย์ OpenRouter (`sk-or-v1-...`) ใน `OPENROUTER_API_KEY` (เว้นว่างกับ `LLM_API_URL ""` = ใช้โปรไฟล์ตามกฎอย่างเดียว) หรือระบุ `LLM_API_URL` คู่กับ `LLM_API_KEY` / `LLM_MODEL` ใน `include/secrets.h` เพื่อใช้ผู้ให้บริการอื่น (คีย์ `LLM_API_KEY` เก่าที่ไม่มี `LLM_API_URL` จะไม่ถูกส่งไป OpenRouter โดยอัตโนมัติ)
4. **Discord:** สร้าง webhook ของช่องแชตแล้วใส่ URL ใน `DISCORD_WEBHOOK`
5. **โหนดเซนเซอร์:** ไม่ต้องตั้ง MAC หรือช่อง Wi-Fi ของเกตเวย์ล่วงหน้า โหนดจะ broadcast heartbeat ไล่ช่อง 1–13 หาเกตเวย์ เรียนรู้ MAC จาก ACK แล้วสลับเป็น unicast และสแกนใหม่เองถ้าเงียบเกิน 15 วินาที (รายละเอียดใน `docs/protocols.md`)
6. บิลด์และแฟลช: `pio run -d firmware/gateway -t upload && pio device monitor -d firmware/gateway`

**หมายเหตุ TLS:** ทุกปลายทาง TLS (EMQX 8883, OpenRouter, Discord) ตรวจใบรับรองด้วย CA bundle ที่ฝังมากับ ESP32 ไม่มีการเรียก `setInsecure()` ในบิลด์ปกติ สำหรับการดีบักบนเครื่องตัวเองเท่านั้นที่บิลด์ด้วย `-DALLOW_INSECURE_TLS` เพื่อข้ามการตรวจ — ห้ามใช้ในการเดโม

### Topic ของ MQTT

ฟิลด์สถานะโคมและรูปแบบคำสั่งทดสอบฟิลเตอร์อยู่ใน [เอกสารโปรโตคอล](../../docs/protocols.md#สถานะโคม)

| Topic | ทิศทาง | ข้อมูล |
|---|---|---|
| `@msg/sdl/gw/telemetry` | เกตเวย์ → คลาวด์ ประมาณทุก 1 วินาที | สถานะเกตเวย์: `uptime_s, wifi_up, wifi_code, rssi, wifi_ch, ip, wifi_retries, mqtt_fails, ntp, time, heap, heap_min, temp_c, reset, nodes, mode, safe, pwm, buffered, dropped` พร้อมค่าสดของเซนเซอร์เกตเวย์: `dist_mm, dist_ok, tof_ok, presence, presence_src, lamp_mW, bus_V, current_mA, ina_ok, energy_Wh` |
| `@msg/sdl/sensor/telemetry` | เกตเวย์ → คลาวด์ ทุกชุดค่าที่อ่านได้ | ค่าที่วัดได้ของโหนด: `node_id, seq, ts, node_ms, lux, r, g, b, c, cct` — `node_id` (`N1`, `N2`, …) บอกว่าเป็นโหนดไหน; payload มีเฉพาะค่าที่วัดได้ ไม่มี heartbeat ปน |
| `@msg/sdl/sensor/health` | เกตเวย์ → คลาวด์ ทุก heartbeat (2 วินาที) | สุขภาพบอร์ดของโหนด: `node_id, seq, ts, node_ms, uptime_s, heap, heap_min, wifi_ch, reset, temp_c, tx_acked, tx_attempts` — ไม่มี `lux`/`cct` เพื่อไม่ให้ค่าศูนย์ถูกตีความเป็นห้องมืด |
| `@msg/sdl/gw/state` | เกตเวย์ → คลาวด์ ทุก 10 วินาที | snapshot ล่าสุดของทุกอย่าง: `n1_lux, n1_cct, n1_up_s, n1_heap, n1_temp_c, n1_sys_age_s, n1_rx, n1_seq, dist_mm, dist_ok, tof_ok, presence, presence_src, lamp_mW, bus_V, current_mA, ina_ok, energy_Wh, energy_<mode>_Wh, power_<mode>_mW, diffuser, nd, warm, pwm, safe, mode, target_lux, target_cct, ai, buffered, dropped, heap, uptime_s, device` |
| `@msg/sdl/cmd` | แดชบอร์ด → เกตเวย์ | เลือกโหมด ส่ง feedback (`too_bright`/`too_dim`/`reset`) ทดสอบฟิลเตอร์ (`filter`) หรือสั่ง AI (`refresh`/`auto`/`off`) |
| `@msg/sdl/alert` | เกตเวย์ → คลาวด์ | ข้อความแจ้งเตือน (ส่งเข้า Discord ด้วย) |
| `@msg/sdl/gw/status` | เกตเวย์ → คลาวด์ (retained) | `"online"` / `"offline"` — `online` ส่งตอนเชื่อมต่อสำเร็จ ส่วน `offline` เป็น MQTT Last Will ที่ broker ส่งแทนเมื่อเกตเวย์ขาดการเชื่อมต่อเกิน keepalive 30 วินาที แดชบอร์ดจึงรู้สถานะลิงก์ทันทีที่ subscribe |
| `@msg/sdl/sensor/status` | เกตเวย์ → คลาวด์ (retained) | presence ของโหนด: `{"ts":…,"N1":"online"}` — เขียนแทนโหนดที่ไม่มี MQTT session; `online` เมื่อมี heartbeat/ค่าที่วัดได้ภายใน 10 วินาที, `offline` เมื่อเงียบกว่านั้น; เขียนซ้ำเมื่อเปลี่ยน, ตอนเชื่อมต่อใหม่ และทุก 30 วินาที |

ทั้งหมดเป็น topic MQTT ธรรมดาบน EMQX ของเรา (`@` นำหน้าได้ตามสเปก) จึงไม่ต้องลงทะเบียน alias ใดๆ topic ของข้อมูลใช้รูปแบบ `@msg/sdl/<source>/<kind>` (`source` = `gw` หรือ `sensor`; `kind` = `telemetry`, `health`, `state`, `status`) ส่วนคำสั่ง/แจ้งเตือนเป็น `@msg/sdl/cmd` กับ `@msg/sdl/alert` — ชื่อทั้งหมดมาจาก `cfg::kTopic*` ใน `config.h` ฝ่ายเดียว จำไว้ว่า compose เปิดเฉพาะ 1883 บน loopback — client ภายนอกต้องผ่าน NPMplus ที่พอร์ต 8883 (TLS) หรือ wss

เฟิร์มแวร์ publish ด้วย QoS 0 และ retain เฉพาะ `@msg/sdl/gw/status` กับ `@msg/sdl/sensor/status`; heartbeat ของโหนดไม่ได้ถูกเก็บย้อนหลังตอนออฟไลน์ (ค่าล่าสุดยังอยู่ใน `@msg/sdl/gw/state`)

> [!NOTE]
> สถานะเกตเวย์ย้ายจาก `@msg/sdl/gateway/status` มาเป็น `@msg/sdl/gw/status` — หลังแฟลชแล้วให้ลบ retained message เก่าใน EMQX Dashboard (MQTT → Retained)

### ตัวชี้วัดที่อ่านได้จาก state snapshot

- **อัตราการส่งแพ็กเก็ตสำเร็จ:** `tx_acked / tx_attempts` จาก heartbeat ของโหนด (นับรวมการส่งซ้ำ) — แม่นกว่า `n1_rx / n1_seq` เพราะ `seq` เป็นตัวนับร่วมของทุกชนิดแพ็กเก็ต ไม่ได้นับเฉพาะ telemetry
- **Uptime:** `uptime_s`; **กำลังไฟแต่ละโหมด:** `power_<mode>_mW` (กำลังเฉลี่ยจากพลังงานที่อินทิเกรต) คู่กับ `energy_<mode>_Wh`; ค่า `lamp_mW` คือกำลังขณะนั้นและ `energy_Wh` คือพลังงานสะสมตั้งแต่บูต
- **Presence** รวม PIR จาก heartbeat ของโหนดหลักในช่วง 10 วินาทีล่าสุดกับ VL53L0X บนเกตเวย์ ค่า `presence_src` เป็น `pir`, `tof`, `pir+tof` หรือ `none` ส่วน `dist_ok=0` แปลว่ายังไม่มีเป้าวัดได้
- **สุขภาพเซนเซอร์:** `tof_ok` / `ina_ok` เป็น 0 เมื่อเซนเซอร์ไม่ตอบ; SensorTask ลอง re-init ทุก 5 วินาทีและแจ้งเตือนเมื่อหลุด/กลับมา
- **เก็บแล้วส่งต่อ:** `buffered` เพิ่มขึ้นขณะออฟไลน์ และลดลงเหลือ 0 หลังเชื่อมต่อได้อีกครั้ง ส่วน `dropped` ต้องเป็น 0 เมื่อขาดการเชื่อมต่อไม่เกินราว 5 นาที

### ทดสอบการขยายระบบ

ตั้ง `cfg::kSimulatedNodes = 2` ใน `config.h` เพื่อเพิ่มโหนดจำลอง 101 และ 102 คู่กับโหนดจริง 1 ทุกโหนดใช้ `@msg/sdl/sensor/telemetry` (ค่าที่วัดได้) และ `@msg/sdl/sensor/health` (heartbeat) ร่วมกันและแยกด้วย `node_id` ส่วน snapshot จะมีฟิลด์ `n<id>_*` ของแต่ละโหนด
