// Soak logger: records every MQTT message for T minutes (default 30).
// Run from dashboard/: node --env-file=.env.local scripts/soak.mjs [minutes]
// Output: ../../tests/results/soak-<ts>.jsonl
// recv = local epoch ms (uncorrected), recvCorr = +NTP_OFFSET_MS (local clock is
// behind NTP by 0.782 s measured via w32tm, 2026-12-07).
import mqtt from "mqtt";
import { createWriteStream } from "node:fs";

const OFFSET_MS = 782;
const minutes = Number(process.argv[2] ?? 30);
const outPath = `../tests/results/soak-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16)}.jsonl`;
const stream = createWriteStream(outPath, { flags: "w" });

const client = mqtt.connect(process.env.MQTT_URL, {
  clientId: `sdl-soak-${process.pid}`,
  username: process.env.MQTT_USERNAME,
  password: process.env.MQTT_PASSWORD,
  keepalive: 20,
  clean: true,
  reconnectPeriod: 5000,
  connectTimeout: 8000,
  rejectUnauthorized: process.env.MQTT_TLS_INSECURE !== "1",
});

client.on("connect", () => {
  client.subscribe("@msg/sdl/#", { qos: 1 }, (e) => {
    if (e) { console.error("subscribe failed:", e.message); process.exit(1); }
    console.log(`${new Date().toISOString()} connected+subscribed, logging for ${minutes} min -> ${outPath}`);
  });
});
client.on("reconnect", () => console.log(`${new Date().toISOString()} reconnecting...`));
client.on("close", () => console.log(`${new Date().toISOString()} closed`));
client.on("error", (e) => console.error(`mqtt error: ${e.message}`));

client.on("message", (topic, payload) => {
  const recv = Date.now();
  const line = JSON.stringify({ recv, recvCorr: recv + OFFSET_MS, topic, msg: payload.toString() });
  stream.write(line + "\n");
});

const started = Date.now();
const timer = setInterval(() => {
  const left = minutes * 60_000 - (Date.now() - started);
  if (left % 300_000 < 1100) console.log(`${new Date().toISOString()} remaining ${Math.round(left / 60000)} min`);
}, 1000);

setTimeout(() => {
  console.log(`${new Date().toISOString()} soak window complete`);
  clearInterval(timer);
  client.end(true);
  stream.end(() => process.exit(0));
}, minutes * 60_000);
