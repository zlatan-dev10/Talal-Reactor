/*
 * Talal Reactor - Shared Auto-Backup Core (IIFE)
 * Pure, dependency-free helpers shared by the extension and companion website.
 * No DOM, no chrome.*, no React.
 */
(function (globalThis) {
  "use strict";

  const BACKUP_FORMAT = "talal-reactor-backup";
  const BACKUP_VERSION = 1;
  const DEFAULT_FILENAME = "talal-reactor-backup.json";

  const META_KEY = "tlr_backup_meta";
  const EXTRAS_KEY = "tlr_backup_extras";
  const IDB_NAME = "tlr_backup_db";
  const IDB_STORE = "handles";
  const IDB_HANDLE_KEY = "backupFile";

  // Sharp-drop threshold: pause if savedWords drops by >= 50% when previously >= 5,
  // or if totalWords drops by >= 50% when previously >= 5, or any >0 -> 0 wipe.
  const DROP_MIN_PREVIOUS = 5;
  const DROP_RATIO = 0.5;

  function safeArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function safeObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function countData(data) {
    if (!data || typeof data !== "object") {
      return { savedWords: 0, studyWords: 0, totalWords: 0, history: 0, lessons: 0, savedBooks: 0, hasReadingProgress: false };
    }
    const savedWords = safeArray(data.savedItems).length;
    const studyWords = safeArray(data.studyItems).length;
    const history = safeArray(data.history).length;
    const lessons = safeArray(data.lessons).length;
    const savedBooks = safeArray(data.savedBooks).length;
    const rp = safeObject(data.readingProgress);
    const hasReadingProgress = Object.keys(rp).length > 0;
    return {
      savedWords,
      studyWords,
      totalWords: savedWords + studyWords,
      history,
      lessons,
      savedBooks,
      hasReadingProgress
    };
  }

  function hasMeaningfulData(data) {
    const c = countData(data);
    return c.savedWords > 0 || c.studyWords > 0 || c.lessons > 0 || c.savedBooks > 0 || c.history > 0;
  }

  /**
   * Build the full backup object without mutating inputs or touching tlr_state format.
   * When includeApiKey is false, youtubeApiKey is strictly omitted from the output.
   */
  function buildBackupPayload(state, extras, options) {
    const st = safeObject(state);
    const ex = safeObject(extras);
    const opts = safeObject(options);
    const includeApiKey = opts.includeApiKey === true;
    const savedBooks = safeArray(st.savedBooks).length > 0
      ? safeArray(st.savedBooks)
      : safeArray(ex.savedBooks);

    const payload = {
      version: Number(st.version) || 2,
      profile: safeObject(st.profile),
      settings: safeObject(st.settings),
      savedItems: safeArray(st.savedItems),
      studyItems: safeArray(st.studyItems),
      savedBooks,
      history: safeArray(st.history),
      stats: safeObject(st.stats),
      lessons: safeArray(st.lessons),
      readingProgress: safeObject(ex.readingProgress),
      wordsPrefs: safeObject(ex.wordsPrefs)
    };

    if (Number.isFinite(Number(ex.readerFontPx)) && Number(ex.readerFontPx) > 0) {
      payload.readerFontPx = Number(ex.readerFontPx);
    }

    // Strictly include the YouTube API key ONLY when the user explicitly opted in.
    if (includeApiKey && typeof ex.youtubeApiKey === "string" && ex.youtubeApiKey.trim()) {
      payload.youtubeApiKey = ex.youtubeApiKey.trim();
    }

    const counts = countData(payload);
    payload.backupMeta = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: opts.exportedAt || new Date().toISOString(),
      includeApiKey: includeApiKey && Object.prototype.hasOwnProperty.call(payload, "youtubeApiKey"),
      counts: {
        savedWords: counts.savedWords,
        studyWords: counts.studyWords,
        totalWords: counts.totalWords,
        history: counts.history,
        lessons: counts.lessons,
        savedBooks: counts.savedBooks
      }
    };

    return payload;
  }

  /**
   * Parse and validate JSON text from a backup file.
   * Accepts both full backup payloads and legacy tlr_state / savedItems-only JSON.
   */
  function parseBackupText(text) {
    const raw = String(text || "").trim();
    if (!raw) return { ok: true, empty: true, data: null };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { ok: false, empty: false, data: null, error: "File is not valid JSON." };
    }
    if (Array.isArray(parsed)) {
      return {
        ok: true,
        empty: parsed.length === 0,
        data: { savedItems: parsed, studyItems: [], savedBooks: [], history: [], lessons: [] }
      };
    }
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, empty: false, data: null, error: "Backup file format is not recognized." };
    }
    return { ok: true, empty: false, data: parsed };
  }

  /**
   * Check whether writing `nextData` over `existingData` is safe.
   * Returns { allowed: true } or { allowed: false, reason, status, previousCounts, nextCounts, message }.
   */
  function evaluateWriteSafety(existingData, nextData, opts) {
    if (opts && opts.force === true) return { allowed: true };
    if (!existingData || typeof existingData !== "object") return { allowed: true };

    const prev = countData(existingData);
    const next = countData(nextData);
    const prevHasData = hasMeaningfulData(existingData);
    const nextHasData = hasMeaningfulData(nextData);

    // Never overwrite a backup that has data with an empty state (e.g. fresh install).
    if (prevHasData && !nextHasData) {
      return {
        allowed: false,
        reason: "empty-overwrite",
        status: "paused-empty",
        previousCounts: prev,
        nextCounts: next,
        message:
          `Auto-backup paused to protect your backup file (${prev.savedWords} saved, ${prev.studyWords} study). ` +
          `Your current app state is empty.`
      };
    }

    // Pause before any write that wipes saved words to zero or sharply reduces them.
    if (prev.savedWords > 0 && next.savedWords === 0) {
      return {
        allowed: false,
        reason: "sharp-drop",
        status: "paused-drop",
        previousCounts: prev,
        nextCounts: next,
        message:
          `Auto-backup paused because saved words would drop from ${prev.savedWords} to 0.`
      };
    }

    if (prev.savedWords >= DROP_MIN_PREVIOUS && next.savedWords <= Math.floor(prev.savedWords * DROP_RATIO)) {
      return {
        allowed: false,
        reason: "sharp-drop",
        status: "paused-drop",
        previousCounts: prev,
        nextCounts: next,
        message:
          `Auto-backup paused because saved words would drop sharply (${prev.savedWords} → ${next.savedWords}).`
      };
    }

    if (prev.totalWords >= DROP_MIN_PREVIOUS && next.totalWords <= Math.floor(prev.totalWords * DROP_RATIO)) {
      return {
        allowed: false,
        reason: "sharp-drop",
        status: "paused-drop",
        previousCounts: prev,
        nextCounts: next,
        message:
          `Auto-backup paused because total words would drop sharply (${prev.totalWords} → ${next.totalWords}).`
      };
    }

    return { allowed: true };
  }

  /**
   * Build the restored local state & extras from a parsed backup object.
   * Keeps the existing tlr_state schema unchanged.
   */
  function buildRestoredData(parsedBackup, currentState, fallbackProfile) {
    const src = safeObject(parsedBackup);
    const cur = safeObject(currentState);
    const fallback = safeObject(fallbackProfile);
    const profile = src.profile && typeof src.profile === "object" && Object.keys(src.profile).length
      ? src.profile
      : (cur.profile || fallback);
    const srcSettings = safeObject(src.settings);
    const settings = {
      ...safeObject(cur.settings),
      ...srcSettings
    };
    if (srcSettings.targetLang || srcSettings.nativeLang) {
      const restoredTs = Number(srcSettings.languageUpdatedAt) || 0;
      settings.languageUpdatedAt = Math.max(restoredTs, Date.now());
    }
    const savedItems = safeArray(src.savedItems);
    const studyItems = safeArray(src.studyItems);
    const savedBooks = safeArray(src.savedBooks);
    const history = safeArray(src.history);
    const lessons = safeArray(src.lessons);
    const stats = {
      wordsSaved: savedItems.length,
      phrasesSaved: savedItems.filter((it) => it && /\s/.test(String(it.term || ""))).length,
      reviewsDone: 0,
      ...safeObject(src.stats),
      lastActive: Date.now()
    };

    const nextState = {
      version: Math.max(Number(src.version) || 2, 2),
      profile,
      settings,
      savedItems,
      studyItems,
      savedBooks,
      history,
      stats,
      lessons
    };

    const extras = {
      savedBooks,
      readingProgress: safeObject(src.readingProgress),
      wordsPrefs: safeObject(src.wordsPrefs)
    };
    if (Number.isFinite(Number(src.readerFontPx)) && Number(src.readerFontPx) > 0) {
      extras.readerFontPx = Number(src.readerFontPx);
    }

    const hasApiKey = typeof src.youtubeApiKey === "string" && src.youtubeApiKey.trim().length > 0;
    const youtubeApiKey = hasApiKey ? src.youtubeApiKey.trim() : null;

    return {
      state: nextState,
      extras,
      youtubeApiKey,
      counts: countData(nextState)
    };
  }

  /** Timestamped filename for safety copies downloaded before restore/replace. */
  function snapshotFilename(kind, date) {
    const d = date instanceof Date ? date : new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-` +
      `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return `talal-reactor-previous-${kind}-${stamp}.json`;
  }

  function isRecognizedBackupObject(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    if (data.backupMeta && typeof data.backupMeta === "object" && data.backupMeta.format === BACKUP_FORMAT) {
      return true;
    }
    if (
      Array.isArray(data.savedItems) ||
      Array.isArray(data.studyItems) ||
      Array.isArray(data.savedBooks) ||
      Array.isArray(data.lessons) ||
      Array.isArray(data.history)
    ) {
      return true;
    }
    if (data.profile && typeof data.profile === "object" && data.settings && typeof data.settings === "object") {
      return true;
    }
    return false;
  }

  /**
   * Perform a guarded backup write against a FileSystemFileHandle-compatible object.
   * Works in both browsers and Node unit tests with mock handles.
   */
  async function writeBackupToHandle(handle, state, extras, options) {
    const opts = safeObject(options);
    if (!handle) {
      return { ok: false, status: "unconfigured", error: "No backup file selected." };
    }

    let perm = "granted";
    try {
      if (typeof handle.queryPermission === "function") {
        perm = await handle.queryPermission({ mode: "readwrite" });
      }
    } catch (err) {
      return {
        ok: false,
        status: "needs-reconnect",
        error: "Could not verify file permission. Click Reconnect file to grant access again."
      };
    }

    if (perm !== "granted") {
      return {
        ok: false,
        status: "needs-reconnect",
        permission: perm,
        error:
          "Backup file access was lost. Click Reconnect file and choose \"Allow on every visit\" to resume auto-backup."
      };
    }

    const nextPayload = buildBackupPayload(state, extras, {
      includeApiKey: opts.includeApiKey === true,
      exportedAt: opts.exportedAt
    });

    // Read the current file before writing so we never overwrite data with an empty/shrunken state,
    // and never overwrite a non-empty file that cannot be read or parsed as a Talal Reactor backup.
    let existingData = null;
    if (typeof handle.getFile === "function") {
      let file = null;
      try {
        file = await handle.getFile();
      } catch (err) {
        if (err && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
          return {
            ok: false,
            status: "needs-reconnect",
            error:
              "Backup file access was denied. Click Reconnect file and choose \"Allow on every visit\"."
          };
        }
        if (err && err.name !== "NotFoundError") {
          return {
            ok: false,
            status: "paused-unreadable",
            reason: "unreadable-file",
            error:
              "Auto-backup paused because the existing backup file could not be read. " +
              "The file was left untouched — please choose another backup file."
          };
        }
      }
      if (file && file.size > 0) {
        let text = "";
        try {
          text = await file.text();
        } catch (err) {
          return {
            ok: false,
            status: "paused-unreadable",
            reason: "unreadable-file",
            error:
              "Auto-backup paused because the existing backup file could not be read. " +
              "The file was left untouched — please choose another backup file."
          };
        }
        const parsed = parseBackupText(text);
        if (!parsed.ok || (!parsed.empty && !isRecognizedBackupObject(parsed.data))) {
          return {
            ok: false,
            status: "paused-unreadable",
            reason: "unrecognized-backup",
            error:
              "Auto-backup paused because the existing file is not a valid Talal Reactor backup. " +
              "The file was left untouched — please choose another backup file."
          };
        }
        if (!parsed.empty) existingData = parsed.data;
      }
    }

    const safety = evaluateWriteSafety(existingData, nextPayload, { force: opts.force === true });
    if (!safety.allowed) {
      return {
        ok: false,
        status: safety.status,
        reason: safety.reason,
        error: safety.message,
        previousCounts: safety.previousCounts,
        nextCounts: safety.nextCounts,
        previousData: existingData
      };
    }

    try {
      const json = JSON.stringify(nextPayload, null, 2);
      const writable = await handle.createWritable();
      await writable.write(json);
      await writable.close();
      return {
        ok: true,
        status: "saved",
        savedAt: nextPayload.backupMeta.exportedAt,
        counts: nextPayload.backupMeta.counts,
        fileName: handle.name || DEFAULT_FILENAME,
        includeApiKey: nextPayload.backupMeta.includeApiKey,
        payload: nextPayload
      };
    } catch (err) {
      const name = err && err.name;
      const isPerm = name === "NotAllowedError" || name === "SecurityError";
      const msg = isPerm
        ? "Permission to write the backup file was lost. Click Reconnect file and choose \"Allow on every visit\"."
        : `Could not write backup file: ${(err && err.message) || String(err)}`;
      return {
        ok: false,
        status: isPerm ? "needs-reconnect" : "error",
        error: msg
      };
    }
  }

  const API = {
    BACKUP_FORMAT,
    BACKUP_VERSION,
    DEFAULT_FILENAME,
    META_KEY,
    EXTRAS_KEY,
    IDB_NAME,
    IDB_STORE,
    IDB_HANDLE_KEY,
    countData,
    hasMeaningfulData,
    buildBackupPayload,
    parseBackupText,
    evaluateWriteSafety,
    buildRestoredData,
    snapshotFilename,
    writeBackupToHandle
  };

  globalThis.TLRBackupCore = API;
  try {
    if (typeof module !== "undefined" && module.exports) module.exports = API;
  } catch (e) { /* ignore */ }
})(typeof globalThis !== "undefined" ? globalThis : self);
