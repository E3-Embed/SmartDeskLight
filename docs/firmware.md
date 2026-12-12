# เฟิร์มแวร์

## งานของเกตเวย์ (FreeRTOS)

`setup()` ใน [`firmware/gateway/src/main.cpp`](../firmware/gateway/src/main.cpp) สร้าง task 5 ตัวด้วย `xTaskCreatePinnedToCore`

| งาน (ชื่อใน `main.cpp`) | ฟังก์ชัน | Priority | Core | หน้าที่ |
|---|---|:-:|:-:|---|
| `ControlTask` (`"control"`) | `control::task` | 4 | 1 | ปุ่มหยุดและสถานะปลอดภัย, ควบคุมฟิลเตอร์และ PWM แบบวงปิดจาก lux ทุก 200 ms |
| `EspNowRxTask` (`"espnow"`) | `espnow_link::rxTask` | 3 | 1 | ดึงแพ็กเก็ต ESP-NOW จากคิว, ตัดแพ็กเก็ตซ้ำด้วย `(node_id, seq)`, เก็บข้อมูลโหนดรวมถึงสถานะ PIR ใน heartbeat |
| `SensorTask` (`"sensor"`) | `sensors::task` | 2 | 1 | อ่าน VL53L0X และ INA219 ทุก 200 ms รวมผลระยะกับ PIR ของโหนดหลักเป็น `presence` |
| `CloudTask` (`"cloud"`) | `cloud::task` | 1 | 0 | Wi-Fi, NTP, MQTTS ไปยัง EMQX, บัฟเฟอร์เก็บแล้วส่งต่อ, คำสั่งจากแดชบอร์ด, การแจ้งเตือน Discord |
| `StatusLedTask` (`"led"`) | `status_led::task` | 1 | 1 | LED RGB บนบอร์ด (WS2812 GPIO48) แสดงสถานะ Wi-Fi / NTP / MQTT / โหนด / สถานะปลอดภัย |

task ที่สร้างตามเงื่อนไขหรือจากที่อื่น:

- `"lighting-ai"` — `CloudTask` สร้างใน `cloud.cpp` (priority 1, core 0) เมื่อตั้งคีย์ AI ไว้ ทำคำขอ HTTPS ไปยัง OpenRouter แยกจาก MQTT เพื่อไม่ให้การรอ LLM บล็อกการ publish
- `"sim"` — โหนดจำลอง สร้างเฉพาะเมื่อ `cfg::kSimulatedNodes > 0` (ค่าเริ่มต้น 0)
- `CloudTask` ไม่ถูกสร้างเมื่อ `cfg::kLocalLinkTest = true` (โหมดทดสอบ ESP-NOW โดยไม่ใช้คลาวด์)
- `loop()` ของ Arduino (priority 1) กะพริบ LED สถานะภายนอก GPIO2

ISR ของปุ่มหยุดและ callback ของ ESP-NOW ทำแค่ใส่งานลงคิว (`qControl`, `qTelemetry`, `qNodeSys`) งานอื่นทั้งหมดทำใน task
รายละเอียดคิว, mutex และ event group อยู่ใน [`firmware/gateway/README.md`](../firmware/gateway/README.md)

## Embedded Engineering Depth

สถานะแยก "มีในโค้ด" กับ "ทดสอบบนฮาร์ดแวร์" ออกจากกัน และติ๊กว่าทดสอบบนฮาร์ดแวร์เฉพาะเมื่อมีบันทึกผลอยู่ใน [`tests/`](../tests/)

| สัญลักษณ์ | ความหมาย |
|:-:|---|
| ✅ | มีในโค้ดและมีบันทึกผลทดสอบบนบอร์ดใน `tests/` |
| 🟢 | มีในโค้ดแล้ว ยังไม่มีบันทึกผลทดสอบบนบอร์ดใน `tests/` |
| 🟡 | บางส่วนทดสอบบนบอร์ดแล้ว บางส่วนยังไม่มีบันทึก |

| หัวข้อ | สิ่งที่มีในโค้ด | หลักฐานใน `tests/` | สถานะ |
|---|---|---|:-:|
| **E1** RTOS multitasking | 5 task ใน `main.cpp` (priority 4/3/2/1/1) + `lighting-ai`, คิว 6 ตัว (`qTelemetry`, `qNodeSys`, `qControl`, `qCloud`, `qCloudSys`, `qAlerts`), `stateMutex`, event group `events` (`app.h`) | `sensor_node_hardware.md` บันทึกว่าเกตเวย์บูตและรับ telemetry ในโหมด local test แต่ไม่มีการทดสอบเรื่อง task / priority โดยตรง | 🟢 |
| **E2** Interrupt-driven I/O | `onStopButton()` (`IRAM_ATTR`) debounce แล้ว `xQueueSendFromISR(qControl)` → `ControlTask` | ไม่มีบันทึกการกดปุ่มหยุดบนบอร์ด | 🟢 |
| **E4** Reliable communication | ESP-NOW seq + ACK, ส่งซ้ำ 3 ครั้งเมื่อรอ ACK เกิน 100 ms, ตัดแพ็กเก็ตซ้ำที่เกตเวย์; ring buffer เก็บแล้วส่งต่อขณะ MQTT ขาด (`ring_buffer.h`, `buffered`/`dropped`); alert outbox ส่ง Discord ซ้ำตาม `Retry-After` (`alert_outbox.h`) | ฝั่งโหนดทดสอบบนบอร์ดแล้ว: `tx=178/178` (~150 s) และ `tx=411/411` (~5 นาที) ใน `sensor_node_hardware.md`; host test ครอบคลุม ACK/retry (`sensor_node_host`) และ alert outbox (`gateway_ai_host`); ring buffer ฝั่งเกตเวย์ยังไม่มีบันทึกทดสอบถอด Wi-Fi | 🟡 |
| **E5** Security | MQTTS พอร์ต 8883 ตรวจใบรับรองด้วย CA bundle ของ ESP32 (`ca::useBuiltin()`) และรอ NTP ก่อน TLS, HTTPS ไปยัง OpenRouter และ Discord, ข้อมูลลับอยู่ใน `secrets.h` ที่ git ไม่ติดตาม, `-DALLOW_INSECURE_TLS` สำหรับดีบักเท่านั้น | host test ตรวจ URL ของ webhook/endpoint (`gateway_ai_host`) แต่ไม่มีบันทึกการเชื่อม TLS บนบอร์ดใน `tests/` | 🟢 |
| **E8** Low-level driver | ไดรเวอร์ I²C ระดับรีจิสเตอร์ที่เขียนเอง: BH1750 และ TCS34725 (`sensor_node/src/sensors.cpp`), INA219 (`gateway/src/ina219.cpp`) | BH1750 และ TCS34725 อ่านค่าจริงบนบอร์ดแล้ว (`sensor_node_hardware.md`); INA219 ยังไม่มีบันทึกเทียบกับมัลติมิเตอร์ | 🟡 |

---

[← กลับไปที่ README](../README.th.md)
