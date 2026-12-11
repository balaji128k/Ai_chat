// Provider registry + config resolution. Three wire formats are supported:
//  - "openai"   : OpenAI-compatible /chat/completions (OpenAI, OpenRouter, Groq,
//                 xAI/Grok, DeepSeek, Mistral, Together, Fireworks, Cerebras,
//                 Perplexity, plus any custom OpenAI-compatible endpoint)
//  - "anthropic": Anthropic Messages API (Claude)
//  - "gemini"   : Google Generative Language API (Gemini)

export const BUILT_IN_PROVIDERS = [
  {
    id: "openrouter",
    name: "OpenRouter",
    format: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    keyUrl: "https://openrouter.ai/settings/keys",
    keyLabel: "sk-or-…",
    models: [],
    modelsPublic: true, // /models is public, no key needed
    note: "400+ models behind one key. Pricing & usage data included.",
  },
  {
    id: "openai",
    name: "OpenAI",
    format: "openai",
    baseUrl: "https://api.openai.com/v1",
    keyUrl: "https://platform.openai.com/api-keys",
    keyLabel: "sk-…",
    models: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini", "o4-mini", "o3"],
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    format: "anthropic",
    baseUrl: "https://api.anthropic.com",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyLabel: "sk-ant-…",
    models: [
      "claude-sonnet-4-5-20250929",
      "claude-opus-4-1-20250805",
      "claude-3-7-sonnet-20250219",
      "claude-3-5-haiku-20241022",
    ],
  },
  {
    id: "google",
    name: "Google Gemini",
    format: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyUrl: "https://aistudio.google.com/apikey",
    keyLabel: "AIza…",
    models: [
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-2.0-flash",
      "gemini-2.0-flash-lite",
    ],
  },
  {
    id: "groq",
    name: "Groq",
    format: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    keyUrl: "https://console.groq.com/keys",
    keyLabel: "gsk_…",
    models: [
      "llama-3.3-70b-versatile",
      "llama-3.1-8b-instant",
      "openai/gpt-oss-120b",
      "qwen/qwen3-32b",
      "deepseek-r1-distill-llama-70b",
    ],
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    format: "openai",
    baseUrl: "https://api.x.ai/v1",
    keyUrl: "https://console.x.ai",
    keyLabel: "xai-…",
    models: ["grok-4", "grok-3", "grok-3-mini", "grok-2-1212"],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    format: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    keyUrl: "https://platform.deepseek.com/api_keys",
    keyLabel: "sk-…",
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "mistral",
    name: "Mistral AI",
    format: "openai",
    baseUrl: "https://api.mistral.ai/v1",
    keyUrl: "https://console.mistral.ai/api-keys",
    models: ["mistral-large-latest", "mistral-small-latest", "magistral-medium-latest", "codestral-latest"],
  },
  {
    id: "together",
    name: "Together AI",
    format: "openai",
    baseUrl: "https://api.together.xyz/v1",
    keyUrl: "https://api.together.ai/settings/api-keys",
    models: [
      "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      "Qwen/Qwen2.5-72B-Instruct-Turbo",
      "deepseek-ai/DeepSeek-V3",
    ],
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    format: "openai",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    keyUrl: "https://fireworks.ai/account/api-keys",
    models: ["accounts/fireworks/models/llama-v3p3-70b-instruct"],
  },
  {
    id: "cerebras",
    name: "Cerebras",
    format: "openai",
    baseUrl: "https://api.cerebras.ai/v1",
    keyUrl: "https://cloud.cerebras.ai",
    models: ["llama3.3-70b", "qwen-3-32b"],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    format: "openai",
    baseUrl: "https://api.perplexity.ai",
    keyUrl: "https://www.perplexity.ai/settings/api",
    models: ["sonar", "sonar-pro", "sonar-reasoning-pro"],
    noTopP: true,
  },
];

export function getBuiltIn(id) {
  return BUILT_IN_PROVIDERS.find((p) => p.id === id) || null;
}

export function findProvider(id, { overrides, custom }) {
  const builtIn = getBuiltIn(id);
  if (builtIn) {
    return { ...builtIn, ...overrides, custom: false };
  }
  const cp = custom.find((p) => p.id === id);
  if (cp) return { ...cp, custom: true };
  return null;
}

export function isProviderReady(provider) {
  if (!provider) return false;
  if (provider.modelsPublic && provider.id === "openrouter") return true; // browsing models is possible; chat still needs a key
  return Boolean(provider.apiKey);
}

export function providerNeedsKey(provider) {
  return Boolean(provider && provider.format !== "none" && !provider.apiKey);
}

export const FORMAT_LABELS = {
  openai: "OpenAI-compatible",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
};
