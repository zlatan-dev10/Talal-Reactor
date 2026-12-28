/*
 * Talal Reactor - Shared Language Pair Sync Logic (IIFE)
 * Pure helpers used by extension (background, common, options, popup) and website.
 * No DOM, no chrome.*, no React.
 */
(function (globalThis) {
  "use strict";

  const DEFAULT_TARGET_LANG = "es";
  const DEFAULT_NATIVE_LANG = "en";

  function isDefaultPair(targetLang, nativeLang) {
    return (targetLang || DEFAULT_TARGET_LANG) === DEFAULT_TARGET_LANG &&
      (nativeLang || DEFAULT_NATIVE_LANG) === DEFAULT_NATIVE_LANG;
  }

  function toTimestamp(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /**
   * Stamp languageUpdatedAt when a user explicitly changes targetLang or nativeLang.
   */
  function stampLanguageChoice(patch, now) {
    const out = Object.assign({}, patch);
    if (!patch || typeof patch !== "object") return out;
    const touchesLang = Object.prototype.hasOwnProperty.call(patch, "targetLang") ||
      Object.prototype.hasOwnProperty.call(patch, "nativeLang");
    if (touchesLang && !toTimestamp(patch.languageUpdatedAt)) {
      out.languageUpdatedAt = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    }
    return out;
  }

  /**
   * Resolve which side's language pair wins between `current` and `incoming` settings.
   * Rules:
   *  1. If incoming doesn't specify targetLang or nativeLang, keep current.
   *  2. The newest positive `languageUpdatedAt` timestamp always wins (even if it is es -> en).
   *  3. A positive timestamp beats an unstamped state (never let an unstamped default overwrite a choice).
   *  4. When neither side has a timestamp (legacy data), a non-default pair beats the default es -> en.
   *  5. When tied with neither winning, keep current so sync never thrashes.
   */
  function resolveLanguagePair(currentSettings, incomingSettings) {
    const cur = currentSettings && typeof currentSettings === "object" ? currentSettings : {};
    const inc = incomingSettings && typeof incomingSettings === "object" ? incomingSettings : {};

    const curTarget = cur.targetLang || DEFAULT_TARGET_LANG;
    const curNative = cur.nativeLang || DEFAULT_NATIVE_LANG;
    const curTs = toTimestamp(cur.languageUpdatedAt);

    const hasIncomingLang =
      (Object.prototype.hasOwnProperty.call(inc, "targetLang") && inc.targetLang) ||
      (Object.prototype.hasOwnProperty.call(inc, "nativeLang") && inc.nativeLang);

    if (!hasIncomingLang) {
      const result = { targetLang: curTarget, nativeLang: curNative };
      if (curTs > 0) result.languageUpdatedAt = curTs;
      return result;
    }

    const incTarget = inc.targetLang || curTarget;
    const incNative = inc.nativeLang || curNative;
    const incTs = toTimestamp(inc.languageUpdatedAt);

    const curIsDefault = isDefaultPair(curTarget, curNative);
    const incIsDefault = isDefaultPair(incTarget, incNative);

    let useIncoming = false;
    if (curTs > 0 && incTs > 0) {
      if (incTs > curTs) useIncoming = true;
      else if (incTs < curTs) useIncoming = false;
      else if (curIsDefault && !incIsDefault) useIncoming = true;
    } else if (incTs > 0 && curTs === 0) {
      useIncoming = true;
    } else if (curTs > 0 && incTs === 0) {
      useIncoming = false;
    } else {
      // Legacy data without languageUpdatedAt: non-default always beats default es -> en.
      useIncoming = curIsDefault && !incIsDefault;
    }

    const winnerTarget = useIncoming ? incTarget : curTarget;
    const winnerNative = useIncoming ? incNative : curNative;
    const winnerTs = useIncoming ? incTs : curTs;
    const result = { targetLang: winnerTarget, nativeLang: winnerNative };
    if (winnerTs > 0) result.languageUpdatedAt = winnerTs;
    return result;
  }

  /**
   * True when the app looks like a fresh, unconfigured install with no user data
   * and no chosen language pair yet.
   */
  function isFreshInstall(state) {
    if (!state || typeof state !== "object") return true;
    const hasItems =
      (Array.isArray(state.savedItems) && state.savedItems.length > 0) ||
      (Array.isArray(state.studyItems) && state.studyItems.length > 0) ||
      (Array.isArray(state.lessons) && state.lessons.length > 0) ||
      (Array.isArray(state.history) && state.history.length > 0) ||
      (Array.isArray(state.savedBooks) && state.savedBooks.length > 0);
    if (hasItems) return false;
    const settings = state.settings && typeof state.settings === "object" ? state.settings : {};
    if (toTimestamp(settings.languageUpdatedAt) > 0) return false;
    return isDefaultPair(settings.targetLang, settings.nativeLang);
  }

  /**
   * Merge settings objects (used on the website when applying extension state).
   * Preserves all non-language keys from incoming, and resolves the language pair cleanly.
   */
  function mergeWebsiteSettings(localSettings, remoteSettings) {
    const local = localSettings && typeof localSettings === "object" ? localSettings : {};
    const remote = remoteSettings && typeof remoteSettings === "object" ? remoteSettings : null;
    if (!remote) return Object.assign({}, local);
    const out = Object.assign({}, local, remote);
    delete out.languageUpdatedAt;
    const resolved = resolveLanguagePair(local, remote);
    out.targetLang = resolved.targetLang;
    out.nativeLang = resolved.nativeLang;
    if (resolved.languageUpdatedAt) out.languageUpdatedAt = resolved.languageUpdatedAt;
    return out;
  }

  const API = {
    DEFAULT_TARGET_LANG,
    DEFAULT_NATIVE_LANG,
    isDefaultPair,
    toTimestamp,
    stampLanguageChoice,
    resolveLanguagePair,
    mergeWebsiteSettings,
    isFreshInstall
  };

  globalThis.TLRLanguageSync = API;
  try {
    if (typeof module !== "undefined" && module.exports) module.exports = API;
  } catch (e) { /* ignore */ }
})(typeof globalThis !== "undefined" ? globalThis : self);
