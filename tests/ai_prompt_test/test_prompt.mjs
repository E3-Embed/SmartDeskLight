#!/usr/bin/env node
// Live OpenAI-compatible / OpenRouter prompt test mirroring firmware/gateway/src/ai_client.cpp.
// Usage:
//   $env:LLM_API_KEY = "sk-or-v1-..."
//   node tests/ai_prompt_test/test_prompt.mjs [--model <id>] [--effort none|low|medium] [--max-tokens 300] [--scenario <id>]

const DEFAULT_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";

const SYSTEM_PROMPT =
  "You control a smart desk lamp for a university student. It has three physical filters " +
  "that can each be in or out of the light path: diffuser (less glare), ND (dimmer / glare " +
  "shield), warm/CTO (less blue light). The gateway fine-tunes brightness with PWM to reach " +
  "target_lux multiplied by the user's saved brightness_pref_pct for this activity. " +
  "Recommend the lighting for the situation below. Keep target_lux between 200 and 750 and " +
  "target_cct between 2700 and 6500. Keep target_lux independent of brightness_pref_pct so " +
  "the gateway does not double-count preference; use feedback history (newest first) to adapt " +
  "filters and glare control. The gateway enforces the warm filter from 20:00 to 06:00, and " +
  "you may enable warm earlier when ambient light is cool or eye comfort benefits. Reply with " +
  "JSON only: {\"target_lux\": int, \"target_cct\": int, \"filters\": [diffuser, nd, warm] as " +
  "0 or 1, \"reason\": \"concise explanation under 70 chars\"}.";

const SCENARIOS = [
  {
    id: "day-reading",
    label: "Daytime reading startup",
    situation: {
      activity: "reading",
      trigger: "startup",
      hour: 14,
      minute: 15,
      time_synced: true,
      desk_lux: 260,
      desk_cct: 4800,
      user_distance_mm: 520,
      user_present: true,
      current_filters: [1, 0, 0],
      current_pwm: 140,
      current_target_lux: 500,
      base_target_lux: 500,
      brightness_pref_pct: 0,
      feedback: [],
    },
  },
  {
    id: "coding-glare",
    label: "Coding after too_bright feedback",
    situation: {
      activity: "coding",
      trigger: "feedback",
      hour: 16,
      minute: 30,
      time_synced: true,
      desk_lux: 460,
      desk_cct: 5200,
      user_distance_mm: 480,
      user_present: true,
      current_filters: [1, 0, 0],
      current_pwm: 185,
      current_target_lux: 255,
      base_target_lux: 300,
      brightness_pref_pct: -15,
      feedback: [{ t: "16:29", v: "too_bright" }],
    },
  },
  {
    id: "night-reading",
    label: "Late-night reading",
    situation: {
      activity: "reading",
      trigger: "periodic",
      hour: 22,
      minute: 30,
      time_synced: true,
      desk_lux: 310,
      desk_cct: 5400,
      user_distance_mm: 510,
      user_present: true,
      current_filters: [1, 0, 1],
      current_pwm: 160,
      current_target_lux: 500,
      base_target_lux: 500,
      brightness_pref_pct: 0,
      feedback: [],
    },
  },
  {
    id: "drawing-dim",
    label: "Drawing after too_dim feedback",
    situation: {
      activity: "drawing",
      trigger: "feedback",
      hour: 10,
      minute: 0,
      time_synced: true,
      desk_lux: 420,
      desk_cct: 4300,
      user_distance_mm: 490,
      user_present: true,
      current_filters: [1, 0, 0],
      current_pwm: 205,
      current_target_lux: 750,
      base_target_lux: 700,
      brightness_pref_pct: 15,
      feedback: [{ t: "09:58", v: "too_dim" }],
    },
  },
];

function parseArgs(argv) {
  const opts = {
    model: process.env.LLM_MODEL || DEFAULT_MODEL,
    maxTokens: 300,
    effort: "none",
    scenario: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (arg === "--max-tokens" && argv[i + 1]) opts.maxTokens = Number(argv[++i]);
    else if (arg === "--effort" && argv[i + 1]) opts.effort = argv[++i];
    else if (arg === "--scenario" && argv[i + 1]) opts.scenario = argv[++i];
  }
  return opts;
}

function resolveChatCompletionsUrl(raw) {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/.+/.test(trimmed)) {
    throw new Error(`Invalid LLM_API_URL: ${raw}`);
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

function isOpenRouterUrl(url) {
  return /^https?:\/\/(www\.)?openrouter\.ai\//i.test(url);
}

function extractJsonObject(raw) {
  let i = 0;
  const thinkEnd = raw.lastIndexOf("</think>");
  if (thinkEnd !== -1) i = thinkEnd + "</think>".length;
  while (i < raw.length && /\s/.test(raw[i])) i += 1;
  if (raw.slice(i, i + 3) === "```") {
    const nl = raw.indexOf("\n", i);
    if (nl !== -1) i = nl + 1;
  }
  const start = raw.indexOf("{", i);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let pos = start; pos < raw.length; pos += 1) {
    const ch = raw[pos];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return raw.slice(start, pos + 1);
      if (depth < 0) return null;
    }
  }
  return null;
}

function sanitizeText(text, maxLen = 95) {
  return String(text ?? "")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function extractMessageText(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((part) => part && !part.thought && (part.type === "text" || part.type === "output_text" || !part.type))
      .map((part) => part.text || "")
      .join("");
  }
  return "";
}

function buildBody(opts, url, situation, { responseFormat, reasoning, maxTokens }) {
  const body = {
    model: opts.model,
    stream: false,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `Situation: ${JSON.stringify(situation)}` },
    ],
  };
  if (maxTokens) body.max_tokens = opts.maxTokens;
  if (responseFormat) body.response_format = { type: "json_object" };
  if (reasoning && isOpenRouterUrl(url)) {
    body.reasoning = opts.effort === "none" ? { enabled: false } : { effort: opts.effort, exclude: true };
  }
  return body;
}

async function runScenario(scenario, opts, url, apiKey) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (isOpenRouterUrl(url)) {
    headers["HTTP-Referer"] = "https://github.com/E3-Embed/SmartDeskLight";
    headers["X-Title"] = "SmartDeskLight";
  }

  const t0 = Date.now();
  const post = async (flags) => {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(buildBody(opts, url, scenario.situation, flags)),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    return { status: res.status, text };
  };

  let resp = await post({ responseFormat: true, reasoning: true, maxTokens: true });
  if (resp.status === 400) {
    const dropMax = resp.text.includes("max_tokens");
    resp = await post({ responseFormat: false, reasoning: false, maxTokens: !dropMax });
  }
  const latencyMs = Date.now() - t0;

  if (resp.status !== 200) {
    throw new Error(`HTTP ${resp.status}: ${resp.text.slice(0, 220)}`);
  }

  const root = JSON.parse(resp.text);
  if (root.error) {
    throw new Error(`Provider error: ${root.error.message || JSON.stringify(root.error)}`);
  }

  const rawContent = extractMessageText(root.choices?.[0]?.message);
  if (!rawContent) {
    throw new Error(`Empty choice content (finish_reason=${root.choices?.[0]?.finish_reason ?? "?"})`);
  }

  const jsonSlice = extractJsonObject(rawContent);
  if (!jsonSlice) {
    throw new Error(`No JSON object in content: ${rawContent.slice(0, 160)}`);
  }

  const ans = JSON.parse(jsonSlice);
  const errors = [];

  if (typeof ans.target_lux !== "number" || !Number.isFinite(ans.target_lux) || ans.target_lux < 200 || ans.target_lux > 750) {
    errors.push(`target_lux out of [200,750]: ${ans.target_lux}`);
  }
  if (typeof ans.target_cct !== "number" || !Number.isFinite(ans.target_cct) || ans.target_cct < 2700 || ans.target_cct > 6500) {
    errors.push(`target_cct out of [2700,6500]: ${ans.target_cct}`);
  }
  if (!Array.isArray(ans.filters) || ans.filters.length !== 3 || ans.filters.some((v) => v !== 0 && v !== 1 && typeof v !== "boolean")) {
    errors.push(`invalid filters: ${JSON.stringify(ans.filters)}`);
  }
  const reason = sanitizeText(ans.reason);
  if (!reason) errors.push("empty reason");

  if (errors.length > 0) {
    throw new Error(`Validation failed (${errors.join("; ")}) in ${jsonSlice}`);
  }

  const filters = ans.filters.map((v) => (v === 1 || v === true ? 1 : 0));
  const scale = 1 + scenario.situation.brightness_pref_pct / 100;
  const effectiveLux = Math.round(Math.max(200, Math.min(750, ans.target_lux * scale)));
  const nightWarm = scenario.situation.hour >= 20 || scenario.situation.hour < 6;
  const effectiveWarm = nightWarm || filters[2] === 1 ? 1 : 0;

  return {
    latencyMs,
    usage: root.usage ?? null,
    ans: { ...ans, filters, reason },
    effectiveLux,
    effectiveFilters: [filters[0], filters[1], effectiveWarm],
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const url = resolveChatCompletionsUrl(process.env.LLM_API_URL || DEFAULT_ENDPOINT);
  const apiKey = (process.env.LLM_API_KEY || process.env.OPENROUTER_API_KEY || "").trim();

  if (url.startsWith("https://") && !apiKey) {
    console.error("Missing LLM_API_KEY (or OPENROUTER_API_KEY) environment variable.");
    process.exit(1);
  }

  const selected = opts.scenario
    ? SCENARIOS.filter((s) => s.id === opts.scenario)
    : SCENARIOS;
  if (selected.length === 0) {
    console.error(`Unknown scenario: ${opts.scenario}`);
    process.exit(1);
  }

  console.log(`Endpoint: ${url}`);
  console.log(`Model:    ${opts.model} (effort=${opts.effort}, max_tokens=${opts.maxTokens})\n`);

  let failures = 0;
  for (const sc of selected) {
    try {
      const result = await runScenario(sc, opts, url, apiKey);
      const tok = result.usage
        ? `tokens in=${result.usage.prompt_tokens ?? "?"} out=${result.usage.completion_tokens ?? "?"}`
        : "tokens n/a";
      console.log(`✓ [${sc.id}] ${sc.label} (${result.latencyMs} ms, ${tok})`);
      console.log(
        `  AI: target_lux=${result.ans.target_lux}, target_cct=${result.ans.target_cct}, filters=${JSON.stringify(result.ans.filters)}`,
      );
      console.log(
        `  GW: effective_lux=${result.effectiveLux} (pref ${sc.situation.brightness_pref_pct >= 0 ? "+" : ""}${sc.situation.brightness_pref_pct}%), effective_filters=${JSON.stringify(result.effectiveFilters)}`,
      );
      console.log(`  Reason: "${result.ans.reason}"\n`);
    } catch (err) {
      failures += 1;
      console.error(`✗ [${sc.id}] ${sc.label}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  if (failures > 0) process.exit(1);
  console.log(`All ${selected.length} prompt scenarios passed.`);
}

main();
