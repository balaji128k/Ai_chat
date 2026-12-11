// Persistent state in localStorage. Everything stays on-device.

const KEY = "omnichat.v1";
const MODEL_CACHE_KEY = "omnichat.modelcache.v1";

export const DEFAULT_SETTINGS = {
  theme: "dark",
  defaultModel: null, // {providerId, modelId}
  stream: true,
  temperature: 0.7,
  topP: 1,
  maxTokens: "",
  presencePenalty: 0,
  frequencyPenalty: 0,
  stop: "",
  contextLimit: 0, // 0 = send full history; otherwise last N messages
  sendHistory: true,
  autoTitle: true,
};

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
export { uid };

function defaultData() {
  return {
    version: 1,
    chats: [],
    activeChatId: null,
    settings: { ...DEFAULT_SETTINGS },
    providers: { builtIn: {}, custom: [] },
  };
}

let data = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultData();
    const parsed = JSON.parse(raw);
    const base = defaultData();
    return {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      providers: { ...base.providers, ...(parsed.providers || {}) },
    };
  } catch (e) {
    console.error("Failed to load stored data:", e);
    return defaultData();
  }
}

let saveTimer = null;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (e) {
      console.error("Failed to persist data:", e);
    }
  }, 120);
}

export function getData() {
  return data;
}

// ---------- chats ----------

export function createChat(model = null) {
  const chat = {
    id: uid("chat"),
    title: "New chat",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    model,
    messages: [],
    overrides: {}, // per-chat generation overrides
  };
  data.chats.unshift(chat);
  data.activeChatId = chat.id;
  save();
  return chat;
}

export function getChat(id) {
  return data.chats.find((c) => c.id === id) || null;
}

export function activeChat() {
  return getChat(data.activeChatId);
}

export function setActiveChat(id) {
  data.activeChatId = id;
  save();
}

export function deleteChat(id) {
  const idx = data.chats.findIndex((c) => c.id === id);
  if (idx === -1) return;
  data.chats.splice(idx, 1);
  if (data.activeChatId === id) {
    data.activeChatId = data.chats[0]?.id || null;
  }
  save();
}

export function touchChat(chat) {
  chat.updatedAt = Date.now();
  const idx = data.chats.findIndex((c) => c.id === chat.id);
  if (idx > 0) {
    data.chats.splice(idx, 1);
    data.chats.unshift(chat);
  }
  save();
}

export function addMessage(chat, msg) {
  const full = { id: uid("msg"), createdAt: Date.now(), ...msg };
  chat.messages.push(full);
  touchChat(chat);
  return full;
}

// ---------- settings ----------

export function getSettings() {
  return data.settings;
}

export function updateSettings(patch) {
  Object.assign(data.settings, patch);
  save();
}

// ---------- providers ----------

export function getProviderOverrides(id) {
  return data.providers.builtIn[id] || {};
}

export function setProviderOverrides(id, patch) {
  data.providers.builtIn[id] = { ...(data.providers.builtIn[id] || {}), ...patch };
  save();
}

export function getCustomProviders() {
  return data.providers.custom;
}

export function upsertCustomProvider(provider) {
  const list = data.providers.custom;
  const idx = list.findIndex((p) => p.id === provider.id);
  if (idx === -1) {
    provider.id = provider.id || uid("custom");
    list.push(provider);
  } else {
    list[idx] = { ...list[idx], ...provider };
  }
  save();
  return provider;
}

export function deleteCustomProvider(id) {
  data.providers.custom = data.providers.custom.filter((p) => p.id !== id);
  if (data.settings.defaultModel?.providerId === id) data.settings.defaultModel = null;
  for (const c of data.chats) if (c.model?.providerId === id) c.model = null;
  save();
}

// ---------- model cache ----------

export function getCachedModels(providerId) {
  try {
    const cache = JSON.parse(localStorage.getItem(MODEL_CACHE_KEY) || "{}");
    return cache[providerId] || null;
  } catch {
    return null;
  }
}

export function setCachedModels(providerId, models) {
  try {
    const cache = JSON.parse(localStorage.getItem(MODEL_CACHE_KEY) || "{}");
    cache[providerId] = { at: Date.now(), models };
    localStorage.setItem(MODEL_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* quota — cache is optional */
  }
}

// ---------- data management ----------

export function exportData({ includeKeys = false } = {}) {
  const clone = JSON.parse(JSON.stringify(data));
  if (!includeKeys) {
    for (const p of Object.values(clone.providers.builtIn || {})) delete p.apiKey;
    for (const p of clone.providers.custom || []) delete p.apiKey;
  }
  return clone;
}

export function importData(payload, { replace = true } = {}) {
  if (!payload || typeof payload !== "object") throw new Error("Invalid file: not an OmniChat export.");
  if (!Array.isArray(payload.chats)) throw new Error('Invalid file: missing "chats".');
  if (replace) {
    data = {
      ...defaultData(),
      ...payload,
      settings: { ...DEFAULT_SETTINGS, ...(payload.settings || {}) },
      providers: { builtIn: payload.providers?.builtIn || {}, custom: payload.providers?.custom || [] },
    };
  } else {
    const known = new Set(data.chats.map((c) => c.id));
    for (const c of payload.chats) if (!known.has(c.id)) data.chats.push(c);
    data.providers.custom = [...data.providers.custom, ...(payload.providers?.custom || [])];
  }
  save();
}

export function clearAllData() {
  localStorage.removeItem(KEY);
  localStorage.removeItem(MODEL_CACHE_KEY);
  data = defaultData();
}
