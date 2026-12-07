// Analyses a soak JSONL produced by soak.mjs and prints report-ready metrics.
// Run from dashboard/: node scripts/analyze.mjs ../tests/results/soak-XXXX.jsonl
// Latency uses recvCorr (local clock +0.782 s NTP correction); the payload `ts`
// is epoch seconds set by the node (NTP-synced, ntp:1 in gateway telemetry).
import { readFileSync } from "node:fs";

const file = process.argv[2];
const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));

const stats = (a) => {
  if (a.length === 0) return null;
  const s = [...a].sort((x, y) => x - y);
  return {
    n: a.length,
    mean: a.reduce((x, y) => x + y, 0) / a.length,
    min: s[0],
    max: s[s.length - 1],
  };
};
const fmt = (s, d = 1) =>
  s ? `${s.mean.toFixed(d)} / ${s.min.toFixed(d)} / ${s.max.toFixed(d)} (n=${s.n})` : "—";

const msg = (l) => {
  try { return JSON.parse(l.msg); } catch { return null; }
};

// --- 1. end-to-end latency (sensor -> dashboard) -----------------------------
const latTel = [], latHlt = [];
for (const l of lines) {
  const m = msg(l);
  if (!m || typeof m.ts !== "number") continue;
  if (l.topic === "@msg/sdl/sensor/telemetry") latTel.push(l.recvCorr - m.ts * 1000);
  if (l.topic === "@msg/sdl/sensor/health") latHlt.push(l.recvCorr - m.ts * 1000);
}
const latAll = [...latTel, ...latHlt];
console.log(`== Latency sensor -> dashboard (ms), mean/min/max ==`);
console.log(`telemetry: ${fmt(stats(latTel), 0)}`);
console.log(`health:    ${fmt(stats(latHlt), 0)}`);
console.log(`all:       ${fmt(stats(latAll), 0)}`);

// --- 2. packet delivery node -> gateway --------------------------------------
const rxSeq = [];
for (const l of lines) {
  const m = msg(l);
  if (m && l.topic === "@msg/sdl/gw/state" && typeof m.n1_rx === "number") {
    rxSeq.push({ rx: m.n1_rx, seq: m.n1_seq, ts: m.ts });
  }
}
const finalHealth = [...lines]
  .filter((l) => l.topic === "@msg/sdl/sensor/health")
  .map((l) => msg(l))
  .filter(Boolean)
  .pop();
if (finalHealth) {
  const { tx_attempts, tx_acked } = finalHealth;
  console.log(`\n== Delivery node -> gateway ==`);
  console.log(`health counters: tx_acked=${tx_acked} tx_attempts=${tx_attempts} = ${((tx_acked / tx_attempts) * 100).toFixed(2)}%`);
}
if (rxSeq.length > 1) {
  const last = rxSeq[rxSeq.length - 1];
  const first = rxSeq[0];
  console.log(`gw/state window: rx ${first.rx} -> ${last.rx} of seq ${first.seq} -> ${last.seq}`);
  const gaps = rxSeq.filter((s, i) => i > 0 && s.seq - rxSeq[i - 1].seq > 1);
  console.log(`seq jumps seen in window: ${gaps.length} (each = packets skipped between snapshots)`);
}

// --- 3. control loop error ----------------------------------------------------
const errs = [], rows = [];
for (const l of lines) {
  const m = msg(l);
  if (m && l.topic === "@msg/sdl/gw/state" && typeof m.n1_lux === "number" && m.target_lux > 0 && m.n1_age_s < 5) {
    const e = ((m.n1_lux - m.target_lux) / m.target_lux) * 100;
    errs.push(e);
    rows.push({ ts: m.ts, lux: m.n1_lux, target: m.target_lux, pwm: m.pwm, e: e.toFixed(1) });
  }
}
console.log(`\n== Control error (lux - target)/target %, mean/min/max ==`);
console.log(fmt(stats(errs), 2));
const within7 = errs.filter((e) => Math.abs(e) <= 7).length;
console.log(`samples within ±7%: ${within7}/${errs.length}`);
if (rows.length) {
  console.log("sample rows (ts / lux / target / pwm / err%):");
  for (const r of rows.slice(-10)) console.log(`  ${r.ts} / ${r.lux} / ${r.target} / ${r.pwm} / ${r.e}`);
}

// --- 4. lamp power -------------------------------------------------------------
const mW = [];
for (const l of lines) {
  const m = msg(l);
  if (m && l.topic === "@msg/sdl/gw/telemetry" && typeof m.lamp_mW === "number") mW.push(m.lamp_mW);
}
console.log(`\n== lamp_mW (mean/min/max) ==`);
console.log(fmt(stats(mW), 1));

// --- 5. connection events -------------------------------------------------------
console.log(`\n== Events ==`);
for (const l of lines) {
  if (l.topic === "@msg/sdl/alert") console.log(`alert   ${l.recvCorr}: ${l.msg}`);
  if (l.topic === "@msg/sdl/gw/status" || l.topic === "@msg/sdl/sensor/status")
    console.log(`status  ${l.recvCorr}: ${l.topic} = ${l.msg.slice(0, 90)}`);
}
console.log(`\ntotal messages: ${lines.length}`);
const perTopic = {};
for (const l of lines) perTopic[l.topic] = (perTopic[l.topic] ?? 0) + 1;
for (const [t, c] of Object.entries(perTopic)) console.log(`  ${t}: ${c}`);
