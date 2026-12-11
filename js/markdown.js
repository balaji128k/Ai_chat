// Minimal, dependency-free Markdown renderer. Escapes all HTML first, then
// emits only whitelisted markup — safe against injected content from any model.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c]);
}

function safeUrl(url) {
  const u = String(url).trim();
  if (/^(https?:\/\/|mailto:)/i.test(u)) return escapeHtml(u);
  return null;
}

export function renderMarkdown(src) {
  if (!src) return "";
  const codeBlocks = [];

  // 1. pull out fenced code blocks
  let text = String(src).replace(/\r\n/g, "\n");
  text = text.replace(/```([\w+#.-]*)[^\S\n]*\n([\s\S]*?)(?:```|$)/g, (m, lang, code) => {
    const i = codeBlocks.length;
    codeBlocks.push({ lang: lang || "text", code });
    return `\u0000CODEBLOCK${i}\u0000`;
  });

  // 2. process block-level structure line by line
  const lines = text.split("\n");
  const out = [];
  let i = 0;

  const inline = (s) => renderInline(s);

  while (i < lines.length) {
    const line = lines[i];

    const cbMatch = line.match(/^\u0000CODEBLOCK(\d+)\u0000\s*$/);
    if (cbMatch) {
      out.push(renderCodeBlock(codeBlocks[Number(cbMatch[1])]));
      i++;
      continue;
    }

    if (/^\s*$/.test(line)) { i++; continue; }

    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      const level = m[1].length;
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    if ((m = line.match(/^>\s?(.*)$/))) {
      const buf = [m[1]];
      i++;
      while (i < lines.length && (m = lines[i].match(/^>\s?(.*)$/))) { buf.push(m[1]); i++; }
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const parseRow = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const header = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(parseRow(lines[i])); i++; }
      let html = "<table><thead><tr>" + header.map((h) => `<th>${inline(h)}</th>`).join("") + "</tr></thead><tbody>";
      for (const r of rows) html += "<tr>" + r.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>";
      html += "</tbody></table>";
      out.push(html);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          item += " " + lines[i].trim();
          i++;
        }
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }

    // paragraph: consecutive non-empty, non-structural lines
    const para = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^\u0000CODEBLOCK\d+\u0000\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !/^\s*\|.*\|\s*$/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    out.push(`<p>${para.map(inline).join("<br>")}</p>`);
  }

  return out.join("\n");
}

function renderCodeBlock({ lang, code }) {
  const escaped = escapeHtml(code.replace(/\n$/, ""));
  return (
    `<div class="codeblock">` +
    `<div class="codeblock-head"><span>${escapeHtml(lang)}</span>` +
    `<button class="copy-code" data-code>Copy</button></div>` +
    `<pre><code>${escaped}</code></pre></div>`
  );
}

function renderInline(s) {
  let out = escapeHtml(s);

  // images [alt](url) -> skip; links [text](url)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, alt, url) => {
    const u = safeUrl(url);
    return u ? `<img src="${u}" alt="${alt}" style="max-width:100%;border-radius:8px">` : m;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, text, url) => {
    const u = safeUrl(url);
    return u ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${text}</a>` : m;
  });
  // autolink bare URLs
  out = out.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g, (m, pre, url) =>
    `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
  );

  out = out.replace(/`([^`\n]+)`/g, (m, c) => `<code class="inline">${c}</code>`);
  out = out.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[\s.,;:!?(])\*([^*\n]+)\*(?=$|[\s.,;:!?(])/g, "$1<em>$2</em>");
  out = out.replace(/(^|[\s.,;:!?(])_([^_\n]+)_(?=$|[\s.,;:!?(])/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  out = out.replace(/\[\[([^\]]+)\]\]/g, "<mark>$1</mark>");
  return out;
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 4));
}
