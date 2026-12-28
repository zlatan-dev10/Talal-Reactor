import { normalizeTerm } from "./text.js";
import { keyFor } from "./vocab.js";

const LIST_LANGUAGES = new Set(["es", "en", "fr", "de", "it", "pt", "ru", "ko", "ar", "zh"]);
const wordListCache = new Map();

export class WordListError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WordListError";
    this.code = code;
  }
}

export async function loadWordList(lang) {
  const language = String(lang || "").toLowerCase();
  if (!LIST_LANGUAGES.has(language)) {
    throw new WordListError("NO_LIST", `No frequency word list is available for ${language || "this language"}.`);
  }
  if (!wordListCache.has(language)) {
    const request = (async () => {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}data/words.${language}.json`);
        if (!response.ok) {
          throw new WordListError("NETWORK", `Could not load the ${language} frequency word list (HTTP ${response.status}).`);
        }
        const data = await response.json();
        if (!Array.isArray(data) || data.some((word) => typeof word !== "string")) {
          throw new WordListError("NETWORK", `The ${language} frequency word list has an invalid format.`);
        }
        return data;
      } catch (error) {
        if (error instanceof WordListError) throw error;
        throw new WordListError("NETWORK", error instanceof Error ? error.message : String(error));
      }
    })();
    wordListCache.set(language, request);
  }

  const request = wordListCache.get(language);
  try {
    return await request;
  } catch (error) {
    if (wordListCache.get(language) === request) wordListCache.delete(language);
    throw error;
  }
}

export function buildStatusSets(state, lang) {
  const savedKeys = new Set();
  const studyKeys = new Set();

  function addItems(items, keys) {
    for (const item of items || []) {
      if (item?.lang !== lang) continue;
      for (const value of [item.term, item.lemma]) {
        const term = normalizeTerm(value);
        if (term) keys.add(keyFor(term, lang));
      }
    }
  }

  addItems(state?.savedItems, savedKeys);
  addItems(state?.studyItems, studyKeys);
  studyKeys.forEach((key) => savedKeys.delete(key));
  return { savedKeys, studyKeys };
}

export function statusOf(word, lang, sets) {
  const key = keyFor(normalizeTerm(word), lang);
  if (sets.studyKeys.has(key)) return "study";
  if (sets.savedKeys.has(key)) return "saved";
  return "new";
}

export function normalizeForSearch(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function firstGrapheme(word, segmenter) {
  const value = String(word || "");
  if (segmenter) return segmenter.segment(value)[Symbol.iterator]().next().value?.segment || "";
  return Array.from(value)[0] || "";
}

function letterLabel(word, lang, segmenter) {
  const first = firstGrapheme(word, segmenter);
  const upper = first.toLocaleUpperCase(lang);
  const spanishEnye = lang === "es" && first.toLocaleLowerCase(lang) === "ñ";
  if (/^\p{Script=Latin}/u.test(first) && !spanishEnye) {
    return upper.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");
  }
  return upper;
}

export function groupAlphabetical(wordList, lang) {
  const collator = new Intl.Collator(lang);
  let segmenter = null;
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    try {
      segmenter = new Intl.Segmenter(lang, { granularity: "grapheme" });
    } catch (error) {
      segmenter = null;
    }
  }
  const groups = new Map();
  wordList.forEach((word, index) => {
    const label = letterLabel(word, lang, segmenter);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push({ word, index });
  });
  return Array.from(groups, ([label, entries]) => ({
    label,
    words: entries
      .sort((a, b) => collator.compare(a.word, b.word) || a.index - b.index)
      .map((entry) => entry.word)
  })).sort((a, b) => collator.compare(a.label, b.label) || a.label.localeCompare(b.label));
}

export function groupByFrequency(wordList, size = 100) {
  const blockSize = Number.isFinite(size) && size > 0 ? Math.max(1, Math.floor(size)) : 100;
  const groups = [];
  for (let start = 0; start < wordList.length; start += blockSize) {
    const end = Math.min(start + blockSize, wordList.length);
    groups.push({
      label: `${start + 1}–${end}`,
      words: wordList.slice(start, end).map((word, index) => ({ word, rank: start + index + 1 }))
    });
  }
  return groups;
}

export function supportsAlphabetical(lang) {
  return lang !== "zh";
}
