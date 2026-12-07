import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import {
  checkPadPadClearance,
  runAllNetlistChecks,
  runAllPinSpecificationChecks,
  runAllPlacementChecks,
  runAllRoutingChecks,
} from "@tscircuit/checks"

const circuit = JSON.parse(readFileSync(process.argv[2] ?? "dist/gateway/circuit.json", "utf8"))
const select = (json, type) => json.filter(element => element.type === type)
const shortRef = name => name.split("_")[0]

// Independent wire list. Terminal pin numbering is local to the interconnect.
const expected = {
  V12_IN: "J1.1 J2.4 J3.1 J5.5",
  GND: "C1.2 D1.1 J1.2 J2.1 J2.3 J3.2 J3.4 J4.2 J5.2 J6.2 J9.2 J10.1 J11.1 J12.1 J13.2 J14.2",
  V5_SERVO: "C1.1 J2.2 J10.2 J11.2 J12.2",
  V5_BUCK: "J3.3 JP1.1",
  V5_DEVKIT: "J4.3 JP1.2",
  V3V3: "J4.1 J5.1 J9.1",
  SDA: "J4.4 J5.3 J9.3",
  SCL: "J4.5 J5.4 J9.4",
  V12_SENSED: "J5.6 J6.1",
  LED_PLUS: "J6.3 J7.1 J8.1",
  LED_SW_MINUS: "J6.4 J7.2 J8.2",
  LAMP_PWM: "J4.6 J14.1",
  DIFF_PWM: "J4.7 J10.3",
  CTO_PWM: "J4.8 J11.3",
  ND_PWM: "J4.9 J12.3",
  STOP_N: "J4.10 J13.1",
  STATUS: "J4.11 R1.1",
  STATUS_ANODE: "D1.2 R1.2",
}

function checkWireList(json) {
  const components = select(json, "source_component")
  const refs = new Map(components.map(c => [c.source_component_id, shortRef(c.name)]))
  const ports = select(json, "source_port")
  const labels = new Map(ports.map(p =>
    [p.source_port_id, `${refs.get(p.source_component_id)}.${p.pin_number}`]))
  const netNames = new Map(select(json, "source_net").map(n => [n.source_net_id, n.name]))
  const byNet = new Map()
  const used = new Set()

  for (const trace of select(json, "source_trace")) {
    assert(trace.connected_source_net_ids.length <= 1, "A trace joins two named nets")
    const net = trace.connected_source_net_ids.length
      ? netNames.get(trace.connected_source_net_ids[0])
      : trace.name
    assert(Object.hasOwn(expected, net), `Unexpected net or trace ${net}`)
    const members = byNet.get(net) ?? []
    for (const portId of trace.connected_source_port_ids) {
      const label = labels.get(portId)
      assert(label && !used.has(label), `Invalid or multiply connected port ${label}`)
      members.push(label)
      used.add(label)
    }
    byNet.set(net, members)
  }
  for (const [name, members] of Object.entries(expected)) {
    assert.deepEqual(byNet.get(name)?.sort(), members.split(" ").sort(), `Wrong connections on ${name}`)
  }
  assert.deepEqual([...labels.values()].filter(label => !used.has(label)), ["J14.3"])
  assert(ports.find(p => labels.get(p.source_port_id) === "J14.3").do_not_connect)
  return { components, ports, labels }
}

const { components, ports, labels } = checkWireList(circuit)
const byName = Object.fromEntries(components.map(c => [c.name, c]))
assert.equal(byName.R1.resistance, 330)
assert.equal(byName.R1.manufacturer_part_number, "CFR-25JB-52-330R")
assert.equal(byName.C1.capacitance, 0.001)
assert.equal(byName.C1.manufacturer_part_number, "EEUFR1C102")
assert.equal(byName.C1.are_pins_interchangeable, false)
assert.equal(byName.D1.manufacturer_part_number, "WP7113ID")
assert(ports.find(p => labels.get(p.source_port_id) === "C1.1").port_hints.includes("pos"))
assert(ports.find(p => labels.get(p.source_port_id) === "C1.2").port_hints.includes("neg"))
assert.equal(ports.find(p => labels.get(p.source_port_id) === "D1.1").name, "cathode")
assert.equal(ports.find(p => labels.get(p.source_port_id) === "D1.2").name, "anode")

const pcbPorts = new Map(select(circuit, "pcb_port").map(p => [p.pcb_port_id, p.source_port_id]))
const holes = select(circuit, "pcb_plated_hole")
const byPin = new Map(holes.map(h => [labels.get(pcbPorts.get(h.pcb_port_id)), h]))
const terminalMpns = { 2: "1715721", 3: "1715734", 4: "1715747", 6: "1710726", 11: "1718977" }
const packages = {
  C1: [2, 0.9, 5],
  R1: [2, 0.9, 7.62],
  D1: [2, 0.9, 2.54],
}
for (const part of components) {
  const ref = shortRef(part.name)
  const [count, drill, pitch] = packages[ref] ?? [part.pin_count, 1.3, 5.08]
  if (ref.startsWith("J")) assert.equal(part.manufacturer_part_number, terminalMpns[count])
  let previous
  for (let n = 1; n <= count; n++) {
    const pad = byPin.get(`${ref}.${n}`)
    assert(pad, `Missing PCB pad ${ref}.${n}`)
    assert.equal(pad.hole_diameter, drill, `Wrong drill on ${ref}.${n}`)
    assert(pad.outer_diameter - drill >= 0.6, `Insufficient annular ring on ${ref}.${n}`)
    if (previous) {
      assert(Math.abs(Math.hypot(pad.x - previous.x, pad.y - previous.y) - pitch) < 0.001,
        `Wrong pin pitch on ${ref}`)
    }
    previous = pad
  }
}

const erc = [...await runAllNetlistChecks(circuit), ...await runAllPinSpecificationChecks(circuit)]
const drc = [...await runAllPlacementChecks(circuit), ...await runAllRoutingChecks(circuit)]
const traces = select(circuit, "pcb_trace")
assert(traces.length > 0, "DRC requires routed copper")

// Verify both checks detect a real regression in the generated data.
const reversed = structuredClone(circuit)
const capPositive = ports.find(p => labels.get(p.source_port_id) === "C1.1").source_port_id
const capNegative = ports.find(p => labels.get(p.source_port_id) === "C1.2").source_port_id
for (const trace of select(reversed, "source_trace")) {
  trace.connected_source_port_ids = trace.connected_source_port_ids.map(
    id => id === capPositive ? capNegative : id === capNegative ? capPositive : id,
  )
}
assert.throws(() => checkWireList(reversed), /Wrong connections on/)
const shorted = structuredClone(circuit)
const clonePads = select(shorted, "pcb_plated_hole")
const pad1 = clonePads.find(p => p.pcb_plated_hole_id === byPin.get("J1.1").pcb_plated_hole_id)
const pad2 = clonePads.find(p => p.pcb_plated_hole_id === byPin.get("J1.2").pcb_plated_hole_id)
Object.assign(pad2, { x: pad1.x, y: pad1.y })
assert(checkPadPadClearance(shorted, { minClearance: 0.25 }).length > 0)

const report = {
  erc,
  drc,
  checked: { components: components.length, platedHoles: holes.length, routedTraces: traces.length },
  negativeTests: { reversedC1: "caught", shorted12VToGround: "caught" },
}
if (process.argv[3]) {
  mkdirSync(dirname(process.argv[3]), { recursive: true })
  writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + "\n")
}
console.log(JSON.stringify(report, null, 2))
if ([...erc, ...drc].some(result => result.type.endsWith("_error"))) process.exitCode = 1
