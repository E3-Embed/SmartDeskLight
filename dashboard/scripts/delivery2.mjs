// Delivery from the receiver's counter: per gw/state pair, delivery = Δn1_rx / Δn1_seq.
// Excludes pairs spanning gateway outages or node reboots (Δseq > 120 or negative).
import { readFileSync } from "node:fs";

const lines = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
const states = lines
  .filter((l) => l.topic === "@msg/sdl/gw/state")
  .map((l) => { try { return JSON.parse(l.msg); } catch { return null; } })
  .filter((m) => m && typeof m.n1_rx === "number" && typeof m.n1_seq === "number");

const rates = [];
let totalRx = 0, totalSeq = 0;
for (let i = 1; i < states.length; i++) {
  const dSeq = states[i].n1_seq - states[i - 1].n1_seq;
  const dRx = states[i].n1_rx - states[i - 1].n1_rx;
  if (dSeq <= 0 || dSeq > 120 || dRx < 0 || dRx > dSeq) continue;
  rates.push({ r: (dRx / dSeq) * 100, dSeq, dRx, dt: states[i].ts - states[i - 1].ts });
  totalRx += dRx; totalSeq += dSeq;
}
const s = [...rates].map((x) => x.r).sort((a, b) => a - b);
const pct100 = rates.filter((x) => x.r >= 99.99).length;
console.log(`pairs=${rates.length} packets=${totalSeq} received=${totalRx} overall=${((totalRx / totalSeq) * 100).toFixed(2)}%`);
console.log(`perfect pairs (100%): ${pct100}/${rates.length}`);
if (rates.length) console.log(`per-pair rate mean=${(rates.reduce((x, y) => x + y.r, 0) / rates.length).toFixed(2)}% min=${s[0].toFixed(1)}% max=${s[s.length - 1].toFixed(1)}%`);
const bad = rates.filter((x) => x.r < 99.9);
console.log(`pairs below 100%: ${bad.length}`);
for (const b of bad.slice(0, 15)) console.log(`  lost ${b.dSeq - b.dRx}/${b.dSeq} over ${b.dt}s (rate ${b.r.toFixed(0)}%)`);
