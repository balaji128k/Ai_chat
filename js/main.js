// OmniChat main application logic: chat UI, sending/streaming, model picker.

import * as store from "./storage.js";
import { BUILT_IN_PROVIDERS, findProvider } from "./providers.js";
import { streamChat, fetchModels } from "./api.js";
import { renderMarkdown, estimateTokens } from "./markdown.js";
import { toast, openPopover, closePopovers } from "./ui.js";
import { setupSettings, openSettings, openChatSettings } from "./settings.js";

const $ = (sel) => document.querySelector(sel);

let abortCtrl = null;
let generating = false;
let pendingAttachments = [];
let searchQuery = "";
let liveText = "";
let stickToBottom = true;

// ---------- provider resolution ----------

function resolveProvider(id) {
  const data = store.getData();
  return findProvider(id, { overrides: data.providers.builtIn, custom: data.providers.custom });
}

function providerName(id) {
  return resolveProvider(id)?.name || "Assistant";
}

function isReady(provider) {
  return Boolean(provider && provider.apiKey);
}

function currentModel(chat) {
  return chat?.model || store.getSettings().defaultModel || null;
}

function effectiveSettings(chat) {
  const s = store.getSettings();
  const o = chat?.overrides || {};
  const pick = (key) => (o[key] !== undefined && o[key] !== "" ? o[key] : s[key]);
  return {
    stream: pick("stream"),
    temperature: pick("temperature"),
    topP: pick("topP"),
    maxTokens: pick("maxTokens"),
    presencePenalty: pick("presencePenalty"),
    frequencyPenalty: pick("frequencyPenalty"),
    stop: pick("stop"),
    contextLimit: pick("contextLimit"),
    sendHistory: pick("sendHistory"),
    systemPrompt: pick("systemPrompt"),
  };
}

function applyTheme() {
  document.documentElement.dataset.theme = store.getSettings().theme;
}

function toggleTheme() {
  const cur = store.getSettings().theme;
  store.updateSettings({ theme: cur === "dark" ? "light" : "dark" });
  applyTheme();
}

setupSettings({
  resolveProvider,
  providerName,
  renderChat: () => renderChat(),
  renderChatList: () => renderChatList(),
  applyTheme,
});

// ---------- sidebar ----------

function relTime(ts) {
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function renderChatList() {
  const list = $("#chat-list");
  list.innerHTML = "";
  const data = store.getData();
  let chats = data.chats;
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    chats = chats.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.messages.some((m) => (m.content || "").toLowerCase().includes(q))
    );
  }
  if (!chats.length) {
    const div = document.createElement("div");
    div.className = "empty-hint";
    div.textContent = searchQuery ? "No chats match your search." : "No chats yet. Start a new one!";
    list.appendChild(div);
    return;
  }
  for (const chat of chats) {
    const item = document.createElement("div");
    item.className = `chat-item${chat.id === data.activeChatId ? " active" : ""}`;
    item.innerHTML = `
      <span class="chat-name"></span>
      <span class="chat-time">${relTime(chat.updatedAt)}</span>
      <span class="chat-actions">
        <button class="icon-btn" data-act="rename" title="Rename">✎</button>
        <button class="icon-btn" data-act="duplicate" title="Duplicate">⧉</button>
        <button class="icon-btn" data-act="delete" title="Delete">🗑</button>
      </span>`;
    item.querySelector(".chat-name").textContent = chat.title;
    item.addEventListener("click", (e) => {
      if (e.target.closest("[data-act]")) return;
      store.setActiveChat(chat.id);
      renderChatList();
      renderChat();
      if (window.innerWidth <= 860) $("#sidebar").classList.add("collapsed");
    });
    item.querySelector('[data-act="rename"]').addEventListener("click", () => renameChat(chat));
    item.querySelector('[data-act="duplicate"]').addEventListener("click", () => duplicateChat(chat));
    item.querySelector('[data-act="delete"]').addEventListener("click", async () => {
      const ok = await import("./ui.js").then((ui) =>
        ui.confirmDialog({
          title: "Delete chat",
          message: `Delete "${chat.title}"? This cannot be undone.`,
          confirmLabel: "Delete",
          danger: true,
        })
      );
      if (ok) {
        store.deleteChat(chat.id);
        renderChatList();
        renderChat();
      }
    });
    list.appendChild(item);
  }
}

async function renameChat(chat) {
  const { openModal } = await import("./ui.js");
  const body = document.createElement("div");
  body.innerHTML = `<label class="field-label">Chat name</label><input type="text" maxlength="120" />`;
  const input = body.querySelector("input");
  input.value = chat.title;
  const okBtn = document.createElement("button");
  okBtn.className = "btn btn-primary";
  okBtn.textContent = "Save";
  const closeRef = openModal({
    title: "Rename chat",
    body,
    foot: [okBtn],
    narrow: true,
    build: () => setTimeout(() => { input.focus(); input.select(); }, 30),
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") okBtn.click(); });
  okBtn.addEventListener("click", () => {
    const v = input.value.trim();
    if (v) { chat.title = v; store.save(); renderChatList(); renderChat(); }
    closeRef();
  });
}

function duplicateChat(chat) {
  const clone = JSON.parse(JSON.stringify(chat));
  clone.id = store.uid("chat");
  clone.title = chat.title + " (copy)";
  clone.createdAt = Date.now();
  clone.updatedAt = Date.now();
  store.getData().chats.unshift(clone);
  store.setActiveChat(clone.id);
  store.save();
  renderChatList();
  renderChat();
}

// ---------- chat rendering ----------

function ensureChat() {
  let chat = store.activeChat();
  if (!chat) chat = store.createChat(currentModel(null));
  return chat;
}

function renderChat() {
  const chat = store.activeChat();
  renderTopbar(chat);
  renderMessages(chat);
  renderUsageLine();
}

function renderTopbar(chat) {
  const model = currentModel(chat);
  const label = $("#model-label");
  const dot = $(".model-btn .model-dot");
  if (model) {
    const p = resolveProvider(model.providerId);
    label.textContent = model.modelId;
    label.title = `${p?.name || "?"} · ${model.modelId}`;
    dot.classList.toggle("on", isReady(p));
  } else {
    label.textContent = "Select a model";
    dot.classList.remove("on");
  }
  $("#chat-title-label").textContent = chat ? chat.title : "";
}

function providerInitials(chatModel) {
  if (!chatModel) return "✦";
  const p = resolveProvider(chatModel.providerId);
  if (!p) return "✦";
  const n = p.name;
  if (/openrouter/i.test(n)) return "OR";
  if (/anthropic|claude/i.test(n)) return "C";
  if (/gemini|google/i.test(n)) return "G";
  if (/groq/i.test(n)) return "Gq";
  if (/grok|xai/i.test(n)) return "Gk";
  if (/deepseek/i.test(n)) return "DS";
  if (/mistral/i.test(n)) return "M";
  return n.slice(0, 2).toUpperCase();
}

function renderMessages(chat) {
  const root = $("#messages");
  root.innerHTML = "";
  const inner = document.createElement("div");
  inner.className = "messages-inner";
  root.appendChild(inner);

  if (!chat || !chat.messages.length) {
    inner.appendChild(buildEmptyState());
    return;
  }
  for (const msg of chat.messages) {
    inner.appendChild(buildMessageEl(chat, msg));
  }
  scrollToBottom(false);
}

function buildEmptyState() {
  const div = document.createElement("div");
  div.className = "empty-state";
  div.innerHTML = `
    <div class="glyph">✦</div>
    <h2>One chat. Every AI.</h2>
    <p>Pick a model from any provider — OpenRouter, OpenAI, Claude, Gemini, Groq, Grok, DeepSeek and more — or add a custom endpoint. Your keys stay on this device.</p>
    <div class="suggestions">
      <button class="suggestion"><b>Explain a concept</b>Explain how HTTP/2 multiplexing works, with a diagram in text.</button>
      <button class="suggestion"><b>Write code</b>Write a Python script that watches a folder and syncs changes to S3.</button>
      <button class="suggestion"><b>Analyze</b>Compare SQLite, Postgres and DuckDB for an analytics workload.</button>
      <button class="suggestion"><b>Draft</b>Draft a friendly follow-up email after a job interview.</button>
    </div>`;
  div.querySelectorAll(".suggestion").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = btn.querySelector("b");
      $("#input").value = btn.textContent.slice(b.textContent.length).trim();
      autoGrow();
      renderEstLine();
      $("#input").focus();
    });
  });
  return div;
}

function usageText(msg) {
  if (!msg.usage) return "";
  const u = msg.usage;
  const parts = [];
  if (u.prompt_tokens != null) parts.push(`${u.prompt_tokens} in`);
  if (u.completion_tokens != null) parts.push(`${u.completion_tokens} out`);
  if (u.cost != null && Number(u.cost) > 0) parts.push(`$${Number(u.cost).toFixed(5)}`);
  return parts.join(" · ");
}

function buildMessageEl(chat, msg, { streaming = false } = {}) {
  const el = document.createElement("div");
  el.className = `msg ${msg.role}${msg.error ? " error" : ""}`;
  el.dataset.id = msg.id;

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  if (msg.role === "user") {
    avatar.innerHTML = '<svg class="ic" viewBox="0 0 24 24" style="width:16px;height:16px"><circle cx="12" cy="8" r="4" fill="currentColor"/><path d="M4 20c1.5-4 5-6 8-6s6.5 2 8 6" fill="currentColor"/></svg>';
  } else {
    avatar.textContent = providerInitials(msg.provider ? { providerId: msg.provider } : currentModel(chat));
    avatar.style.fontSize = "12px";
  }
  el.appendChild(avatar);

  const body = document.createElement("div");
  body.className = "msg-body";

  const head = document.createElement("div");
  head.className = "msg-head";
  const author = document.createElement("span");
  author.className = "msg-author";
  author.textContent = msg.role === "user" ? "You" : providerName(msg.provider);
  head.appendChild(author);
  const sub = document.createElement("span");
  sub.className = "msg-sub";
  const bits = [];
  if (msg.role === "assistant" && msg.model) bits.push(msg.model);
  if (msg.role === "assistant" && msg.usage) {
    const u = usageText(msg);
    if (u) bits.push(u);
  }
  sub.textContent = bits.join(" · ");
  if (bits.length) head.appendChild(sub);
  body.appendChild(head);

  if (msg.attachments?.length) {
    const att = document.createElement("div");
    att.className = "msg-attachments";
    for (const a of msg.attachments) {
      const img = document.createElement("img");
      img.src = a.dataUrl;
      img.alt = a.name || "attachment";
      img.addEventListener("click", () => window.open(a.dataUrl, "_blank"));
      att.appendChild(img);
    }
    body.appendChild(att);
  }

  if (msg.error) {
    body.appendChild(buildErrorBubble(msg));
  } else {
    if (msg.reasoning) body.appendChild(buildThinking(msg.reasoning));
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (msg.role === "user") {
      bubble.textContent = msg.content;
    } else if (streaming) {
      bubble.classList.add("cursor-blink");
      bubble.innerHTML = renderMarkdown(liveText);
    } else {
      bubble.innerHTML = msg.content ? renderMarkdown(msg.content) : '<span style="color:var(--text-3)">(empty response)</span>';
    }
    body.appendChild(bubble);
    if (!streaming) body.appendChild(buildActions(chat, msg, bubble));
  }

  el.appendChild(body);
  return el;
}

function buildErrorBubble(msg) {
  const wrap = document.createElement("div");
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.innerHTML = `<div class="error-title">⚠ Request failed</div>`;
  const pre = document.createElement("div");
  pre.style.cssText = "white-space:pre-wrap;font-size:13.5px;color:var(--text-2)";
  pre.textContent = msg.content || "Unknown error.";
  bubble.appendChild(pre);
  wrap.appendChild(bubble);
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  actions.style.opacity = "1";
  const retry = document.createElement("button");
  retry.className = "icon-btn";
  retry.textContent = "↻";
  retry.title = "Retry";
  retry.addEventListener("click", async () => {
    if (generating) return;
    const chat = store.activeChat();
    chat.messages = chat.messages.filter((m) => m.id !== msg.id);
    store.save();
    renderChat();
    await generate(chat);
  });
  actions.appendChild(retry);
  wrap.appendChild(actions);
  return wrap;
}

function buildThinking(text, open = false) {
  const det = document.createElement("details");
  det.className = "thinking";
  if (open) det.open = true;
  det.innerHTML = `<summary>Thinking…</summary><div class="thinking-body"></div>`;
  det.querySelector(".thinking-body").textContent = text;
  return det;
}

function buildActions(chat, msg, bubble) {
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  const mk = (label, title, fn) => {
    const b = document.createElement("button");
    b.className = "icon-btn";
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", fn);
    actions.appendChild(b);
  };
  mk("⧉", "Copy message", () => {
    navigator.clipboard.writeText(msg.content || "").then(() => toast("Copied.", "ok"));
  });
  if (msg.role === "assistant") {
    mk("↻", "Regenerate", () => regenerate(chat, msg));
  } else {
    mk("✎", "Edit & resend", () => editMessage(chat, msg, bubble));
  }
  mk("🗑", "Delete message", () => {
    chat.messages = chat.messages.filter((m) => m.id !== msg.id);
    store.save();
    renderChat();
  });
  return actions;
}

function editMessage(chat, msg, bubble) {
  const box = document.createElement("div");
  box.className = "edit-box";
  const ta = document.createElement("textarea");
  ta.className = "field";
  ta.value = msg.content;
  const row = document.createElement("div");
  row.className = "row";
  const cancel = document.createElement("button");
  cancel.className = "btn btn-outline";
  cancel.textContent = "Cancel";
  cancel.onclick = () => renderChat();
  const save = document.createElement("button");
  save.className = "btn btn-primary";
  save.textContent = "Save & resend";
  save.onclick = async () => {
    msg.content = ta.value;
    const idx = chat.messages.findIndex((m) => m.id === msg.id);
    chat.messages = chat.messages.slice(0, idx + 1);
    store.save();
    renderChat();
    await generate(chat);
  };
  row.append(cancel, save);
  box.append(ta, row);
  bubble.replaceWith(box);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

async function regenerate(chat, assistantMsg) {
  if (generating) { toast("Wait for the current response to finish.", "err"); return; }
  const idx = chat.messages.findIndex((m) => m.id === assistantMsg.id);
  chat.messages = chat.messages.slice(0, idx);
  store.save();
  renderChat();
  await generate(chat);
}

// ---------- model picker ----------

function escapeT(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderModelPicker(anchor = $("#btn-model")) {
  const data = store.getData();
  const chat = store.activeChat();
  const current = currentModel(chat);

  openPopover(anchor, (pop) => {
    pop.innerHTML = `
      <div class="popover-head"><input type="search" placeholder="Filter models…" /></div>
      <div class="popover-list"></div>
      <div class="popover-foot">
        <button class="btn btn-outline btn-block" data-custom>+ Use a custom model ID</button>
      </div>`;
    const listEl = pop.querySelector(".popover-list");
    const filterInput = pop.querySelector("input");

    const renderList = (q = "") => {
      listEl.innerHTML = "";
      const lc = q.toLowerCase();
      const enabled = [
        ...BUILT_IN_PROVIDERS.map((p) => resolveProvider(p.id)),
        ...data.providers.custom.map((p) => ({ ...p })),
      ].filter((p) => p && p.enabled !== false);

      let any = false;
      for (const provider of enabled) {
        const cached = store.getCachedModels(provider.id)?.models || null;
        const models = cached?.length ? cached : (provider.models || []).map((id) => ({ id, name: id }));
        const filtered = models.filter(
          (m) => !lc || m.id.toLowerCase().includes(lc) || (m.name || "").toLowerCase().includes(lc)
        );
        if (lc && !filtered.length && !provider.name.toLowerCase().includes(lc)) continue;
        any = true;

        const label = document.createElement("div");
        label.className = "model-group-label";
        const nameSpan = document.createElement("span");
        nameSpan.textContent = provider.name;
        label.appendChild(nameSpan);
        if (!isReady(provider)) {
          const warn = document.createElement("span");
          warn.textContent = "needs API key";
          warn.style.cssText = "color:var(--warn);font-weight:600;text-transform:none;letter-spacing:0";
          label.appendChild(warn);
        } else if (!cached?.length) {
          const loadBtn = document.createElement("button");
          loadBtn.className = "mini-btn";
          loadBtn.textContent = "load all";
          loadBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            loadBtn.textContent = "loading…";
            try {
              const models = await fetchModels(provider);
              store.setCachedModels(provider.id, models);
              toast(`${provider.name}: ${models.length} models loaded.`, "ok");
              renderList(filterInput.value);
            } catch (err) {
              loadBtn.textContent = "failed";
              toast(shortErr(err).split("\n")[0], "err");
            }
          });
          label.appendChild(loadBtn);
        }
        listEl.appendChild(label);

        for (const m of filtered.slice(0, 300)) {
          const opt = document.createElement("button");
          opt.className = "model-opt";
          const selected = current && current.providerId === provider.id && current.modelId === m.id;
          if (selected) opt.classList.add("selected");
          let meta = "";
          if (m.pricing) meta = `$${(+m.pricing.prompt).toFixed(2)}/M in · $${(+m.pricing.completion).toFixed(2)}/M out`;
          else if (m.context) meta = `${Math.round(m.context / 1000)}k ctx`;
          opt.innerHTML = `
            ${selected ? '<svg class="check" viewBox="0 0 24 24"><path d="M5 13l4 4L19 7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '<span style="width:15px"></span>'}
            <span class="m-id">${escapeT(m.id)}</span>
            ${meta ? `<span class="m-meta">${escapeT(meta)}</span>` : ""}`;
          opt.addEventListener("click", () => selectModel(provider.id, m.id));
          listEl.appendChild(opt);
        }
      }
      if (!any) {
        const div = document.createElement("div");
        div.className = "list-empty";
        div.textContent = "No models found. Enable a provider in Settings and add its API key.";
        listEl.appendChild(div);
      }
    };

    filterInput.addEventListener("input", () => renderList(filterInput.value.trim()));
    renderList();

    pop.querySelector("[data-custom]").addEventListener("click", () => {
      closePopovers();
      customModelModal();
    });

    setTimeout(() => filterInput.focus(), 30);
  });
}

function selectModel(providerId, modelId) {
  closePopovers();
  const chat = ensureChat();
  chat.model = { providerId, modelId };
  store.save();
  renderChat();
  const p = resolveProvider(providerId);
  if (p && !p.apiKey) {
    toast(`${p.name} needs an API key. Opening settings…`, "err");
    openSettings("providers");
  }
}

function customModelModal() {
  import("./ui.js").then(({ openModal }) => {
    const data = store.getData();
    const providers = [
      ...BUILT_IN_PROVIDERS.map((p) => resolveProvider(p.id)),
      ...data.providers.custom.map((p) => ({ ...p })),
    ].filter(Boolean);
    const body = document.createElement("div");
    body.innerHTML = `
      <label class="field-label">Provider</label>
      <select></select>
      <label class="field-label">Model ID</label>
      <input type="text" placeholder="e.g. vendor/model-name" />
      <div class="field-hint">Use the exact model ID the provider expects. It is sent as-is in the API call.</div>`;
    const sel = body.querySelector("select");
    for (const p of providers) {
      const o = document.createElement("option");
      o.value = p.id;
      o.textContent = p.name;
      sel.appendChild(o);
    }
    const idInput = body.querySelector("input");
    const ok = document.createElement("button");
    ok.className = "btn btn-primary";
    ok.textContent = "Use this model";
    const closeRef = openModal({ title: "Custom model", body, foot: [ok], narrow: true, build: () => setTimeout(() => idInput.focus(), 40) });
    ok.addEventListener("click", () => {
      const modelId = idInput.value.trim();
      if (!modelId) { idInput.focus(); return; }
      closeRef();
      selectModel(sel.value, modelId);
    });
  });
}

// ---------- sending ----------

function buildContext(chat) {
  const s = effectiveSettings(chat);
  let history = chat.messages.filter((m) => !m.error);
  if (!s.sendHistory) history = history.slice(-1);
  else if (s.contextLimit > 0) history = history.slice(-s.contextLimit - 1);
  return history.map((m) => ({
    role: m.role,
    content: m.content,
    attachments: m.attachments,
  }));
}

async function generate(chat) {
  const model = currentModel(chat);
  if (!model) {
    toast("Pick a model first.", "err");
    renderModelPicker();
    return;
  }
  const provider = resolveProvider(model.providerId);
  if (!provider) { toast("Provider no longer configured.", "err"); return; }
  if (!provider.apiKey) {
    toast(`${provider.name} needs an API key.`, "err");
    openSettings("providers");
    return;
  }

  const s = effectiveSettings(chat);
  const context = buildContext(chat);
  const placeholder = {
    id: store.uid("msg"),
    role: "assistant",
    content: "",
    provider: provider.id,
    model: model.modelId,
    createdAt: Date.now(),
  };

  generating = true;
  setGeneratingUI(true);
  let buffer = "";
  let reasoningBuf = "";
  let lastRender = 0;
  let notice = null;

  const root = $("#messages");
  let inner = root.querySelector(".messages-inner");
  if (!inner) { renderMessages(chat); inner = root.querySelector(".messages-inner"); }
  root.querySelector(".empty-state")?.remove();
  liveText = "";
  const streamEl = buildMessageEl(chat, placeholder, { streaming: true });
  inner.appendChild(streamEl);
  scrollToBottom(true);

  abortCtrl = new AbortController();
  const result = await streamChat({
    provider,
    model: model.modelId,
    messages: context,
    systemPrompt: s.systemPrompt || "",
    overrides: s,
    signal: abortCtrl.signal,
    onDelta: (t) => {
      buffer += t;
      liveText = buffer;
      const now = performance.now();
      if (now - lastRender > 90) {
        lastRender = now;
        updateStreamBubble(streamEl, buffer, reasoningBuf);
        scrollToBottom(true);
      }
    },
    onReasoning: (t) => {
      reasoningBuf += t;
      const now = performance.now();
      if (now - lastRender > 90) {
        lastRender = now;
        updateStreamBubble(streamEl, buffer, reasoningBuf);
        scrollToBottom(true);
      }
    },
    onNotice: (n) => { notice = n; },
  }).catch((err) => ({ __error: err }));

  generating = false;
  abortCtrl = null;
  setGeneratingUI(false);
  liveText = "";

  const err = result?.__error;
  if (err && err.name === "AbortError") {
    if (buffer || reasoningBuf) {
      store.addMessage(chat, { ...placeholder, content: buffer, reasoning: reasoningBuf || undefined, stopped: true });
    }
    renderChat();
    return;
  }
  if (err) {
    store.addMessage(chat, { ...placeholder, content: shortErr(err), error: true });
    renderChat();
    return;
  }

  store.addMessage(chat, {
    ...placeholder,
    content: buffer,
    reasoning: reasoningBuf || undefined,
    usage: result || undefined,
    notice: notice || undefined,
  });

  if (store.getSettings().autoTitle && chat.title === "New chat") {
    const firstUser = chat.messages.find((m) => m.role === "user");
    if (firstUser) chat.title = firstUser.content.slice(0, 60).replace(/\s+/g, " ").trim() || "New chat";
  }
  store.save();
  renderChat();
}

function updateStreamBubble(streamEl, buffer, reasoningBuf) {
  const bubble = streamEl.querySelector(".bubble");
  if (!bubble) return;
  if (reasoningBuf) {
    let det = streamEl.querySelector("details.thinking");
    if (!det) {
      det = buildThinking(reasoningBuf, true);
      bubble.before(det);
    } else {
      det.querySelector(".thinking-body").textContent = reasoningBuf;
    }
  }
  bubble.innerHTML = renderMarkdown(buffer);
  bubble.classList.toggle("cursor-blink", !buffer);
}

function shortErr(err) {
  return (err?.message || String(err)).slice(0, 2000);
}

async function send() {
  if (generating) return;
  const input = $("#input");
  const text = input.value.trim();
  if (!text && !pendingAttachments.length) return;

  const chat = ensureChat();
  store.addMessage(chat, {
    role: "user",
    content: text,
    attachments: pendingAttachments.length ? [...pendingAttachments] : undefined,
  });
  input.value = "";
  autoGrow();
  pendingAttachments = [];
  renderAttachBar();
  renderChatList();
  renderChat();
  await generate(chat);
}

function setGeneratingUI(on) {
  $("#btn-send").classList.toggle("hidden", on);
  $("#btn-stop").classList.toggle("hidden", !on);
  $("#input").placeholder = on
    ? "Generating… press Stop to interrupt"
    : "Send a message… (Enter to send, Shift+Enter for newline)";
}

function stopGenerating() {
  abortCtrl?.abort();
}

// ---------- attachments ----------

function renderAttachBar() {
  const bar = $("#attach-bar");
  bar.innerHTML = "";
  bar.classList.toggle("hidden", !pendingAttachments.length);
  for (const a of pendingAttachments) {
    const chip = document.createElement("div");
    chip.className = "attach-chip";
    const img = document.createElement("img");
    img.src = a.dataUrl;
    const name = document.createElement("span");
    name.textContent = a.name || "image";
    const rm = document.createElement("button");
    rm.className = "rm";
    rm.textContent = "✕";
    rm.title = "Remove";
    rm.addEventListener("click", () => {
      pendingAttachments = pendingAttachments.filter((x) => x !== a);
      renderAttachBar();
    });
    chip.append(img, name, rm);
    bar.appendChild(chip);
  }
}

function handleFiles(files) {
  for (const file of files) {
    if (!file.type.startsWith("image/")) { toast("Only image attachments are supported.", "err"); continue; }
    if (file.size > 6 * 1024 * 1024) { toast(`"${file.name}" is over 6MB — skipping.`, "err"); continue; }
    const reader = new FileReader();
    reader.onload = () => {
      pendingAttachments.push({ name: file.name, mimeType: file.type, dataUrl: reader.result });
      renderAttachBar();
    };
    reader.readAsDataURL(file);
  }
}

// ---------- usage / composer meta ----------

function renderUsageLine() {
  const chat = store.activeChat();
  const el = $("#usage-line");
  if (!chat || !chat.messages.length) { el.textContent = ""; return; }
  let inTok = 0, outTok = 0, cost = 0, any = false;
  for (const m of chat.messages) {
    if (m.usage) {
      any = true;
      inTok += m.usage.prompt_tokens || 0;
      outTok += m.usage.completion_tokens || 0;
      cost += Number(m.usage.cost) || 0;
    }
  }
  el.textContent = any
    ? `Session: ${inTok + outTok} tokens${cost > 0 ? ` · $${cost.toFixed(5)}` : ""}`
    : "";
}

function renderEstLine() {
  const chat = store.activeChat();
  const text = $("#input").value;
  const ctx = chat ? buildContext(chat) : [];
  const est = estimateTokens(text) + ctx.reduce((a, m) => a + estimateTokens(m.content), 0);
  $("#est-line").textContent = text ? `~${est} tokens in context` : "";
}

function scrollToBottom(force) {
  const root = $("#messages");
  if (force) stickToBottom = true;
  if (stickToBottom) root.scrollTop = root.scrollHeight;
}

function autoGrow() {
  const ta = $("#input");
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
}

// ---------- init ----------

function wireEvents() {
  $("#btn-new-chat").addEventListener("click", () => {
    const active = store.activeChat();
    if (active && !active.messages.length) {
      $("#input").focus();
      return;
    }
    store.createChat(currentModel(active));
    renderChatList();
    renderChat();
    $("#input").focus();
  });

  $("#btn-settings").addEventListener("click", () => openSettings("general"));
  $("#btn-theme").addEventListener("click", toggleTheme);
  $("#btn-chat-settings").addEventListener("click", openChatSettings);
  $("#btn-model").addEventListener("click", () => renderModelPicker());
  $("#btn-send").addEventListener("click", send);
  $("#btn-stop").addEventListener("click", stopGenerating);
  $("#btn-attach").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (e) => {
    handleFiles(e.target.files);
    e.target.value = "";
  });

  const input = $("#input");
  input.addEventListener("input", () => { autoGrow(); renderEstLine(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  $("#chat-search").addEventListener("input", (e) => {
    searchQuery = e.target.value.trim();
    renderChatList();
  });

  $("#btn-collapse").addEventListener("click", () => $("#sidebar").classList.toggle("collapsed"));
  $("#btn-menu").addEventListener("click", () => $("#sidebar").classList.toggle("collapsed"));

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("#chat-search").focus();
    }
  });

  $("#messages").addEventListener("scroll", () => {
    const root = $("#messages");
    stickToBottom = root.scrollHeight - root.scrollTop - root.clientHeight < 80;
  });

  document.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) { handleFiles(files); e.preventDefault(); }
  });

  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
  });

  $("#messages").addEventListener("click", (e) => {
    const btn = e.target.closest(".copy-code");
    if (!btn) return;
    const code = btn.closest(".codeblock")?.querySelector("code")?.textContent || "";
    navigator.clipboard.writeText(code).then(() => {
      btn.textContent = "Copied!";
      setTimeout(() => (btn.textContent = "Copy"), 1400);
    });
  });

  window.addEventListener("beforeunload", (e) => {
    if (generating) { e.preventDefault(); e.returnValue = ""; }
  });
}

function init() {
  applyTheme();
  wireEvents();

  if (!store.getData().chats.length) {
    store.createChat(store.getSettings().defaultModel);
  }
  if (!store.activeChat()) store.setActiveChat(store.getData().chats[0].id);

  renderChatList();
  renderChat();
  autoGrow();
  $("#input").focus();

  const hasKey = BUILT_IN_PROVIDERS.some((p) => store.getProviderOverrides(p.id).apiKey) ||
    store.getData().providers.custom.some((p) => p.apiKey);
  if (!hasKey) {
    setTimeout(() => toast("Welcome! Add an API key in Settings → Providers to start chatting.", "ok"), 600);
  }
}

init();
