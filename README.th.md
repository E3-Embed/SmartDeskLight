<div align="center">

# 💡 SmartDeskLight

### โคมไฟโต๊ะอัจฉริยะ ปรับแสงตามการทำงานของคุณ

โคมไฟโต๊ะที่มี AI ช่วยเลือกสภาพแสง ปรับลักษณะแสงด้วยฟิลเตอร์ที่ขับด้วยเซอร์โว<br>และควบคุมแบบวงปิดจากค่าความสว่าง (lux) ที่ตกถึงโต๊ะจริง

<br>

[![บิลด์เฟิร์มแวร์](https://github.com/E3-Embed/SmartDeskLight/actions/workflows/build.yml/badge.svg)](https://github.com/E3-Embed/SmartDeskLight/actions/workflows/build.yml)
![ESP32](https://img.shields.io/badge/ESP32-FreeRTOS-E7352C?logo=espressif&logoColor=white)
![EMQX](https://img.shields.io/badge/cloud-EMQX%20(self--hosted)-16A34A)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) · ภาษาไทย

**[สถาปัตยกรรม](#สถาปัตยกรรม)** · **[ลำดับการทำงาน](#ลำดับการทำงาน)** · **[หลักการทำงาน](#หลักการทำงาน)** · **[เริ่มต้นใช้งาน](#เริ่มต้นใช้งาน)** · **[เอกสาร](#เอกสาร)** · **[ทีม](#ทีม)** · **[Credits](#credits)**

</div>

<br>

<p align="center">
  <a href="https://youtu.be/hDxflkx5MWg"><img src="docs/images/demo-video-cover.jpg" width="820" alt="วิดีโอเดโม SmartDeskLight ความยาว 4 นาที 5 วินาที บน YouTube"></a>
</p>

<table>
  <tr>
    <td width="33%"><img src="docs/images/gateway-assembly.jpg" alt="หัวโคมพร้อม LED 12 V และชุดฟิลเตอร์ ต่อกับเกตเวย์บนเบรดบอร์ด"></td>
    <td width="33%"><img src="docs/images/filter-mechanism.jpg" alt="กรอบฟิลเตอร์ 3 ชั้น แต่ละชั้นขยับด้วยเซอร์โวผ่านเฟือง"></td>
    <td width="33%"><img src="docs/images/sensor-node.jpg" alt="โหนดเซนเซอร์ ESP32-S3 กับ TCS34725 และ PIR"></td>
  </tr>
  <tr>
    <td align="center"><sub>หัวโคมและวงจรเกตเวย์</sub></td>
    <td align="center"><sub>ชุดฟิลเตอร์ diffuser, warm (CTO) และ ND</sub></td>
    <td align="center"><sub>โหนดเซนเซอร์ BH1750, TCS34725 และ PIR</sub></td>
  </tr>
</table>

## สถาปัตยกรรม

```mermaid
%%{init: {"theme": "base", "themeVariables": {"background": "#0D1117", "primaryTextColor": "#E6EDF3", "textColor": "#C9D1D9", "lineColor": "#8B949E", "edgeLabelBackground": "#0D1117", "clusterBkg": "#161B22", "clusterBorder": "#30363D", "titleColor": "#E6EDF3"}, "flowchart": {"curve": "basis", "padding": 18, "nodeSpacing": 45, "rankSpacing": 55}}}%%
flowchart TB
  subgraph SYS["SmartDeskLight · สถาปัตยกรรมระบบ"]
    direction TB

    subgraph NODE["โหนดเซนเซอร์ · ESP32-S3"]
      S["BH1750 · TCS34725 · PIR<br/>ความสว่าง · อุณหภูมิสี · การเคลื่อนไหว"]
    end

    subgraph GW["เกตเวย์ · ESP32-S3 · FreeRTOS"]
      G1["VL53L0X · INA219<br/>SensorTask"]
      G2["ControlTask<br/>EspNowRxTask"]
      G3["CloudTask<br/>บัฟเฟอร์ออฟไลน์"]
    end

    subgraph LAMP["โคมไฟ"]
      L["ฟิลเตอร์เซอร์โว 3 ชุด<br/>+ LED PWM"]
    end

    subgraph CLOUD["คลาวด์และบริการ"]
      N["EMQX<br/>MQTT broker"]
      DB[("PostgreSQL<br/>ประวัติจาก EMQX")]
      W["เว็บแดชบอร์ด<br/>Next.js · SSE"]
      A{{"OpenRouter<br/>LLM"}}
      D["Discord"]
    end
  end

  S -->|"ESP-NOW · ACK"| G2
  G1 --> G2
  G2 -->|"เซอร์โว · PWM"| L
  L -.->|"แสงที่วัดได้"| S
  G2 <--> G3
  G3 <-->|"MQTTS 8883"| N
  G3 <-->|"HTTPS"| A
  G3 -->|"HTTPS webhook"| D
  N -->|"rule engine"| DB
  DB -->|"SQL · ประวัติ"| W
  N <-->|"MQTT สด · @msg/sdl/cmd"| W

  classDef sense fill:#0F2747,stroke:#58A6FF,stroke-width:2px,color:#E6EDF3
  classDef edge fill:#3A2A0B,stroke:#F0A93B,stroke-width:2px,color:#E6EDF3
  classDef act fill:#3B1414,stroke:#FF6B6B,stroke-width:2px,color:#E6EDF3
  classDef cloud fill:#0E2E1C,stroke:#3FB950,stroke-width:2px,color:#E6EDF3
  classDef ai fill:#2A1A4A,stroke:#BC8CFF,stroke-width:2px,color:#E6EDF3
  class S sense
  class G1,G2,G3 edge
  class L act
  class N,DB,W,D cloud
  class A ai

  style SYS fill:#0D1117,stroke:#30363D,stroke-width:1px,color:#E6EDF3
  style NODE fill:#161B22,stroke:#1F6FEB,stroke-width:1.5px,color:#79C0FF
  style GW fill:#161B22,stroke:#9E6A03,stroke-width:1.5px,color:#F0A93B
  style LAMP fill:#161B22,stroke:#B62324,stroke-width:1.5px,color:#FF7B72
  style CLOUD fill:#161B22,stroke:#238636,stroke-width:1.5px,color:#56D364

  linkStyle default stroke:#8B949E,stroke-width:1.5px,color:#C9D1D9
  linkStyle 3 stroke:#FF6B6B,stroke-width:2px
```

<sub>แผนภาพสถาปัตยกรรมแบบรายงาน (โหนด · เกตเวย์และงาน FreeRTOS · EMQX / PostgreSQL / OpenRouter / Discord): [`docs/architecture.png`](docs/architecture.png) · [SVG](docs/architecture.svg) · แก้ที่ [`docs/architecture.dot`](docs/architecture.dot) แล้ว render ใหม่ด้วย Graphviz</sub>

## ลำดับการทำงาน

การทำงานหนึ่งรอบของระบบ ตั้งแต่การวัดค่าจนถึงแสงบนโต๊ะที่ตรวจสอบแล้ว:

```mermaid
%%{init: {"theme": "base", "themeVariables": {"background": "#0D1117", "actorBkg": "#161B22", "actorBorder": "#58A6FF", "actorTextColor": "#E6EDF3", "actorLineColor": "#30363D", "signalColor": "#8B949E", "signalTextColor": "#E6EDF3", "labelBoxBkgColor": "#161B22", "labelBoxBorderColor": "#30363D", "labelTextColor": "#E6EDF3", "loopTextColor": "#C9D1D9", "noteBkgColor": "#1F2A37", "noteBorderColor": "#30363D", "noteTextColor": "#C9D1D9", "activationBkgColor": "#3A2A0B", "activationBorderColor": "#F0A93B", "sequenceNumberColor": "#0D1117"}, "sequence": {"mirrorActors": false, "boxMargin": 8, "messageMargin": 38, "noteMargin": 10}}}%%
sequenceDiagram
  autonumber
  actor U as ผู้ใช้
  participant N as โหนดเซนเซอร์
  participant G as เกตเวย์
  participant L as โคมไฟ
  participant A as OpenRouter
  participant P as EMQX
  participant W as แดชบอร์ด

  rect rgb(18, 23, 30)
    Note over N,G: ตรวจวัด — ทุกวินาที
    N->>G: Telemetry { node_id, seq, lux, cct }
    G-->>N: ACK { seq }
    opt ไม่ได้รับ ACK ภายใน 100 ms
      N->>G: ส่งซ้ำ (สูงสุด 3 ครั้ง)
    end
    opt ครบรอบ heartbeat 2 วินาที
      N->>G: Heartbeat { seq, pir_present, ... }
      G-->>N: ACK { seq }
    end
    G->>P: MQTTS publish (telemetry + state)
    P-->>W: ค่าสด (MQTT → SSE) · EMQX บันทึกลง PostgreSQL
  end

  rect rgb(22, 27, 34)
    Note over U,W: ตัดสินใจ — เมื่อเปลี่ยนกิจกรรม มี feedback หรือทุก 5 นาที
    U->>W: เลือกกิจกรรม / "สว่างเกินไป"
    W->>P: @msg/sdl/cmd
    P->>G: @msg/sdl/cmd
    activate G
    G->>A: HTTPS ส่งบริบท (lux, cct, presence, feedback)
    A-->>G: { target_lux, target_cct, filters[3] }
    G->>G: จำกัดช่วงค่า และจำกัดความถี่การขยับเซอร์โว
    deactivate G
  end

  rect rgb(18, 23, 30)
    Note over N,L: สั่งงานและตรวจสอบ — วงปิด
    G->>L: มุมเซอร์โว + PWM
    L-->>N: แสงที่ตกบนโต๊ะ
    N->>G: ค่า lux ใหม่
    alt ค่าคลาดเคลื่อนอยู่ในเกณฑ์
      G->>G: คงค่าเดิม
    else ยังไม่ถึงค่าเป้าหมาย
      G->>L: ปรับ PWM อย่างละเอียด
    end
  end

  rect rgb(22, 27, 34)
    Note over G,P: การรับมือเมื่อเกิดปัญหา
    alt เชื่อมต่อคลาวด์ไม่ได้
      G->>G: เก็บข้อมูลในบัฟเฟอร์ แล้วส่งต่อเมื่อเชื่อมต่อได้
    else กดปุ่มหยุด หรือเซนเซอร์ขัดข้อง
      G->>L: สถานะปลอดภัย (พับฟิลเตอร์ออก, LED ระดับกลาง)
      G->>P: @msg/sdl/alert
      Note right of G: ส่ง Discord webhook (HTTPS) โดยตรงด้วย
    end
  end
```

## จุดเด่น

- **ปรับลักษณะแสง ไม่ใช่แค่ความสว่าง** — ฟิลเตอร์ diffuser, ND และ warm/CTO พับเข้า-ออกด้วยเซอร์โว 3 ตัว
- **ควบคุมแบบวงปิด** — ทุกการเปลี่ยนแปลงถูกวัดซ้ำบนโต๊ะ (BH1750 วัด lux, TCS34725 วัดสี)
- **เรียนรู้ความชอบของผู้ใช้** — LLM เสนอโปรไฟล์แสงตามกิจกรรม และปรับตาม feedback *สว่างเกินไป / มืดเกินไป*
- **ออกแบบให้ทำงานต่อได้เสมอ** — ESP-NOW พร้อม ACK/ส่งซ้ำ, เก็บข้อมูลไว้ส่งทีหลังเมื่อออฟไลน์, มีโปรไฟล์ตามกฎสำรองเมื่อ AI ใช้ไม่ได้

## หลักการทำงาน

| | ขั้นตอน | สิ่งที่เกิดขึ้น |
|:-:|---|---|
| 1 | **ตรวจวัด** | โหนดเซนเซอร์วัดความสว่างและสีบนโต๊ะ ส่วนเกตเวย์อ่านค่าการมีคนอยู่ ระยะห่าง และกำลังไฟของโคม |
| 2 | **ตัดสินใจ** | เกตเวย์ส่งบริบทให้ AI แล้วได้ค่าเป้าหมาย lux อุณหภูมิสี และชุดฟิลเตอร์กลับมา |
| 3 | **สั่งงาน** | งานควบคุมใน FreeRTOS ขยับเซอร์โวฟิลเตอร์และปรับ LED ด้วย PWM |
| 4 | **ตรวจสอบ** | วัดแสงใหม่อีกครั้ง แล้วลูปควบคุมแก้ค่าคลาดเคลื่อนที่เหลือ |

## เริ่มต้นใช้งาน

```bash
git clone https://github.com/E3-Embed/SmartDeskLight.git && cd SmartDeskLight
cp firmware/gateway/include/secrets.example.h firmware/gateway/include/secrets.h   # ใส่คีย์ของคุณ
pio run -d firmware/gateway -t upload
pio run -d firmware/sensor_node -t upload
```

ต้องมี [PlatformIO](https://platformio.org/), บอร์ด ESP32-S3 DevKitC-1 สองบอร์ด และบรอคเกอร์ MQTT (โปรเจกต์ใช้ EMQX ที่รันเองจาก `infra/`) ส่วน AI ใช้ OpenRouter (ใส่ `OPENROUTER_API_KEY` ใน `secrets.h` ได้ ถ้าไม่ใส่จะใช้โปรไฟล์ตามกฎในเครื่อง) — ดูรายละเอียดในเอกสารด้านล่าง

แดชบอร์ด (ต้องมี Node.js และ pnpm):

```bash
cd dashboard && cp .env.example .env.local   # ตั้ง SOURCE=mqtt, บัญชี MQTT และ DATABASE_URL
pnpm install && pnpm dev                      # http://localhost:3000
```

## เอกสาร

| เอกสาร | เนื้อหา |
|---|---|
| [ฮาร์ดแวร์](docs/hardware.md) | รายการอุปกรณ์ ผังขา ไฟเลี้ยง และความปลอดภัย |
| [โปรโตคอล](docs/protocols.md) | แพ็กเก็ต ESP-NOW, topic ของ MQTT, คำขอและคำตอบของ AI |
| [เฟิร์มแวร์](docs/firmware.md) | งาน FreeRTOS และหัวข้อ Embedded Engineering Depth |
| [การทดสอบ](docs/testing.md) | ตัวชี้วัด วิธีทดสอบ และผลลัพธ์ |
| [แดชบอร์ด](dashboard/README.md) | เว็บแดชบอร์ด Next.js: การตั้งค่า MQTT / PostgreSQL, คำสั่งที่ใช้บ่อย และการ deploy |
| [การเชื่อมแดชบอร์ด](docs/dashboard-handoff.md) | topic, payload, ตาราง PostgreSQL และ query ที่แดชบอร์ดใช้ |
| [ฐานข้อมูล](dashboard/db/schema.sql) | ตารางที่ EMQX PostgreSQL connector เขียน (แดชบอร์ดอ่านอย่างเดียว) |
| [โครงสร้างพื้นฐาน](infra/docker-compose.yml) | EMQX ที่รันเอง + NPMplus (TLS พอร์ต 8883) |
| [แนวทางการร่วมพัฒนา](CONTRIBUTING.md) | การตั้งชื่อ branch รูปแบบ commit และนโยบายข้อมูลลับ |

## ทีม

| สมาชิก | GitHub |
|---|---|
| **รชาทัช บุญพัฒน์** · 6833230421 | [@rbunpat](https://github.com/rbunpat) |
| **ฐากูร นันตสุวรรณ** · 6833060021 | [@thagul2550](https://github.com/thagul2550) |
| **นรินธร ยางงาม** · 6833136121 | [@fournarin](https://github.com/fournarin) |
| **ปุณยวีร์ พัฒนประดิษฐ์** · 6833170421 | [@UnknowG999](https://github.com/UnknowG999) |
| **กษิดิศ ประจงการ** · 6833008521 | [@LaPlusZ](https://github.com/LaPlusZ) |

## Credits

เฟิร์มแวร์ใช้ไลบรารีภายนอกต่อไปนี้ (ระบุใน `lib_deps` ของ `platformio.ini`) ขอขอบคุณผู้พัฒนาทุกท่าน

| ไลบรารี | ผู้พัฒนา | ใช้ที่ | ใช้ทำอะไร | สัญญาอนุญาต |
|---|---|---|---|---|
| [PubSubClient](https://github.com/knolleary/pubsubclient) `^2.8` | Nick O'Leary | เกตเวย์ | MQTT client สำหรับเชื่อม EMQX ผ่าน MQTTS | MIT |
| [ArduinoJson](https://github.com/bblanchon/ArduinoJson) `^7.0.0` | Benoît Blanchon | เกตเวย์ | สร้างและแปลง JSON ของ MQTT payload และคำขอ/คำตอบ OpenRouter | MIT |
| [VL53L0X](https://github.com/pololu/vl53l0x-arduino) `^1.3.1` | Pololu | เกตเวย์ | อ่านระยะจากเซนเซอร์ ToF VL53L0X | ดู `LICENSE.txt` ของไลบรารี (Pololu และส่วนที่มาจาก ST API) |
| [Adafruit NeoPixel](https://github.com/adafruit/Adafruit_NeoPixel) `^1.12.0` | Adafruit | เกตเวย์ และโหนด | ขับ LED RGB WS2812 บนบอร์ดเพื่อแสดงสถานะ | LGPL-3.0 |

- ไดรเวอร์ BH1750, TCS34725 และ INA219 เป็นไดรเวอร์ระดับรีจิสเตอร์ที่ทีมเขียนเอง (E8) ไม่ได้ใช้ไลบรารีของผู้ผลิตโมดูล
  สูตรประมาณอุณหภูมิสีของ TCS34725 อ้างอิงวิธี DN40 ของ ams และ [Adafruit_TCS34725](https://github.com/adafruit/Adafruit_TCS34725)
- เฟิร์มแวร์บิลด์บน [Arduino core for ESP32](https://github.com/espressif/arduino-esp32) ของ Espressif ผ่าน PlatformIO (`platformio/espressif32`)
- ไลบรารีของแดชบอร์ดดูได้ใน [`dashboard/package.json`](dashboard/package.json)

## สถานะ

- [x] ข้อเสนอโครงงาน สถาปัตยกรรม และ CI — *30 ต.ค. 2026*
- [x] ข้อมูลไหลครบวงจร: โหนด → เกตเวย์ → คลาวด์ → แดชบอร์ด — *20 พ.ย. 2026*
- [x] เดโมรอบสุดท้าย รายงาน และ[วิดีโอ](https://youtu.be/hDxflkx5MWg) — *8 ธ.ค. 2026*

<br>

<div align="center">
<sub>โครงงานรายวิชา Embedded System (CEDT) ปี 2026 · จุฬาลงกรณ์มหาวิทยาลัย<br>
เครื่องมือ AI ที่ใช้: Claude (แก้ไขข้อเสนอโครงงาน, โครงสร้าง repo, เอกสาร, ไดอะแกรม), GitHub Copilot (ข้อความ commit) · <a href="LICENSE">สัญญาอนุญาต MIT</a></sub>
</div>
