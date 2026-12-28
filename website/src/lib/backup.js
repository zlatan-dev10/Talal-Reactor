// backup.js - Website auto-backup helper using the shared TLRBackupCore.
// When bundled inside the extension (chrome-extension://<id>/site/...), it shares
// IndexedDB and chrome.storage.local with background.js, Options, and Popup so
// YouTube saves keep backing up even when the website tab is closed.
import "./backup-core.js";
import { STATE_KEY, createInitialState, loadState, saveState } from "./storage.js";
import { YOUTUBE_KEY_STORAGE, getYouTubeApiKey, removeYouTubeApiKey, saveYouTubeApiKey } from "./discover/apiKey.js";

const READING_KEY = "tlr_reading_progress";
const WORDS_PREFS_KEY = "tlr_words_prefs";
const READER_FONT_KEY = "tlr_reader_font_px";
const LOCAL_META_KEY = "tlr_backup_meta_local";

const DEFAULT_META = {
  configured: false,
  fileName: "",
  includeApiKey: false,
  lastSavedAt: "",
  lastSavedCounts: null,
  status: "idle", // idle | saving | saved | needs-reconnect | error | paused-empty | paused-drop
  lastError: "",
  dirty: false,
  paused: false,
  dropInfo: null
};

export const CORE = globalThis.TLRBackupCore;

export function isBundledExtensionSite() {
  return (
    typeof globalThis.location !== "undefined" &&
    globalThis.location.protocol === "chrome-extension:" &&
    typeof globalThis.chrome !== "undefined" &&
    !!(globalThis.chrome.storage && globalThis.chrome.storage.local)
  );
}

export function hasPickerSupport() {
  return (
    typeof window !== "undefined" &&
    typeof window.showSaveFilePicker === "function" &&
    typeof window.showOpenFilePicker === "function"
  );
}

function readJsonLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function readWebsiteExtras({ includeApiKey = false } = {}) {
  const state = loadState() || {};
  const readingProgress = readJsonLocal(READING_KEY, {});
  const wordsPrefs = readJsonLocal(WORDS_PREFS_KEY, {});
  const fontRaw = (() => {
    try { return Number(localStorage.getItem(READER_FONT_KEY)); } catch { return 0; }
  })();
  const extras = {
    savedBooks: Array.isArray(state.savedBooks) ? state.savedBooks : [],
    readingProgress: readingProgress && typeof readingProgress === "object" ? readingProgress : {},
    wordsPrefs: wordsPrefs && typeof wordsPrefs === "object" ? wordsPrefs : {}
  };
  if (Number.isFinite(fontRaw) && fontRaw >= 14 && fontRaw <= 28) {
    extras.readerFontPx = fontRaw;
  }
  if (includeApiKey === true) {
    const key = getYouTubeApiKey();
    if (key) extras.youtubeApiKey = key;
  }
  return extras;
}

export function applyWebsiteExtras(extras, youtubeApiKey) {
  const ex = extras && typeof extras === "object" ? extras : {};
  try {
    if (ex.readingProgress && typeof ex.readingProgress === "object") {
      localStorage.setItem(READING_KEY, JSON.stringify(ex.readingProgress));
    }
  } catch { /* ignore quota */ }
  try {
    if (ex.wordsPrefs && typeof ex.wordsPrefs === "object") {
      localStorage.setItem(WORDS_PREFS_KEY, JSON.stringify(ex.wordsPrefs));
    }
  } catch { /* ignore quota */ }
  try {
    if (Number.isFinite(Number(ex.readerFontPx)) && Number(ex.readerFontPx) >= 14 && Number(ex.readerFontPx) <= 28) {
      localStorage.setItem(READER_FONT_KEY, String(Number(ex.readerFontPx)));
    }
  } catch { /* ignore quota */ }
  if (typeof youtubeApiKey === "string" && youtubeApiKey.trim()) {
    try {
      saveYouTubeApiKey(youtubeApiKey.trim());
    } catch {
      try { localStorage.setItem(YOUTUBE_KEY_STORAGE, youtubeApiKey.trim()); } catch { /* ignore */ }
    }
  }
}

export async function syncExtrasToExtension(includeApiKeyOverride) {
  if (!isBundledExtensionSite()) return;
  try {
    const meta = await readMeta();
    const includeApiKey = includeApiKeyOverride !== undefined ? !!includeApiKeyOverride : meta.includeApiKey === true;
    const extras = readWebsiteExtras({ includeApiKey });
    // Explicitly remove youtubeApiKey from chrome.storage.local when opted out.
    if (!includeApiKey) delete extras.youtubeApiKey;
    await chrome.storage.local.set({ [CORE.EXTRAS_KEY]: extras });
  } catch { /* ignore */ }
}

function openHandleDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable in this browser."));
      return;
    }
    const req = indexedDB.open(CORE.IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CORE.IDB_STORE)) {
        db.createObjectStore(CORE.IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open backup database."));
  });
}

export async function saveHandle(handle) {
  const db = await openHandleDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CORE.IDB_STORE, "readwrite");
      tx.objectStore(CORE.IDB_STORE).put(handle, CORE.IDB_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Could not save backup file handle."));
    });
  } finally {
    db.close();
  }
}

export async function loadHandle() {
  const db = await openHandleDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(CORE.IDB_STORE, "readonly");
      const req = tx.objectStore(CORE.IDB_STORE).get(CORE.IDB_HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error("Could not read backup file handle."));
    });
  } finally {
    db.close();
  }
}

export async function clearHandle() {
  const db = await openHandleDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CORE.IDB_STORE, "readwrite");
      tx.objectStore(CORE.IDB_STORE).delete(CORE.IDB_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Could not clear backup file handle."));
    });
  } finally {
    db.close();
  }
}

export async function readMeta() {
  if (isBundledExtensionSite()) {
    const got = await chrome.storage.local.get(CORE.META_KEY);
    return { ...DEFAULT_META, ...((got && got[CORE.META_KEY]) || {}) };
  }
  const local = readJsonLocal(LOCAL_META_KEY, {});
  return { ...DEFAULT_META, ...(local && typeof local === "object" ? local : {}) };
}

export async function writeMeta(patch) {
  const current = await readMeta();
  const next = { ...current, ...(patch || {}) };
  if (isBundledExtensionSite()) {
    await chrome.storage.local.set({ [CORE.META_KEY]: next });
  } else {
    try { localStorage.setItem(LOCAL_META_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent("tlr:backup-meta", { detail: next })); } catch { /* ignore */ }
  }
  return next;
}

export function subscribeMeta(listener) {
  if (isBundledExtensionSite() && chrome.storage && chrome.storage.onChanged) {
    const onChanged = (changes, area) => {
      if (area === "local" && changes[CORE.META_KEY]) {
        listener({ ...DEFAULT_META, ...(changes[CORE.META_KEY].newValue || {}) });
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }
  const onLocal = (e) => listener(e.detail);
  const onStorage = (e) => {
    if (e.key === LOCAL_META_KEY && e.newValue) {
      try { listener({ ...DEFAULT_META, ...JSON.parse(e.newValue) }); } catch { /* ignore */ }
    }
  };
  window.addEventListener("tlr:backup-meta", onLocal);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("tlr:backup-meta", onLocal);
    window.removeEventListener("storage", onStorage);
  };
}

export function downloadJson(filename, data) {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function pickSaveHandle() {
  return window.showSaveFilePicker({
    suggestedName: CORE.DEFAULT_FILENAME,
    startIn: "documents",
    types: [{ description: "JSON backup", accept: { "application/json": [".json"] } }]
  });
}

export async function pickOpenHandle() {
  const [handle] = await window.showOpenFilePicker({
    multiple: false,
    startIn: "documents",
    types: [{ description: "JSON backup", accept: { "application/json": [".json"] } }]
  });
  return handle;
}

export async function ensureWritePermission(handle) {
  if (!handle) return false;
  if (typeof handle.queryPermission === "function") {
    const q = await handle.queryPermission({ mode: "readwrite" });
    if (q === "granted") return true;
  }
  if (typeof handle.requestPermission === "function") {
    const r = await handle.requestPermission({ mode: "readwrite" });
    return r === "granted";
  }
  return true;
}

export async function inspectHandle(handle) {
  if (!handle || typeof handle.getFile !== "function") {
    return { ok: true, empty: true, data: null, counts: CORE.countData(null) };
  }
  try {
    const file = await handle.getFile();
    if (!file || file.size === 0) {
      return { ok: true, empty: true, data: null, counts: CORE.countData(null) };
    }
    const parsed = CORE.parseBackupText(await file.text());
    if (!parsed.ok) return { ok: false, error: parsed.error };
    if (parsed.empty || !CORE.hasMeaningfulData(parsed.data)) {
      return { ok: true, empty: true, data: parsed.data, counts: CORE.countData(parsed.data) };
    }
    return { ok: true, empty: false, data: parsed.data, counts: CORE.countData(parsed.data) };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Could not read backup file." };
  }
}

export function buildCurrentSnapshotPayload({ includeApiKey = true } = {}) {
  const state = loadState() || createInitialState();
  const extras = readWebsiteExtras({ includeApiKey });
  return CORE.buildBackupPayload(state, extras, { includeApiKey });
}

export async function performBackupWrite({ force = false } = {}) {
  const meta = await readMeta();
  if (!meta.configured) return { ok: false, status: "unconfigured" };
  if (meta.paused && !force) {
    return { ok: false, status: meta.status || "paused-drop", error: meta.lastError || "Auto-backup is paused." };
  }

  await syncExtrasToExtension(meta.includeApiKey === true);

  let handle = null;
  try {
    handle = await loadHandle();
  } catch (err) {
    const msg = "Could not load backup file handle: " + ((err && err.message) || err);
    await writeMeta({ status: "error", lastError: msg, dirty: true });
    return { ok: false, status: "error", error: msg };
  }
  if (!handle) {
    const msg = "Backup file handle is missing. Click Reconnect file or Choose backup location.";
    await writeMeta({ status: "needs-reconnect", lastError: msg, dirty: true });
    return { ok: false, status: "needs-reconnect", error: msg };
  }

  const state = loadState() || createInitialState();
  const extras = readWebsiteExtras({ includeApiKey: meta.includeApiKey === true });
  const res = await CORE.writeBackupToHandle(handle, state, extras, {
    includeApiKey: meta.includeApiKey === true,
    force
  });

  if (res.ok) {
    await writeMeta({
      fileName: res.fileName,
      lastSavedAt: res.savedAt,
      lastSavedCounts: res.counts,
      status: "saved",
      lastError: "",
      dirty: false,
      paused: false,
      dropInfo: null
    });
    if (isBundledExtensionSite()) {
      chrome.runtime.sendMessage({ type: "tlr:backupStatusSync" }).catch(() => {});
    }
    return res;
  }

  const isPaused = res.status === "paused-empty" || res.status === "paused-drop" || res.status === "paused-unreadable";
  await writeMeta({
    status: res.status,
    lastError: res.error || "Backup failed.",
    dirty: true,
    paused: isPaused,
    dropInfo: isPaused ? {
      reason: res.reason,
      previousCounts: res.previousCounts,
      nextCounts: res.nextCounts
    } : null
  });
  if (isBundledExtensionSite()) {
    chrome.runtime.sendMessage({ type: "tlr:backupStatusSync" }).catch(() => {});
  }
  return res;
}

export async function restoreFromParsedBackup(parsedData, { downloadPrevious = true } = {}) {
  if (!parsedData || typeof parsedData !== "object") {
    throw new Error("Backup file is empty or invalid.");
  }
  const currentState = loadState() || createInitialState();
  if (downloadPrevious) {
    const meta = await readMeta();
    const prevSnapshot = buildCurrentSnapshotPayload({ includeApiKey: meta.includeApiKey === true });
    downloadJson(CORE.snapshotFilename("local"), prevSnapshot);
  }
  const restored = CORE.buildRestoredData(parsedData, currentState, createInitialState().profile);
  applyWebsiteExtras(restored.extras, restored.youtubeApiKey);
  saveState(restored.state);

  if (isBundledExtensionSite()) {
    await chrome.storage.local.set({ [STATE_KEY]: restored.state });
    await syncExtrasToExtension(undefined);
  }
  return restored;
}

let debounceTimer = null;
export function scheduleLocalBackupSave(delayMs = 2500) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    debounceTimer = null;
    try {
      const meta = await readMeta();
      if (!meta.configured || meta.paused) return;
      if (isBundledExtensionSite()) {
        // Mirror extras; background.js handles the debounced write too.
        await syncExtrasToExtension(meta.includeApiKey === true);
        chrome.runtime.sendMessage({ type: "tlr:backupRequestSave" }).catch(() => {
          performBackupWrite().catch(() => {});
        });
      } else {
        await performBackupWrite();
      }
    } catch { /* recorded in meta by performBackupWrite */ }
  }, delayMs);
}

export function clearYouTubeKeyForOptOut() {
  if (isBundledExtensionSite()) {
    syncExtrasToExtension(false).catch(() => {});
  }
}

export function removeYouTubeKeySafely() {
  removeYouTubeApiKey();
}
