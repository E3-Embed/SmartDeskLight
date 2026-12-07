// Copy to secrets.h (git-ignored) and fill in. NEVER commit secrets.h.
#pragma once

// ---- Wi-Fi (bring a phone hotspot to demos)
#define WIFI_SSID        "your-hotspot"
#define WIFI_PASSWORD    "your-password"

// ---- MQTT device credentials: username (NETPIE_TOKEN) and password (NETPIE_SECRET)
// for the gateway on the self-hosted EMQX. The names are kept from the NETPIE layout so
// existing secrets.h files keep working.
// The MQTT client id is cfg::kDeviceName in src/config.h; it must be a unique id on the
// broker (the EMQX default authenticator does not pin it, but duplicates kick each other off).
#define NETPIE_TOKEN     "device-username"
#define NETPIE_SECRET    "device-password"

// ---- AI (OpenRouter by default, or any OpenAI-compatible /chat/completions provider)
// Put your OpenRouter key ("sk-or-v1-...") in LLM_API_KEY; leave "" (with https://) to use rules only.
// Optional overrides (leave "" to use cfg::kAiEndpoint / cfg::kAiModel in src/config.h):
//   Default OpenRouter: LLM_API_URL "https://openrouter.ai/api/v1/chat/completions", LLM_MODEL "deepseek/deepseek-v4.1-flash-1017"
//   Other OpenRouter:   LLM_MODEL "openai/gpt-4o-mini" | "openrouter/auto" | "google/gemini-2.5-flash-lite"
//   OpenAI:             LLM_API_URL "https://api.openai.com/v1",             LLM_MODEL "gpt-4o-mini"
//   Groq:               LLM_API_URL "https://api.groq.com/openai/v1",        LLM_MODEL "llama-3.3-70b-versatile"
//   Gemini OpenAI:      LLM_API_URL "https://generativelanguage.googleapis.com/v1beta/openai", LLM_MODEL "gemini-2.5-flash-lite"
//   Local LAN (Ollama): LLM_API_URL "http://192.168.1.50:11434/v1",          LLM_MODEL "llama3.2", LLM_API_KEY ""
#define LLM_API_KEY      ""
#define LLM_API_URL      ""
#define LLM_MODEL        ""
#define DISCORD_WEBHOOK  ""

// ---- TLS verification (E5)
// EMQX (8883), public LLM HTTPS endpoints and Discord all present publicly-trusted
// certificates, so the firmware verifies them against the CA bundle built into the ESP32
// (ca_bundle.h) — there are no PEM files or fingerprints to paste here.
// For throwaway local debugging only, build with -DALLOW_INSECURE_TLS to skip the
// certificate check. Never ship or demo a build with that flag.
