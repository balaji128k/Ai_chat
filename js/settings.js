// Settings UI: global settings, provider & key management, custom providers,
// per-chat overrides, and data management (export / import / clear all).

import * as store from "./storage.js";
import { BUILT_IN_PROVIDERS, FORMAT_LABELS } from "./providers.js";
import { testProviderKey } from "./api.js";
import { toast, openModal, confirmDialog, closePopovers } from "./ui.js";

let deps = {};
export function setupSettings(d) {
  deps = d;
}

function escapeT(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function downloadFile(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- settings modal ----------

export function openSettings(tab = "general") {
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  const body = document.createElement("div");
  const host = document.createElement("div");
  host.append(tabs, body);

  const tabDefs = [
    ["general", "General"],
    ["providers", "Providers & Keys"],
    ["data", "Data & Privacy"],
  ];
  let current = tab;
  const render = () => {
    tabs.innerHTML = "";
    for (const [id, label] of tabDefs) {
      const b = document.createElement("button");
      b.className = `tab${id === current ? " active" : ""}`;
      b.textContent = label;
      b.addEventListener("click", () => { current = id; render(); });
      tabs.appendChild(b);
    }
    body.innerHTML = "";
    if (current === "general") renderGeneral(body);
    else if (current === "providers") renderProviders(body, render);
    else renderData(body, render);
  };
  render();

  openModal({ title: "Settings", body: host });
}

function renderGeneral(root) {
  const s = store.getSettings();
  root.innerHTML = `
    <label class="field-label">Theme</label>
    <select data-set="theme">
      <option value="dark">Dark</option>
      <option value="light">Light</option>
    </select>

    <label class="field-label">Default system prompt (all chats)</label>
    <textarea class="field" rows="3" data-set="systemPrompt" placeholder="e.g. You are a concise, helpful assistant."></textarea>

    <div class="field-row">
      <div>
        <label class="field-label">Temperature</label>
        <input type="number" step="0.1" min="0" max="2" data-set="temperature" />
        <div class="field-hint">0 = deterministic, 2 = wild.</div>
      </div>
      <div>
        <label class="field-label">Top P</label>
        <input type="number" step="0.05" min="0" max="1" data-set="topP" />
      </div>
    </div>
    <div class="field-row">
      <div>
        <label class="field-label">Max output tokens</label>
        <input type="number" step="1" min="1" data-set="maxTokens" placeholder="provider default" />
      </div>
      <div>
        <label class="field-label">Context limit (messages)</label>
        <input type="number" step="1" min="0" data-set="contextLimit" placeholder="0 = full history" />
      </div>
    </div>
    <div class="field-row">
      <div>
        <label class="field-label">Presence penalty</label>
        <input type="number" step="0.1" min="-2" max="2" data-set="presencePenalty" />
      </div>
      <div>
        <label class="field-label">Frequency penalty</label>
        <input type="number" step="0.1" min="-2" max="2" data-set="frequencyPenalty" />
      </div>
    </div>
    <label class="field-label">Stop sequences (comma-separated)</label>
    <input type="text" data-set="stop" placeholder="e.g. END,###" />

    <div style="margin-top:16px;display:flex;flex-direction:column;gap:12px">
      <label class="switch"><input type="checkbox" data-bool="stream" /><span class="track"></span><span class="sw-label">Stream responses token-by-token</span></label>
      <label class="switch"><input type="checkbox" data-bool="sendHistory" /><span class="track"></span><span class="sw-label">Send conversation history with each request</span></label>
      <label class="switch"><input type="checkbox" data-bool="autoTitle" /><span class="track"></span><span class="sw-label">Auto-name chats from the first message</span></label>
    </div>`;

  root.querySelector('[data-set="theme"]').value = s.theme;
  const bind = (el, key, isBool, transform = (v) => v) => {
    const apply = () => {
      const patch = isBool ? { [key]: el.checked } : { [key]: transform(el.value) };
      store.updateSettings(patch);
      if (key === "theme") deps.applyTheme();
    };
    if (isBool) {
      el.checked = Boolean(s[key]);
      el.addEventListener("change", apply);
    } else {
      el.value = s[key] ?? "";
      el.addEventListener("input", apply);
    }
  };
  root.querySelectorAll("[data-set]").forEach((el) => {
    const key = el.dataset.set;
    if (["temperature", "topP", "presencePenalty", "frequencyPenalty"].includes(key)) {
      bind(el, key, false, (v) => (v === "" ? "" : Number(v)));
    } else if (key === "maxTokens" || key === "contextLimit") {
      bind(el, key, false, (v) => (v === "" ? "" : Math.max(0, Math.floor(Number(v) || 0))));
    } else bind(el, key, false);
  });
  root.querySelectorAll("[data-bool]").forEach((el) => bind(el, el.dataset.bool, true));
}

// ---------- providers tab ----------

function renderProviders(root, rerender) {
  root.innerHTML = `
    <p class="field-hint" style="margin:0 0 12px">
      Keys are stored only in this browser (localStorage) and sent directly to each provider over HTTPS.
      Paste a key below and the provider unlocks everywhere in the app.
    </p>
    <div data-builtin></div>
    <label class="field-label" style="margin-top:18px">Custom providers</label>
    <p class="field-hint" style="margin:0 0 10px">Any OpenAI-compatible, Anthropic-format or Gemini-format endpoint — self-hosted gateways, LiteLLM, Ollama (with CORS), proxies, etc.</p>
    <div data-custom></div>
    <button class="btn btn-outline" data-add>+ Add custom provider</button>`;

  const builtinHost = root.querySelector("[data-builtin]");
  for (const def of BUILT_IN_PROVIDERS) {
    const ov = store.getProviderOverrides(def.id);
    const card = document.createElement("div");
    card.className = `provider-card${ov.enabled === false ? " off" : ""}`;
    card.innerHTML = `
      <div class="provider-card-head">
        <span class="p-name">${escapeT(def.name)}</span>
        <span class="p-format">${FORMAT_LABELS[def.format] || def.format}</span>
        <label class="switch" title="Enable/disable provider">
          <input type="checkbox" data-enabled ${ov.enabled !== false ? "checked" : ""} /><span class="track"></span>
        </label>
      </div>
      ${def.note ? `<div class="field-hint" style="margin:6px 0 0">${escapeT(def.note)}</div>` : ""}
      <div class="provider-body">
        <div class="key-input-wrap">
          <input type="password" data-key placeholder="API key (${def.keyLabel || "key"})" autocomplete="off" spellcheck="false" />
          <button class="peek" type="button">show</button>
        </div>
        <input type="url" data-url placeholder="Base URL override (${def.baseUrl})" value="${escapeT(ov.baseUrl || "")}" />
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button class="btn btn-outline" data-test>Test connection</button>
          ${def.keyUrl ? `<a class="btn btn-ghost" href="${def.keyUrl}" target="_blank" rel="noopener">Get a key ↗</a>` : ""}
          <span class="status-line" data-status><span class="dot"></span><span class="txt"></span></span>
        </div>
      </div>`;

    const keyInput = card.querySelector("[data-key]");
    keyInput.value = ov.apiKey || "";
    keyInput.addEventListener("input", () => store.setProviderOverrides(def.id, { apiKey: keyInput.value.trim() }));
    const peek = card.querySelector(".peek");
    peek.addEventListener("click", () => {
      const showing = keyInput.type === "text";
      keyInput.type = showing ? "password" : "text";
      peek.textContent = showing ? "show" : "hide";
    });
    card.querySelector("[data-url]").addEventListener("input", (e) =>
      store.setProviderOverrides(def.id, { baseUrl: e.target.value.trim() })
    );
    card.querySelector("[data-enabled]").addEventListener("change", (e) => {
      store.setProviderOverrides(def.id, { enabled: e.target.checked });
      card.classList.toggle("off", !e.target.checked);
      deps.renderChat();
    });
    const status = card.querySelector("[data-status]");
    card.querySelector("[data-test]").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Testing…";
      const live = { ...def, ...store.getProviderOverrides(def.id) };
      const res = await testProviderKey(live);
      btn.disabled = false;
      btn.textContent = "Test connection";
      status.className = `status-line ${res.ok ? "ok" : "err"}`;
      status.querySelector(".txt").textContent = res.ok
        ? `OK — ${res.count} models available`
        : res.error.split("\n")[0].slice(0, 90);
    });

    builtinHost.appendChild(card);
  }

  const customHost = root.querySelector("[data-custom]");
  for (const p of store.getData().providers.custom) {
    const row = document.createElement("div");
    row.className = "custom-provider-row";
    row.innerHTML = `
      <div style="flex:1;min-width:0">
        <div style="font-weight:600;font-size:13.5px">${escapeT(p.name)}</div>
        <div class="field-hint" style="margin:0">${FORMAT_LABELS[p.format] || p.format} · ${escapeT(p.baseUrl)}</div>
      </div>
      <button class="btn btn-ghost" data-edit>Edit</button>
      <button class="icon-btn" data-del title="Remove">🗑</button>`;
    row.querySelector("[data-edit]").addEventListener("click", () => customProviderModal(p, rerender));
    row.querySelector("[data-del]").addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "Remove provider",
        message: `Remove custom provider "${p.name}"?`,
        confirmLabel: "Remove",
        danger: true,
      });
      if (ok) { store.deleteCustomProvider(p.id); rerender(); deps.renderChat(); }
    });
    customHost.appendChild(row);
  }
  if (!store.getData().providers.custom.length) {
    const hint = document.createElement("div");
    hint.className = "field-hint";
    hint.style.marginBottom = "10px";
    hint.textContent = "No custom providers yet.";
    customHost.appendChild(hint);
  }
  root.querySelector("[data-add]").addEventListener("click", () => customProviderModal(null, rerender));
}

function customProviderModal(existing, onDone) {
  const body = document.createElement("div");
  body.innerHTML = `
    <label class="field-label">Name</label>
    <input type="text" data-name placeholder="e.g. My LiteLLM proxy" />
    <label class="field-label">API format</label>
    <select data-format>
      <option value="openai">OpenAI-compatible (/chat/completions)</option>
      <option value="anthropic">Anthropic (/v1/messages)</option>
      <option value="gemini">Google Gemini (generateContent)</option>
    </select>
    <label class="field-label">Base URL</label>
    <input type="url" data-baseurl placeholder="e.g. http://localhost:4000/v1" />
    <label class="field-label">API key (optional)</label>
    <input type="password" data-key placeholder="leave empty if not needed" autocomplete="off" />
    <label class="field-label">Default models (comma-separated, optional)</label>
    <input type="text" data-models placeholder="e.g. gpt-4o, llama3:8b" />
    <label class="field-label">Extra headers (optional, one per line: Name: value)</label>
    <textarea class="field" rows="2" data-headers placeholder="X-Custom-Header: value"></textarea>
    <div class="field-hint">Note: browser calls work to endpoints that allow CORS (localhost included).</div>`;
  const q = (s) => body.querySelector(s);
  if (existing) {
    q("[data-name]").value = existing.name || "";
    q("[data-format]").value = existing.format || "openai";
    q("[data-baseurl]").value = existing.baseUrl || "";
    q("[data-key]").value = existing.apiKey || "";
    q("[data-models]").value = (existing.models || []).map((m) => (typeof m === "string" ? m : m.id)).join(", ");
    const hdrs = existing.headers || {};
    q("[data-headers]").value = Object.entries(hdrs).map(([k, v]) => `${k}: ${v}`).join("\n");
  }
  const save = document.createElement("button");
  save.className = "btn btn-primary";
  save.textContent = existing ? "Save changes" : "Add provider";
  save.addEventListener("click", () => {
    const name = q("[data-name]").value.trim();
    const baseUrl = q("[data-baseurl]").value.trim().replace(/\/+$/, "");
    if (!name || !baseUrl) { toast("Name and base URL are required.", "err"); return; }
    const headers = {};
    for (const line of q("[data-headers]").value.split("\n")) {
      const m = line.match(/^([\w-]+)\s*:\s*(.+)$/);
      if (m) headers[m[1]] = m[2].trim();
    }
    const models = q("[data-models]").value.split(",").map((x) => x.trim()).filter(Boolean).map((id) => ({ id, name: id }));
    store.upsertCustomProvider({
      id: existing?.id,
      name,
      format: q("[data-format]").value,
      baseUrl,
      apiKey: q("[data-key]").value.trim(),
      enabled: existing?.enabled !== false,
      models,
      headers: Object.keys(headers).length ? headers : undefined,
    });
    toast(`Provider "${name}" saved.`, "ok");
    document.querySelector(".modal-backdrop")?.remove();
    onDone?.();
    deps.renderChat();
  });
  openModal({ title: existing ? "Edit custom provider" : "Add custom provider", body, foot: [save] });
}

// ---------- data tab ----------

function renderData(root, rerender) {
  root.innerHTML = `
    <p class="field-hint" style="margin:0 0 14px">
      Everything (chats, settings, keys) lives in this browser only. Nothing is synced to any server.
    </p>

    <label class="field-label" style="margin-top:0">Export</label>
    <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="exp-keys" /><span class="track"></span><span class="sw-label">Include API keys in export (keep the file private!)</span></label>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-outline" data-export>Export all data (JSON)</button>
      <button class="btn btn-outline" data-export-md>Export current chat (Markdown)</button>
    </div>

    <label class="field-label">Import</label>
    <input type="file" accept="application/json,.json" data-import />
    <div class="field-hint">Importing replaces current data with the file's contents.</div>

    <div class="danger-zone">
      <h4>Danger zone</h4>
      <p>Delete everything: all chats, messages, providers, API keys and settings from this browser.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-outline" data-clear-chats>Delete all chats</button>
        <button class="btn btn-danger" data-clear-all>Clear ALL data</button>
      </div>
    </div>`;

  root.querySelector("[data-export]").addEventListener("click", () => {
    const includeKeys = root.querySelector("#exp-keys").checked;
    const payload = JSON.stringify(store.exportData({ includeKeys }), null, 2);
    downloadFile(`omnichat-backup-${new Date().toISOString().slice(0, 10)}.json`, payload, "application/json");
    toast("Export downloaded.", "ok");
  });

  root.querySelector("[data-export-md]").addEventListener("click", () => {
    const chat = store.activeChat();
    if (!chat || !chat.messages.length) { toast("Nothing to export.", "err"); return; }
    let md = `# ${chat.title}\n\n`;
    for (const m of chat.messages) {
      md += `## ${m.role === "user" ? "You" : deps.providerName(m.provider)}\n\n${m.error ? "Error: " + (m.content || "") : m.content || ""}\n\n`;
    }
    downloadFile(`${chat.title.replace(/[^\w\d-]+/g, "_").slice(0, 40) || "chat"}.md`, md, "text/markdown");
  });

  const importInput = root.querySelector("[data-import]");
  importInput.addEventListener("click", (e) => { e.target.value = ""; });
  importInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      const ok = await confirmDialog({
        title: "Import data",
        message: "This REPLACES all current chats, providers, keys and settings with the file's contents. Continue?",
        confirmLabel: "Replace",
        danger: true,
      });
      if (!ok) return;
      store.importData(payload, { replace: true });
      toast("Data imported.", "ok");
      deps.applyTheme();
      deps.renderChatList();
      deps.renderChat();
      rerender();
    } catch (err) {
      toast(`Import failed: ${err.message}`, "err");
    }
  });

  root.querySelector("[data-clear-chats]").addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Delete all chats",
      message: `Delete all ${store.getData().chats.length} chats? Providers, keys and settings are kept.`,
      confirmLabel: "Delete all",
      danger: true,
    });
    if (!ok) return;
    store.getData().chats = [];
    store.getData().activeChatId = null;
    store.save();
    deps.renderChatList();
    deps.renderChat();
    toast("All chats deleted.", "ok");
  });

  root.querySelector("[data-clear-all]").addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Clear ALL data",
      message: "This permanently deletes EVERYTHING — all chats, messages, custom providers, API keys and settings — from this browser. There is no undo.",
      confirmLabel: "Delete everything",
      danger: true,
      typeWord: "DELETE",
    });
    if (!ok) return;
    store.clearAllData();
    closePopovers();
    document.querySelector(".modal-backdrop")?.remove();
    deps.applyTheme();
    deps.renderChatList();
    deps.renderChat();
    toast("All data cleared. Fresh start!", "ok");
  });
}

// ---------- per-chat settings ----------

export function openChatSettings() {
  const chat = store.activeChat();
  if (!chat) return;
  const s = store.getSettings();
  const o = chat.overrides || {};
  const body = document.createElement("div");
  body.innerHTML = `
    <p class="field-hint" style="margin:0">Values left empty fall back to the global defaults in Settings.</p>

    <label class="field-label">System prompt for this chat</label>
    <textarea class="field" rows="4" data-o="systemPrompt" placeholder="Global default: ${escapeT(s.systemPrompt ? s.systemPrompt.slice(0, 60) : "none")}"></textarea>

    <div class="field-row">
      <div><label class="field-label">Temperature</label><input type="number" step="0.1" min="0" max="2" data-o="temperature" /></div>
      <div><label class="field-label">Top P</label><input type="number" step="0.05" min="0" max="1" data-o="topP" /></div>
    </div>
    <div class="field-row">
      <div><label class="field-label">Max output tokens</label><input type="number" step="1" min="1" data-o="maxTokens" /></div>
      <div><label class="field-label">Context limit</label><input type="number" step="1" min="0" data-o="contextLimit" /></div>
    </div>
    <label class="field-label">Stop sequences (comma-separated)</label>
    <input type="text" data-o="stop" />
    <div style="margin-top:14px">
      <label class="switch"><input type="checkbox" data-o-bool="stream" /><span class="track"></span><span class="sw-label">Stream responses</span></label>
    </div>`;
  for (const el of body.querySelectorAll("[data-o]")) {
    const key = el.dataset.o;
    el.value = o[key] !== undefined && o[key] !== null ? o[key] : "";
    el.addEventListener("input", () => {
      chat.overrides[key] = el.value;
      store.save();
    });
  }
  const streamEl = body.querySelector("[data-o-bool]");
  streamEl.checked = o.stream !== undefined ? Boolean(o.stream) : s.stream;
  streamEl.addEventListener("change", () => {
    chat.overrides.stream = streamEl.checked;
    store.save();
  });
  const reset = document.createElement("button");
  reset.className = "btn btn-outline";
  reset.textContent = "Reset to global defaults";
  reset.addEventListener("click", () => {
    chat.overrides = {};
    store.save();
    document.querySelector(".modal-backdrop")?.remove();
    deps.renderChat();
    toast("Chat settings reset.", "ok");
  });
  const done = document.createElement("button");
  done.className = "btn btn-primary";
  done.textContent = "Done";
  done.addEventListener("click", () => document.querySelector(".modal-backdrop")?.remove());
  openModal({ title: "Chat settings", body, foot: [reset, done] });
}
