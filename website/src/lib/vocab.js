// vocab.js - saved-vocabulary CRUD helpers operating on the shared state object.
// Each mutating helper persists the state via saveState().
// Uses unified schema from ./vocab-schema.js
import { normalizeTerm, uuid } from "./text.js";
import { saveState } from "./storage.js";
import { vocabKey, createVocabItem, mergeVocabItem, migrateVocabItem, validateVocabItem, migrateVocabArray } from "./vocab-schema.js";

/** Stable de-dupe key: normalised term + language + nativeLang (only when not "en"). */
export function keyFor(term, lang, nativeLang = "en") {
  const base = vocabKey({ term, lang, nativeLang });
  return base;
}

export function find(state, term, lang, nativeLang = "en") {
  const k = keyFor(term, lang, nativeLang);
  return (state.savedItems || []).find((it) => keyFor(it.term, it.lang, it.nativeLang) === k) || null;
}

export function isSaved(state, term, lang, nativeLang = "en") {
  return !!find(state, term, lang, nativeLang);
}

export function findStudy(state, term, lang, nativeLang = "en") {
  const k = keyFor(term, lang, nativeLang);
  return (state.studyItems || []).find((it) => keyFor(it.term, it.lang, it.nativeLang) === k) || null;
}

export function isStudy(state, term, lang, nativeLang = "en") {
  return !!findStudy(state, term, lang, nativeLang);
}

export function addStudy(state, term, lang, extra) {
  const clean = normalizeTerm(term);
  const nativeLang = extra?.nativeLang || state.settings?.nativeLang || "en";
  if (!clean) return { state, item: null };
  state.savedItems = (state.savedItems || []).filter((it) => keyFor(it.term, it.lang, it.nativeLang) !== keyFor(clean, lang, nativeLang));
  state.studyItems = state.studyItems || [];
  const existing = findStudy(state, clean, lang, nativeLang);
  const now = Date.now();
  if (existing) {
    Object.assign(existing, extra || {}, { updatedAt: now, learningStatus: "study" });
    saveState(state);
    return { state, item: existing };
  }
  const item = createVocabItem({
    term: clean,
    surface: term,
    lemma: clean,
    lang,
    nativeLang,
    learningStatus: "study",
    ...extra
  });
  state.studyItems.unshift(item);
  saveState(state);
  return { state, item };
}

export function removeStudy(state, idOrTerm, lang, nativeLang = "en") {
  const before = (state.studyItems || []).length;
  if (lang !== undefined && lang !== null) {
    const k = keyFor(idOrTerm, lang, nativeLang);
    state.studyItems = (state.studyItems || []).filter((it) => keyFor(it.term, it.lang, it.nativeLang) !== k);
  } else {
    state.studyItems = (state.studyItems || []).filter((it) => it.id !== idOrTerm);
  }
  saveState(state);
  return { state, removed: before - state.studyItems.length };
}

/**
 * Add (or merge into) a saved item. De-dupes by normaliseTerm(term)+"::"+lang
 * and updates stats.wordsSaved / stats.phrasesSaved for new items.
 */
export function add(state, term, lang, extra) {
  const clean = normalizeTerm(term);
  const nativeLang = extra?.nativeLang || state.settings?.nativeLang || "en";
  if (!clean) return { state, item: null };

  state.studyItems = (state.studyItems || []).filter((it) => keyFor(it.term, it.lang, it.nativeLang) !== keyFor(clean, lang, nativeLang));
  const existing = find(state, clean, lang, nativeLang);
  const now = Date.now();
  if (existing) {
    Object.assign(existing, extra || {}, { updatedAt: now, learningStatus: "saved" });
    saveState(state);
    return { state, item: existing };
  }

  const item = createVocabItem({
    term: clean,
    surface: term,
    lemma: clean,
    lang,
    nativeLang,
    learningStatus: "saved",
    ...extra
  });
  state.savedItems = state.savedItems || [];
  state.savedItems.unshift(item);
  state.stats = state.stats || {};
  if (/\s/.test(clean)) {
    state.stats.phrasesSaved = (state.stats.phrasesSaved || 0) + 1;
  } else {
    state.stats.wordsSaved = (state.stats.wordsSaved || 0) + 1;
  }
  saveState(state);
  return { state, item };
}

/**
 * Remove by id (when lang omitted) or by term+lang. Returns the number removed.
 */
export function remove(state, idOrTerm, lang, nativeLang = "en") {
  const before = (state.savedItems || []).length;
  if (lang !== undefined && lang !== null) {
    const k = keyFor(idOrTerm, lang, nativeLang);
    state.savedItems = (state.savedItems || []).filter((it) => keyFor(it.term, it.lang, it.nativeLang) !== k);
  } else {
    state.savedItems = (state.savedItems || []).filter((it) => it.id !== idOrTerm);
  }
  saveState(state);
  return { state, removed: before - state.savedItems.length };
}

/** Patch an item by id (bumps updatedAt). Returns the item or null. */
export function update(state, id, patch) {
  const item =
    (state.savedItems || []).find((it) => it.id === id) ||
    (state.studyItems || []).find((it) => it.id === id);
  if (item) {
    Object.assign(item, patch, { updatedAt: Date.now() });
    saveState(state);
  }
  return item || null;
}

/** Replace the whole savedItems array (used by import). */
export function setAll(state, items) {
  state.savedItems = migrateVocabArray(items || []);
  saveState(state);
  return state;
}

/** Migrate existing vocab items to current schema version. */
export function migrateState(state) {
  if (state.savedItems) {
    state.savedItems = migrateVocabArray(state.savedItems);
  }
  if (state.studyItems) {
    state.studyItems = migrateVocabArray(state.studyItems);
  }
  return state;
}

export { createVocabItem, mergeVocabItem, vocabKey };