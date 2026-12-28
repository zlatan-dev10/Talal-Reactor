// io.js - import/export helpers (JSON backup, CSV, Anki-friendly TSV).
import { normalizeTerm, uuid } from "./text.js";
import { keyFor } from "./vocab.js";
import { createInitialState } from "./storage.js";

function csvEscape(v) {
  const s = String(v == null ? "" : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const src = String(text || "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (c === "\r") {
      /* skip */
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const CSV_HEADERS = ["term", "translation", "pos", "lang", "context", "tags", "srsBox", "createdAt"];

export function toCSV(items) {
  const lines = [CSV_HEADERS.join(",")];
  for (const it of items || []) {
    lines.push(
      [
        it.term,
        it.translation,
        it.pos,
        it.lang,
        it.context,
        (it.tags || []).join(" "),
        it.srs ? it.srs.box : 1,
        it.createdAt || ""
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return lines.join("\n");
}

export function parseCSV(text) {
  const rows = parseDelimited(text, ",");
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name) => header.indexOf(name);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r.length || (r.length === 1 && !r[0].trim())) continue;
    const get = (name) => (idx(name) >= 0 ? String(r[idx(name)] || "").trim() : "");
    out.push({
      term: get("term"),
      translation: get("translation"),
      pos: get("pos"),
      lang: get("lang") || "es",
      context: get("context"),
      tags: get("tags") ? get("tags").split(/\s+/).filter(Boolean) : [],
      srsBox: parseInt(get("srsbox"), 10) || 1,
      createdAt: parseInt(get("createdat"), 10) || Date.now()
    });
  }
  return out;
}

export function toTSV(items) {
  const lines = ["Front\tBack\tTags"];
  for (const it of items || []) {
    lines.push([it.term, it.translation, (it.tags || []).join(" ")].join("\t"));
  }
  return lines.join("\n");
}

export function parseTSV(text) {
  const rows = String(text || "").replace(/\r/g, "").split("\n");
  const out = [];
  let startIdx = 0;
  const first = (rows[0] || "").toLowerCase();
  if (first.startsWith("front\t") || first.startsWith("front ")) startIdx = 1;
  for (let i = startIdx; i < rows.length; i++) {
    const line = rows[i];
    if (!line.trim()) continue;
    const parts = line.split("\t");
    out.push({
      term: (parts[0] || "").trim(),
      translation: (parts[1] || "").trim(),
      tags: (parts[2] || "").trim() ? parts[2].trim().split(/\s+/).filter(Boolean) : [],
      lang: "es"
    });
  }
  return out;
}

/** Normalise a partial imported record into a full SavedItem. */
export function toItem(rec) {
  const now = Date.now();
  const term = rec.term || "";
  const lang = rec.lang || "es";
  return {
    id: rec.id || uuid(),
    term,
    surface: rec.surface || term,
    lemma: rec.lemma || normalizeTerm(term),
    lang,
    translation: rec.translation || "",
    pos: rec.pos || "",
    context: rec.context || "",
    contextTranslation: rec.contextTranslation || "",
    sourceUrl: rec.sourceUrl || "",
    sourceTitle: rec.sourceTitle || "",
    tags: Array.isArray(rec.tags) ? rec.tags : [],
    createdAt: rec.createdAt || now,
    updatedAt: now,
    srs: rec.srs || { box: rec.srsBox || 1, due: now, reps: 0, lapses: 0 }
  };
}

/**
 * Merge imported records into an existing item list, de-duping by term+lang.
 * Existing items are kept; new ones are prepended.
 */
export function mergeItems(existing, incoming) {
  const map = new Map();
  for (const it of existing || []) map.set(keyFor(it.term, it.lang), it);
  let added = 0;
  for (const rec of incoming || []) {
    const item = toItem(rec);
    const k = keyFor(item.term, item.lang);
    if (!item.term || map.has(k)) continue;
    map.set(k, item);
    added++;
  }
  return { items: Array.from(map.values()), added };
}

/** Merge a full JSON backup object into the current state (settings + items). */
export function mergeBackup(state, backup) {
  if (!backup || typeof backup !== "object") return { state, added: 0 };
  let added = 0;
  if (Array.isArray(backup.savedItems)) {
    const res = mergeItems(state.savedItems, backup.savedItems);
    state.savedItems = res.items;
    added = res.added;
  }
  if (Array.isArray(backup.studyItems)) {
    const res = mergeItems(state.studyItems, backup.studyItems);
    state.studyItems = res.items;
    added += res.added;
  }
  if (backup.settings && typeof backup.settings === "object") {
    state.settings = { ...state.settings, ...backup.settings };
  }
  if (Array.isArray(backup.savedBooks)) {
    // Books are keyed by catalogue id (or URL) rather than term/lang.
    const list = Array.isArray(state.savedBooks) ? state.savedBooks.slice() : [];
    const keys = new Set(list.map((b) => String((b && (b.id || b.url)) || "")));
    for (const b of backup.savedBooks) {
      const key = b ? String(b.id || b.url || "") : "";
      if (!key || keys.has(key)) continue;
      list.push(b);
      keys.add(key);
    }
    state.savedBooks = list;
  }
  if (Array.isArray(backup.lessons)) {
    const ids = new Set((state.lessons || []).map((l) => l.id));
    for (const l of backup.lessons) {
      if (l && l.id && !ids.has(l.id)) {
        state.lessons.push(l);
        ids.add(l.id);
      }
    }
  }
  return { state, added };
}

/** Trigger a browser download of a text file. */
export function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Read a File/Blob as text. */
export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

export { createInitialState };
