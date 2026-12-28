/*
 * Talal Reactor - Extension Auto-Backup runtime helper (classic MV3 script).
 * Shared by background.js, options.js, and popup.js.
 * Stores FileSystemFileHandle in IndexedDB (shared across extension pages & SW),
 * and keeps backup metadata/extras in chrome.storage.local without altering tlr_state.
 */
(function (globalThis) {
  "use strict";

  const CORE = globalThis.TLRBackupCore;
  if (!CORE) throw new Error("TLRBackupCore must be loaded before backup.js");

  const YOUTUBE_KEY_STORAGE = "tlr_youtube_api_key";

  function readLocalYouTubeApiKey() {
    try {
      if (typeof localStorage === "undefined") return "";
      return String(localStorage.getItem(YOUTUBE_KEY_STORAGE) || "").trim();
    } catch (e) {
      return "";
    }
  }

  function writeLocalYouTubeApiKey(key) {
    const clean = String(key || "").trim();
    if (!clean) return false;
    try {
      if (typeof localStorage === "undefined") return false;
      localStorage.setItem(YOUTUBE_KEY_STORAGE, clean);
      return true;
    } catch (e) {
      return false;
    }
  }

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

  function openHandleDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is unavailable in this browser context."));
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

  async function saveHandle(handle) {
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

  async function loadHandle() {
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

  async function clearHandle() {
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

  async function readMeta() {
    const got = await chrome.storage.local.get(CORE.META_KEY);
    return Object.assign({}, DEFAULT_META, (got && got[CORE.META_KEY]) || {});
  }

  async function writeMeta(patch) {
    const current = await readMeta();
    const next = Object.assign({}, current, patch || {});
    await chrome.storage.local.set({ [CORE.META_KEY]: next });
    return next;
  }

  async function readExtras() {
    const got = await chrome.storage.local.get(CORE.EXTRAS_KEY);
    const ex = got && got[CORE.EXTRAS_KEY];
    return ex && typeof ex === "object" ? ex : {};
  }

  async function syncLocalYouTubeApiKey(includeApiKeyOverride) {
    const meta = await readMeta();
    const include = includeApiKeyOverride !== undefined ? includeApiKeyOverride === true : meta.includeApiKey === true;
    if (!include) {
      await writeExtras({}, { removeApiKey: true });
      return "";
    }
    const localKey = readLocalYouTubeApiKey();
    if (localKey) {
      await writeExtras({ youtubeApiKey: localKey });
      return localKey;
    }
    const current = await readExtras();
    return typeof current.youtubeApiKey === "string" ? current.youtubeApiKey.trim() : "";
  }

  async function writeExtras(patch, opts) {
    const current = await readExtras();
    const next = Object.assign({}, current, patch || {});
    if (opts && opts.removeApiKey) delete next.youtubeApiKey;
    await chrome.storage.local.set({ [CORE.EXTRAS_KEY]: next });
    return next;
  }

  function updateBadge(meta) {
    if (!chrome.action || typeof chrome.action.setBadgeText !== "function") return;
    const needsAlert =
      meta &&
      meta.configured &&
      (meta.status === "needs-reconnect" ||
        meta.status === "error" ||
        meta.status === "paused-empty" ||
        meta.status === "paused-drop" ||
        meta.status === "paused-unreadable");
    if (needsAlert) {
      chrome.action.setBadgeText({ text: "!" }).catch(() => {});
      if (typeof chrome.action.setBadgeBackgroundColor === "function") {
        chrome.action.setBadgeBackgroundColor({ color: "#d97706" }).catch(() => {});
      }
    } else {
      chrome.action.setBadgeText({ text: "" }).catch(() => {});
    }
  }

  function hasPickerSupport() {
    return typeof globalThis.showSaveFilePicker === "function" &&
      typeof globalThis.showOpenFilePicker === "function";
  }

  function downloadJson(filename, data) {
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

  async function runSave(opts) {
    const options = opts || {};
    const meta = await readMeta();
    if (!meta.configured) return { ok: false, status: "unconfigured" };
    if (meta.paused && !options.force) {
      return { ok: false, status: meta.status || "paused-drop", error: meta.lastError || "Auto-backup is paused." };
    }
    let handle = null;
    try {
      handle = await loadHandle();
    } catch (err) {
      const msg = "Could not load backup file handle: " + ((err && err.message) || err);
      const next = await writeMeta({ status: "error", lastError: msg, dirty: true });
      updateBadge(next);
      return { ok: false, status: "error", error: msg };
    }
    if (!handle) {
      const msg = "Backup file handle is missing. Click Reconnect file or Choose backup location.";
      const next = await writeMeta({ status: "needs-reconnect", lastError: msg, dirty: true });
      updateBadge(next);
      return { ok: false, status: "needs-reconnect", error: msg };
    }

    const got = await chrome.storage.local.get(globalThis.TLR ? globalThis.TLR.STATE_KEY : "tlr_state");
    const state = got && got[globalThis.TLR ? globalThis.TLR.STATE_KEY : "tlr_state"];
    const extras = await readExtras();

    // Mirror the website's YouTube API key (same chrome-extension:// origin localStorage)
    // whenever opted in, so Options / Popup saves and background YouTube saves include it.
    // Never leave a stale key in extras when opt-in is off.
    if (meta.includeApiKey === true) {
      const localKey = readLocalYouTubeApiKey();
      if (localKey && extras.youtubeApiKey !== localKey) {
        extras.youtubeApiKey = localKey;
        await chrome.storage.local.set({ [CORE.EXTRAS_KEY]: extras });
      }
    } else if (extras.youtubeApiKey) {
      delete extras.youtubeApiKey;
      await chrome.storage.local.set({ [CORE.EXTRAS_KEY]: extras });
    }

    const res = await CORE.writeBackupToHandle(handle, state, extras, {
      includeApiKey: meta.includeApiKey === true,
      force: options.force === true
    });

    if (res.ok) {
      const next = await writeMeta({
        fileName: res.fileName,
        lastSavedAt: res.savedAt,
        lastSavedCounts: res.counts,
        status: "saved",
        lastError: "",
        dirty: false,
        paused: false,
        dropInfo: null
      });
      updateBadge(next);
      return res;
    }

    const isPaused = res.status === "paused-empty" || res.status === "paused-drop" || res.status === "paused-unreadable";
    const next = await writeMeta({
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
    updateBadge(next);
    return res;
  }

  async function inspectHandle(handle) {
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

  async function pickSaveHandle() {
    const handle = await globalThis.showSaveFilePicker({
      suggestedName: CORE.DEFAULT_FILENAME,
      startIn: "documents",
      types: [{ description: "JSON backup", accept: { "application/json": [".json"] } }]
    });
    return handle;
  }

  async function pickOpenHandle() {
    const [handle] = await globalThis.showOpenFilePicker({
      multiple: false,
      startIn: "documents",
      types: [{ description: "JSON backup", accept: { "application/json": [".json"] } }]
    });
    return handle;
  }

  async function ensureWritePermission(handle) {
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

  globalThis.TLRBackup = {
    core: CORE,
    DEFAULT_META,
    YOUTUBE_KEY_STORAGE,
    readLocalYouTubeApiKey,
    writeLocalYouTubeApiKey,
    syncLocalYouTubeApiKey,
    saveHandle,
    loadHandle,
    clearHandle,
    readMeta,
    writeMeta,
    readExtras,
    writeExtras,
    updateBadge,
    hasPickerSupport,
    downloadJson,
    runSave,
    inspectHandle,
    pickSaveHandle,
    pickOpenHandle,
    ensureWritePermission
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
