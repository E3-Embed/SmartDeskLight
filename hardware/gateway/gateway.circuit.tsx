import React from "react"

// Interconnect PCB and schematic. The ports on J1–J13 are wire terminals for
// external modules. Their pin labels name the far end of each wire.
type Pin = readonly [label: string, net: string | null, attributes?: {
  providesPower?: boolean
  providesGround?: boolean
  requiresPower?: boolean
  providesVoltage?: number
  requiresVoltage?: number
  requiredVoltageTolerance?: number
}]
type TerminalProps = {
  name: string
  pins: readonly Pin[]
  sch: readonly [number, number]
  pcb: readonly [number, number]
  section: string
  left?: number
  rotation?: number
}

const pitch = 5.08
const schScaleX = 0.55
const schScaleY = 0.42
const terminalMpn: Record<number, string> = {
  2: "1715721", 3: "1715734", 4: "1715747",
  6: "1710726", 11: "1718977",
}
const powerOut = (volts: number) => ({ providesPower: true, providesVoltage: volts })
const powerIn = (volts: number) => ({
  requiresPower: true, requiresVoltage: volts, requiredVoltageTolerance: 0.05,
})

const netWidths: Record<string, number> = {
  GND: 2.0, V12_IN: 2.0, V5_SERVO: 2.0, V5_BUCK: 1.0, V5_DEVKIT: 1.0,
  V12_SENSED: 0.8, LED_PLUS: 0.8, LED_SW_MINUS: 0.8,
}

function Net({ from, name }: { from: string, name: string }) {
  return <trace from={from} to={`net.${name}`} thickness={netWidths[name] ?? 0.35} />
}

function Terminal({ name, pins, sch, pcb, section, left = pins.length, rotation = 0 }: TerminalProps) {
  const pinNumbers = pins.map((_, index) => index + 1)
  const pinLabels = Object.fromEntries(pins.map(([label], index) => [
    `pin${index + 1}`,
    label.replaceAll("+", "_PLUS").replaceAll("-", "_MINUS")
      .replace(/[^A-Za-z0-9]+/g, "_").replace(/_$/, ""),
  ]))
  const firstX = -pitch * (pins.length - 1) / 2

  return <>
    <connector
      name={name} pinCount={pins.length} manufacturerPartNumber={terminalMpn[pins.length]}
      schX={sch[0] * schScaleX} schY={sch[1] * schScaleY}
      schSectionName={section}
      schWidth={name === "J4_DEVKITC_1" || name === "J9_VL53L0X_0x29" ? 1.8 : undefined}
      pcbX={pcb[0]} pcbY={pcb[1]} pcbRotation={rotation}
      pinLabels={pinLabels}
      pinAttributes={Object.fromEntries(pins.map(([, net, attributes], index) => [
        `pin${index + 1}`,
        net ? { isPassive: true, mustBeConnected: true, ...attributes } : { doNotConnect: true },
      ]))}
      schPinArrangement={{
        leftSide: { direction: "top-to-bottom", pins: pinNumbers.slice(0, left) },
        rightSide: { direction: "top-to-bottom", pins: pinNumbers.slice(left) },
      }}
      footprint={<footprint insertionDirection="from_y_neg">
        {pinNumbers.map(n => <platedhole
          key={n} pcbX={firstX + (n - 1) * pitch} pcbY={0}
          shape="circle" holeDiameter={1.3} outerDiameter={2.8} portHints={[`pin${n}`]}
        />)}
        <silkscreenrect pcbY={-0.3} width={pitch * pins.length} height={9.8} />
        <courtyardrect pcbY={-0.3} width={pitch * pins.length + 2.8} height={10.8} />
        <silkscreentext pcbX={firstX} pcbY={2.45} text="1" fontSize={1.15} />
      </footprint>}
    />
    {pins.map(([, net], index) => net &&
      <Net key={index} from={`.${name} > .pin${index + 1}`} name={net} />)}
  </>
}

const servoPins = (signal: string): readonly Pin[] =>
  [["GND", "GND"], ["VCC 5V", "V5_SERVO", powerIn(5)], ["PWM", signal]]

export default function Gateway() {
  return <board width={144} height={96} layers={2} thickness={1.6}
    minTraceWidth={0.3} defaultTraceWidth={0.35} minTraceToPadEdgeClearance={0.25}>
    <schematictext schX={0} schY={8.6} text="SmartDeskLight · Gateway interconnect" fontSize={0.56} />
    <schematicsection name="power" displayName="A · 12 V and separate 5 V branches" />
    <schematicsection name="controller" displayName="B · Controller and I2C (3.3 V)" />
    <schematicsection name="lamp" displayName="C · 12 V lamp and high-side current sensing" />
    <schematicsection name="actuators" displayName="D · Servo outputs and local controls" />

    <Terminal name="J1_12V_IN" section="power" sch={[-23, 15]} pcb={[-61, 38]} left={0} rotation={180}
      pins={[["DC+", "V12_IN", powerOut(12)], ["DC-", "GND", { providesGround: true }]]} />
    <Terminal name="J2_AA514" section="power" sch={[-12, 15]} pcb={[-42, 38]} left={2} rotation={180}
      pins={[["OUT-", "GND"], ["OUT+ 5.00V", "V5_SERVO", powerOut(5)],
        ["IN-", "GND"], ["IN+", "V12_IN", powerIn(12)]]} />
    <Terminal name="J3_LM2596S" section="power" sch={[0, 15]} pcb={[-18, 38]} left={2} rotation={180}
      pins={[["IN+", "V12_IN", powerIn(12)], ["IN-", "GND"],
        ["OUT+ 5.00V", "V5_BUCK", powerOut(5)], ["OUT-", "GND"]]} />
    <Terminal name="JP1_EXT_5V_OPEN" section="power" sch={[12, 15]} pcb={[1, 38]} left={1} rotation={180}
      pins={[["BUCK", "V5_BUCK"], ["DEVKIT 5V", "V5_DEVKIT"]]} />
    <schematictext schX={8.5} schY={5.25}
      text="Open JP1 when using USB" fontSize={0.3} />

    <Terminal name="J4_DEVKITC_1" section="controller" sch={[-17, 5]} pcb={[39, 38]} left={5} rotation={180}
      pins={[
        ["3V3", "V3V3", powerOut(3.3)], ["G", "GND"], ["5V", "V5_DEVKIT"], ["10 (SDA)", "SDA"],
        ["9 (SCL)", "SCL"], ["GPIO15", "LAMP_PWM"], ["GPIO16", "DIFF_PWM"], ["GPIO17", "CTO_PWM"],
        ["GPIO18", "ND_PWM"], ["GPIO4", "STOP_N"], ["GPIO2", "STATUS"],
      ]} />
    <Terminal name="J5_INA219_0x40" section="controller" sch={[-2, 5]} pcb={[-63, 14]} left={4} rotation={270}
      pins={[["VCC", "V3V3", powerIn(3.3)], ["GND", "GND"], ["SDA", "SDA"], ["SCL", "SCL"],
        ["VIN+", "V12_IN"], ["VIN-", "V12_SENSED"]]} />
    <Terminal name="J9_VL53L0X_0x29" section="controller" sch={[12, 5]} pcb={[63, 8]} left={4} rotation={90}
      pins={[["VIN (3.3V)", "V3V3", powerIn(3.3)], ["GND", "GND"], ["SDA", "SDA"], ["SCL", "SCL"]]} />

    <Terminal name="J6_CM070_POWER" section="lamp" sch={[-24, -5]} pcb={[-63, -16]} left={2} rotation={270}
      pins={[["VIN+", "V12_SENSED"], ["VIN-", "GND"],
        ["OUT+", "LED_PLUS"], ["OUT-", "LED_SW_MINUS"]]} />
    <Terminal name="J14_CM070_CTRL" section="lamp" sch={[-13, -5]} pcb={[-22, -38]}
      pins={[["HIGH/PWM", "LAMP_PWM"], ["GND", "GND"], ["LOW/SWITCH NC", null]]} />
    <Terminal name="J7_LED_12V" section="lamp" sch={[-2, -5]} pcb={[-54, -38]}
      pins={[["LED+", "LED_PLUS"], ["LED-", "LED_SW_MINUS"]]} />
    <Terminal name="J8_LED_12V_OPT" section="lamp" sch={[11, -5]} pcb={[-39, -38]}
      pins={[["LED+", "LED_PLUS"], ["LED-", "LED_SW_MINUS"]]} />

    <Terminal name="J10_M1_DIFFUSION" section="actuators" sch={[-22, -14]} pcb={[-2, -38]}
      pins={servoPins("DIFF_PWM")} />
    <Terminal name="J11_M2_CTO" section="actuators" sch={[-7, -14]} pcb={[20, -39.2]}
      pins={servoPins("CTO_PWM")} />
    <Terminal name="J12_M3_ND" section="actuators" sch={[8, -14]} pcb={[42, -38]}
      pins={servoPins("ND_PWM")} />
    <Terminal name="J13_STOP_NO" section="actuators" sch={[22, -14]} pcb={[63, -14]} rotation={90}
      pins={[["NO", "STOP_N"], ["COM", "GND"]]} />

    <capacitor name="C1" capacitance="1000uF" voltageRating="16V" polarized
      manufacturerPartNumber="EEUFR1C102" schX={-17 * schScaleX} schY={-21 * schScaleY}
      schSectionName="actuators"
      pcbX={-26} pcbY={-23}
      footprint={<footprint>
        <platedhole pcbX={-2.5} shape="circle" holeDiameter={0.9} outerDiameter={2.4}
          portHints={["pin1", "pos"]} />
        <platedhole pcbX={2.5} shape="circle" holeDiameter={0.9} outerDiameter={2.4}
          portHints={["pin2", "neg"]} />
        <silkscreencircle radius={5} />
        <courtyardcircle radius={5.4} />
        <silkscreentext pcbX={-5.9} pcbY={0} text="+" fontSize={1.4} />
      </footprint>} />
    <Net from=".C1 > .pin1" name="V5_SERVO" />
    <Net from=".C1 > .pin2" name="GND" />
    <schematictext schX={-9.35} schY={-10.05}
      text="16 V · optional" fontSize={0.3} />

    <resistor name="R1" resistance={330} manufacturerPartNumber="CFR-25JB-52-330R"
      schX={schScaleX} schY={-21 * schScaleY}
      schSectionName="actuators" pcbX={8} pcbY={-14}
      footprint={<footprint>
        <platedhole pcbX={-3.81} shape="circle" holeDiameter={0.9} outerDiameter={1.8}
          portHints={["pin1"]} />
        <platedhole pcbX={3.81} shape="circle" holeDiameter={0.9} outerDiameter={1.8}
          portHints={["pin2"]} />
        <silkscreenrect width={5.4} height={2.8} />
        <courtyardrect width={10} height={3.6} />
        <silkscreentext pcbX={-3.81} pcbY={1.8} text="1" fontSize={1} />
      </footprint>} />
    <Net from=".R1 > .pin1" name="STATUS" />
    <led name="D1" color="red" manufacturerPartNumber="WP7113ID"
      pinLabels={{ pin1: "cathode", pin2: "anode" }} schX={7 * schScaleX} schY={-21 * schScaleY}
      schSectionName="actuators" pcbX={25} pcbY={-14}
      footprint={<footprint>
        <platedhole pcbX={-1.27} shape="circle" holeDiameter={0.9} outerDiameter={1.8}
          portHints={["pin2", "anode"]} />
        <platedhole pcbX={1.27} shape="circle" holeDiameter={0.9} outerDiameter={1.8}
          portHints={["pin1", "cathode"]} />
        <silkscreencircle radius={2.95} />
        <courtyardcircle radius={3.3} />
        <silkscreentext pcbX={4.1} text="K" fontSize={1.2} />
      </footprint>} />
    <trace name="STATUS_ANODE" from=".R1 > .pin2" to=".D1 > .anode" thickness={0.35} />
    <Net from=".D1 > .cathode" name="GND" />
  </board>
}
