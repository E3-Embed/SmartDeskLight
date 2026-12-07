// Clean delivery metrics:
// A) per-minute telemetry continuity: expected = Δseq(telemetry only), received = count
// B) per-minute node ACK counters (tx_acked/tx_attempts deltas) restricted to minutes
//    where gateway was online the whole minute.
import { readFileSync } from "node:fs";

const lines = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));

// gateway online intervals from status retained messages
let online = [];
let last = null;
for (const l of lines) {
  if (l.topic !== "@msg/sdl/gw/status") continue;
  const isOnline = l.msg.includes("online") && !l.msg.includes("offline");
  if (isOnline && last === null) last = l.recvCorr;
  if (!isOnline && last !== null) { online.push([last, l.recvCorr]); last = null; }
}
if (last !== null) online.push([last, lines[lines.length - 1].recvCorr]);
const isOnlineAt = (t) => online.some(([a, b]) => t >= a && t <= b);

// telemetry continuity
const tel = lines
  .filter((l) => l.topic === "@msg/sdl/sensor/telemetry")
  .map((l) => ({ recv: l.recvCorr, ...JSON.parse(l.msg) }));

const perMinute = new Map();
for (let i = 1; i < tel.length; i++) {
  const d = tel[i].seq - tel[i - 1].seq;
  if (d < 0) continue; // reboot boundary
  const minute = Math.floor(tel[i].recv / 60000);
  const b = perMinute.get(minute) ?? { exp: 0, got: 0, online: isOnlineAt(tel[i].recv) };
  b.exp += d; b.got += 1;
  perMinute.set(minute, b);
}
let mExp = 0, mGot = 0, cleanExp = 0, cleanGot = 0, mins = [];
for (const [m, b] of [...perMinute].sort((a, c) => a[0] - c[0])) {
  mExp += b.exp; mGot += b.got;
  if (b.online) { cleanExp += b.exp; cleanGot += b.got; mins.push((b.got / Math.max(b.exp, 1)) * 100); }
}
console.log(`A) MQTT telemetry continuity, whole window: ${mGot}/${mExp} = ${((mGot / mExp) * 100).toFixed(2)}%`);
console.log(`   gateway-online minutes only: ${cleanGot}/${cleanExp} = ${((cleanGot / cleanExp) * 100).toFixed(2)}% over ${mins.length} min`);
if (mins.length) {
  const s = [...mins].sort((a, b) => a - b);
  console.log(`   per-minute rate mean=${(mins.reduce((x, y) => x + y, 0) / mins.length).toFixed(2)}% min=${s[0].toFixed(1)}% max=${s[s.length - 1].toFixed(1)}%`);
}

// ACK counters per minute (health every 2 s)
const hlt = lines
  .filter((l) => l.topic === "@msg/sdl/sensor/health")
  .map((l) => ({ recv: l.recvCorr, ...JSON.parse(l.msg) }));
const runA = new Map();
for (let i = 1; i < hlt.length; i++) {
  const dT = hlt[i].tx_attempts - hlt[i - 1].tx_attempts;
  const dA = hlt[i].tx_acked - hlt[i - 1].tx_acked;
  if (dT < 0 || dA < 0) continue; // reboot boundary
  const minute = Math.floor(hlt[i].recv / 60000);
  const b = runA.get(minute) ?? { a: 0, t: 0, online: isOnlineAt(hlt[i].recv) };
  b.a += dA; b.t += dT;
  runA.set(minute, b);
}
const cleanRuns = [...runA.entries()].filter(([, b]) => b.online && b.t >= 10);
const rRates = cleanRuns.map(([m, b]) => (b.a / b.t) * 100);
const totA = cleanRuns.reduce((x, [, b]) => x + b.a, 0);
const totT = cleanRuns.reduce((x, [, b]) => x + b.t, 0);
console.log(`B) node ACK rate, gateway-online minutes: ${totA}/${totT} = ${((totA / totT) * 100).toFixed(2)}% over ${cleanRuns.length} min`);
if (rRates.length) {
  const s = [...rRates].sort((a, b) => a - b);
  console.log(`   per-minute mean=${(rRates.reduce((x, y) => x + y, 0) / rRates.length).toFixed(2)}% min=${s[0].toFixed(1)}% max=${s[s.length - 1].toFixed(1)}%`);
}
