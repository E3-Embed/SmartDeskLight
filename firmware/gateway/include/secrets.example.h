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
// For OpenRouter (default endpoint in src/config.h): put your key ("sk-or-v1-...") in
// OPENROUTER_API_KEY. Leave "" (with LLM_API_URL "") to use rules only.
// For another OpenAI-compatible provider: set BOTH LLM_API_URL and LLM_API_KEY (a legacy
// Gemini LLM_API_KEY without LLM_API_URL is never sent to OpenRouter):
//   Other OpenRouter:   OPENROUTER_API_KEY "sk-or-v1-...", LLM_MODEL "openai/gpt-4o-mini" | "openrouter/auto"
//   OpenAI:             LLM_API_URL "https://api.openai.com/v1",             LLM_MODEL "gpt-4o-mini",         LLM_API_KEY "sk-..."
//   Groq:               LLM_API_URL "https://api.groq.com/openai/v1",        LLM_MODEL "llama-3.3-70b-versatile", LLM_API_KEY "gsk_..."
//   Gemini OpenAI:      LLM_API_URL "https://generativelanguage.googleapis.com/v1beta/openai", LLM_MODEL "gemini-2.5-flash-lite", LLM_API_KEY "AIza..."
//   Local LAN (Ollama): LLM_API_URL "http://192.168.1.50:11434/v1",          LLM_MODEL "llama3.2",            LLM_API_KEY ""
#define OPENROUTER_API_KEY ""
#define LLM_API_KEY        ""
#define LLM_API_URL        ""
#define LLM_MODEL          ""
#define DISCORD_WEBHOOK    ""

// ---- TLS verification (E5)
// EMQX (8883), public LLM HTTPS endpoints and Discord all present publicly-trusted
// certificates, so the firmware verifies them against the CA bundle built into the ESP32
// (ca_bundle.h) — there are no PEM files or fingerprints to paste here.
// For throwaway local debugging only, build with -DALLOW_INSECURE_TLS to skip the
// certificate check. Never ship or demo a build with that flag.
