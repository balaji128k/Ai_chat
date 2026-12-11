// Small UI helpers: toasts, modals, popovers, icons.

let toastTimer = 0;

export function toast(message, type = "") {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity .25s";
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

export function openModal({ title, body, foot, narrow = false, onClose = null, build }) {
  const root = document.getElementById("modal-root");
  root.innerHTML = "";
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const modal = document.createElement("div");
  modal.className = `modal${narrow ? " narrow" : ""}`;
  modal.innerHTML = `
    <div class="modal-head">
      <h3></h3>
      <button class="icon-btn" data-close title="Close">✕</button>
    </div>`;
  modal.querySelector("h3").textContent = title;
  const bodyEl = document.createElement("div");
  bodyEl.className = "modal-body";
  if (typeof body === "string") bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);
  modal.appendChild(bodyEl);

  let footEl = null;
  if (foot) {
    footEl = document.createElement("div");
    footEl.className = "modal-foot";
    if (typeof foot === "string") footEl.innerHTML = foot;
    else foot.forEach((b) => footEl.appendChild(b));
    modal.appendChild(footEl);
  }

  backdrop.appendChild(modal);
  root.appendChild(backdrop);

  const close = () => {
    root.innerHTML = "";
    document.removeEventListener("keydown", onKey);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
  };
  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) close(); });
  modal.querySelector("[data-close]").addEventListener("click", close);

  build?.({ modal, bodyEl, close });
  const firstInput = modal.querySelector("input, textarea, select, button.btn-primary");
  if (firstInput) setTimeout(() => firstInput.focus(), 30);
  return close;
}

export function confirmDialog({ title, message, confirmLabel = "Confirm", danger = false, typeWord = null }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { done = true; close(); resolve(v); };
    const body = document.createElement("div");
    body.innerHTML = `<p style="margin:0 0 10px;white-space:pre-wrap">${escapeHtmlMessage(message)}</p>`;
    let input = null;
    if (typeWord) {
      const wrap = document.createElement("div");
      wrap.innerHTML = `<label class="field-label">Type <b>${typeWord}</b> to confirm</label>
        <input type="text" autocomplete="off" spellcheck="false" />`;
      body.appendChild(wrap);
      input = wrap.querySelector("input");
    }
    const cancel = document.createElement("button");
    cancel.className = "btn btn-outline";
    cancel.textContent = "Cancel";
    cancel.onclick = () => finish(false);
    const ok = document.createElement("button");
    ok.className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
    ok.textContent = confirmLabel;
    ok.onclick = () => {
      if (input && input.value.trim() !== typeWord) {
        input.focus();
        toast(`Type "${typeWord}" exactly to confirm.`, "err");
        return;
      }
      finish(true);
    };
    const close = openModal({
      title,
      body,
      foot: [cancel, ok],
      narrow: true,
      onClose: () => { if (!done) resolve(false); },
      build: ({ modal }) => {
        if (input) {
          input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok.click(); });
          setTimeout(() => input.focus(), 40);
        }
      },
    });
  });
}

function escapeHtmlMessage(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function closePopovers() {
  document.getElementById("popover-root").innerHTML = "";
}

export function openPopover(anchor, build, { align = "start", width = null } = {}) {
  closePopovers();
  const root = document.getElementById("popover-root");
  const pop = document.createElement("div");
  pop.className = "popover";
  if (width) pop.style.width = width + "px";
  build(pop);
  root.appendChild(pop);

  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  let left = align === "end" ? r.right - pw : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
  let top = r.bottom + 6;
  if (top + ph > window.innerHeight - 8) {
    top = Math.max(8, r.top - ph - 6);
  }
  pop.style.left = left + "px";
  pop.style.top = top + "px";

  const onDoc = (e) => {
    if (!pop.contains(e.target) && !anchor.contains(e.target)) closePopovers();
  };
  const onKey = (e) => { if (e.key === "Escape") { closePopovers(); document.removeEventListener("keydown", onKey); } };
  setTimeout(() => document.addEventListener("mousedown", onDoc));
  document.addEventListener("keydown", onKey);
  pop.addEventListener("cleanup", () => document.removeEventListener("keydown", onKey));
  return pop;
}
