<div align="center">

# SmartDeskLight

**An ESP32-S3 desk lamp that measures the light actually landing on your desk<br>and shapes it with servo-driven optical filters, in a closed loop.**

[![Firmware build](https://github.com/E3-Embed/SmartDeskLight/actions/workflows/build.yml/badge.svg)](https://github.com/E3-Embed/SmartDeskLight/actions/workflows/build.yml)
![ESP32-S3](https://img.shields.io/badge/ESP32--S3-FreeRTOS-E7352C?logo=espressif&logoColor=white)
![MQTT](https://img.shields.io/badge/MQTT-EMQX-16A34A)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English · [ภาษาไทย](README.th.md)

</div>

<p align="center">
  <a href="https://youtu.be/hDxflkx5MWg"><img src="docs/images/demo-video-cover.jpg" width="820" alt="SmartDeskLight demo video, 4 minutes 5 seconds, on YouTube"></a>
</p>

<table>
  <tr>
    <td align="center" width="25%"><h3>±7 %</h3><sub>dead band around the target lux, measured on the desk</sub></td>
    <td align="center" width="25%"><h3>200 ms</h3><sub>control loop period on the gateway</sub></td>
    <td align="center" width="25%"><h3>411 / 411</h3><sub>ESP-NOW packets ACKed in a 5-minute hardware run</sub></td>
    <td align="center" width="25%"><h3>3 filters</h3><sub>diffuser, warm (CTO) and ND, each on its own servo</sub></td>
  </tr>
</table>

## How it works

<table>
  <tr>
    <th width="33%">1 · Sense</th>
    <th width="33%">2 · Decide</th>
    <th width="33%">3 · Act</th>
  </tr>
  <tr>
    <td><img src="docs/images/sensor-node.jpg" alt="Sensor node: ESP32-S3 on a breadboard with a TCS34725 colour sensor and an HC-SR501 PIR sensor"></td>
    <td><img src="docs/images/gateway-assembly.jpg" alt="Lamp head with the 12 V LED and filter stack, wired to the gateway breadboard, buck converters and MOSFET driver"></td>
    <td><img src="docs/images/filter-mechanism.jpg" alt="Three stacked filter frames, each swung in and out of the light path by its own servo through a gear pair"></td>
  </tr>
  <tr>
    <td valign="top"><sub>A sensor node on the desk sends lux, colour temperature and motion to the gateway over ESP-NOW once a second.</sub></td>
    <td valign="top"><sub>The gateway picks a lighting profile for the current activity, from an LLM when one is configured or from built-in rules, and clamps it to safe limits.</sub></td>
    <td valign="top"><sub>Servos swing filters into the beam and the LED's PWM is trimmed until the desk reading settles inside the dead band.</sub></td>
  </tr>
</table>

Most smart lamps change brightness and colour temperature at the LED and assume the result. SmartDeskLight closes the loop on the light that actually reaches the desk, so a change in daylight or room lighting gets corrected instead of ignored.

This was a five-person course project for Embedded Systems at Chulalongkorn University (CEDT, 2026), presented on 8 December 2026.

### Profiles per activity

| Activity | Target | Colour temperature | Filters in the beam |
|---|:-:|:-:|---|
| Reading | 500 lx | 4000 K | Diffuser |
| Coding | 300 lx | 4500 K | Diffuser and ND, to cut glare on the screen |
| Drawing | 700 lx | 5000 K | Diffuser |

These are the rule-based defaults in [`control.cpp`](firmware/gateway/src/control.cpp). Feedback such as "too bright" scales the target and is remembered per activity. When an LLM is configured, its profile replaces the defaults, but the target is always clamped to 200 to 750 lx before it reaches the hardware, and the rules take over whenever the model is unreachable.

## Highlights

- **Closed loop on measured light.** Every actuator change is checked by the BH1750 on the desk, not inferred from duty cycle. A proportional controller runs every 200 ms with a dead band, and servo moves are rate-limited.
- **FreeRTOS gateway with a deliberate priority order.** Control and the stop button never wait on the network. TLS and HTTP run at the lowest priority, on core 0 away from the control tasks. Tasks talk only through queues, an event group and one state mutex. ISRs and ESP-NOW callbacks just enqueue and return.
- **Reliable radio link.** ESP-NOW packets carry a sequence number and an ACK, are retried up to 3 times after a 100 ms timeout, and are de-duplicated at the gateway.
- **Keeps working offline.** A ring buffer stores about 5 minutes of readings while MQTT is down and replays them on reconnect. Discord alerts go through an outbox that respects `Retry-After`.
- **Register-level drivers written by the team** for the BH1750, TCS34725 and INA219, instead of vendor libraries.
- **Fails safe.** The hardware stop button always wins. On a stop, or when the desk sensor goes quiet for 10 s, the filters fold out and the LED holds at a middle level.
- **Secure cloud path.** Self-hosted EMQX over MQTTS on port 8883, with the broker certificate checked against a CA bundle only after NTP has set the clock. History goes to PostgreSQL through the EMQX rule engine.

## Architecture

![SmartDeskLight system architecture](docs/architecture.png)

<sub>Rendered from [`docs/architecture.dot`](docs/architecture.dot) with Graphviz. [SVG version](docs/architecture.svg).</sub>

<details>
<summary><b>One control cycle, step by step</b></summary>

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant N as Sensor node
  participant G as Gateway
  participant L as Lamp
  participant A as LLM (OpenRouter)
  participant P as EMQX
  participant W as Dashboard

  Note over N,G: Sense, every second
  N->>G: Telemetry {node_id, seq, lux, cct}
  G-->>N: ACK {seq}
  opt no ACK within 100 ms
    N->>G: Retry (up to 3 times)
  end
  G->>P: MQTTS publish (telemetry + state)
  P-->>W: Live values over SSE, history to PostgreSQL

  Note over U,G: Decide, on activity change, feedback or every 5 min
  U->>W: Pick activity / "too bright"
  W->>P: @msg/sdl/cmd
  P->>G: @msg/sdl/cmd
  G->>A: HTTPS context (lux, cct, presence, feedback)
  A-->>G: {target_lux, target_cct, filters[3]}
  G->>G: Clamp values, rate-limit servo moves

  Note over N,L: Act and verify, closed loop
  G->>L: Servo angles + LED PWM
  L-->>N: Light on the desk
  N->>G: New lux reading
  alt error within ±7 %
    G->>G: Hold
  else still off target
    G->>L: Trim PWM
  end

  Note over G,P: Faults
  alt cloud unreachable
    G->>G: Buffer, replay on reconnect
  else stop button or sensor lost
    G->>L: Safe state (filters out, LED mid level)
    G->>P: @msg/sdl/alert + Discord webhook
  end
```

</details>

## Hardware

| Part | Where | Role |
|---|---|---|
| ESP32-S3 DevKitC-1 ×2 | Node, gateway | Microcontrollers |
| BH1750 | Node | Desk illuminance (lux), feedback for the control loop |
| TCS34725 | Node | RGBC, converted to colour temperature |
| HC-SR501 PIR | Node | Motion at the desk |
| VL53L0X | Gateway | Time-of-flight distance, combined with PIR for presence |
| INA219 | Gateway | High-side voltage, current and power of the LED branch |
| SG90 / MG90S servo ×3 | Gateway | Swing the diffuser, warm (CTO) and ND filters |
| 12 V LED module + MOSFET driver | Gateway | Light source, dimmed with 1 kHz PWM |

Full bill of materials, pinout, power budget and safety notes are in [`docs/hardware.md`](docs/hardware.md). Schematics are written in [tscircuit](https://tscircuit.com) and checked with ERC/DRC: [gateway](hardware/gateway/outputs/gateway-schematic.svg) and [sensor node](hardware/sensor_node/outputs/sensor-schematic.svg).

## Firmware

Gateway tasks, created in [`firmware/gateway/src/main.cpp`](firmware/gateway/src/main.cpp):

| Task | Priority | Core | Job |
|---|:-:|:-:|---|
| `ControlTask` | 4 | 1 | Stop button and safe state, filter and PWM control every 200 ms |
| `EspNowRxTask` | 3 | 1 | Drain the radio queue, de-duplicate on `(node_id, seq)`, track nodes |
| `SensorTask` | 2 | 1 | Read VL53L0X and INA219 every 200 ms, re-init sensors that drop off the bus |
| `CloudTask` | 1 | 0 | Wi-Fi, NTP, MQTTS, store-and-forward, dashboard commands, alerts |
| `StatusLedTask` | 1 | 1 | On-board RGB LED shows link and safety state |
| `lighting-ai` | 1 | 0 | Spawned by `CloudTask` so a slow LLM call never blocks MQTT |

The reasoning behind each priority, the queue map and the control law are in [`firmware/gateway/README.md`](firmware/gateway/README.md) and [`docs/firmware.md`](docs/firmware.md).

## Verified results

Only numbers backed by a log or CI run in this repository are listed here.

| What | Result | Source |
|---|---|---|
| ESP-NOW delivery, node to gateway | 411/411 packets ACKed over about 5 minutes (178/178 over 150 s in an earlier run) | [`tests/sensor_node_hardware.md`](tests/sensor_node_hardware.md) |
| Gateway firmware footprint | RAM 60,092 B (18.3 %), flash 1,059,801 B (31.7 %) | CI build, 7 Dec 2026 |
| Sensor node firmware footprint | RAM 43,744 B (13.3 %), flash 710,009 B (21.2 %) | CI build, 7 Dec 2026 |
| Host tests | Node drivers and radio link on Arduino core 2.x and 3.x mocks, gateway AI logic and alert outbox on C++11 and C++14, dashboard unit tests (Vitest). All pass in CI. | [`.github/workflows`](.github/workflows) |

The link test turned up a real problem along the way. With the gateway powered through a weak USB cable, ACKs dropped to about 33 of 87 in 30 s. Moving it to a proper supply brought delivery back to 100 %.

## Repository layout

```text
firmware/
  gateway/        ESP32-S3 gateway: FreeRTOS tasks, control loop, MQTTS, LLM client
  sensor_node/    ESP32-S3 desk node: BH1750 / TCS34725 / PIR drivers, ESP-NOW link
  common/         Packet definitions shared by both boards
hardware/         tscircuit schematics, PCB layouts and ERC/DRC results
dashboard/        Next.js web app for live values and commands
infra/            Self-hosted EMQX and TLS reverse proxy (Docker Compose)
tests/            Host tests, hardware test logs, metric scripts for PostgreSQL data
docs/             Architecture, protocols, hardware, firmware and test plan
```

## Getting started

You need [PlatformIO](https://platformio.org/), two ESP32-S3 DevKitC-1 boards and an MQTT broker (the project runs its own EMQX from [`infra/`](infra/)).

```bash
git clone https://github.com/E3-Embed/SmartDeskLight.git && cd SmartDeskLight
cp firmware/gateway/include/secrets.example.h firmware/gateway/include/secrets.h   # Wi-Fi, MQTT, optional OPENROUTER_API_KEY
pio run -d firmware/gateway -t upload
pio run -d firmware/sensor_node -t upload
```

Without an OpenRouter key the gateway uses its built-in rule-based profiles.

## Documentation

The detailed docs are written in Thai.

| Document | Contents |
|---|---|
| [Hardware](docs/hardware.md) | Bill of materials, pinout, power and safety |
| [Protocols](docs/protocols.md) | ESP-NOW packets, MQTT topics, LLM request and response |
| [Firmware](docs/firmware.md) | FreeRTOS tasks and embedded engineering depth |
| [Testing](docs/testing.md) | Metrics and how each one is measured |
| [Contributing](CONTRIBUTING.md) | Branch names, commit style, secrets policy |

## Team

<table>
  <tr>
    <td align="center"><a href="https://github.com/rbunpat"><img src="https://github.com/rbunpat.png?size=120" width="72" alt=""><br><sub><b>รชาทัช บุญพัฒน์</b></sub></a></td>
    <td align="center"><a href="https://github.com/thagul2550"><img src="https://github.com/thagul2550.png?size=120" width="72" alt=""><br><sub><b>ฐากูร นันตสุวรรณ</b></sub></a></td>
    <td align="center"><a href="https://github.com/fournarin"><img src="https://github.com/fournarin.png?size=120" width="72" alt=""><br><sub><b>นรินธร ยางงาม</b></sub></a></td>
    <td align="center"><a href="https://github.com/UnknowG999"><img src="https://github.com/UnknowG999.png?size=120" width="72" alt=""><br><sub><b>ปุณยวีร์ พัฒนประดิษฐ์</b></sub></a></td>
    <td align="center"><a href="https://github.com/LaPlusZ"><img src="https://github.com/LaPlusZ.png?size=120" width="72" alt=""><br><sub><b>กษิดิศ ประจงการ</b></sub></a></td>
  </tr>
</table>

## Acknowledgements

Firmware dependencies, declared in each `platformio.ini`:

| Library | Author | Used for | License |
|---|---|---|---|
| [PubSubClient](https://github.com/knolleary/pubsubclient) | Nick O'Leary | MQTT client on the gateway | MIT |
| [ArduinoJson](https://github.com/bblanchon/ArduinoJson) | Benoît Blanchon | MQTT payloads and LLM request/response | MIT |
| [VL53L0X](https://github.com/pololu/vl53l0x-arduino) | Pololu | Time-of-flight sensor | See the library's `LICENSE.txt` |
| [Adafruit NeoPixel](https://github.com/adafruit/Adafruit_NeoPixel) | Adafruit | On-board status LED | LGPL-3.0 |

The TCS34725 colour-temperature estimate follows ams application note DN40 and [Adafruit_TCS34725](https://github.com/adafruit/Adafruit_TCS34725). Firmware is built on Espressif's [Arduino core for ESP32](https://github.com/espressif/arduino-esp32). Dashboard dependencies are listed in [`dashboard/package.json`](dashboard/package.json).

## License

[MIT](LICENSE) © 2026 SmartDeskLight team (E3-Embed)
