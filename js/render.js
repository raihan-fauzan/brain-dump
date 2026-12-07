// Tiny renderer for our own Markdown subset. Everything is escaped; no HTML
// from notes is ever trusted or injected.

import { parseTaskLine, extractTasks, PROCESSED_MARKER } from "./note.js";

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function checkbox(checked, attrs = "") {
  return `<input type="checkbox"${checked ? " checked" : ""} ${attrs}>`;
}

/** Escape text, then wrap search matches in <mark>. */
export function highlightHtml(text, tokens = []) {
  const source = String(text ?? "");
  const escapedTokens = tokens
    .filter((t) => t && t.trim())
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!escapedTokens.length) return escapeHtml(source);

  const re = new RegExp(`(${escapedTokens.join("|")})`, "gi");
  return source
    .split(re)
    .map((part, i) => (i % 2 ? `<mark class="hit">${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join("");
}

/**
 * Render a note document to HTML.
 * @param {string} doc
 * @param {{linkTasks?: boolean, skipTitle?: boolean}} opts
 *   linkTasks: checkboxes carry data-line so they can be toggled
 *   skipTitle: drop the leading "# title" heading (the page already shows it)
 */
export function renderDocument(doc, opts = {}) {
  const lines = doc.split("\n");
  const tasks = new Map(extractTasks(doc).map((t) => [t.lineIndex, t]));
  const out = [];
  let listOpen = false;
  let paragraph = [];
  let seenFirstLine = false;

  const closeList = () => {
    if (listOpen) {
      out.push("</ul>");
      listOpen = false;
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(escapeHtml).join("\n")}</p>`);
      paragraph = [];
    }
  };

  lines.forEach((line, index) => {
    if (line.includes(PROCESSED_MARKER)) {
      flushParagraph();
      closeList();
      if (opts.showDivider !== false) {
        out.push('<hr class="processed-divider">');
      }
      return;
    }

    if (/^<!-- brain-dump:direct:(task|note) -->$/.test(line)) return;
    const trimmed = line.trim();

    if (trimmed === "") {
      flushParagraph();
      closeList();
      return;
    }

    const isFirstLine = !seenFirstLine;
    seenFirstLine = true;

    if (isFirstLine && opts.skipTitle && /^#\s/.test(trimmed)) {
      return;
    }

    if (/^###\s/.test(trimmed)) {
      flushParagraph();
      closeList();
      out.push(`<h3>${escapeHtml(trimmed.replace(/^###\s*/, ""))}</h3>`);
      return;
    }
    if (/^##\s/.test(trimmed)) {
      flushParagraph();
      closeList();
      out.push(`<h2>${escapeHtml(trimmed.replace(/^##\s*/, ""))}</h2>`);
      return;
    }
    if (/^#\s/.test(trimmed)) {
      flushParagraph();
      closeList();
      out.push(`<h1>${escapeHtml(trimmed.replace(/^#\s*/, ""))}</h1>`);
      return;
    }

    const task = parseTaskLine(line);
    if (task) {
      flushParagraph();
      if (!listOpen) {
        out.push("<ul>");
        listOpen = true;
      }
      out.push(renderTaskRow({ ...tasks.get(index), lineIndex: index, tag: "li", interactive: Boolean(opts.linkTasks) && !tasks.get(index).readOnly }));
      return;
    }

    if (/^[-*]\s/.test(trimmed)) {
      flushParagraph();
      if (!listOpen) {
        out.push("<ul>");
        listOpen = true;
      }
      out.push(`<li class="task-row plain"><span class="task-text">${escapeHtml(trimmed.replace(/^[-*]\s*/, ""))}</span></li>`);
      return;
    }

    paragraph.push(line);
  });

  flushParagraph();
  closeList();
  return out.join("\n");
}

/** A single task row used by the cross-note tasks view. */
export function renderTaskRow(task) {
  const { noteId, lineIndex, text, done, later, archived, priority, deadline, workday,
    showLater = true, interactive = true, tag = "div", depth = 0, parentText = "" } = task;
  const attrs = 'data-line="' + lineIndex + '"' + (noteId ? ' data-note="' + escapeHtml(noteId) + '"' : "");
  const action = (name, label, cls = "") => '<button type="button" class="task-action ' + cls + '" data-task-action="' + name + '" ' + attrs + '>' + label + '</button>';
  const flag = priority || (later ? "Later" : "");
  const today = new Date();
  const localDate = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
  const metadata = [
    flag ? '<span class="priority priority-' + flag.toLowerCase() + '">⚑ ' + flag + '</span>' : "",
    workday ? '<span>Work: <time datetime="' + workday + '">' + workday + '</time></span>' : "",
    deadline ? '<span class="' + (!done && !archived && deadline < localDate ? "overdue" : "") + '">Due: <time datetime="' + deadline + '">' + deadline + '</time></span>' : "",
    archived ? '<span>Archived</span>' : ""
  ].filter(Boolean).join(" ");
  return '<' + tag + ' class="task-row' + (done ? " checked" : "") + (later ? " later" : "") + (archived ? " archived" : "") + '" style="--depth:' + Math.min(depth, 4) + '">' +
    '<input type="checkbox"' + (done ? " checked" : "") + ' aria-label="' + escapeHtml((done ? "Reopen " : "Complete ") + text) + '" ' + attrs + (!interactive || archived ? " disabled" : "") + '>' +
    '<div class="task-content">' + (parentText && noteId ? '<span class="task-parent">↳ ' + escapeHtml(parentText) + '</span>' : "") +
    '<span class="task-text">' + escapeHtml(text) + '</span>' + (metadata ? '<span class="task-meta">' + metadata + '</span>' : "") + '</div>' +
    (interactive && showLater && !archived ? '<button type="button" class="later-btn" ' + attrs + ' aria-pressed="' + Boolean(later) + '">' + (later ? "To do" : "Later") + '</button>' : "") +
    (interactive ? '<details class="task-menu"><summary aria-label="Actions for ' + escapeHtml(text) + '">•••</summary><div class="task-menu-items">' +
      (archived ? action("restore", "Restore subtree") : action("edit", "Edit task") + action("subtask", "Add subtask") + action("archive", "Archive subtree")) +
      action("delete", "Delete subtree", "danger-text") + '</div></details>' : "") + '</' + tag + '>';
}
