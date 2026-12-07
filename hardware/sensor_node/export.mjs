import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { Resvg } from "@resvg/resvg-js"

const pinText = {
  DC_PLUS: "DC+", DC_MINUS: "DC−",
  GPIO8: "8", GPIO9: "9", GPIO10: "10", GPIO11: "11", GPIO14: "14",
  SDA_DAT: "SDA/DAT", LED_OPT: "LED (optional)",
}
const svg = readFileSync("dist/sensor/schematic.svg", "utf8").replace(
  />([A-Z0-9_]+)</g,
  (match, label) => Object.hasOwn(pinText, label) ? `>${pinText[label]}<` : match,
).replace(/^[\t ]+$/gm, "")
mkdirSync("outputs", { recursive: true })
writeFileSync("outputs/sensor-schematic.svg", svg)
writeFileSync("outputs/sensor-schematic.png",
  new Resvg(svg, { fitTo: { mode: "width", value: 2400 } }).render().asPng())
copyFileSync("dist/sensor/pcb.svg", "outputs/sensor-pcb.svg")
