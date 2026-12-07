import mqtt, { type MqttClient } from "mqtt";
import {
  type CommandPayload,
  drainServerCommands,
  enqueueServerCommand,
  peekServerCommandSummary,
  type QueuedCommandsSummary,
  requeueServerCommands,
  serverCommandBuffer,
} from "../command-buffer";
import type { AiCommand } from "../ai";
import type { FilterCommand } from "../filters";
import { applyMessage, setLink, setQueuedCommands, snapshot as readSnapshot } from "../store";
import { TOPIC_CMD, TOPIC_WILDCARD } from "../topics";

const MQTT_FLUSH_SETTLE_MS = 400;
const MQTT_FLUSH_STEP_MS = 120;

interface MqttGlobal {
  __sdlMqttClient?: MqttClient;
  __sdlMqttStarted?: boolean;
  __sdlMqttFlushTimer?: ReturnType<typeof setTimeout>;
  __sdlMqttFlushing?: boolean;
}

const globalRef = globalThis as unknown as MqttGlobal;

function clearFlushTimer() {
  if (globalRef.__sdlMqttFlushTimer) {
    clearTimeout(globalRef.__sdlMqttFlushTimer);
    globalRef.__sdlMqttFlushTimer = undefined;
  }
}

export function isMqttLampReady(): boolean {
  const client = globalRef.__sdlMqttClient;
  if (!client || !client.connected) return false;
  const state = readSnapshot();
  if (state.status === "offline") return false;
  return state.status === "online" || state.gateway != null || state.snapshot != null;
}

async function flushMqttBuffer(): Promise<void> {
  if (globalRef.__sdlMqttFlushing || !isMqttLampReady()) return;
  const payloads = drainServerCommands();
  if (payloads.length === 0) {
    setQueuedCommands(peekServerCommandSummary());
    return;
  }

  globalRef.__sdlMqttFlushing = true;
  try {
    for (let i = 0; i < payloads.length; i++) {
      const client = globalRef.__sdlMqttClient;
      if (!client || !isMqttLampReady()) {
        requeueServerCommands(payloads.slice(i));
        return;
      }
      client.publish(TOPIC_CMD, JSON.stringify(payloads[i]), { qos: 1 });
      if (i < payloads.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, MQTT_FLUSH_STEP_MS));
      }
    }
  } finally {
    globalRef.__sdlMqttFlushing = false;
    setQueuedCommands(peekServerCommandSummary());
    if (isMqttLampReady() && !serverCommandBuffer().isEmpty()) {
      scheduleMqttFlush(250);
    }
  }
}

function scheduleMqttFlush(delayMs = MQTT_FLUSH_SETTLE_MS) {
  if (globalRef.__sdlMqttFlushTimer || globalRef.__sdlMqttFlushing) return;
  if (serverCommandBuffer().isEmpty()) return;
  globalRef.__sdlMqttFlushTimer = setTimeout(() => {
    globalRef.__sdlMqttFlushTimer = undefined;
    void flushMqttBuffer();
  }, delayMs);
}

export function startMqtt(): void {
  if (globalRef.__sdlMqttStarted) return;
  globalRef.__sdlMqttStarted = true;

  const url = process.env.MQTT_URL ?? "mqtts://85.211.247.199.nip.io:8883";
  const username = process.env.MQTT_USERNAME;
  const password = process.env.MQTT_PASSWORD;
  const clientId = process.env.MQTT_CLIENT_ID ?? "sdl-dashboard";

  if (!username) {
    setLink("error", "ยังไม่ได้ตั้ง MQTT_USERNAME ใน .env.local — ใช้ mock ไปก่อน");
    return;
  }

  setLink("connecting");

  const client = mqtt.connect(url, {
    clientId,
    username,
    password,
    keepalive: 30,
    clean: true,
    queueQoSZero: false,  // Bench commands expire on disconnect.
    reconnectPeriod: 3000,
    connectTimeout: 8000,
    // The broker uses a Let's Encrypt certificate for a nip.io host; set
    // MQTT_TLS_INSECURE=1 only for a self-signed deployment.
    rejectUnauthorized: process.env.MQTT_TLS_INSECURE !== "1",
  });
  globalRef.__sdlMqttClient = client;

  client.on("connect", () => {
    setLink("online");
    client.subscribe(TOPIC_WILDCARD, { qos: 1 }, (error) => {
      if (error) {
        setLink("error", `subscribe ไม่สำเร็จ: ${error.message}`);
        return;
      }
      if (isMqttLampReady()) scheduleMqttFlush(MQTT_FLUSH_SETTLE_MS);
    });
  });

  client.on("message", (topic, payload) => {
    applyMessage(topic, payload.toString());
    if (isMqttLampReady() && !serverCommandBuffer().isEmpty()) {
      scheduleMqttFlush(MQTT_FLUSH_SETTLE_MS);
    }
  });

  client.on("reconnect", () => {
    clearFlushTimer();
    setLink("connecting");
  });
  client.on("close", () => {
    clearFlushTimer();
    if (globalRef.__sdlMqttClient) setLink("offline", "การเชื่อมต่อ broker ขาด");
  });
  client.on("error", (error) => {
    clearFlushTimer();
    setLink("error", error.message);
  });
}

export function sendOrBufferMqttCmd(command: CommandPayload): {
  queued: boolean;
  queue: QueuedCommandsSummary;
} {
  const client = globalRef.__sdlMqttClient;
  if (
    client &&
    isMqttLampReady() &&
    serverCommandBuffer().isEmpty() &&
    !globalRef.__sdlMqttFlushing
  ) {
    client.publish(TOPIC_CMD, JSON.stringify(command), { qos: 1 });
    return { queued: false, queue: peekServerCommandSummary() };
  }

  const queue = enqueueServerCommand(command);
  setQueuedCommands(queue);
  if (isMqttLampReady()) {
    scheduleMqttFlush(MQTT_FLUSH_SETTLE_MS);
  }
  return { queued: true, queue };
}

export async function publishFilterCmd(command: FilterCommand): Promise<boolean> {
  const client = globalRef.__sdlMqttClient;
  if (!client || !isMqttLampReady()) return false;
  try {
    await client.publishAsync(TOPIC_CMD, JSON.stringify(command), { qos: 0 });
    return true;
  } catch {
    return false;
  }
}

export async function publishDirectCmd(command: AiCommand): Promise<boolean> {
  const client = globalRef.__sdlMqttClient;
  if (!client || !isMqttLampReady()) return false;
  try {
    await client.publishAsync(TOPIC_CMD, JSON.stringify(command), { qos: 1 });
    return true;
  } catch {
    return false;
  }
}
