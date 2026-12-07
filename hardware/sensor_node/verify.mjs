import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import {
  checkPadPadClearance,
  runAllNetlistChecks,
  runAllPinSpecificationChecks,
  runAllPlacementChecks,
  runAllRoutingChecks,
} from "@tscircuit/checks"

const circuit = JSON.parse(readFileSync("dist/sensor/circuit.json", "utf8"))
const select = (data, type) => data.filter(element => element.type === type)
const ref = name => name.split("_")[0]
const pinMap = {
  V3V3: "J1.1 J2.1 J3.1",
  GND: "J1.2 J2.2 J2.5 J3.2 J3.5 J4.3 J5.2",
  V5_REG: "J4.1 J5.1 JP1.1",
  V5_DEVKIT: "J1.3 JP1.2",
  LUX_SDA: "J1.4 J2.3",
  LUX_SCL: "J1.5 J2.4",
  COLOR_SDA: "J1.6 J3.3",
  COLOR_SCL: "J1.7 J3.4",
  PIR_OUT: "J1.8 J4.2",
}

const parts = select(circuit, "source_component")
const partRefs = new Map(parts.map(part => [part.source_component_id, ref(part.name)]))
const ports = select(circuit, "source_port")
const portRef = port => `${partRefs.get(port.source_component_id)}.${port.pin_number}`
const portsById = new Map(ports.map(port => [port.source_port_id, port]))
const portsByRef = new Map(ports.map(port => [portRef(port), port]))
const netNames = new Map(select(circuit, "source_net").map(net => [net.source_net_id, net.name]))

function checkWiring(data) {
  const actual = new Map()
  const seen = new Set()
  for (const trace of select(data, "source_trace")) {
    assert.equal(trace.connected_source_net_ids.length, 1, "Trace must belong to one net")
    const name = netNames.get(trace.connected_source_net_ids[0])
    assert(Object.hasOwn(pinMap, name), `Unexpected electrical net: ${name}`)
    const pins = actual.get(name) ?? []
    for (const id of trace.connected_source_port_ids) {
      assert(portsById.has(id) && !seen.has(id), `Unknown or duplicated source port: ${id}`)
      pins.push(portRef(portsById.get(id)))
      seen.add(id)
    }
    actual.set(name, pins)
  }
  for (const [name, pins] of Object.entries(pinMap)) {
    assert.deepEqual(actual.get(name)?.sort(), pins.split(" ").sort(), `Wrong connections on ${name}`)
  }
  assert.equal(seen.size, ports.length, "All carrier terminals must be accounted for")
}

checkWiring(circuit)
assert.equal(portsByRef.get("J1.1").provides_voltage, 3.3)
assert.equal(portsByRef.get("J5.1").provides_voltage, 5)
assert.equal(portsByRef.get("J4.1").requires_voltage, 5)

// Check the controller's schematic aliases against the checked-out firmware.
const firmware = readFileSync(new URL("../../firmware/sensor_node/include/node_config.h", import.meta.url), "utf8")
const firmwarePins = {
  "J1.4": "kPinSda", "J1.5": "kPinScl", "J1.6": "kPinTcsSda",
  "J1.7": "kPinTcsScl", "J1.8": "kPinPir",
}
for (const [pin, constant] of Object.entries(firmwarePins)) {
  const gpio = firmware.match(new RegExp(`\\b${constant}\\s*=\\s*(\\d+)`))?.[1]
  assert(gpio, `Missing firmware constant ${constant}`)
  assert.equal(portsByRef.get(pin).name, `GPIO${gpio}`, `Schematic mismatch at ${constant}`)
}

// Per-module passives are outside the interconnect. Require an explicit review
// before adding any component other than these documented wire terminals.
const terminalPackages = { J1: [8, "1715789"], J2: [5, "1715750"], J3: [5, "1715750"],
  J4: [3, "1715734"], J5: [2, "1715721"], JP1: [2, "1715721"] }
assert.equal(parts.length, Object.keys(terminalPackages).length)
const pcbPorts = new Map(select(circuit, "pcb_port").map(port => [port.pcb_port_id, port.source_port_id]))
const holes = select(circuit, "pcb_plated_hole")
const byPin = new Map(holes.map(hole => [portRef(portsById.get(pcbPorts.get(hole.pcb_port_id))), hole]))
const marks = select(circuit, "pcb_silkscreen_text").filter(item => item.text === "1")
assert.equal(marks.length, parts.length)
assert.equal(holes.length, ports.length)
for (const part of parts) {
  const name = ref(part.name)
  const [count, mpn] = terminalPackages[name]
  assert.equal(part.ftype, "simple_connector")
  assert.equal(part.manufacturer_part_number, mpn)
  assert.equal(part.pin_count, count)
  let previous
  for (let pin = 1; pin <= count; pin++) {
    const pad = byPin.get(`${name}.${pin}`)
    assert(pad, `Missing plated pad ${name}.${pin}`)
    assert.equal(pad.hole_diameter, 1.3)
    assert.equal(pad.outer_diameter, 2.8)
    if (previous) {
      assert(Math.abs(Math.hypot(pad.x - previous.x, pad.y - previous.y) - 5.08) < 0.001)
    } else {
      assert(marks.some(mark => mark.pcb_component_id === pad.pcb_component_id),
        `Missing physical pin 1 mark on ${name}`)
    }
    previous = pad
  }
}

const erc = [...await runAllNetlistChecks(circuit), ...await runAllPinSpecificationChecks(circuit)]
const drc = [...await runAllPlacementChecks(circuit), ...await runAllRoutingChecks(circuit)]
const routedTraces = select(circuit, "pcb_trace").length
assert(routedTraces > 0, "DRC requires routed copper")

const miswiredPir = structuredClone(circuit)
const outId = portsByRef.get("J4.2").source_port_id
const fiveVoltNetId = [...netNames].find(([, name]) => name === "V5_REG")[0]
select(miswiredPir, "source_trace").find(trace =>
  trace.connected_source_port_ids.includes(outId)).connected_source_net_ids = [fiveVoltNetId]
assert.throws(() => checkWiring(miswiredPir), /Wrong connections on/)

const shorted = structuredClone(circuit)
const findSupplyPad = (pin) => select(shorted, "pcb_plated_hole").find(hole =>
  hole.pcb_plated_hole_id === byPin.get(pin).pcb_plated_hole_id)
const plus = findSupplyPad("J5.1")
Object.assign(findSupplyPad("J5.2"), { x: plus.x, y: plus.y })
assert(checkPadPadClearance(shorted, { minClearance: 0.25 }).length > 0)

const report = {
  erc,
  drc,
  checked: { terminals: parts.length, platedHoles: holes.length, routedTraces, firmwareGpio: 5 },
  negativeTests: { pirOutConnectedTo5V: "caught", shorted5VToGround: "caught" },
}
mkdirSync("outputs", { recursive: true })
writeFileSync("outputs/checks.json", JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report, null, 2))
if ([...erc, ...drc].some(result => result.type.endsWith("_error"))) process.exitCode = 1
