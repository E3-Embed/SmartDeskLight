# SmartDeskLight Sensor Node · ผังวงจร

[Schematic SVG](outputs/sensor-schematic.svg) · [ภาพ PNG](outputs/sensor-schematic.png) · [PCB layout สำหรับ DRC](outputs/sensor-pcb.svg) · [ผล ERC/DRC](outputs/checks.json)

ไฟล์ [sensor.circuit.tsx](sensor.circuit.tsx) อ้างอิง [ขาที่เฟิร์มแวร์ใช้](../../firmware/sensor_node/include/node_config.h) และ [บันทึกการต่อบนโต๊ะ](../../tests/sensor_node_hardware.md) PCB อ้างอิง 78 × 58 มม. แบบ 2 ชั้นใช้ขั้วขันสายไปยัง DevKitC-1 และโมดูลที่อยู่นอกบอร์ด Sensor Node ส่งข้อมูลไป Gateway ผ่าน ESP-NOW

## การต่อสาย

เลขขาของขั้วในแบบเริ่มจากตำแหน่งที่พิมพ์ `1` บน PCB อ้างอิง ที่ปลายสายให้ยึดตัวอักษรบนบอร์ดจริงตามรายการนี้

| ขั้วในแบบ | ปลายสายเรียงตาม pin 1, 2, … |
|---|---|
| **J1 · ESP32-S3 DevKitC-1** | `3V3`, `G`, `5V`, `8`, `9`, `10`, `11`, `14` |
| **J2 · BH1750** | `VCC` ไป `3V3`, `GND` ไป `G`, `SDA` หรือ `DAT` ไป `8`, `SCL` ไป `9`, `ADDR` ไป `G` สำหรับ address `0x23` |
| **J3 · TCS34725** | `VIN` ไป `3V3` ของ DevKitC-1, `GND` ไป `G`, `SDA` ไป `10`, `SCL` ไป `11`, `LED` ไป `G` เฉพาะรุ่นที่ดึงขาลงต่ำเพื่อปิดไฟได้ ขา `INT` และ `3V3` ของ breakout เว้นไว้เมื่อจ่ายเข้าทาง `VIN` |
| **J4 · HC-SR501** | `VCC` ไปแหล่งจ่าย 5.00 V ที่ J5, `OUT` ไป `14`, `GND` ไป `G` |
| **J5 · ไฟ 5 V ภายนอก** | ขา 1 รับ `+5V`, ขา 2 รับขั้ว `−` และต่อถึงกราวด์ร่วม |
| **JP1 · ลิงก์ไฟ DevKitC-1** | ขา 1 จากแหล่งจ่าย J5, ขา 2 ไป DevKitC-1 ขา `5V` ลิงก์เปิดเมื่อจ่ายบอร์ดทาง USB |

สาย J1 ในแบบตรงกับเฮดเดอร์ **J1.1, J1.22, J1.21, J1.12, J1.15, J1.16, J1.17, J1.20** บน DevKitC-1 ตามลำดับ ให้หาขา `3V3` ที่ตำแหน่ง pin 1 ตามรูปบอร์ดของ Espressif แล้วตรวจเลขขาอื่นเทียบกัน [Espressif DevKitC-1 header block](https://docs.espressif.com/projects/esp-idf/en/v5.0.3/esp32s3/hw-reference/esp32s3/user-guide-devkitc-1.html#header-block)

จ่ายไฟ DevKitC-1 ทาง USB โดยเว้น **JP1** เปิดไว้ แล้วจ่าย 5.00 V จาก J5 ให้ PIR เมื่อใช้แหล่ง 5 V ภายนอกเลี้ยงทั้งชุด ให้ถอด USB ก่อนปิด JP1 กราวด์ของแหล่งจ่าย โมดูล และขา `G` ใช้จุดร่วมเดียวกัน [ทางเลือกแหล่งจ่ายของ Espressif](https://docs.espressif.com/projects/esp-idf/en/v5.0.3/esp32s3/hw-reference/esp32s3/user-guide-devkitc-1.html#power-supply-options)

## ทบทวน datasheet, pin 1 และค่าอุปกรณ์

| อุปกรณ์ | จุดที่ตรวจ |
|---|---|
| **ขั้วขันสายบนบอร์ดอ้างอิง** | Phoenix Contact MKDS 1,5 แบบ THT ระยะขา 5.08 มม. รูชุบ Ø1.3 มม. และเครื่องหมาย **1** บนซิลค์ ใช้ P/N 1715721 (2 ขา), 1715734 (3), 1715750 (5), 1715789 (8) [แบบมิติ Phoenix Contact](https://www.phoenixcontact.com/gb/products/1715721/pdf) · [รุ่น 5 ขา](https://www.phoenixcontact.com/de-de/produkte/leiterplattenklemme-mkds-15-5-508-1715750) · [รุ่น 8 ขา](https://www.phoenixcontact.com/en-nl/products/pcb-terminal-block-mkds-15-8-508-1715789) |
| **BH1750** | ROHM ระบุว่าชิป BH1750FVI แพ็กเกจ WSOF6I มี **pin 1 = VCC** และ `ADDR` ระดับต่ำเลือก `0x23` ตัวอย่าง reset ของชิปเปล่าใช้ R1 **1 kΩ**, C1 **1 µF** และแหล่งจ่าย bypass **0.1 µF** ตำแหน่งและค่าดังกล่าวเป็นวงจรอ้างอิงของชิป เฮดเดอร์ของ breakout ให้ยึด `VCC`, `GND`, `SDA/DAT`, `SCL`, `ADDR` ที่พิมพ์บนชิ้นจริง [ROHM BH1750FVI datasheet](https://cdn.velleman.eu/downloads/29/infosheets/bh1750fvi-e_datasheet.pdf) |
| **TCS34725** | ชิป FN-6 มี **pin 1 = VDD** ช่วงทำงาน 2.7–3.6 V วงจรตัวอย่าง Adafruit ใช้ C1 **0.1 µF** และ C2/C3 **10 µF** แบบเซรามิก 0805 ซึ่งไม่มีขั้ว ตัวต้านทาน R1–R4 และ R6 มีค่า **10 kΩ** ส่วน R5 ระบุเป็น TBD ขา `LED` ดึงลงต่ำเพื่อปิดไฟได้ ให้ใช้ breakout ที่รับไฟและ I²C 3.3 V แล้วเทียบชื่อขากับชิ้นจริง [ams OSRAM TCS3472 datasheet](https://look.ams-osram.com/m/7ec5bcc3e40679be/original/TCS3472-DS000390.pdf) · [Adafruit schematic](https://raw.githubusercontent.com/adafruit/Adafruit-TCS34725-Color-Sensor-Breakout-PCB/master/Adafruit%20TCS34725.sch) · [วิธีควบคุม LED](https://learn.adafruit.com/adafruit-color-sensors/assembly-and-wiring) |
| **HC-SR501** | คู่มือระบุไฟเลี้ยง 5 V ขึ้นไปและสัญญาณ `OUT` ระดับ HIGH ประมาณ 3.3 V ให้เทียบ `VCC`, `OUT`, `GND` บนตัวจริงและวัด `OUT` เทียบกับ `GND` ก่อนต่อเข้าขา `14` [HC-SR501 module datasheet](https://www.taydaelectronics.com/datasheets/files/A-4432.pdf) |

แบบบอร์ดอ้างอิงลงเฉพาะขั้วต่อ ใช้ตัวต้านทาน pull-up และตัวเก็บประจุของโมดูลเดิม ค่าในเอกสารอ้างอิงเป็นของรุ่นที่ระบุ ให้ตรวจ BOM หรืออ่านรหัสบน breakout ที่มีจริงก่อนเปลี่ยนชิ้นส่วน ตรวจว่า `SDA` และ `SCL` ของแต่ละบัสถูกดึงขึ้นที่ 3.3 V ถ้าโมดูลจริงมีตัวเก็บประจุอิเล็กโทรไลต์ ให้เทียบแถบขั้วลบกับลายวงจรของโมดูลและคู่มือก่อนเปลี่ยนหรือจ่ายไฟ

## สร้างภาพและตรวจซ้ำ

รันจากโฟลเดอร์นี้

```powershell
rtk proxy npm.cmd ci
rtk proxy npm.cmd run build
rtk proxy npm.cmd run check
rtk proxy npm.cmd run check:netlist
rtk proxy npm.cmd run check:shorts
rtk proxy npm.cmd run export
```

ถ้าการติดตั้ง npm ถูกตั้งให้ข้าม postinstall ให้เตรียม Bun ที่มากับแพ็กเกจด้วย `rtk proxy node node_modules/bun/install.js` ก่อนสั่ง build

`check` ใช้ข้อมูล Circuit JSON ตรวจการต่อสาย แรงดัน ฟุตพรินต์ และ GPIO เทียบกับเฟิร์มแวร์ จากนั้นรัน ERC ของ tscircuit และ DRC ด้านตำแหน่ง ระยะห่างและความต่อเนื่องของลายทองแดง ชุดทดสอบปรับสำเนาข้อมูลให้ `OUT` ของ PIR ไป 5 V และให้แผ่นทองแดง 5 V ชน GND เพื่อยืนยันว่าตัวตรวจจับสองกรณีนี้ได้ `check:shorts` ตรวจ Gerber ทั้งสองชั้นที่ 40 พิกเซล/มม.

เมื่อประกอบจริง ให้ตรวจขั้วและการลัดวงจรตอนปิดไฟก่อน จากนั้นวัด 5 V ที่ `VCC` ของ PIR และ 3.3 V ที่จุดจ่ายของ breakout เปิด Serial Monitor ตรวจ BH1750 ที่ `0x23` และ TCS34725 ที่ `0x29` แล้วรอให้ PIR อุ่นเครื่องก่อนลองเคลื่อนไหวหน้าเซนเซอร์
