# SmartDeskLight Gateway · ผังวงจร

[Schematic SVG](outputs/gateway-schematic.svg) · [ภาพ PNG](outputs/gateway-schematic.png) · [PCB layout สำหรับ DRC](outputs/gateway-pcb.svg) · [ผล ERC/DRC](outputs/checks.json)

ไฟล์ tscircuit [gateway.circuit.tsx](gateway.circuit.tsx) อ้างอิง [ผังขาของ Gateway](../../docs/hardware.md) และ [ค่าที่เฟิร์มแวร์ใช้](../../firmware/gateway/src/config.h) ผังเป็นวงจรเชื่อมต่อโมดูลสำเร็จรูปพร้อมฟุตพรินต์ขั้วขันสายสำหรับตรวจ DRC บนบอร์ดอ้างอิง 144 × 96 มม. แบบ 2 ชั้น การประกอบบนโต๊ะใช้สายกำลังและจุดกระจายไฟตามเดิม PIR อยู่กับ Sensor Node

## วิธีอ่านผังและต่อสาย

เลขขาของ J1–J14 และ JP1 เป็นเลขบนบอร์ดรวมขั้วในแบบ คอลัมน์ขวาคือชื่อขาที่ปลายสายบนอุปกรณ์จริง ชื่อเน็ตที่ลงท้ายด้วย `PLUS` และ `MINUS` หมายถึงขั้วบวกและขั้วลบ

| ขั้วในแบบ | ต่อปลายสายตามลำดับขา 1, 2, … |
|---|---|
| J1 · ไฟเข้า 12 V DC | อะแดปเตอร์ `+`, `−` ตรวจตำแหน่งขั้วจริงของแจ็กด้วยมิเตอร์ |
| J2 · AA514/XH-M401 | `OUT−`, `OUT+`, `IN−`, `IN+` ตั้ง `OUT+` เทียบ `OUT−` เป็น 5.00 V สำหรับเซอร์โว |
| J3 · LM2596S | `IN+`, `IN−`, `OUT+`, `OUT−` ตั้งเอาต์พุตเป็น 5.00 V สำหรับ Gateway |
| JP1 · เลือกแหล่งไฟบอร์ด | ขา 1 จาก Buck 5 V ขา 2 ไป DevKitC-1 `5V` เว้นลิงก์ขณะใช้ USB ปิดลิงก์เฉพาะเมื่อถอด USB และจะใช้ Buck |
| J4 · ESP32-S3 DevKitC-1 | `3V3`, `G`, `5V`, `10`, `9`, `15`, `16`, `17`, `18`, `4`, `2` |
| J5 · INA219 | `VCC`, `GND`, `SDA`, `SCL`, `VIN+`, `VIN−` |
| J6 · CM070 กำลัง | `VIN+`, `VIN−`, `OUT+`, `OUT−` |
| J14 · CM070 สัญญาณ | `HIGH/PWM` จาก DevKitC-1 ขา `15`, `GND` ร่วม, `LOW/SWITCH` เว้นสาย |
| J7, J8 · LED 12 V | LED ขั้ว `+`, ขั้ว `−` ต่อขนานกัน ใช้ J7 สำหรับดวงแรกและ J8 สำหรับดวงที่สอง |
| J9 · VL53L0X | ขารับไฟที่รองรับ 3.3 V, `GND`, `SDA`, `SCL` ตัวอย่าง Pololu #2490 ใช้ขา `VIN` |
| J10, J11, J12 · เซอร์โว | `GND`, `VCC` 5 V จาก AA514, `PWM` จากขา `16` (Diffusion), `17` (CTO), `18` (ND) ตามลำดับ |
| J13 · ปุ่ม override | `NO` ไป DevKitC-1 ขา `4`, `COM` ไป `G` |

J4 เป็นขั้วต่อสายแยกจากเฮดเดอร์จริงของ DevKitC-1 หมายเลขเฮดเดอร์จริงตามลำดับสายคือ **J1.1, J1.22, J1.21, J1.16, J1.15, J1.8, J1.9, J1.10, J1.11, J1.4, J3.5** ในเอกสาร Espressif ให้ใช้ตำแหน่งพินกับข้อความที่พิมพ์บนบอร์ดร่วมกัน [ESP32-S3-DevKitC-1 header และทางเลือกแหล่งจ่ายไฟ](https://docs.espressif.com/projects/esp-idf/en/v5.0.3/esp32s3/hw-reference/esp32s3/user-guide-devkitc-1.html#header-block)

เส้นทางไฟบวกของโคมคือ **อะแดปเตอร์ `+` → INA219 `VIN+` → INA219 `VIN−` → CM070 `VIN+` → CM070 `OUT+` → LED `+`** ส่วน LED `−` กลับที่ CM070 `OUT−` ซึ่งเป็นทางกลับที่สวิตช์ควบคุม กราวด์ร่วมใช้กับอะแดปเตอร์ `−`, CM070 `VIN−` และ `GND`, รวมถึงขา `G` ของ DevKitC-1

## ทบทวนค่า แพ็กเกจ และขั้ว

| ตัวอ้างอิง | ค่าที่ตรวจและการระบุขา |
|---|---|
| **R1 · Yageo CFR-25JB-52-330R** | 330 Ω ±5%, 0.25 W, axial THT ตัวถัง Ø2.4 × 6.3 มม. ฟุตพรินต์งอขาที่ 7.62 มม. รู Ø0.9 มม. ตัวต้านทานสลับขาได้ แบบกำหนด pad 1 ไป GPIO2 และ pad 2 ไป D1 ขั้ว A ที่ 3.3 V แม้คิดกรณีแรงดันตกที่ตัวต้านทานทั้งหมด กำลังประมาณ 35 mW ซึ่งต่ำกว่า 0.25 W [Yageo CFR series](https://www.yageogroup.com/component-documentation/download/specsheet/CFR-25JR-52-330R) · [ค่าเฉพาะรุ่น](https://www.digikey.in/en/products/detail/yageo/CFR-25JB-52-330R/1636) |
| **C1 · Panasonic EEUFR1C102** | อิเล็กโทรไลต์ 1,000 µF ±20%, 16 V, radial Ø10 × 16 มม. ขาห่าง 5.0 มม. ฟุตพรินต์รู Ø0.9 มม. **pad 1 = +** ไป AA514 `OUT+` 5 V, **pad 2 = −** ไป `OUT−`/กราวด์ แนวแถบลบบนตัวถังหันไป pad 2 ใช้เมื่อใส่ตัวเก็บประจุคร่อมไฟเซอร์โว [Panasonic EEUFR1C102](https://industrial.panasonic.com/ww/products/pt/aluminum-cap-lead/models/EEUFR1C102) · [ตารางขนาดและระยะขา](https://industrial.panasonic.com/content/data/CP/PDF/S_Alm_A_cap_catalog_e.pdf) |
| **D1 · Kingbright WP7113ID** | LED แดง THT 5 มม. ระยะขา 2.54 มม. รู Ø0.9 มม. **pad 1 = K** ขาสั้น/ด้านแบนไปกราวด์ และ **pad 2 = A** ขายาวไป R1 ใช้ตัวอักษร K บนซิลค์ยืนยันขั้ว [Kingbright WP7113ID](https://www.kingbrightusa.com/images/catalog/SPEC/WP7113ID.pdf) |
| **J1–J14, JP1 · Phoenix Contact MKDS 1,5** | Screw terminal THT แนวนอน ระยะขา 5.08 มม. รูชุบ Ø1.3 มม. แบบมีเลข **1** บนซิลค์แต่ละชุด ใช้ P/N 1715721 (2 ขา), 1715734 (3), 1715747 (4), 1710726 (6), 1718977 (11) [แบบมิติและ land pattern ตระกูล MKDS](https://www.phoenixcontact.com/gb/products/1715721/pdf) · [รุ่น 6 ขา](https://www.phoenixcontact.com/en-nz/products/printed-circuit-board-terminal-mkds-15-6-508-1710726) · [รุ่น 11 ขา](https://www.phoenixcontact.com/en-pc/products/pcb-terminal-block-mkds-15-11-508-1718977) |

- **INA219 breakout** ชิป TI ใช้ไฟ 3–5.5 V และวัดบัสได้ถึง 26 V แบบนี้จ่าย `VCC` 3.3 V และวัดสาขา 12 V ซอฟต์แวร์ใช้ shunt **0.1 Ω** ให้เช็กตัวต้านทานจริงว่าเป็น `R100` หรือวัดยืนยันก่อนอ้างอิงค่ากระแส ถ้าต่อ VL53L0X ร่วมบัส ให้ตรวจว่า pull-up ดึงไป 3.3 V และรูปคลื่นยังขึ้นทันที่ 400 kHz ค่า pull-up และตัวเก็บประจุบน breakout ขึ้นอยู่กับรุ่นที่อยู่บนโต๊ะ [TI INA219](https://www.ti.com/lit/ds/symlink/ina219.pdf) · [INA219 breakout ตัวอย่าง](https://learn.adafruit.com/adafruit-ina219-current-sensor-breakout/pinouts) · [Pololu VL53L0X schematic](https://www.pololu.com/file/0J1188/vl53l0x-vl53l1x-vl53l3cx-time-of-flight-sensor-schematic.pdf)
- **CM070** ผังใช้ชื่อขาตามโมดูลที่ระบุ คู่มือ XY-GMOS ที่ใช้เทียบระบุระดับ HIGH เริ่ม 3.0 V และ PWM ถึง 2.5 kHz ให้ยืนยันรุ่น/ขั้วที่พิมพ์บนบอร์ดจริง และทดสอบสัญญาณ 3.3 V ที่ 1 kHz กับ LED หนึ่งดวง [คู่มือ XY-GMOS](https://manuals.plus/ae/3256805485693641)
- **Buck และเซอร์โว** AA514/XH-M401 จ่ายเซอร์โวจากราง 5 V แยก LM2596S จ่าย Gateway ผ่าน JP1 ตรวจ `OUT+` เทียบ `OUT−` ของทั้งสองตัวก่อนเสียบโหลด เซอร์โว SG90/MG90S ใช้ PWM 50 Hz ขั้วจริงยืนยันตามสีสายและรุ่นที่มี [AA514/XH-M401](https://www.phippselectronics.com/wp-content/uploads/2025/06/PHI1002953-DC-DC-8A-Adjustable-Step-Down-Power-Supply-Module-%E2%80%93-XH-M401.docx.pdf) · [TI LM2596](https://www.ti.com/lit/ds/symlink/lm2596.pdf) · [SG90](https://os.mbed.com/media/uploads/dfraj/sg90servo.pdf)

แพ็กเกจข้างต้นใช้กับอุปกรณ์ที่ลงในแบบ ส่วนโมดูลสำเร็จรูปอยู่นอกบอร์ดอ้างอิง ให้ตรวจชื่อขาและขั้วของชิ้นจริงตามตารางก่อนลงสาย

## ตรวจซ้ำ

```powershell
rtk proxy npm.cmd ci
rtk proxy npm.cmd run build
rtk proxy npm.cmd run check
rtk proxy npm.cmd run check:netlist
rtk proxy npm.cmd run check:shorts
rtk proxy npm.cmd run export
```

`build` ใช้ tscircuit สร้าง Circuit JSON และภาพ ส่วน `check` ตรวจเน็ตและแรงดันตามโมเดล แล้วตรวจตำแหน่ง ระยะห่าง และความต่อเนื่องของลายทองแดงจาก Circuit JSON ตัวเดียวกัน พร้อมทดสอบย้อน C1 และทดสอบลัดวงจร 12 V ลง GND ในสำเนาข้อมูลเพื่อยืนยันว่าตัวตรวจจับได้ `check:netlist` เรียกตัวตรวจ netlist ของ CLI และ `check:shorts` ตรวจลัดวงจรจากข้อมูล Gerber ทั้งสองชั้นที่ความละเอียด 40 พิกเซล/มม.

ผลรอบนี้คือ ERC และ DRC อย่างละ 0 รายการ และตัวตรวจ Gerber ไม่พบลัดวงจร CLI แจ้งเตือนเรื่องการส่งออกภาพโดยใช้ขอบเขตอัตโนมัติแทนกรอบกระดาษ

ก่อนจ่ายไฟบนโต๊ะ ให้ตรวจ continuity ระหว่างราง 12 V, 5 V ทั้งสองราง และกราวด์โดยถอดแหล่งจ่ายออกก่อน ตรวจค่า R1 และ C1 แยกจากวงจร ตรวจแถบลบ C1 แล้วเริ่มทดสอบด้วย LED หนึ่งดวง การตรวจ EDA ครอบคลุมแบบและฟุตพรินต์บนบอร์ดอ้างอิง ส่วนพิกัดกระแสของลายทองแดง อุณหภูมิ ความแน่นของสาย และการทำงานของโมดูลจริงยังต้องยืนยันจากการประกอบ
