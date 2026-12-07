import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { Resvg } from "@resvg/resvg-js"

const pinText = {
  DC_PLUS: "DC+", DC_MINUS: "DC−",
  IN_PLUS: "IN+", IN_MINUS: "IN−", OUT_PLUS: "OUT+", OUT_MINUS: "OUT−",
  OUT_PLUS_5_00V: "OUT+ 5.00V", VIN_PLUS: "VIN+", VIN_MINUS: "VIN−",
  HIGH_PWM: "HIGH/PWM", LOW_SWITCH_NC: "LOW/SWITCH (NC)",
  VIN_3_3V: "VIN (3.3V)", "10_SDA": "10 (SDA)", "9_SCL": "9 (SCL)",
  GPIO15: "15", GPIO16: "16", GPIO17: "17", GPIO18: "18", GPIO4: "4", GPIO2: "2",
}
const dir = "outputs"
mkdirSync(dir, { recursive: true })

// tscircuit selectors use identifier-safe labels. Restore the silkscreen spelling
// in the exported illustration while leaving the checked netlist untouched.
const svg = readFileSync("dist/gateway/schematic.svg", "utf8").replace(
  />([A-Z0-9_]+)</g,
  (match, label) => Object.hasOwn(pinText, label) ? `>${pinText[label]}<` : match,
).replace(/^[\t ]+$/gm, "")
writeFileSync(`${dir}/gateway-schematic.svg`, svg)
writeFileSync(`${dir}/gateway-schematic.png`,
  new Resvg(svg, { fitTo: { mode: "width", value: 2400 } }).render().asPng())
copyFileSync("dist/gateway/pcb.svg", `${dir}/gateway-pcb.svg`)
