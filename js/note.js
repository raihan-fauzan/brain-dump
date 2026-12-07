// Note document format + Markdown checklist parsing.
// The stored artifact IS the .md file: one string, portable, human-readable.

export const PROCESSED_MARKER = "<!-- brain-dump:processed -->";

/** `2026-11-22-1041` — sortable, filesystem-safe, human-readable. */
export function makeNoteId(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function uniqueNoteId(taken, date = new Date()) {
  const base = makeNoteId(date);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** `2026-11-22-1041` -> `22 Nov 2026 · 10:41` */
export function noteTitle(id, opts = {}) {
  return formatTitle(id, Boolean(opts.seconds));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatTitle(id, withSeconds) {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})?/.exec(id);
  if (!m) return id;
  const [, y, mo, d, h, mi, s] = m;
  const month = MONTHS[Number(mo) - 1] || mo;
  const base = `${Number(d)} ${month} ${y} · ${h}:${mi}`;
  return withSeconds && s ? `${base}:${s}` : base;
}

/**
 * Titles for a set of notes, with seconds added only where two notes share a
 * minute (so "two dumps in one minute" stays distinguishable in lists).
 * @param {string[]} ids
 * @returns {Map<string, string>}
 */
export function titlesFor(ids) {
  const minutes = new Map();
  const keyOf = (id) => /^(\d{4}-\d{2}-\d{2}-\d{4})/.exec(id)?.[1] ?? id;

  for (const id of ids) {
    const key = keyOf(id);
    minutes.set(key, (minutes.get(key) || 0) + 1);
  }

  const out = new Map();
  const seen = new Map();

  // Sorted so the "(2)" numbering is stable however the caller orders them.
  for (const id of [...ids].sort()) {
    let title = formatTitle(id, minutes.get(keyOf(id)) > 1);
    const n = (seen.get(title) || 0) + 1;
    seen.set(title, n);
    if (n > 1) title = `${title} (${n})`;
    out.set(id, title);
  }
  return out;
}

export function noteTimestamp(id) {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})?/.exec(id);
  if (!m) return 0;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(+y, +mo - 1, +d, +h, +mi, +(s || 0)).getTime();
}

// ---------- document assembly ----------

export function buildDocument(id, raw) {
  return `# ${noteTitle(id)}\n\n${raw.trim()}\n`;
}

/** Split a document into its immutable raw part and its replaceable processed part. */
export function splitDocument(doc) {
  const idx = doc.indexOf(PROCESSED_MARKER);
  if (idx === -1) {
    return { head: doc.replace(/\s+$/, ""), processed: null };
  }
  return {
    head: doc.slice(0, idx).replace(/\s+$/, ""),
    processed: doc.slice(idx + PROCESSED_MARKER.length).replace(/^\s*\n/, "").replace(/\s+$/, ""),
  };
}

/** Replace (or add) the processed section. Raw text is never touched. */
export function setProcessed(doc, output) {
  const { head } = splitDocument(doc);
  const body = output.trim();
  return `${head}\n\n${PROCESSED_MARKER}\n${body}\n`;
}

/** The raw dump text only — what gets sent to the LLM. */
export function rawDump(doc) {
  if (isDirectEntry(doc)) return "";
  const head = splitDocument(doc).head;
  const lines = head.split("\n");
  // drop the leading "# Title" heading and following blank line
  if (lines[0]?.startsWith("# ")) lines.shift();
  while (lines.length && lines[0].trim() === "") lines.shift();
  return lines.join("\n").trim();
}

export function hasProcessed(doc) {
  return splitDocument(doc).processed !== null;
}

// ---------- checklist parsing ----------

const TASK_RE = /^(\s*)- \[([ xX/])\]\s+(.*)$/;

export function parseTaskLine(line) {
  const m = TASK_RE.exec(line);
  if (!m) return null;
  const mark = m[2].toLowerCase();
  const { text, metadata } = taskMetadata(m[3]);
  return {
    indent: m[1].length,
    done: mark === "x",
    later: mark === "/" || (mark !== "x" && metadata.priority === "Later"),
    text,
    ...metadata,
  };
}

/** All tasks in a document, with their line index for in-place toggling. */
export function extractTasks(doc) {
  const out = [];
  const parents = [];
  const markerLine = doc.split("\n").findIndex((line) => line === PROCESSED_MARKER);
  const hasTitle = doc.startsWith("# ");
  doc.split("\n").forEach((line, i) => {
    const t = parseTaskLine(line);
    if (!t) {
      if (line.trim() && !/^\s/.test(line)) parents.length = 0;
      return;
    }
    while (parents.length && parents.at(-1).indent >= t.indent) parents.pop();
    const parent = parents.at(-1);
    const task = { lineIndex: i, ...t, readOnly: hasTitle && (markerLine === -1 || i < markerLine), depth: parents.length,
      parentLineIndex: parent?.lineIndex ?? null, parentText: parent?.text ?? "",
      archived: Boolean(t.archived || parent?.archived) };
    out.push(task);
    parents.push(task);
  });
  return out;
}

export function taskStats(doc) {
  const tasks = extractTasks(doc).filter((t) => !t.archived && !t.readOnly);
  const done = tasks.filter((t) => t.done).length;
  const later = tasks.filter((t) => t.later && !t.done).length;
  const todo = tasks.length - done - later;
  // `open` is kept as an alias for "still to do" so the UI badge stays simple.
  return { total: tasks.length, todo, done, later, open: todo };
}

/** Set a task to todo / done / later. Returns the new document. */
export function setTaskState(doc, lineIndex, state) {
  const lines = doc.split("\n");
  const t = parseTaskLine(lines[lineIndex] ?? "");
  if (!t) return doc;
  const mark = state === "done" ? "x" : state === "later" ? "/" : " ";
  if (t.priority === "Later" && state !== "later") delete t.priority;
  if (state === "later" && t.priority) t.priority = "Later";
  lines[lineIndex] = formatTaskLine({ ...t, done: mark === "x", later: mark === "/" });
  return lines.join("\n");
}

/** Flip `- [ ]` <-> `- [x]` on the given line. Returns the new document. */
export function toggleTask(doc, lineIndex) {
  const t = parseTaskLine(doc.split("\n")[lineIndex] ?? "");
  if (!t) return doc;
  return setTaskState(doc, lineIndex, t.done ? "todo" : "done");
}

/** Bullet lines under a `## <heading>` inside the processed part of a note. */
export function processedBullets(doc, heading) {
  const { processed } = splitDocument(doc);
  if (!processed) return [];
  const wanted = heading.trim().toLowerCase();
  const out = [];
  let inSection = false;

  for (const line of processed.split("\n")) {
    const h = /^##\s+(.*)$/.exec(line.trim());
    if (h) {
      inSection = h[1].trim().toLowerCase() === wanted;
      continue;
    }
    if (!inSection) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
    out.push((bullet ? bullet[1] : trimmed).trim());
  }
  return out;
}

/** The extracted reference notes for a dump. */
export function referenceNotes(doc) {
  return processedBullets(doc, "Notes");
}

/** Strip a trailing processed section so a note can be re-processed cleanly. */
export function stripProcessed(doc) {
  return splitDocument(doc).head + "\n";
}

// ---------- summary for list rows ----------

export function noteSummary(doc, maxLen = 140) {
  const raw = (rawDump(doc) || referenceNotes(doc).join(" ") || extractTasks(doc).map((t) => t.text).join(" ")).replace(/\s+/g, " ").trim();
  if (!raw) return "(empty)";
  return raw.length > maxLen ? `${raw.slice(0, maxLen - 1)}…` : raw;
}

/** Leading title text used for grouping in the tasks view. */
export function documentTitle(doc) {
  const first = doc.split("\n", 1)[0] ?? "";
  return first.startsWith("# ") ? first.slice(2).trim() : "Untitled";
}

// Task attributes remain inside Markdown, so ZIP export/import needs no sidecar.
export const PRIORITIES = ["P0", "P1", "P2", "Later"];
const META_RE = /\s*<!-- task:(.*?) -->$/;
function taskMetadata(text) {
  const match = META_RE.exec(text);
  if (!match) return { text, metadata: {} };
  try {
    const value = JSON.parse(match[1]);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { text, metadata: {} };
    const metadata = {};
    if (PRIORITIES.includes(value.priority)) metadata.priority = value.priority;
    if (validTaskDate(value.deadline)) metadata.deadline = value.deadline;
    if (validTaskDate(value.workday)) metadata.workday = value.workday;
    if (value.archived === true) metadata.archived = true;
    return { text: text.slice(0, match.index), metadata };
  } catch { return { text, metadata: {} }; }
}

export function validTaskDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

export function formatTaskLine(task) {
  const metadata = {};
  if (PRIORITIES.includes(task.priority)) metadata.priority = task.priority;
  for (const key of ["deadline", "workday"]) {
    if (task[key] && !validTaskDate(task[key])) throw new Error("Enter a valid " + key + " date.");
    if (task[key]) metadata[key] = task[key];
  }
  if (task.archived) metadata.archived = true;
  if (task.priority && !PRIORITIES.includes(task.priority)) throw new Error("Choose P0, P1, P2 or Later.");
  const text = String(task.text ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!text) throw new Error("Task title is required.");
  // Reserve our trailing comment syntax; user input must not inject metadata.
  const safe = text.replace(/<!--/g, "‹!--");
  const suffix = Object.keys(metadata).length ? " <!-- task:" + JSON.stringify(metadata) + " -->" : "";
  return " ".repeat(task.indent || 0) + "- [" + (task.done ? "x" : task.later || task.priority === "Later" ? "/" : " ") + "] " + safe + suffix;
}

export function updateTask(doc, lineIndex, patch) {
  const lines = doc.split("\n");
  const task = parseTaskLine(lines[lineIndex] || "");
  if (!task || extractTasks(doc).find((t) => t.lineIndex === lineIndex)?.readOnly) return doc;
  const next = { ...task, ...patch, indent: task.indent };
  if (Object.hasOwn(patch, "priority")) next.later = patch.priority === "Later";
  lines[lineIndex] = formatTaskLine(next);
  return lines.join("\n");
}

/** Contiguous indented descendants belong to the parent; adjacent peers do not. */
function taskRange(doc, lineIndex) {
  const lines = doc.split("\n");
  const task = parseTaskLine(lines[lineIndex] || "");
  if (!task || extractTasks(doc).find((t) => t.lineIndex === lineIndex)?.readOnly) return null;
  let end = lineIndex + 1;
  while (end < lines.length) {
    let next = end;
    while (next < lines.length && !lines[next].trim()) next++;
    const child = parseTaskLine(lines[next] || "");
    if (!child || child.indent <= task.indent) break;
    end = next + 1;
  }
  return { lines, task, end };
}

export function addSubtask(doc, lineIndex, task) {
  const range = taskRange(doc, lineIndex);
  if (!range) return doc;
  range.lines.splice(range.end, 0, formatTaskLine({ ...task, indent: range.task.indent + 2, archived: Boolean(range.task.archived) }));
  return range.lines.join("\n");
}

export function removeTask(doc, lineIndex) {
  const range = taskRange(doc, lineIndex);
  if (!range) return doc;
  range.lines.splice(lineIndex, range.end - lineIndex);
  return range.lines.join("\n");
}

export function archiveTask(doc, lineIndex, archived = true) {
  const range = taskRange(doc, lineIndex);
  if (!range) return doc;
  for (let i = lineIndex; i < range.end; i++) {
    const child = parseTaskLine(range.lines[i]);
    if (child) range.lines[i] = formatTaskLine({ ...child, archived });
  }
  return range.lines.join("\n");
}

export function isDirectEntry(doc) {
  return /^<!-- brain-dump:direct:(task|note) -->$/m.test(splitDocument(doc).head);
}

export function buildDirectDocument(id, kind, content) {
  if (!["task", "note"].includes(kind)) throw new Error("Unknown entry type.");
  const body = kind === "task" ? formatTaskLine(content) : String(content).trim().split("\n").map((line) => "- " + line).join("\n");
  return setProcessed("# " + noteTitle(id) + "\n\n<!-- brain-dump:direct:" + kind + " -->\n",
    "## Tasks\n" + (kind === "task" ? body + "\n" : "") + "\n## Notes\n" + (kind === "note" ? body + "\n" : ""));
}
