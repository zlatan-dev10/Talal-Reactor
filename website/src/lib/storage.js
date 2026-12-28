// storage.js - local-only persistence for the single learner profile.
// The entire app state lives as one JSON object in localStorage under "tlr_state".
// There is no login/account: on first load we create the default local profile.
import { uuid } from "./text.js";
import "./language-sync.js";

export const STATE_KEY = "tlr_state";
export const DEFAULT_PROFILE_NAME = "Local Learner";
const EVENT_NAME = "tlr:state-changed";
const EXTENSION_ID_KEY = "tlr_extension_id";
let extensionPort = null;

export const DEFAULT_SETTINGS = {
  targetLang: "es",
  nativeLang: "en",
  targetFontSize: 24,
  nativeFontSize: 16,
  subtitlePosition: { x: 0.5, y: 0.62 },
  showTarget: true,
  showNative: true,
  blurNative: false,
  blurTarget: false,
  autoPause: true,
  autoPauseOnLineEnd: true,
  autoPauseAfterReplay: false,
  playbackRate: 1,
  dictionaryProvider: "wiktionary",
  dictionaryEndpoint: "http://localhost:8000/lookup",
  translationProvider: "offline",
  translationEndpoint: "http://localhost:5000/translate",
  requestTimeoutMs: 4000,
  showControls: true,
  highlightSavedWords: true,
  // "dark" reads the embedded book on a dark page, matching the app's UI.
  readerTheme: "dark",
  extensionEnabled: true,
  // Empty means "use the companion website bundled inside the extension".
  websiteUrl: "",
  enabledSites: { youtube: true, netflix: true, localhost: true }
};

/** Build a fresh default state (the "default local learner profile"). */
export function createInitialState() {
  const now = Date.now();
  return {
    version: 2,
    profile: {
      id: "local-" + Math.random().toString(36).slice(2, 10),
      name: DEFAULT_PROFILE_NAME,
      createdAt: now,
      local: true
    },
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    savedItems: [],
    studyItems: [],
    savedBooks: [],
    history: [],
    stats: { wordsSaved: 0, phrasesSaved: 0, reviewsDone: 0, lastActive: now },
    lessons: []
  };
}

/** Resolve the effective settings (defaults merged with any stored overrides). */
export function effectiveSettings(state) {
  const s = (state && state.settings) || {};
  return {
    ...DEFAULT_SETTINGS,
    ...s
  };
}

const READING_KEY = "tlr_reading_progress";

/** The paragraph a reader last reached in a book (0 when never read). */
export function getReadingProgress(id) {
  const key = String(id || "");
  if (!key) return 0;
  try {
    const map = JSON.parse(localStorage.getItem(READING_KEY) || "null");
    const entry = map && typeof map === "object" ? map[key] : null;
    const paragraph = entry && typeof entry === "object" ? entry.paragraph : entry;
    return Number.isFinite(paragraph) && paragraph > 0 ? paragraph : 0;
  } catch (e) {
    return 0;
  }
}

/** Remember the paragraph a reader has reached, so the next visit resumes there. */
export function saveReadingProgress(id, paragraph) {
  const key = String(id || "");
  if (!key) return;
  try {
    const map = JSON.parse(localStorage.getItem(READING_KEY) || "null");
    const next = map && typeof map === "object" ? map : {};
    next[key] = { paragraph: Math.max(0, Math.floor(Number(paragraph) || 0)), at: Date.now() };
    localStorage.setItem(READING_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent("tlr:extras-changed"));
  } catch (e) {
    /* storage full / disabled - reading still works without progress */
  }
}

/** Read the raw state or null when nothing is stored yet / on parse error. */
export function loadState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

/** Persist the state, refreshing lastActive and notifying subscribers. */
export function saveState(state) {
  state.stats = state.stats || {};
  state.stats.lastActive = Date.now();
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch (e) {
    /* storage full / disabled - keep going in-memory */
  }
  notify(state);
  postWebsiteState(state);
  try { window.dispatchEvent(new CustomEvent("tlr:extras-changed")); } catch (e) { /* ignore */ }
  return state;
}

/** Guarantees a usable state exists, filling any missing keys (migration). */
export function ensureState() {
  let state = loadState();
  let changed = false;
  if (!state) {
    state = createInitialState();
    changed = true;
  }
  if (!state.profile) {
    state.profile = createInitialState().profile;
    changed = true;
  }
  if (!state.settings) {
    state.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    changed = true;
  }
  if (!Array.isArray(state.savedItems)) {
    state.savedItems = [];
    changed = true;
  }
  if (!Array.isArray(state.studyItems)) {
    state.studyItems = [];
    changed = true;
  }
  if (!Array.isArray(state.savedBooks)) {
    state.savedBooks = [];
    changed = true;
  }
  const legacyStudy = state.savedItems.filter((item) => item && item.study);
  if (legacyStudy.length) {
    state.savedItems = state.savedItems.filter((item) => !(item && item.study));
    legacyStudy.forEach((item) => {
      delete item.study;
      state.studyItems.push(item);
    });
    changed = true;
  }
  if ((state.version || 1) < 2) {
    state.version = 2;
    changed = true;
  }
  if (!Array.isArray(state.history)) {
    state.history = [];
    changed = true;
  }
  if (!Array.isArray(state.lessons)) {
    state.lessons = [];
    changed = true;
  }
  for (const key of ["chatMessages", "memories"]) {
    if (Object.prototype.hasOwnProperty.call(state, key)) {
      delete state[key];
      changed = true;
    }
  }
  for (const key of ["chatProvider", "chatEndpoint", "llmEndpoint", "llmModel", "shortcutsEnabled", "shortcuts"]) {
    if (Object.prototype.hasOwnProperty.call(state.settings, key)) {
      delete state.settings[key];
      changed = true;
    }
  }
  const merged = { ...DEFAULT_SETTINGS, ...state.settings };
  if (JSON.stringify(merged) !== JSON.stringify(state.settings)) {
    state.settings = merged;
    changed = true;
  }
  if (changed) saveState(state);
  return state;
}

/** Wipe all local data and recreate the default profile. */
export function resetState() {
  const fresh = createInitialState();
  saveState(fresh);
  return fresh;
}

function notify(state) {
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: state }));
  } catch (e) {
    /* window unavailable */
  }
}

/**
 * Subscribe to state changes from this tab (custom event) and other tabs
 * ("storage" event). Returns an unsubscribe function.
 */
export function subscribe(fn) {
  const onLocal = (e) => fn(e.detail);
  const onStorage = (e) => {
    if (e.key === STATE_KEY && e.newValue) {
      try {
        fn(JSON.parse(e.newValue));
      } catch (err) {
        /* ignore malformed */
      }
    }
  };
  window.addEventListener(EVENT_NAME, onLocal);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT_NAME, onLocal);
    window.removeEventListener("storage", onStorage);
  };
}

function validExtensionId(value) {
  return /^[a-p]{32}$/.test(String(value || "").trim());
}

/** The extension passes its runtime ID when opening the companion website. */
export function getExtensionId() {
  let id = "";
  try {
    const url = new URL(window.location.href);
    const fromUrl = url.searchParams.get("tlrExtensionId");
    if (validExtensionId(fromUrl)) {
      id = fromUrl.trim();
      localStorage.setItem(EXTENSION_ID_KEY, id);
      url.searchParams.delete("tlrExtensionId");
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    } else {
      id = localStorage.getItem(EXTENSION_ID_KEY) || "";
    }
  } catch (e) {
    /* storage or browser history may be unavailable */
  }
  return validExtensionId(id) ? id : "";
}

export function saveExtensionId(value) {
  const id = String(value || "").trim();
  if (!validExtensionId(id)) return "";
  try {
    localStorage.setItem(EXTENSION_ID_KEY, id);
  } catch (e) {
    /* the current tab can still connect */
  }
  return id;
}

function applyExtensionState(remote) {
  if (!remote || typeof remote !== "object") return null;
  const local = loadState() || createInitialState();
  // The extension only knows a subset of the settings (see SYNCABLE in its
  // background worker). Merge rather than replace so website-only keys such as
  // the reading theme survive the round-trip and aren't reset to their default.
  const remoteSettings = remote.settings && typeof remote.settings === "object" ? remote.settings : null;
  const mergedSettings = remoteSettings
    ? (globalThis.TLRLanguageSync
        ? globalThis.TLRLanguageSync.mergeWebsiteSettings(local.settings, remoteSettings)
        : { ...local.settings, ...remoteSettings })
    : local.settings;
  const merged = {
    ...local,
    ...remote,
    settings: mergedSettings,
    savedItems: Array.isArray(remote.savedItems) ? remote.savedItems : local.savedItems,
    studyItems: Array.isArray(remote.studyItems) ? remote.studyItems : local.studyItems,
    history: Array.isArray(remote.history) ? remote.history : local.history,
    lessons: Array.isArray(remote.lessons) ? remote.lessons : local.lessons
  };
  if (stableStateJSON(local) === stableStateJSON(merged)) return local;
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(merged));
  } catch (e) {
    /* still update the active view if local storage is full */
  }
  notify(merged);
  return merged;
}

function stableStateJSON(value) {
  if (Array.isArray(value)) return "[" + value.map(stableStateJSON).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableStateJSON(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function postWebsiteState(state) {
  if (!extensionPort) return;
  try {
    const sharedState = { ...state };
    extensionPort.postMessage({ type: "tlr:website:state", state: sharedState });
  } catch (e) {
    /* the port may have disconnected between renders */
  }
}

/**
 * Pair the website with the installed extension using a local Chrome runtime port.
 * State changes flow both ways; this never sends learning data to a remote server.
 */
export function connectExtension(id, { onState, onStatus } = {}) {
  const extensionId = validExtensionId(id) ? String(id).trim() : getExtensionId();
  const runtime = globalThis.chrome && globalThis.chrome.runtime;
  if (!extensionId) {
    if (onStatus) onStatus("disconnected");
    return () => {};
  }
  if (!runtime || typeof runtime.connect !== "function") {
    if (onStatus) onStatus("unavailable");
    return () => {};
  }

  let disposed = false;
  let retryTimer = null;
  let port = null;
  const scheduleReconnect = () => {
    if (disposed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      openPort();
    }, 3000);
  };
  const handleStorage = (event) => {
    if (event.key !== STATE_KEY || !event.newValue || !port || extensionPort !== port) return;
    try {
      const sharedState = JSON.parse(event.newValue);
      port.postMessage({ type: "tlr:website:state", state: sharedState });
    } catch (e) {
      /* ignore malformed local state or a closed port */
    }
  };

  function openPort() {
    if (disposed) return;
    try {
      port = runtime.connect(extensionId, { name: "tlr-website" });
    } catch (e) {
      if (onStatus) onStatus("disconnected");
      scheduleReconnect();
      return;
    }

    extensionPort = port;
    if (onStatus) onStatus("connecting");
    port.onMessage.addListener((message) => {
      if (extensionPort !== port || !message || message.type !== "tlr:extension:state") return;
      const next = applyExtensionState(message.state);
      if (next && onState) onState(next);
      if (onStatus) onStatus("connected");
    });
    port.onDisconnect.addListener(() => {
      if (extensionPort !== port) return;
      extensionPort = null;
      port = null;
      if (onStatus) onStatus("disconnected");
      scheduleReconnect();
    });

    window.addEventListener("storage", handleStorage);
    try {
      const sharedState = { ...ensureState() };
      port.postMessage({ type: "tlr:website:hello", state: sharedState });
    } catch (e) {
      if (extensionPort === port) {
        extensionPort = null;
        port = null;
      }
      if (onStatus) onStatus("disconnected");
      scheduleReconnect();
    }
  }

  openPort();

  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    window.removeEventListener("storage", handleStorage);
    const activePort = port;
    if (extensionPort === activePort) extensionPort = null;
    port = null;
    try {
      if (activePort) activePort.disconnect();
    } catch (e) {
      /* ignore already disconnected port */
    }
  };
}

// Convenience re-export so callers can mint ids without importing text.js.
export { uuid };
