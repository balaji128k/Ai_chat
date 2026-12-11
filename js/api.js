// Unified chat API across OpenAI-compatible, Anthropic and Gemini wire formats.
// All calls go directly from the browser to the provider (BYO API key).

import { getSettings } from "./storage.js";

// ---------- helpers ----------

function baseUrl(provider) {
  let url = (provider.baseUrl || "").trim().replace(/\/+$/, "");
  return url;
}

function authHeaders(provider) {
  const headers = { "Content-Type": "application/json" };
  if (provider.format === "anthropic") {
    headers["x-api-key"] = provider.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    // Needed so direct browser calls to api.anthropic.com are allowed via CORS.
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (provider.apiKey) {
    headers["Authorization"] = `Bearer ${provider.apiKey}`;
  }
  if (provider.id === "openrouter") {
    headers["HTTP-Referer"] = location.origin;
    headers["X-Title"] = "OmniChat";
  }
  if (provider.headers) Object.assign(headers, provider.headers);
  return headers;
}

function toNum(v, fallback = undefined) {
  if (v === "" || v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// ---------- message conversion ----------

function openAIMessages(messages, systemPrompt) {
  const out = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });
  for (const m of messages) {
    if (m.role === "system") continue;
    const attachments = m.attachments || [];
    if (attachments.length && m.role === "user") {
      const parts = [];
      for (const a of attachments) {
        parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
      }
      parts.push({ type: "text", text: m.content || " " });
      out.push({ role: m.role, content: parts });
    } else {
      out.push({ role: m.role, content: m.content || "" });
    }
  }
  return out;
}

function anthropicMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const attachments = m.attachments || [];
    let content;
    if (attachments.length && m.role === "user") {
      content = [];
      for (const a of attachments) {
        const [, , data] = a.dataUrl.split(/:(.*?);base64,(.*)/s);
        content.push({
          type: "image",
          source: { type: "base64", media_type: a.mimeType || "image/png", data },
        });
      }
      content.push({ type: "text", text: m.content || " " });
    } else {
      content = m.content || "";
    }
    out.push({ role: m.role, content });
  }
  return out;
}

function geminiContents(messages, systemPrompt) {
  const contents = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const parts = [];
    for (const a of m.attachments || []) {
      const [, mime, data] = a.dataUrl.split(/:(.*?);base64,(.*)/s);
      parts.push({ inlineData: { mimeType: mime || a.mimeType || "image/png", data } });
    }
    if (m.content) parts.push({ text: m.content });
    if (!parts.length) parts.push({ text: " " });
    contents.push({ role: m.role === "assistant" ? "model" : "user", parts });
  }
  if (!contents.length || contents[0].role !== "user") {
    if (systemPrompt || !contents.length) contents.unshift({ role: "user", parts: [{ text: " " }] });
  }
  return { contents, systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined };
}

// ---------- request bodies ----------

function buildOpenAIBody(provider, model, messages, systemPrompt, s, stream) {
  const body = { model, messages: openAIMessages(messages, systemPrompt), stream };
  const t = toNum(s.temperature);
  if (t !== undefined && !provider.noTemperature) body.temperature = t;
  if (!provider.noTopP) {
    const p = toNum(s.topP);
    if (p !== undefined && p !== 1) body.top_p = p;
  }
  const max = toNum(s.maxTokens);
  if (max) {
    if (provider.id === "openai") body.max_completion_tokens = max;
    else body.max_tokens = max;
  }
  const pp = toNum(s.presencePenalty);
  if (pp) body.presence_penalty = pp;
  const fp = toNum(s.frequencyPenalty);
  if (fp) body.frequency_penalty = fp;
  const stop = (s.stop || "").trim();
  if (stop) {
    body.stop = stop.includes(",") ? stop.split(",").map((x) => x.trim()).filter(Boolean) : stop;
  }
  if (provider.id === "openrouter") body.usage = { include: true };
  else if (stream && provider.id !== "perplexity") body.stream_options = { include_usage: true };
  return body;
}

function buildAnthropicBody(provider, model, messages, systemPrompt, s, stream) {
  const body = {
    model,
    messages: anthropicMessages(messages),
    max_tokens: toNum(s.maxTokens) || 8192,
    stream,
  };
  if (systemPrompt) body.system = systemPrompt;
  const t = toNum(s.temperature);
  if (t !== undefined) body.temperature = Math.max(0, Math.min(1, t));
  const p = toNum(s.topP);
  if (p !== undefined && p !== 1) body.top_p = p;
  const stop = (s.stop || "").trim();
  if (stop) body.stop_sequences = stop.split(",").map((x) => x.trim()).filter(Boolean);
  return body;
}

function buildGeminiBody(provider, model, messages, systemPrompt, s, stream) {
  const { contents, systemInstruction } = geminiContents(messages, systemPrompt);
  const generationConfig = {};
  const t = toNum(s.temperature);
  if (t !== undefined) generationConfig.temperature = t;
  const p = toNum(s.topP);
  if (p !== undefined) generationConfig.topP = p;
  const max = toNum(s.maxTokens);
  if (max) generationConfig.maxOutputTokens = max;
  const stop = (s.stop || "").trim();
  if (stop) generationConfig.stopSequences = stop.split(",").map((x) => x.trim()).filter(Boolean);
  const body = { contents, generationConfig };
  if (systemInstruction) body.systemInstruction = systemInstruction;
  return body;
}

function buildBody(provider, model, messages, systemPrompt, s, stream) {
  switch (provider.format) {
    case "anthropic": return buildAnthropicBody(provider, model, messages, systemPrompt, s, stream);
    case "gemini": return buildGeminiBody(provider, model, messages, systemPrompt, s, stream);
    default: return buildOpenAIBody(provider, model, messages, systemPrompt, s, stream);
  }
}

// ---------- SSE reading ----------

async function* sseLines(response, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("data:")) yield trimmed.slice(5).trim();
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith("data:")) yield tail.slice(5).trim();
  } finally {
    try { reader.releaseLock(); } catch { /* noop */ }
  }
}

async function parseErrorResponse(res, providerName) {
  let detail = "";
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text);
      detail = json?.error?.message || json?.error?.metadata?.raw || json?.message || json?.detail || "";
      if (Array.isArray(json?.error?.details)) {
        detail = json.error.details.map((d) => d["@type"]?.split("/").pop() + ": " + (d.message || JSON.stringify(d))).join("; ") || detail;
      }
    } catch {
      detail = text.slice(0, 400);
    }
  } catch { /* ignore */ }
  const map = {
    400: "Bad request — the model may not support one of the parameters you set.",
    401: "Unauthorized — check your API key for this provider.",
    403: "Forbidden — your key may not have access to this model or region.",
    404: "Not found — check the model ID and base URL.",
    408: "Request timeout — try again.",
    413: "Payload too large — the conversation or attachment may be too big.",
    422: "Unprocessable request — check the parameters.",
    429: "Rate limited or quota exceeded — slow down or check your plan/balance.",
    500: `${providerName} server error — try again later.`,
    502: `${providerName} is temporarily unavailable — try again.`,
    503: `${providerName} is overloaded — try again or switch provider.`,
    529: `${providerName} is overloaded — try again shortly.`,
  };
  const friendly = map[res.status] || `Request failed with status ${res.status}.`;
  return new Error(`${friendly}${detail ? `\n\n${providerName}: ${detail}` : ""}`);
}

// ---------- streaming deltas per format ----------

async function runOpenAIStream(res, cb, signal) {
  let usage = null;
  for await (const dataStr of sseLines(res, signal)) {
    if (dataStr === "[DONE]") break;
    let chunk;
    try { chunk = JSON.parse(dataStr); } catch { continue; }
    if (chunk.error) throw new Error(chunk.error.message || "Provider returned an error mid-stream.");
    if (chunk.usage) {
      usage = chunk.usage;
      if (chunk.usage.cost != null) usage.cost = chunk.usage.cost;
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta || {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (reasoning) cb.onReasoning(reasoning);
    if (delta.content) cb.onDelta(delta.content);
  }
  return usage;
}

async function runAnthropicStream(res, cb, signal) {
  let usage = {};
  for await (const dataStr of sseLines(res, signal)) {
    let ev;
    try { ev = JSON.parse(dataStr); } catch { continue; }
    switch (ev.type) {
      case "message_start":
        usage.input = ev.message?.usage?.input_tokens ?? 0;
        break;
      case "content_block_delta": {
        if (ev.delta?.type === "text_delta" && ev.delta.text) cb.onDelta(ev.delta.text);
        else if (ev.delta?.type === "thinking_delta" && ev.delta.thinking) cb.onReasoning(ev.delta.thinking);
        break;
      }
      case "message_delta":
        usage.output = ev.usage?.output_tokens ?? usage.output;
        break;
      case "error":
        throw new Error(ev.error?.message || "Anthropic stream error.");
      case "message_stop":
        break;
    }
  }
  return usage;
}

async function runGeminiStream(res, cb, signal) {
  let usage = null;
  for await (const dataStr of sseLines(res, signal)) {
    let chunk;
    try { chunk = JSON.parse(dataStr); } catch { continue; }
    if (chunk.error) throw new Error(chunk.error.message || "Gemini stream error.");
    if (chunk.usageMetadata) {
      usage = {
        prompt_tokens: chunk.usageMetadata.promptTokenCount,
        completion_tokens: chunk.usageMetadata.candidatesTokenCount,
        total_tokens: chunk.usageMetadata.totalTokenCount,
      };
    }
    const parts = chunk.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (typeof part.text !== "string") continue;
      if (part.thought) cb.onReasoning(part.text);
      else cb.onDelta(part.text);
    }
    const fr = chunk.candidates?.[0]?.finishReason;
    if (fr && fr !== "STOP" && fr !== "MAX_TOKENS") {
      cb.onNotice(`Generation stopped early: ${fr}`);
    }
  }
  return usage;
}

// ---------- public API ----------

export async function streamChat({ provider, model, messages, systemPrompt, overrides = {}, signal, onDelta, onReasoning, onNotice }) {
  const s = { ...getSettings(), ...overrides };
  const stream = s.stream !== false;
  const body = buildBody(provider, model, messages, systemPrompt, s, stream);

  let url;
  if (provider.format === "gemini") {
    const base = baseUrl(provider);
    const method = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    url = `${base}/models/${encodeURIComponent(model)}:${method}${provider.apiKey ? `?key=${encodeURIComponent(provider.apiKey)}` : ""}`;
  } else if (provider.format === "anthropic") {
    url = stream ? `${baseUrl(provider)}/v1/messages` : `${baseUrl(provider)}/v1/messages`;
  } else {
    let base = baseUrl(provider);
    if (!/\/(v\d+|api|openai|inference\/v\d+)$/i.test(base) && !/chat\/completions$/.test(base)) {
      // tolerate base URLs given without a version segment when they clearly end with a version already
    }
    url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  }

  const headers = authHeaders(provider);
  if (!stream && provider.format === "openai") delete body.stream_options;

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new Error(
      `Could not reach ${provider.name}. This is usually a network issue or CORS blocking a custom endpoint.\n\n${err.message}`
    );
  }

  if (!res.ok) throw await parseErrorResponse(res, provider.name);

  const cb = {
    onDelta: onDelta || (() => {}),
    onReasoning: onReasoning || (() => {}),
    onNotice: onNotice || (() => {}),
  };

  let usage = null;
  if (!stream) {
    const json = await res.json();
    if (provider.format === "openai") {
      const msg = json.choices?.[0]?.message || {};
      if (msg.reasoning_content || msg.reasoning) cb.onReasoning(msg.reasoning_content || msg.reasoning);
      cb.onDelta(msg.content || "");
      usage = json.usage || null;
    } else if (provider.format === "anthropic") {
      for (const block of json.content || []) {
        if (block.type === "thinking" && block.thinking) cb.onReasoning(block.thinking);
        else if (block.type === "text" && block.text) cb.onDelta(block.text);
      }
      usage = { input: json.usage?.input_tokens, output: json.usage?.output_tokens };
    } else {
      for (const part of json.candidates?.[0]?.content?.parts || []) {
        if (typeof part.text === "string") part.thought ? cb.onReasoning(part.text) : cb.onDelta(part.text);
      }
      const um = json.usageMetadata;
      usage = um
        ? { prompt_tokens: um.promptTokenCount, completion_tokens: um.candidatesTokenCount, total_tokens: um.totalTokenCount }
        : null;
    }
    return usage;
  }

  if (provider.format === "anthropic") usage = await runAnthropicStream(res, cb, signal);
  else if (provider.format === "gemini") usage = await runGeminiStream(res, cb, signal);
  else usage = await runOpenAIStream(res, cb, signal);

  return normalizeUsage(usage, provider.format);
}

function normalizeUsage(usage, format) {
  if (!usage) return null;
  if (format === "anthropic" || usage.input !== undefined) {
    const prompt = usage.prompt_tokens ?? usage.input;
    const completion = usage.completion_tokens ?? usage.output;
    const total = usage.total_tokens ?? ((prompt ?? 0) + (completion ?? 0));
    return {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: total || undefined,
      cost: usage.cost,
    };
  }
  return usage;
}

// ---------- model listing ----------

export async function fetchModels(provider) {
  if (provider.format === "gemini") {
    const url = `${baseUrl(provider)}/models?pageSize=200${provider.apiKey ? `&key=${encodeURIComponent(provider.apiKey)}` : ""}`;
    const res = await fetch(url);
    if (!res.ok) throw await parseErrorResponse(res, provider.name);
    const json = await res.json();
    return (json.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => ({
        id: (m.name || "").replace(/^models\//, ""),
        name: m.displayName || m.name,
        context: m.inputTokenLimit,
      }));
  }
  if (provider.format === "anthropic") {
    const res = await fetch(`${baseUrl(provider)}/v1/models?limit=100`, { headers: authHeaders(provider) });
    if (!res.ok) throw await parseErrorResponse(res, provider.name);
    const json = await res.json();
    return (json.data || []).map((m) => ({ id: m.id, name: m.display_name || m.id, context: null }));
  }
  // OpenAI-compatible
  const base = baseUrl(provider);
  const url = base.endsWith("/models") ? base : `${base}/models`;
  const res = await fetch(url, { headers: authHeaders(provider) });
  if (!res.ok) throw await parseErrorResponse(res, provider.name);
  const json = await res.json();
  const rows = json.data || json.models || [];
  return rows
    .map((m) => ({
      id: m.id || m.name,
      name: m.name || m.id,
      context: m.context_length || m.context_size || (m.top_provider?.context_length) || null,
      pricing: m.pricing
        ? {
            prompt: Number(m.pricing.prompt) || 0,
            completion: Number(m.pricing.completion) || 0,
          }
        : null,
    }))
    .filter((m) => m.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function testProviderKey(provider) {
  try {
    const models = await fetchModels(provider);
    return { ok: true, count: models.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
