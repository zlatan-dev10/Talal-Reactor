// dictionary-service.js - Unified dictionary service using shared dictionary-core.js
// Single source of truth for dictionary lookups across extension and website.
// TLRDictCore is loaded as a global via the IIFE in dictionary-core.js.

// Side-effect import to ensure the IIFE runs and sets globalThis.TLRDictCore
import "./dictionary-core.js";

let dictCore = null;
let coreSettingsKey = null;

// Simple LRU cache wrapper for website localStorage (max 800 entries).
function makeLruCache() {
  const indexKey = "tlr_dict_cache_index";
  let index = null;

  function readIndex() {
    try {
      const raw = localStorage.getItem(indexKey);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }
  function writeIndex(keys) {
    try {
      localStorage.setItem(indexKey, JSON.stringify(keys));
    } catch (e) {
      // ignore quota errors
    }
  }

  const BAD_STATUSES = new Set(["offline", "permission", "unavailable", "error"]);
  function isBadValue(entry) {
    const inner = entry && typeof entry === "object" && Object.prototype.hasOwnProperty.call(entry, "value")
      ? entry.value
      : entry;
    return !!(inner && BAD_STATUSES.has(inner.status));
  }

  return {
    get: async (key) => {
      try {
        const item = localStorage.getItem(`tlr_dict_cache_${key}`);
        if (!item) return null;
        const parsed = JSON.parse(item);
        const now = Date.now();
        if (parsed.expires && now >= parsed.expires) {
          localStorage.removeItem(`tlr_dict_cache_${key}`);
          const idx = readIndex().filter((k) => k !== key);
          writeIndex(idx);
          return null;
        }
        // Only cache success/partial results, never failures (including wrapped entries).
        if (isBadValue(parsed) || isBadValue(parsed.value)) {
          localStorage.removeItem(`tlr_dict_cache_${key}`);
          const idx = readIndex().filter((k) => k !== key);
          writeIndex(idx);
          return null;
        }
        // Normalize both { value, expires } and legacy double-wrapped entries.
        if (parsed.value && typeof parsed.value === "object" && Object.prototype.hasOwnProperty.call(parsed.value, "value")) {
          return parsed.value;
        }
        return parsed;
      } catch (e) {
        return null;
      }
    },
    set: async (key, entry) => {
      // Never cache failures/offline/unavailable/permission results.
      if (!entry || isBadValue(entry)) {
        return;
      }
      try {
        const record = entry && typeof entry === "object" &&
          Object.prototype.hasOwnProperty.call(entry, "value") &&
          typeof entry.expires === "number"
          ? entry
          : { value: entry, expires: Date.now() + (30 * 24 * 60 * 60 * 1000) };
        localStorage.setItem(`tlr_dict_cache_${key}`, JSON.stringify(record));
        // Maintain LRU index with max 800 entries.
        const idx = readIndex().filter((k) => k !== key);
        idx.unshift(key);
        if (idx.length > 800) {
          const evicted = idx.splice(800);
          for (const evictKey of evicted) {
            localStorage.removeItem(`tlr_dict_cache_${evictKey}`);
          }
        }
        writeIndex(idx);
      } catch (e) {
        // ignore quota errors
      }
    }
  };
}

function getDictCoreGlobal() {
  return (typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : self)).TLRDictCore;
}

function getSettings() {
  // These will be overridden by the App context
  return {
    targetLang: "es",
    nativeLang: "en",
    dictionaryProvider: "wiktionary",
    dictionaryEndpoint: "http://localhost:8000/lookup",
    translationProvider: "offline",
    translationEndpoint: "http://localhost:5000/translate",
    requestTimeoutMs: 4000
  };
}

export async function getDictCore(customSettings = {}) {
  const settings = { ...getSettings(), ...customSettings };

  const settingsKey = JSON.stringify({
    hoverTranslations: settings.hoverTranslations,
    requestTimeoutMs: settings.requestTimeoutMs
  });

  // Recreate core when hoverTranslations or requestTimeoutMs change.
  if (dictCore && coreSettingsKey === settingsKey) return dictCore;

  const Core = getDictCoreGlobal();
  if (!Core) throw new Error("TLRDictCore not loaded. Ensure dictionary-core.js is imported.");

  const lruCache = makeLruCache();

  dictCore = Core.create({
    fetchJson: async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    fetchText: async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
    cache: lruCache,
    hasOrigin: async (origin) => {
      // CORS failures are handled per-request; don't pre-flight with HEAD
      // (HEAD requests to wildcard origins are unreliable). Return true so the
      // core attempts the real request and handles CORS/network errors itself.
      return true;
    },
    translateBatch: async (texts, sourceLang, targetLang) => {
      // Reuse the website translation chain (Lingva → MyMemory → offline gloss).
      const { translate } = await import("./dictionary.js");
      const results = [];
      for (const text of texts) {
        let translated = "";
        try {
          const res = await translate(text, sourceLang, targetLang, settings);
          translated = (res && res.text) || "";
        } catch (e) {
          translated = "";
        }
        results.push(translated);
      }
      return { ok: true, translations: results, source: "translation" };
    },
    settings
  });

  coreSettingsKey = settingsKey;
  return dictCore;
}

export async function lookupHover(word, lang, nativeLang, settings = {}) {
  const core = await getDictCore(settings);
  return core.hover(word, lang, nativeLang);
}

export async function lookupFull(word, lang, nativeLang, contextLine, settings = {}) {
  const core = await getDictCore(settings);
  return core.full(word, lang, nativeLang, { contextLine });
}

export async function lookupSimple(word, lang, nativeLang, settings = {}) {
  const core = await getDictCore(settings);
  const data = await core.full(word, lang, nativeLang, {});
  return {
    term: word,
    lang,
    lemma: data.lemma || data.formOf?.lemma || word,
    pos: data.groups?.[0]?.pos || "",
    translation: data.gloss?.[0] || data.translations?.[0]?.text || "",
    source: data.sources?.[0]?.name || "dictionary-core"
  };
}

export function resetDictCore() {
  dictCore = null;
  coreSettingsKey = null;
}