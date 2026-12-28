// vocab-schema.js - Unified vocabulary schema for extension and website
// Single source of truth for vocabulary record structure.

export const VOCAB_SCHEMA_VERSION = 2;

/**
 * Stable composite key for deduplication: lemma::lang::nativeLang
 * Uses lemma instead of surface form to catch inflected forms.
 * Only includes nativeLang when it's not "en" (default) for backward compatibility.
 */
export function vocabKey(item) {
  const lemma = item.lemma || item.term;
  const lang = item.lang || "";
  const nativeLang = item.nativeLang || "en";
  const base = `${normalize(lemma)}::${lang}`;
  return nativeLang !== "en" ? `${base}::${nativeLang}` : base;
}

export function normalize(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, "'")
    .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "")
    .trim();
}

/**
 * Creates a new vocabulary item with all required fields.
 * Both extension and website should use this factory.
 */
export function createVocabItem({
  term,
  lemma,
  lang,
  nativeLang = "en",
  translation = "",
  pos = "",
  context = "",
  contextTranslation = "",
  sourceUrl = "",
  sourceTitle = "",
  tags = [],
  learningStatus = "saved", // "saved" | "study" | "difficult" | "ignored"
  srs = { box: 1, due: Date.now(), reps: 0, lapses: 0 },
  extra = {}
}) {
  const now = Date.now();
  const cleanTerm = normalize(term);
  const cleanLemma = normalize(lemma || term);

  return {
    // Stable identifier
    id: crypto.randomUUID?.() || `tlr_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,

    // Core word data
    term: cleanTerm,
    surface: term, // original form as encountered
    lemma: cleanLemma,
    lang,
    nativeLang,

    // Dictionary data
    translation,
    pos,
    definitions: extra.definitions || [],
    translations: extra.translations || [],
    examples: extra.examples || [],
    synonyms: extra.synonyms || [],
    antonyms: extra.antonyms || [],
    related: extra.related || [],

    // Context
    context,
    contextTranslation,
    sourceUrl,
    sourceTitle,

    // Learning state
    learningStatus,
    tags,
    srs,

    // Metadata
    createdAt: now,
    updatedAt: now,
    schemaVersion: VOCAB_SCHEMA_VERSION,
    ...extra
  };
}

/**
 * Merges incoming data into existing vocab item.
 * Preserves stable ID and createdAt, updates updatedAt.
 */
export function mergeVocabItem(existing, incoming) {
  const now = Date.now();
  return {
    ...existing,
    ...incoming,
    // Never overwrite these
    id: existing.id,
    createdAt: existing.createdAt,
    // Always update
    updatedAt: now,
    // Merge arrays uniquely
    tags: Array.from(new Set([...(existing.tags || []), ...(incoming.tags || [])])),
    examples: mergeExamples(existing.examples, incoming.examples),
    definitions: mergeDefinitions(existing.definitions, incoming.definitions),
    synonyms: Array.from(new Set([...(existing.synonyms || []), ...(incoming.synonyms || [])])),
    antonyms: Array.from(new Set([...(existing.antonyms || []), ...(incoming.antonyms || [])])),
    related: Array.from(new Set([...(existing.related || []), ...(incoming.related || [])]))
  };
}

function mergeExamples(existing = [], incoming = []) {
  const seen = new Set();
  const result = [];
  for (const ex of [...existing, ...incoming]) {
    if (!ex) continue;
    // Examples may use either the current field names (text/translation) or the
    // legacy ones (src/tr); key on whichever is present so distinct examples of
    // the same source are not collapsed into one.
    const text = String(ex.text || ex.src || "").trim();
    if (!text) continue;
    const key = `${text.toLowerCase()}|${String(ex.translation || ex.tr || "").trim()}|${ex.source || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ex);
  }
  return result;
}

function mergeDefinitions(existing = [], incoming = []) {
  const seen = new Set();
  const result = [];
  for (const def of [...existing, ...incoming]) {
    const key = `${def.pos || ""}|${def.text || ""}|${def.textNative || ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(def);
    }
  }
  return result;
}

/**
 * Determines if two vocab items represent the same word (for deduplication).
 * Uses lemma + lang + nativeLang as the identity.
 */
export function isSameVocabItem(a, b) {
  return vocabKey(a) === vocabKey(b);
}

/**
 * Validates a vocab item has required fields.
 */
export function validateVocabItem(item) {
  if (!item || typeof item !== "object") return false;
  if (!item.term || !item.lang) return false;
  if (!item.id) return false;
  return true;
}

/**
 * Legacy migration: converts old format items to new schema.
 */
export function migrateVocabItem(item) {
  if (!item) return null;
  if (item.schemaVersion === VOCAB_SCHEMA_VERSION) return item;

  const migrated = {
    ...item,
    id: item.id || `tlr_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    lemma: item.lemma || item.term,
    nativeLang: item.nativeLang || "en",
    learningStatus: item.learningStatus || (item.study ? "study" : "saved"),
    tags: item.tags || [],
    srs: item.srs || { box: 1, due: Date.now(), reps: 0, lapses: 0 },
    definitions: item.definitions || (item.translation ? [{ text: item.translation }] : []),
    translations: item.translations || (item.translation ? [{ text: item.translation }] : []),
    examples: item.examples || [],
    synonyms: item.synonyms || [],
    antonyms: item.antonyms || [],
    related: item.related || [],
    contextTranslation: item.contextTranslation || "",
    schemaVersion: VOCAB_SCHEMA_VERSION
  };

  // Handle legacy 'study' boolean flag
  if (item.study === true && migrated.learningStatus === "saved") {
    migrated.learningStatus = "study";
  }

  return migrated;
}

/**
 * Migrates entire vocabulary array.
 */
export function migrateVocabArray(items) {
  if (!Array.isArray(items)) return [];
  return items.map(migrateVocabItem).filter(validateVocabItem);
}