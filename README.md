<h1 align="center">SmartDeskLight</h1>

<p align="center"><b>A desk lamp that measures the light on your desk, then fixes it.</b><br>
Two ESP32-S3 boards, three filters on servos, and a control loop that keeps checking until the reading is right.</p>

<p align="center">
<a href="https://github.com/E3-Embed/SmartDeskLight/actions/workflows/build.yml"><img src="https://github.com/E3-Embed/SmartDeskLight/actions/workflows/build.yml/badge.svg" alt="Firmware build"></a>
<img src="https://img.shields.io/badge/ESP32--S3-FreeRTOS-c2703d" alt="ESP32-S3 with FreeRTOS">
<img src="https://img.shields.io/badge/MQTT-over%20TLS-5f8c38" alt="MQTT over TLS">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-e5a23d" alt="MIT license"></a>
</p>

<p align="center"><img src="docs/images/demo.gif" width="600" alt="Sped-up demo: turning on filters from the dashboard drops the measured light on the desk, the readings change as a hand moves near the lamp, the filter frames are shown up close, and a press of the stop button puts the dashboard in Safety stop and posts an alert to Discord."><br>
<sub>Recorded on our desk and sped up about 4×.</sub></p>

<p align="center">
<a href="https://youtu.be/hDxflkx5MWg"><b>Watch the 4-minute presentation</b></a> &nbsp;·&nbsp;
<a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
<a href="#build-one">Build one</a> &nbsp;·&nbsp;
<a href="README.th.md">ภาษาไทย</a>
</p>

---

Most smart lamps set a brightness and trust it. The LED is at 60 %, so the desk must be fine. Nobody checks, and the same desk gets very different light at four in the afternoon and at nine at night.

SmartDeskLight checks. A small sensor node on the desk reports lux, colour temperature and motion once a second. The gateway in the lamp compares that with what you are doing right now, swings a diffuser, a warm filter or an ND filter into the beam, and trims the LED until the reading settles within 7 % of the target. Then it keeps watching.

We built it as a team of five for the Embedded Systems course at Chulalongkorn University (CEDT) and presented it on 8 December 2026.

## Light for what you are doing

| Activity | Target on the desk | Colour temperature | Filters in the beam |
| --- | :-: | :-: | --- |
| Reading | 500 lx | 4000 K | Diffuser |
| Coding | 300 lx | 4500 K | Diffuser and ND, so the screen doesn't fight glare |
| Drawing | 700 lx | 5000 K | Diffuser |

After 20:00 and before 06:00 the warm filter goes in as well. Press *too bright* or *too dim* and the target moves by 15 %, remembered for that activity and always kept between 200 and 750 lx.

Give the gateway an OpenRouter key and an LLM picks the profile instead, from the room's readings, whether someone is at the desk and your recent feedback. Its answer is clamped to the same limits, and the built-in rules in [`control.cpp`](firmware/gateway/src/control.cpp) take over whenever the model can't be reached.

## How it works

```mermaid
flowchart LR
  N["Sensor node on the desk<br>BH1750 · TCS34725 · PIR"]
  G["Gateway in the lamp<br>ESP32-S3 · FreeRTOS"]
  L["LED + 3 servo filters<br>diffuser · warm · ND"]
  E["EMQX broker"]
  P[("PostgreSQL")]
  W["Web dashboard"]
  D["Discord alerts"]

  N -- "ESP-NOW, every second" --> G
  G -- "PWM and servo pulses" --> L
  L -. "light on the desk" .-> N
  G <-- "MQTT over TLS" --> E
  E --> P
  E <--> W
  G -- "webhook" --> D

  classDef lamp fill:#fbe9d7,stroke:#c2703d,color:#3b2414
  classDef cloud fill:#e7f0dc,stroke:#5f8c38,color:#24361a
  classDef alert fill:#fdf1d6,stroke:#e5a23d,color:#3d2c0c
  class N,G,L lamp
  class E,P,W cloud
  class D alert
```

Every 200 ms the gateway takes the latest lux from the desk and nudges the LED with a proportional step, `pwm += clamp(0.08 × (target − lux), ±12)`, so the light eases toward the target instead of jumping. It holds once the reading is within 7 %. Filters follow the profile, and the ND filter also steps in or out by itself when the LED is already at 0 % or 100 % and the desk is still too bright or too dark.

The reading that closes the loop comes from the desk, not from the LED's duty cycle. If daylight fades or someone switches on the room light, the lamp sees it and corrects.

## Under the hood

**Tasks.** The gateway runs six FreeRTOS tasks, and the rule behind the priorities is that safety and control never wait on the network.

| Task | Core | Priority | Job |
| --- | :-: | :-: | --- |
| `ControlTask` | 1 | 4 | safe state, 200 ms control loop, servos |
| `EspNowRxTask` | 1 | 3 | takes packets off the radio queue, drops duplicates |
| `SensorTask` | 1 | 2 | VL53L0X distance and INA219 power every 200 ms |
| `StatusLedTask` | 1 | 1 | status LED |
| `CloudTask` | 0 | 1 | Wi-Fi, NTP, MQTTS, Discord alerts |
| `lighting-ai` | 0 | 1 | optional LLM request, so a slow answer can't hold up MQTT |

The stop-button ISR and the ESP-NOW callback only push to a queue and return. The full queue map is in [`firmware/gateway/README.md`](firmware/gateway/README.md).

**Radio link.** Every packet carries a sequence number. The node waits 100 ms for an ACK and retries up to 3 times, and the gateway drops any `(node_id, seq)` it has already seen. The node finds the gateway on its own by sending heartbeats on channels 1 to 13 until one answers. If the broker is down, the gateway keeps up to 300 readings (about 5 minutes) and sends them in order when it reconnects.

**Security.** The gateway checks the broker's certificate against the CA bundle built into the ESP32 core and waits for NTP before any TLS connection, since the check needs the right date. There is no `setInsecure()` in a normal build.

**When something goes wrong.**

- **Stop button:** filters out, LED at half. It overrides everything, including servo commands from the serial console, until pressed again.
- **No reading from the desk for 10 s:** the same safe light until a fresh reading arrives.
- **Nobody at the desk for 5 minutes** (no motion and nothing within 30 cm): the LED turns off.
- **Every fault** is published on MQTT and posted to Discord. The alert outbox respects Discord's `Retry-After`, so a burst of faults doesn't get the webhook rate-limited.

## Measured, not guessed

| What | Result | Source |
| --- | --- | --- |
| ESP-NOW delivery, node to gateway | 411/411 packets ACKed in about 5 minutes, 178/178 in an earlier 150 s run | [`tests/sensor_node_hardware.md`](tests/sensor_node_hardware.md) |
| Same link, three runs on demo day | 714/714 packets ACKed | [presentation, 3:40](https://youtu.be/hDxflkx5MWg?t=220) |
| Sensor to dashboard latency | 2.22 s on average over 1,752 readings, including the node's 1 s window | [presentation, 3:40](https://youtu.be/hDxflkx5MWg?t=220) |
| Gateway firmware | RAM 60,092 B (18.3 %), flash 1,059,801 B (31.7 %) | CI build, 7 Dec 2026 |
| Sensor node firmware | RAM 43,744 B (13.3 %), flash 710,009 B (21.2 %) | CI build, 7 Dec 2026 |

The link test also caught a real hardware problem. Powered through a weak USB cable, the gateway ACKed only about 33 of 87 packets in 30 s. On a proper supply it went back to 100 %.

## What is inside

```text
firmware/
  gateway/        FreeRTOS tasks, control loop, MQTTS, LLM client, INA219 driver
  sensor_node/    BH1750 and TCS34725 drivers, PIR, ESP-NOW link with ACK and retry
  common/         packet definitions shared by both boards
hardware/         tscircuit schematics and PCB layouts, with ERC and DRC results
dashboard/        Next.js web app for live values and commands
infra/            self-hosted EMQX behind a TLS reverse proxy (Docker Compose)
tests/            host tests, hardware test logs, scripts that compute metrics from PostgreSQL
docs/             protocols, hardware, firmware and test plan
```

The BH1750, TCS34725 and INA219 drivers are written by the team at register level rather than taken from vendor libraries. Colour temperature from the TCS34725 follows ams application note DN40.

## Build one

You need [PlatformIO](https://platformio.org/), two ESP32-S3 DevKitC-1 boards and an MQTT broker. The one we ran is in [`infra/`](infra/).

```bash
git clone https://github.com/E3-Embed/SmartDeskLight.git && cd SmartDeskLight
cp firmware/gateway/include/secrets.example.h firmware/gateway/include/secrets.h
# fill in Wi-Fi, the MQTT account and, if you want the LLM, OPENROUTER_API_KEY
pio run -d firmware/gateway -t upload
pio run -d firmware/sensor_node -t upload
```

Parts list, pinout and power budget are in [`docs/hardware.md`](docs/hardware.md). The schematics for the [gateway](hardware/gateway/outputs/gateway-schematic.svg) and the [sensor node](hardware/sensor_node/outputs/sensor-schematic.svg) are generated from tscircuit.

## Good to know

- **The LLM is optional.** Leave `OPENROUTER_API_KEY` empty and the gateway runs on its built-in profiles.
- **The detailed docs are in Thai:** [protocols](docs/protocols.md), [hardware](docs/hardware.md), [firmware](docs/firmware.md) and [testing](docs/testing.md).
- **Host tests run in CI** for the node drivers and radio link on Arduino core 2.x and 3.x mocks, the gateway's AI logic and alert outbox on C++11 and C++14, and the dashboard with Vitest.
- **Built on** Espressif's [Arduino core for ESP32](https://github.com/espressif/arduino-esp32), [PubSubClient](https://github.com/knolleary/pubsubclient) (MIT), [ArduinoJson](https://github.com/bblanchon/ArduinoJson) (MIT), Pololu's [VL53L0X](https://github.com/pololu/vl53l0x-arduino) library and [Adafruit NeoPixel](https://github.com/adafruit/Adafruit_NeoPixel) (LGPL-3.0).

## Team

[รชาทัช บุญพัฒน์](https://github.com/rbunpat) · [ฐากูร นันตสุวรรณ](https://github.com/thagul2550) · [นรินธร ยางงาม](https://github.com/fournarin) · [ปุณยวีร์ พัฒนประดิษฐ์](https://github.com/UnknowG999) · [กษิดิศ ประจงการ](https://github.com/LaPlusZ)

## License

[MIT](LICENSE) © 2026 SmartDeskLight team (E3-Embed)
