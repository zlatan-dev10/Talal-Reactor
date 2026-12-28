// dictionary.js - multi-source offline & online dictionary lookup with automatic fallback.
// Every network call is time-boxed with an AbortController and never throws:
// if one dictionary source has no entry or is unavailable, lookup automatically switches to the next.
import { normalizeTerm } from "./text.js";
import { words } from "./segment.js";
import { langName } from "./languages.js";

const cache = {};
let extraCache = null;
const foldedCache = new Map();
const reverseCache = {};
const wiktionaryCache = new Map();
const freeDictionaryCache = new Map();
const freeDictV1Cache = new Map();
const datamuseCache = new Map();
const translationCache = new Map();

function cachePut(map, key, value) {
  map.set(key, value);
  while (map.size > 200) map.delete(map.keys().next().value);
  return value;
}

function stripDiacritics(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function cleanHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(?:li|p|div)>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** Load a bundled dictionary from data/dict.<lang>.json, cached in memory. */
export async function loadDict(lang) {
  if (cache[lang]) return cache[lang];
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/dict.${lang}.json`);
    const json = await res.json();
    cache[lang] = json;
  } catch (e) {
    cache[lang] = { lang, entries: {} };
  }
  return cache[lang];
}

/** Load the secondary bundled extended glossary from data/dict.extra.json. */
export async function loadExtraDict() {
  if (extraCache) return extraCache;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/dict.extra.json`);
    const json = await res.json();
    extraCache = json && json.langs ? json : { langs: {} };
  } catch (e) {
    extraCache = { langs: {} };
  }
  return extraCache;
}

/**
 * Conservative lemmatiser: exact form first, then strip common plural/verb endings
 * and diacritics as a fallback.
 */
export function candidates(term, lang) {
  const t = normalizeTerm(term);
  const set = new Set([t]);
  if (!lang || lang === "en") {
    if (/ies$/.test(t)) set.add(t.replace(/ies$/, "y"));
    if (/(s|x|ch|sh)es$/.test(t)) set.add(t.slice(0, -2));
    if (/s$/.test(t)) set.add(t.slice(0, -1));
    if (/ing$/.test(t)) set.add(t.slice(0, -3));
    if (/ed$/.test(t)) set.add(t.slice(0, -2));
  } else if (["es", "pt", "it", "fr"].includes(lang)) {
    if (/s$/.test(t) && t.length > 3) set.add(t.slice(0, -1));
    if (/es$/.test(t) && t.length > 4) set.add(t.slice(0, -2));
  } else if (lang === "de") {
    if (/en$/.test(t) && t.length > 4) set.add(t.slice(0, -2));
    if (/n$/.test(t) && t.length > 3) set.add(t.slice(0, -1));
  }
  const folded = stripDiacritics(t);
  if (folded && folded !== t) set.add(folded);
  return Array.from(set).filter(Boolean);
}

function matchEntries(entries, cacheTag, term, lang) {
  if (!entries) return null;
  const list = candidates(term, lang);
  for (const c of list) {
    if (entries[c]) return { lemma: c, ...entries[c] };
  }
  let foldedMap = foldedCache.get(cacheTag);
  if (!foldedMap) {
    foldedMap = new Map();
    for (const key of Object.keys(entries)) {
      const fk = stripDiacritics(key.toLowerCase());
      if (fk && !foldedMap.has(fk)) foldedMap.set(fk, key);
    }
    foldedCache.set(cacheTag, foldedMap);
  }
  for (const c of list) {
    const matchKey = foldedMap.get(stripDiacritics(c));
    if (matchKey && entries[matchKey]) return { lemma: matchKey, ...entries[matchKey] };
  }
  return null;
}

/** Lookup a term against the primary bundled dictionary for `lang`. */
export async function lookupOffline(term, lang, settings) {
  const data = await loadDict(lang);
  const entries = (data && data.entries) || {};
  const dictTarget = data && data.meta && data.meta.target;
  const nativeLang = (settings && settings.nativeLang) || "en";
  if (settings && settings.nativeLang && dictTarget && dictTarget !== "en" && dictTarget !== nativeLang) {
    return null;
  }
  const hit = matchEntries(entries, `core:${lang}`, term, lang);
  if (!hit) return null;
  if (dictTarget && dictTarget !== "en" && dictTarget === nativeLang) {
    hit.translationLanguage = dictTarget;
  }
  return hit;
}

async function lookupOfflineExtra(term, lang, settings) {
  const extra = await loadExtraDict();
  const bucket = extra && extra.langs && extra.langs[lang];
  if (!bucket || !bucket.entries) return null;
  const dictTarget = bucket.target || "en";
  const nativeLang = (settings && settings.nativeLang) || "en";
  if (dictTarget !== "en" && dictTarget !== nativeLang) return null;
  const hit = matchEntries(bucket.entries, `extra:${lang}`, term, lang);
  if (!hit) return null;
  return { ...hit, term, lang, source: "Offline Extended", translationLanguage: dictTarget };
}

async function buildReverseIndex(dictLang) {
  if (reverseCache[dictLang]) return reverseCache[dictLang];
  const index = new Map();
  const data = await loadDict(dictLang);
  const extra = await loadExtraDict();
  const sources = [
    (data && data.entries) || {},
    (extra && extra.langs && extra.langs[dictLang] && extra.langs[dictLang].entries) || {}
  ];
  for (const entries of sources) {
    for (const [word, entry] of Object.entries(entries)) {
      if (!entry || !entry.translation) continue;
      const parts = String(entry.translation)
        .split(/[;,/]/)
        .map((part) => part.replace(/\([^)]*\)/g, "").trim())
        .filter(Boolean);
      for (const part of parts) {
        const key = normalizeTerm(part);
        if (!key) continue;
        if (!index.has(key)) {
          index.set(key, { words: [word], pos: entry.pos || "", examples: entry.examples || [] });
        } else {
          const bucket = index.get(key);
          if (bucket.words.length < 3 && !bucket.words.includes(word)) bucket.words.push(word);
        }
      }
    }
  }
  reverseCache[dictLang] = index;
  return index;
}

async function lookupOfflineReverse(term, lang, settings) {
  const nativeLang = (settings && settings.nativeLang) || "en";
  if (!nativeLang || nativeLang === lang) return null;
  let reverseLang = null;
  let targetLangOut = nativeLang;
  if (lang === "en") reverseLang = nativeLang;
  else if (lang === "es" && nativeLang === "en") {
    reverseLang = "en";
    targetLangOut = "en";
  }
  if (!reverseLang) return null;
  const data = await loadDict(reverseLang);
  const expectedTarget = lang === "en" ? "en" : "es";
  if (data && data.meta && data.meta.target && data.meta.target !== expectedTarget) return null;
  const index = await buildReverseIndex(reverseLang);
  for (const c of candidates(term, lang)) {
    const hit = index.get(c);
    if (hit && hit.words.length) {
      return {
        term,
        lang,
        lemma: c,
        pos: hit.pos || "",
        translation: hit.words.join("; "),
        examples: hit.examples || [],
        source: "Offline Reverse",
        nativeLang,
        translationLanguage: targetLangOut,
        nativeTranslationUnavailable: false
      };
    }
  }
  return null;
}

async function lookupOfflineChain(term, lang, settings, triedSources) {
  const core = await lookupOffline(term, lang, settings);
  if (triedSources) triedSources.push("Offline Core");
  if (core && core.translation) {
    return { term, lang, source: "offline", ...core };
  }
  const extra = await lookupOfflineExtra(term, lang, settings);
  if (triedSources) triedSources.push("Offline Extended");
  if (extra && extra.translation) return extra;
  const reverse = await lookupOfflineReverse(term, lang, settings);
  if (triedSources) triedSources.push("Offline Reverse");
  if (reverse && reverse.translation) return reverse;
  return null;
}

function withTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs || 4000);
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(t));
}

async function fetchCustom(endpoint, term, lang, settings) {
  const url =
    endpoint +
    (endpoint.indexOf("?") === -1 ? "?" : "&") +
    "term=" +
    encodeURIComponent(term) +
    "&lang=" +
    encodeURIComponent(lang);
  try {
    const res = await withTimeout(url, { method: "GET" }, settings && settings.requestTimeoutMs);
    if (!res.ok) return null;
    const json = await res.json();
    return {
      lemma: json.lemma || term,
      pos: json.pos || "",
      translation: json.translation || json.definition || "",
      examples: json.examples || [],
      source: "custom"
    };
  } catch (e) {
    return null;
  }
}

async function lookupWiktionary(term, lang, settings, visited) {
  const normalized = normalizeTerm(term);
  const cacheKey = `${lang}:${normalized}`;
  if (wiktionaryCache.has(cacheKey)) return wiktionaryCache.get(cacheKey);
  const seen = visited || new Set();
  if (!normalized || seen.has(normalized)) return null;
  seen.add(normalized);

  const queryTerms = [normalized];
  const capitalized = normalized.charAt(0).toUpperCase() + normalized.slice(1);
  if (capitalized && capitalized !== normalized) queryTerms.push(capitalized);

  try {
    let data = null;
    let resolvedUrl = "";
    for (const q of queryTerms) {
      const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(q)}`;
      const res = await withTimeout(url, { headers: { Accept: "application/json" } }, settings && settings.requestTimeoutMs);
      if (res.ok) {
        data = await res.json();
        resolvedUrl = url;
        break;
      }
      if (res.status !== 404) return null;
    }
    if (!data) return cachePut(wiktionaryCache, cacheKey, null);
    const languageName = langName(lang).toLowerCase();
    const languageEntries = Object.values(data || {})
      .flatMap((items) => (Array.isArray(items) ? items : []))
      .filter((item) => String(item.language || "").toLowerCase() === languageName);
    const definitions = languageEntries.flatMap((item) =>
      (item.definitions || []).map((definition) => ({
        raw: String(definition.definition || ""),
        item,
        example: (definition.parsedExamples || [])[0]
      }))
    );
    if (!definitions.length) return cachePut(wiktionaryCache, cacheKey, null);

    const direct = definitions.filter((d) => !/(?:inflection|form) of\b/i.test(d.raw));
    if (!direct.length) {
      const form = definitions.find((d) => /(?:inflection|form) of\b/i.test(d.raw));
      const lemmaMatch = form && form.raw.match(/(?:inflection|form) of[\s\S]*?<a[^>]*title="([^"]+)"/i);
      const lemma = lemmaMatch && cleanHtml(lemmaMatch[1]);
      if (lemma && normalizeTerm(lemma) !== normalized) {
        const base = await lookupWiktionary(lemma, lang, settings, seen);
        if (base && base.translation) {
          return cachePut(wiktionaryCache, cacheKey, {
            ...base,
            term,
            lemma: base.lemma || lemma,
            source: "Wiktionary",
            sourceUrl: resolvedUrl
          });
        }
      }
    }

    const usable = direct.length ? direct : definitions;
    const translations = Array.from(new Set(usable.map((d) => cleanHtml(d.raw)).filter(Boolean))).slice(0, 3);
    const first = usable[0];
    const parsedExample = first && first.example;
    return cachePut(wiktionaryCache, cacheKey, {
      term,
      lang,
      lemma: normalized,
      pos: (first && first.item.partOfSpeech) || "",
      translation: translations.join("; "),
      examples: parsedExample && parsedExample.example
        ? [{ src: cleanHtml(parsedExample.example), tr: cleanHtml(parsedExample.translation || "") }]
        : [],
      source: "Wiktionary",
      sourceUrl: resolvedUrl
    });
  } catch (e) {
    return null;
  }
}

async function lookupFreeDictionary(term, settings) {
  const normalized = normalizeTerm(term);
  if (!normalized) return null;
  if (freeDictionaryCache.has(normalized)) return freeDictionaryCache.get(normalized);
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(normalized)}`;
  try {
    const res = await withTimeout(url, { headers: { Accept: "application/json" } }, settings && settings.requestTimeoutMs);
    if (!res.ok) return res.status === 404 ? cachePut(freeDictionaryCache, normalized, null) : null;
    const data = await res.json();
    const entry = Array.isArray(data) ? data[0] : null;
    const meanings = entry && Array.isArray(entry.meanings) ? entry.meanings : [];
    const definitions = meanings.flatMap((meaning) =>
      (meaning.definitions || []).map((definition) => ({ meaning, definition }))
    );
    if (!definitions.length) return cachePut(freeDictionaryCache, normalized, null);
    const first = definitions[0];
    return cachePut(freeDictionaryCache, normalized, {
      term,
      lang: "en",
      lemma: entry.word || normalized,
      pos: first.meaning.partOfSpeech || "",
      translation: Array.from(new Set(
        definitions.map((item) => cleanHtml(item.definition.definition || "")).filter(Boolean)
      )).slice(0, 3).join("; "),
      examples: first.definition.example ? [{ src: first.definition.example, tr: "" }] : [],
      source: "Free Dictionary API",
      sourceUrl: url
    });
  } catch (e) {
    return null;
  }
}

async function lookupFreeDictionaryV1(term, lang, settings) {
  const normalized = normalizeTerm(term);
  if (!normalized || !lang) return null;
  const cacheKey = `${lang}:${normalized}`;
  if (freeDictV1Cache.has(cacheKey)) return freeDictV1Cache.get(cacheKey);
  const url = `https://freedictionaryapi.com/api/v1/entries/${encodeURIComponent(lang)}/${encodeURIComponent(normalized)}`;
  try {
    const res = await withTimeout(url, { headers: { Accept: "application/json" } }, settings && settings.requestTimeoutMs);
    if (!res.ok) return res.status === 404 ? cachePut(freeDictV1Cache, cacheKey, null) : null;
    const data = await res.json();
    const entries = data && Array.isArray(data.entries) ? data.entries : [];
    const senses = entries.flatMap((entry) =>
      (Array.isArray(entry.senses) ? entry.senses : []).map((sense) => ({ entry, sense }))
    );
    if (!senses.length) return cachePut(freeDictV1Cache, cacheKey, null);
    const definitions = Array.from(new Set(
      senses.map((item) => cleanHtml(item.sense.definition || "")).filter(Boolean)
    )).slice(0, 3);
    if (!definitions.length) return cachePut(freeDictV1Cache, cacheKey, null);
    const first = senses[0];
    const exampleText = first.sense.examples && first.sense.examples[0] ? cleanHtml(first.sense.examples[0]) : "";
    return cachePut(freeDictV1Cache, cacheKey, {
      term,
      lang,
      lemma: (data && data.word) || (first.entry && first.entry.word) || normalized,
      pos: (first.sense && first.sense.partOfSpeech) || "",
      translation: definitions.join("; "),
      examples: exampleText ? [{ src: exampleText, tr: "" }] : [],
      source: "FreeDictionaryAPI",
      sourceUrl: url
    });
  } catch (e) {
    return null;
  }
}

async function lookupDatamuse(term, settings) {
  const normalized = normalizeTerm(term);
  if (!normalized) return null;
  if (datamuseCache.has(normalized)) return datamuseCache.get(normalized);
  const url = `https://api.datamuse.com/words?sp=${encodeURIComponent(normalized)}&md=d&max=5`;
  try {
    const res = await withTimeout(url, { headers: { Accept: "application/json" } }, settings && settings.requestTimeoutMs);
    if (!res.ok) return null;
    const data = await res.json();
    const items = Array.isArray(data) ? data : [];
    const match = items.find((item) =>
      item && typeof item.word === "string" && item.word.toLowerCase() === normalized &&
      Array.isArray(item.defs) && item.defs.length
    );
    if (!match) return cachePut(datamuseCache, normalized, null);
    let firstPos = "";
    const defs = [];
    for (const rawDef of match.defs) {
      const parts = String(rawDef || "").split("\t");
      const pos = parts.length > 1 ? parts[0].replace(/\.$/, "").trim() : "";
      const defText = cleanHtml(parts.length > 1 ? parts.slice(1).join(" ") : parts[0]);
      if (pos && !firstPos) firstPos = pos;
      if (defText && !defs.includes(defText)) defs.push(defText);
      if (defs.length >= 3) break;
    }
    if (!defs.length) return cachePut(datamuseCache, normalized, null);
    return cachePut(datamuseCache, normalized, {
      term,
      lang: "en",
      lemma: match.defHeadword || match.word || normalized,
      pos: firstPos,
      translation: defs.join("; "),
      examples: [],
      source: "Datamuse",
      sourceUrl: "https://www.datamuse.com/"
    });
  } catch (e) {
    return null;
  }
}

async function translateMyMemory(text, source, target, settings) {
  const sourceText = String(text || "").trim();
  if (!sourceText || !source || !target || source === target) return sourceText;
  const cacheKey = `mm:${source}:${target}:${sourceText}`;
  if (translationCache.has(cacheKey)) return translationCache.get(cacheKey);
  try {
    const pairSource = source === "zh" ? "zh-CN" : source;
    const pairTarget = target === "zh" ? "zh-CN" : target;
    const params = `q=${encodeURIComponent(sourceText.slice(0, 500))}&langpair=${encodeURIComponent(`${pairSource}|${pairTarget}`)}`;
    const res = await withTimeout(
      `https://api.mymemory.translated.net/get?${params}`,
      { headers: { Accept: "application/json" } },
      settings && settings.requestTimeoutMs
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (Number(data && data.responseStatus) === 429) return null;
    const rawTranslation = data && data.responseData && data.responseData.translatedText;
    if (/^MYMEMORY WARNING:/i.test(String(rawTranslation || "").trim())) return null;
    const translated = data && Number(data.responseStatus) === 200 && rawTranslation;
    if (!translated) return null;
    const cleaned = cleanHtml(translated).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
    if (!cleaned || normalizeTerm(cleaned) === normalizeTerm(sourceText)) return null;
    return cachePut(translationCache, cacheKey, cleaned);
  } catch (e) {
    return null;
  }
}

async function translateLingva(text, source, target, settings) {
  const sourceText = String(text || "").trim();
  if (!sourceText || !source || !target || source === target) return sourceText;
  const cacheKey = `lg:${source}:${target}:${sourceText}`;
  if (translationCache.has(cacheKey)) return translationCache.get(cacheKey);
  try {
    const src = source === "zh" ? "zh-CN" : source;
    const dst = target === "zh" ? "zh-CN" : target;
    const url = `https://lingva.ml/api/v1/${encodeURIComponent(src)}/${encodeURIComponent(dst)}/${encodeURIComponent(sourceText.slice(0, 500))}`;
    const res = await withTimeout(url, { headers: { Accept: "application/json" } }, settings && settings.requestTimeoutMs);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.translation) return null;
    return cachePut(translationCache, cacheKey, cleanHtml(data.translation));
  } catch (e) {
    return null;
  }
}

// Google Translate's public gtx endpoint - the most reliable free provider for
// single words across language pairs (Lingva is often down, MyMemory is noisy).
async function translateGoogle(text, source, target, settings) {
  const sourceText = String(text || "").trim();
  if (!sourceText || !source || !target || source === target) return sourceText;
  const cacheKey = `gt:${source}:${target}:${sourceText}`;
  if (translationCache.has(cacheKey)) return translationCache.get(cacheKey);
  try {
    const src = source === "zh" ? "zh-CN" : source;
    const dst = target === "zh" ? "zh-CN" : target;
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(src)}` +
      `&tl=${encodeURIComponent(dst)}&dt=t&q=${encodeURIComponent(sourceText.slice(0, 500))}`;
    const res = await withTimeout(url, { headers: { Accept: "application/json" } }, settings && settings.requestTimeoutMs);
    if (!res.ok) return null;
    const data = await res.json();
    const segments = data && data[0];
    if (!Array.isArray(segments)) return null;
    const translated = segments.map((s) => (s && s[0]) || "").join("").trim();
    if (!translated) return null;
    return cachePut(translationCache, cacheKey, cleanHtml(translated));
  } catch (e) {
    return null;
  }
}

async function localizeGloss(result, settings) {
  const target = (settings && settings.nativeLang) || "en";
  const sourceLanguage = result.translationLanguage || "en";
  const out = {
    ...result,
    examples: Array.isArray(result.examples) ? result.examples.map((ex) => (ex && typeof ex === "object" ? { ...ex } : ex)) : [],
    nativeLang: target,
    translationLanguage: sourceLanguage
  };
  if (!out.translation || sourceLanguage === target || (settings && settings.dictionaryProvider === "offline")) {
    out.nativeTranslationUnavailable = !!out.translation && sourceLanguage !== target;
    return out;
  }
  const gt = await translateGoogle(out.translation, sourceLanguage, target, settings);
  const lg = gt ? null : await translateLingva(out.translation, sourceLanguage, target, settings);
  const mm = gt || lg ? null : await translateMyMemory(out.translation, sourceLanguage, target, settings);
  const translated = gt || lg || mm;
  const usedSource = gt ? "Google Translate" : lg ? "Lingva" : mm ? "MyMemory" : null;
  if (!translated) {
    out.nativeTranslationUnavailable = true;
    return out;
  }
  out.translation = translated;
  out.translationLanguage = target;
  out.translationSource = usedSource;
  out.nativeTranslationUnavailable = false;
  return out;
}

async function translateLibre(endpoint, text, source, target, settings) {
  try {
    const res = await withTimeout(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: text, source: source || "auto", target, format: "text" })
      },
      settings && settings.requestTimeoutMs
    );
    if (!res.ok) return null;
    const json = await res.json();
    return (
      json.translatedText ||
      (json.data && json.data.translations && json.data.translations[0] && json.data.translations[0].translatedText) ||
      null
    );
  } catch (e) {
    return null;
  }
}

/** Build a gloss only when the bundled dictionary actually translates to `target`. */
export async function glossOffline(text, lang, target) {
  const dictionary = await loadDict(lang);
  if (!target || !dictionary || !dictionary.meta || dictionary.meta.target !== target) return null;
  const toks = words(text, lang).filter((w) => w.isWord);
  const out = [];
  for (const w of toks) {
    const e = await lookupOffline(w.text, lang);
    if (!e || !e.translation) return null;
    out.push(e.translation.split(";")[0].split(",")[0].trim());
  }
  return out.length ? out.join(" ") : null;
}

/**
 * Lookup a term with automatic multi-source fallback across online dictionaries,
 * bundled offline layers, and online translation fallbacks.
 */
export async function lookup(term, lang, settings) {
  settings = settings || {};
  const triedSources = [];
  const empty = { term, lang, lemma: normalizeTerm(term), pos: "", translation: "", examples: [], source: "none", triedSources };

  if (settings.dictionaryProvider === "offline") {
    const offlineHit = await lookupOfflineChain(term, lang, settings, triedSources);
    return localizeGloss(offlineHit ? { ...offlineHit, triedSources } : empty, { ...settings, dictionaryProvider: "offline" });
  }

  if (settings.dictionaryProvider === "custom" && settings.dictionaryEndpoint) {
    triedSources.push("Custom endpoint");
    const custom = await fetchCustom(settings.dictionaryEndpoint, term, lang, settings);
    if (custom && custom.translation) {
      return localizeGloss({ ...empty, ...custom, source: "custom", triedSources }, settings);
    }
  }

  const onlineSources = [
    { name: "Wiktionary", enabled: true, run: () => lookupWiktionary(term, lang, settings) },
    { name: "Free Dictionary API", enabled: lang === "en", run: () => lookupFreeDictionary(term, settings) },
    { name: "FreeDictionaryAPI", enabled: true, run: () => lookupFreeDictionaryV1(term, lang, settings) },
    { name: "Datamuse", enabled: lang === "en", run: () => lookupDatamuse(term, settings) }
  ];

  for (const provider of onlineSources) {
    if (!provider.enabled) continue;
    triedSources.push(provider.name);
    const entry = await provider.run();
    if (entry && entry.translation) {
      return localizeGloss({ ...entry, triedSources }, settings);
    }
  }

  const offlineHit = await lookupOfflineChain(term, lang, settings, triedSources);
  if (offlineHit && offlineHit.translation) {
    return localizeGloss({ ...offlineHit, triedSources }, settings);
  }

  const nativeLang = settings.nativeLang || "en";
  if (nativeLang !== lang) {
    const translators = [
      { name: "Google Translate", url: "https://translate.google.com/", run: () => translateGoogle(term, lang, nativeLang, settings) },
      { name: "Lingva", url: "https://lingva.ml/", run: () => translateLingva(term, lang, nativeLang, settings) },
      { name: "MyMemory", url: "https://www.mymemory.translated.net/", run: () => translateMyMemory(term, lang, nativeLang, settings) }
    ];
    for (const translator of translators) {
      triedSources.push(translator.name);
      const translated = await translator.run();
      if (translated) {
        // Reject translations that simply echo the source word (untranslated),
        // unless source and target are the same language. Try the next translator.
        if (normalizeTerm(translated) === normalizeTerm(term) && lang !== nativeLang) {
          continue;
        }
        return {
          term,
          lang,
          lemma: normalizeTerm(term),
          pos: "",
          translation: translated,
          examples: [],
          source: translator.name,
          sourceUrl: translator.url,
          triedSources,
          nativeLang,
          translationLanguage: nativeLang,
          translationSource: translator.name,
          nativeTranslationUnavailable: false
        };
      }
    }
  }

  return localizeGloss(empty, settings);
}

/**
 * Translate text. Uses the configured LibreTranslate-compatible endpoint when
 * available; falls back to MyMemory → Lingva → offline gloss.
 */
export async function translate(text, source, target, settings) {
  settings = settings || {};
  if (!text) return { text: "", source: "none" };

  if (settings.translationProvider === "libre" && settings.translationEndpoint) {
    const r = await translateLibre(settings.translationEndpoint, text, source, target, settings);
    if (r) return { text: r, source: "libre" };
  }
  if (settings.translationProvider === "custom" && settings.translationEndpoint) {
    const r = await translateLibre(settings.translationEndpoint, text, source, target, settings);
    if (r) return { text: r, source: "custom" };
  }

  // Online translation fallbacks (same providers as extension)
  if (source !== target) {
    const google = await translateGoogle(text, source, target, settings);
    if (google && normalizeTerm(google) !== normalizeTerm(text)) return { text: google, source: "google" };
    const lingva = await translateLingva(text, source, target, settings);
    if (lingva && normalizeTerm(lingva) !== normalizeTerm(text)) return { text: lingva, source: "lingva" };
    const mm = await translateMyMemory(text, source, target, settings);
    if (mm && normalizeTerm(mm) !== normalizeTerm(text)) return { text: mm, source: "mymemory" };
  }

  const gloss = await glossOffline(text, source, target);
  if (gloss) return { text: gloss, source: "offline-gloss" };
  return { text: "", source: "unavailable" };
}
