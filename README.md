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
  N["sensor node on the desk<br>BH1750 · TCS34725 · PIR"] -- "ESP-NOW, once a second<br>sequence number + ACK" --> G["gateway in the lamp<br>ESP32-S3 · FreeRTOS"]
  G --> Q{"desk reading within<br>±7 % of the target?"}
  Q -- "yes" --> H["hold"]
  Q -- "no" --> A["trim the LED PWM<br>swing filters if needed"]
  A --> L["light on the desk"]
  H --> L
  L -- "measured again" --> N
```

Every 200 ms the gateway's `ControlTask` takes the latest lux from the desk and nudges the LED with a proportional step, `pwm += clamp(0.08 × (target − lux), ±12)`, so the light eases toward the target instead of jumping. Filters follow the profile, and the ND filter also steps in or out by itself when the LED is already at 0 % or 100 % and the desk is still too bright or too dark. Each servo is limited to 10 µs of pulse change every 20 ms, which keeps the swing smooth.

The reading that closes the loop comes from the desk, not from the LED's duty cycle. If daylight fades or someone switches on the room light, the lamp sees it and corrects.

## Where the data goes

```mermaid
flowchart LR
  subgraph desk["on the desk"]
    N["sensor node"]
  end
  subgraph lamp["in the lamp"]
    G["gateway"]
    L["LED + 3 servo filters"]
    S["VL53L0X · INA219"]
  end
  subgraph cloud["self-hosted"]
    E["EMQX broker"]
    P[("PostgreSQL")]
    W["web dashboard"]
  end
  N -- "ESP-NOW" --> G
  S --> G
  G -- "PWM, servo pulses" --> L
  G <-- "MQTTS :8883" --> E
  E -- "rule engine" --> P
  E <--> W
  G -- "HTTPS" --> AI["OpenRouter LLM<br>optional"]
  G -- "HTTPS webhook" --> D["Discord alerts"]
```

The gateway checks the broker's certificate against the CA bundle built into the ESP32 core, and it waits for NTP before opening any TLS connection, because the certificate check needs the right date. There is no `setInsecure()` in a normal build.

## Inside the gateway

```mermaid
flowchart TB
  BTN(["stop button ISR"]) -- "qControl" --> C
  CB(["ESP-NOW receive callback"]) -- "qTelemetry · qNodeSys" --> R
  subgraph core1["core 1"]
    C["ControlTask · priority 4<br>safe state, 200 ms loop"]
    R["EspNowRxTask · priority 3<br>drop duplicates on node_id + seq"]
    S["SensorTask · priority 2<br>VL53L0X, INA219 every 200 ms"]
    LED["StatusLedTask · priority 1"]
  end
  subgraph core0["core 0"]
    CL["CloudTask · priority 1<br>Wi-Fi, NTP, MQTTS, alerts"]
    AI["lighting-ai · priority 1<br>LLM request over HTTPS"]
  end
  R -- "qCloud · qCloudSys" --> CL
  CL -- "qControl: mode, feedback, AI profile" --> C
  CL -. "starts" .-> AI
  C -- "qAlerts" --> CL
  S -- "qAlerts" --> CL
```

The priorities follow one rule: safety and control never wait on the network. TLS handshakes and HTTP calls can block for seconds, so they run at the lowest priority on core 0, and the LLM call gets a task of its own so a slow answer can't hold up MQTT. The ISR and the radio callback only push to a queue and return. Shared state sits behind a single mutex, and an event group tells the other tasks when Wi-Fi and MQTT are up. The full queue map and the reasoning are in [`firmware/gateway/README.md`](firmware/gateway/README.md).

## A radio link that doesn't lose readings

```mermaid
sequenceDiagram
  participant N as Sensor node
  participant G as Gateway
  participant B as EMQX
  N->>G: telemetry {node_id, seq, lux, cct}
  G-->>N: ACK {seq}
  Note over N: no ACK after 100 ms?<br>send again, up to 3 times
  G->>G: seen this (node_id, seq)? drop it
  G->>B: publish over MQTTS
  Note over G,B: broker unreachable?<br>keep up to 300 readings (about 5 min)<br>and send them in order on reconnect
```

The node doesn't need the gateway's MAC address or Wi-Fi channel ahead of time. It sends heartbeats on channels 1 to 13 until a gateway answers, learns its address from the ACK, switches to unicast, and starts scanning again if the gateway goes quiet for 15 s.

## When something goes wrong

```mermaid
stateDiagram-v2
  direction LR
  state "tracking the target" as Tracking
  state "safe state<br>filters out, LED at half" as Safe
  state "sensor lost<br>filters out, LED at half" as Lost
  state "nobody at the desk<br>LED off" as Away
  [*] --> Tracking
  Tracking --> Safe: stop button
  Safe --> Tracking: stop button again
  Tracking --> Lost: no lux from the desk for 10 s
  Lost --> Tracking: a fresh reading arrives
  Tracking --> Away: no motion and nothing within 30 cm for 5 min
  Away --> Tracking: someone sits down
```

The hardware stop button always wins, including over manual servo commands sent from the serial console. Each fault raises an alert on MQTT and in Discord, and the alert outbox respects Discord's `Retry-After` so a burst of faults doesn't get the webhook rate-limited.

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
