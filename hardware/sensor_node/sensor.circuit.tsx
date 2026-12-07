import React from "react"

type Pin = readonly [label: string, net: string, attributes?: {
  providesPower?: boolean
  providesGround?: boolean
  providesVoltage?: number
  requiresPower?: boolean
  requiresVoltage?: number
  requiredVoltageTolerance?: number
  isInput?: boolean
  isOutput?: boolean
}]
type TerminalProps = {
  name: string
  pins: readonly Pin[]
  sch: readonly [number, number]
  pcb: readonly [number, number]
  rotation: number
  left?: number
}

const pitch = 5.08
const terminalMpn: Record<number, string> = {
  2: "1715721", 3: "1715734", 5: "1715750", 8: "1715789",
}
const powerOut = (volts: number) => ({ providesPower: true, providesVoltage: volts })
const powerIn = (volts: number) => ({
  requiresPower: true, requiresVoltage: volts, requiredVoltageTolerance: 0.05,
})
const netWidths: Record<string, number> = { GND: 0.85, V3V3: 0.5, V5_REG: 0.85, V5_DEVKIT: 0.65 }

// The carrier has wire terminals. Their labels refer to the actual module pins,
// not the physical pin order of a particular breakout board.
function Terminal({ name, pins, sch, pcb, rotation, left = pins.length }: TerminalProps) {
  const numbers = pins.map((_, index) => index + 1)
  const firstX = -pitch * (pins.length - 1) / 2
  return <>
    <connector name={name} pinCount={pins.length}
      manufacturerPartNumber={terminalMpn[pins.length]}
      schX={sch[0]} schY={sch[1]}
      schWidth={pins.length === 5 ? 1.7 : undefined}
      pcbX={pcb[0]} pcbY={pcb[1]} pcbRotation={rotation}
      pinLabels={Object.fromEntries(pins.map(([label], index) => [`pin${index + 1}`, label]))}
      pinAttributes={Object.fromEntries(pins.map(([, , attributes], index) => [
        `pin${index + 1}`, { isPassive: true, mustBeConnected: true, ...attributes },
      ]))}
      schPinArrangement={{
        leftSide: { direction: "top-to-bottom", pins: numbers.slice(0, left) },
        rightSide: { direction: "top-to-bottom", pins: numbers.slice(left) },
      }}
      footprint={<footprint insertionDirection="from_y_neg">
        {numbers.map(n => <platedhole key={n} pcbX={firstX + (n - 1) * pitch} pcbY={0}
          shape="circle" holeDiameter={1.3} outerDiameter={2.8} portHints={[`pin${n}`]} />)}
        <silkscreenrect pcbY={-0.3} width={pitch * pins.length} height={9.8} />
        <courtyardrect pcbY={-0.3} width={pitch * pins.length + 2.8} height={10.8} />
        <silkscreentext pcbX={firstX} pcbY={2.45} text="1" fontSize={1.15} />
      </footprint>}
    />
    {pins.map(([, net], index) => <React.Fragment key={index}>
      <trace from={`.${name} > .pin${index + 1}`} to={`net.${net}`}
        thickness={netWidths[net] ?? 0.35} />
    </React.Fragment>)}
  </>
}

export default function SensorNode() {
  return <board width={78} height={58} layers={2} thickness={1.6}
    minTraceWidth={0.3} defaultTraceWidth={0.35} minTraceToPadEdgeClearance={0.30}>
    <schematictext schX={0} schY={6.7} text="SmartDeskLight · Sensor Node interconnect" fontSize={0.48} />

    <Terminal name="J5_REGULATED_5V" sch={[-6.2, 4.3]} pcb={[-27, 21]} rotation={180} left={0}
      pins={[["DC_PLUS", "V5_REG", powerOut(5)], ["DC_MINUS", "GND", { providesGround: true }]]} />
    <Terminal name="JP1_EXT_5V_OPEN" sch={[3.8, 4.3]} pcb={[-28, 2.2]} rotation={270} left={1}
      pins={[["REG_5V", "V5_REG"], ["DEVKIT_5V", "V5_DEVKIT"]]} />
    <schematictext schX={3.8} schY={2.95} text="Open JP1 when using USB" fontSize={0.25} />

    <Terminal name="J1_DEVKITC_1" sch={[0, 1.0]} pcb={[4, 21]} rotation={180} left={3}
      pins={[
        ["3V3", "V3V3", powerOut(3.3)], ["G", "GND"], ["5V", "V5_DEVKIT"],
        ["GPIO8", "LUX_SDA"], ["GPIO9", "LUX_SCL"], ["GPIO10", "COLOR_SDA"],
        ["GPIO11", "COLOR_SCL"], ["GPIO14", "PIR_OUT", { isInput: true }],
      ]} />

    <Terminal name="J2_BH1750_0x23" sch={[-7.4, -3.7]} pcb={[-21, -20]} rotation={0}
      pins={[["VCC", "V3V3", powerIn(3.3)], ["GND", "GND"], ["SDA_DAT", "LUX_SDA"],
        ["SCL", "LUX_SCL"], ["ADDR", "GND"]]} />
    <Terminal name="J3_TCS34725_0x29" sch={[0.7, -3.7]} pcb={[11, -20]} rotation={0}
      pins={[["VIN", "V3V3", powerIn(3.3)], ["GND", "GND"], ["SDA", "COLOR_SDA"],
        ["SCL", "COLOR_SCL"], ["LED_OPT", "GND"]]} />
    <Terminal name="J4_HC_SR501" sch={[8.9, -3.7]} pcb={[29, 0]} rotation={90}
      pins={[["VCC", "V5_REG", powerIn(5)], ["OUT", "PIR_OUT", { isOutput: true }], ["GND", "GND"]]} />

    <schematictext schX={-7.0} schY={-5.1} text="ADDR low selects 0x23" fontSize={0.25} />
    <schematictext schX={0.7} schY={-5.1} text="LED to GND only on compatible breakout" fontSize={0.25} />
    <schematictext schX={0.7} schY={-5.6} text="TCS34725 INT and 3V3 left open" fontSize={0.25} />
    <schematictext schX={8.9} schY={-5.1} text="VCC 5 V · OUT nominal 3.3 V" fontSize={0.25} />
  </board>
}
