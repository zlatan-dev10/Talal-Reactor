/*
 * DO NOT EDIT — this file is generated from shared/dictionary-core.js
 * Run 'npm run sync:dict' to update
 */
/*
 * Talal Reactor - Shared Dictionary Core (IIFE)
 * Single source of truth for dictionary lookups used by both extension and website.
 * No chrome.*, no DOM, no React. Dependency injection via create().
 *
 * Edit shared/dictionary-core.js, then run scripts/sync-dictionary-core.mjs
 * to copy to extension/lib/dictionary-core.js and website/src/lib/dictionary-core.js
 */
(function (globalThis) {
  "use strict";

  // ============================================================
  // Configuration & Constants
  // ============================================================

  const DEFAULT_HOVER_TRANSLATIONS = 3;
  const HOVER_MIN_TRANSLATIONS = 2;
  const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  const NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 1 day
  const REQUEST_TIMEOUT_MS = 4000;
  const CIRCUIT_BREAKER_THRESHOLD = 2;
  const CIRCUIT_BREAKER_COOLDOWN_MS = 90 * 1000;

  const WIKTIONARY_LANGUAGES = new Set([
    "Arabic", "Chinese", "English", "French", "German",
    "Italian", "Japanese", "Korean", "Portuguese", "Russian", "Spanish"
  ]);

  const LANG_CODE_TO_WIKTIONARY = {
    ar: "Arabic", zh: "Chinese", en: "English", fr: "French", de: "German",
    it: "Italian", ja: "Japanese", ko: "Korean", pt: "Portuguese", ru: "Russian", es: "Spanish"
  };

  const ISO639_3 = {
    ar: "ara", zh: "cmn", en: "eng", fr: "fra", de: "deu",
    it: "ita", ja: "jpn", ko: "kor", pt: "por", ru: "rus", es: "spa"
  };

  // ============================================================
  // Utility Functions
  // ============================================================

  function stripBidi(text) {
    return String(text || "").replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");
  }

  function normalizeTerm(term) {
    return stripBidi(term)
      .toLowerCase()
      .replace(/[\u2018\u2019']/g, "'")
      .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "")
      .trim();
  }

  function cleanQuerySurface(word) {
    return stripBidi(word)
      .replace(/[\u2018\u2019']/g, "'")
      .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "")
      .trim();
  }

  function stripHtml(html) {
    return String(html || "")
      // Drop <style>/<script> blocks *with their CSS/JS text* (Wiktionary embeds
      // TemplateStyles rules that would otherwise leak into definitions).
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(?:li|p|div|dt|dd)>/gi, "\n")
      .replace(/<[^>]*>/g, " ")
      // Defensive: remove any CSS that still leaked out of a <style> block.
      .replace(/\.[\w-]+\s*\{[^{}]*\}/g, " ")
      .replace(/\{[^{}]*:[^{}]*\}/g, " ")
      .replace(/\.mw-parser-output/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Google Translate (and some providers) emit "0000"/"0" placeholders for
  // untranslatable strings — treat them as empty. Also drops leaked CSS/HTML.
  function isPlaceholder(text) {
    if (text === null || text === undefined) return true;
    const t = String(text).trim();
    if (!t) return true;
    if (t === "—") return true;
    // Leaked CSS rules/selectors, e.g. ".mw-parser-output .deprecated{color:#888}".
    if (/\{[^{}]*\}/.test(t)) return true;
    if (/\.[\w-]+\s*\{/.test(t)) return true;
    // Nothing but zeros/punctuation ("0", "0000", "0.0", "...") => placeholder.
    const hasMeaning = /[1-9A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF]/.test(t);
    return !hasMeaning;
  }

  // Final safety net for every lookup result shape. Applied both to freshly
  // built results and to values served from the cache, so placeholder ("0000")
  // and leaked-CSS glosses are removed even from previously-cached entries.
  function sanitizeResult(result) {
    if (!result || typeof result !== "object") return result;

    // Keep items whose key (or the item itself, for plain strings) is meaningful.
    const clean = (arr, getter) =>
      (Array.isArray(arr) ? arr : []).filter((item) =>
        !isPlaceholder(typeof getter === "function" ? getter(item) : item)
      );

    const next = { ...result };

    // Header fields can themselves be placeholders ("0000" lemma, "000" POS).
    if (isPlaceholder(next.lemma)) next.lemma = next.word;
    if (next.formOf && isPlaceholder(next.formOf.lemma)) next.formOf = null;

    next.gloss = clean(next.gloss);
    next.synonyms = clean(next.synonyms);
    next.antonyms = clean(next.antonyms);
    next.related = clean(next.related);
    next.grammarTags = clean(next.grammarTags);
    next.usageNotes = clean(next.usageNotes);
    next.translations = clean(next.translations, (t) => t && t.text);
    next.examples = clean(next.examples, (e) => e && (e.text || e.src));
    next.forms = clean(next.forms, (f) => f && f.word);

    if (Array.isArray(next.groups)) {
      next.groups = next.groups
        .map((group) => {
          if (!group || typeof group !== "object") return null;
          const g = { ...group };
          if (isPlaceholder(g.pos)) g.pos = "";
          g.translations = clean(g.translations, (t) => t && t.text);
          g.definitions = (Array.isArray(g.definitions) ? g.definitions : [])
            .map((def) => {
              if (!def || typeof def !== "object") return null;
              const d = { ...def };
              if (isPlaceholder(d.textNative)) d.textNative = null;
              if (isPlaceholder(d.text)) d.text = d.textNative || "";
              d.examples = clean(d.examples, (ex) => ex && (ex.text || ex.src));
              return d;
            })
            .filter((d) => !isPlaceholder(d.text) || !isPlaceholder(d.textNative));
          return g;
        })
        .filter((g) => g && (g.translations.length > 0 || g.definitions.length > 0));
    }

    return next;
  }

  function dedupe(arr, keyFn = x => x) {
    const seen = new Set();
    return arr.filter(item => {
      const k = keyFn(item);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ============================================================
  // Circuit Breaker
  // ============================================================

  class CircuitBreaker {
    constructor() {
      this.state = new Map(); // source -> { failures, until }
    }

    isOpen(source) {
      const s = this.state.get(source);
      if (!s) return false;
      if (s.until && Date.now() > s.until) {
        this.state.delete(source);
        return false;
      }
      return s.failures >= CIRCUIT_BREAKER_THRESHOLD;
    }

    recordSuccess(source) {
      this.state.delete(source);
    }

    recordFailure(source) {
      const s = this.state.get(source) || { failures: 0, until: 0 };
      s.failures++;
      if (s.failures >= CIRCUIT_BREAKER_THRESHOLD) {
        s.until = Date.now() + CIRCUIT_BREAKER_COOLDOWN_MS;
      }
      this.state.set(source, s);
    }
  }

  // ============================================================
  // Cache with TTL and LRU
  // ============================================================

  class TTLCache {
    constructor(get, set, maxSize = 3000) {
      this.get = get;
      this.set = set;
      this.maxSize = maxSize;
      this.inflight = new Map(); // key -> Promise
    }

    async getOrFetch(key, fetcher, ttl = CACHE_TTL_MS) {
      const cached = await this.get(key);
      if (cached && cached.expires > Date.now()) {
        return cached.value;
      }

      // Deduplicate in-flight requests
      if (this.inflight.has(key)) {
        return this.inflight.get(key);
      }

      const promise = fetcher().then(value => {
        this.inflight.delete(key);
        return value;
      }).catch(err => {
        this.inflight.delete(key);
        throw err;
      });

      this.inflight.set(key, promise);
      const value = await promise;
      const status = value && value.status;
      if (status !== "offline" && status !== "error" && status !== "unavailable" && status !== "permission") {
        await this.set(key, { value, expires: Date.now() + ttl });
      }
      return value;
    }

    async getOrFetchNegative(key, fetcher) {
      return this.getOrFetch(key, fetcher, NEGATIVE_CACHE_TTL_MS);
    }
  }

  // ============================================================
  // Core Implementation
  // ============================================================

  function createCore({ fetchJson, fetchText, cache, hasOrigin, translateBatch, settings }) {
    const breaker = new CircuitBreaker();
    const ttlCache = new TTLCache(cache.get, cache.set);

    // ---------- Language helpers ----------
    function langName(code) {
      const names = { ar: "Arabic", zh: "Chinese", en: "English", fr: "French", de: "German",
        it: "Italian", ja: "Japanese", ko: "Korean", pt: "Portuguese", ru: "Russian", es: "Spanish" };
      return names[code] || code;
    }

    function wiktionaryLangName(code) {
      return LANG_CODE_TO_WIKTIONARY[code] || langName(code);
    }

    function iso639_3(code) {
      return ISO639_3[code] || code;
    }

    // ---------- Google Translate (dj=1) ----------
    function googleLangCode(code) {
      return code === "zh" ? "zh-CN" : code;
    }

    async function fetchGoogleDict(word, sl, tl) {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&dj=1&sl=${encodeURIComponent(googleLangCode(sl))}&tl=${encodeURIComponent(googleLangCode(tl))}&dt=t&dt=bd&dt=at&dt=md&dt=ss&dt=ex&dt=rw&q=${encodeURIComponent(word)}`;
      return fetchJson(url);
    }

    const TARGET_SCRIPT_RE = {
      ar: /[\u0600-\u06FF]/,
      ru: /[\u0400-\u04FF]/,
      zh: /[\u3400-\u9FFF]/,
      ja: /[\u3040-\u30FF\u3400-\u9FFF]/,
      ko: /[\uAC00-\uD7AF]/
    };

    function matchesTargetScript(text, targetLang) {
      const re = TARGET_SCRIPT_RE[String(targetLang || "").split("-")[0].toLowerCase()];
      if (!re) return true;
      return re.test(String(text || ""));
    }

    function extractGoogleTranslations(data, sourceWord, targetLang) {
      if (!data || typeof data !== "object") return [];
      const srcNorm = normalizeTerm(sourceWord || "");
      const results = [];
      const seen = new Set();

      const addTerm = (rawText, pos, score) => {
        const text = stripBidi(rawText).replace(/^[-–—]\s+/, "").trim();
        if (!text || isPlaceholder(text)) return;
        if (targetLang && !matchesTargetScript(text, targetLang)) return;
        const norm = normalizeTerm(text);
        if (!norm || (srcNorm && norm === srcNorm)) return;
        if (seen.has(norm)) return;
        seen.add(norm);
        results.push({ text, pos: pos || "", score: Number.isFinite(score) ? score : 0.5 });
      };

      const sentenceTrans = data.sentences && Array.isArray(data.sentences) && data.sentences[0]
        ? stripBidi(data.sentences[0].trans || "").trim()
        : "";

      if (Array.isArray(data.dict) && data.dict.length > 0) {
        const rawDict = [];
        for (const group of data.dict) {
          const pos = group.pos || "";
          const terms = Array.isArray(group.terms) ? group.terms : [];
          const entries = Array.isArray(group.entry) ? group.entry : [];
          for (let i = 0; i < terms.length; i++) {
            const text = stripBidi(terms[i] || "").trim();
            const entry = entries[i];
            const score = (entry && typeof entry.score === "number") ? entry.score : Math.max(0.05, 0.9 - i * 0.1);
            if (text && (!srcNorm || normalizeTerm(text) !== srcNorm) && (!targetLang || matchesTargetScript(text, targetLang))) {
              rawDict.push({ text, pos, score });
            }
          }
        }
        rawDict.sort((a, b) => b.score - a.score);
        const maxScore = rawDict.length ? rawDict[0].score : 0;
        const minScore = maxScore >= 0.2 ? 0.05 : 0;
        for (const item of rawDict) {
          if (item.score >= minScore) addTerm(item.text, item.pos, item.score);
        }
      }

      if (sentenceTrans && (!targetLang || matchesTargetScript(sentenceTrans, targetLang))) {
        const normSent = normalizeTerm(sentenceTrans);
        if (normSent && (!srcNorm || normSent !== srcNorm)) {
          if (!seen.has(normSent)) {
            seen.add(normSent);
            results.unshift({ text: sentenceTrans, pos: "", score: 0.95 });
          } else {
            const idx = results.findIndex((r) => normalizeTerm(r.text) === normSent);
            if (idx > 0) {
              const [top] = results.splice(idx, 1);
              top.score = Math.max(top.score, 0.95);
              results.unshift(top);
            }
          }
        }
      }

      if (results.length < 3 && Array.isArray(data.alternative_translations)) {
        const alts = data.alternative_translations[0] && Array.isArray(data.alternative_translations[0].alternative)
          ? data.alternative_translations[0].alternative
          : [];
        for (const alt of alts) {
          if (results.length >= 4) break;
          const text = stripBidi((alt && alt.word_postproc) || "").trim();
          if (text && text.split(/\s+/).length <= 3) addTerm(text, "", 0.4);
        }
      }

      return results;
    }

    function foldDiacritics(text) {
      return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    }

    // When Google lacks a direct bilingual dictionary (e.g. de -> ar has no dt=bd,
    // causing English-pivot mistranslations like "dem" -> Deutsche Mark, "bar" -> bear,
    // "fluss" -> flow, "art" -> art, "Alter" -> old), pivot through the real source->en
    // dictionary using POS hints ("the " for nouns, "to " for verbs).
    // Returns { terms, preferDirect } so inflected German verbs/past participles keep
    // their accurate direct de->native tense and meaning (e.g. "gegeben" -> "منح",
    // "gesagt" -> "قال", "gefällt" -> "يرضي", "geworden" -> "يصبح").
    async function translateViaEnglishDict(queryWord, lang, nativeLang, maxTrans) {
      const empty = { terms: [], preferDirect: false };
      if (!lang || !nativeLang || lang === "en" || nativeLang === "en" || lang === nativeLang) return empty;
      const enData = await fetchGoogleDict(queryWord, lang, "en");
      if (!enData || !Array.isArray(enData.dict) || !enData.dict.length) return empty;

      const normQuery = normalizeTerm(queryWord);
      const foldedQuery = foldDiacritics(normQuery);
      const primaryGroup = enData.dict[0];
      const primaryPos = String((primaryGroup && primaryGroup.pos) || "").toLowerCase();
      const primaryBase = normalizeTerm((primaryGroup && primaryGroup.base_form) || "");

      // Detect inflected German verb forms & past participles where English-dictionary
      // pivoting loses tense or substitutes an English noun/adj sense (e.g. "given" -> "معين").
      const isGermanInflectedOrParticiple =
        lang === "de" && (
          (primaryPos === "verb" && primaryBase && primaryBase !== normQuery && (/^ge/.test(normQuery) || /(?:en|t|et|st)$/.test(normQuery))) ||
          (primaryPos === "adjective" && /^ge.{2,}(?:en|t|et)$/.test(normQuery)) ||
          (primaryPos === "adjective" && primaryBase && primaryBase !== normQuery && foldDiacritics(primaryBase) === foldedQuery)
        );
      if (isGermanInflectedOrParticiple) {
        return { terms: [], preferDirect: true };
      }

      const rawTerms = [];
      for (const group of enData.dict) {
        const pos = String(group.pos || "").toLowerCase();
        const base = normalizeTerm(group.base_form || "");
        // Reject wrong-lemma dictionary matches that only differ by diacritics/umlauts
        // (e.g. "gesagt" matched to "gesägt" = serrated).
        if (base && base !== normQuery && foldDiacritics(base) === foldedQuery) continue;
        const terms = Array.isArray(group.terms) ? group.terms : [];
        const entries = Array.isArray(group.entry) ? group.entry : [];
        for (let i = 0; i < terms.length; i++) {
          const text = stripBidi(terms[i] || "").trim();
          if (!text || isPlaceholder(text)) continue;
          const score = (entries[i] && typeof entries[i].score === "number")
            ? entries[i].score
            : Math.max(0.05, 0.9 - i * 0.1);
          rawTerms.push({ text, pos, score });
        }
      }
      if (!rawTerms.length) return empty;
      rawTerms.sort((a, b) => b.score - a.score);
      // Drop ultra-rare secondary senses (e.g. "factual" 0.000005 on "gegeben",
      // "wrench" 0.02 on "schlüssel", "bowel movement" on "stuhl", "burg" on "stadt").
      const maxScore = rawTerms[0].score;
      const minScore = Math.max(0.01, maxScore * 0.08);
      const picked = [];
      const seenEn = new Set();
      for (const item of rawTerms) {
        if (item.score < minScore && picked.length >= 1) continue;
        const k = normalizeTerm(item.text);
        if (!k || seenEn.has(k)) continue;
        seenEn.add(k);
        picked.push(item);
        if (picked.length >= Math.max(3, maxTrans || 3)) break;
      }
      if (!picked.length) return empty;
      const promptLines = picked.map((item) => {
        const clean = item.text.trim();
        const singleWord = !/\s/.test(clean);
        if (singleWord && item.pos === "noun") return `the ${clean}`;
        if (singleWord && item.pos === "verb") return `to ${clean}`;
        return clean;
      });
      const translatedBlock = await googleTranslateText(promptLines.join("\n"), "en", nativeLang);
      if (!translatedBlock) return empty;
      const parts = translatedBlock.split(/\r?\n/).map((s) => stripBidi(s).trim());
      if (parts.length !== picked.length) return empty;
      const out = [];
      const seenOut = new Set();
      for (let i = 0; i < picked.length; i++) {
        const tr = parts[i];
        if (!tr || isPlaceholder(tr) || !matchesTargetScript(tr, nativeLang)) continue;
        const norm = normalizeTerm(tr);
        if (!norm || seenOut.has(norm)) continue;
        seenOut.add(norm);
        out.push({ text: tr, pos: picked[i].pos, score: picked[i].score });
      }
      return { terms: out, preferDirect: false };
    }

    function extractGoogleLemma(data) {
      if (!data || !data.dict || !Array.isArray(data.dict)) return null;
      for (const group of data.dict) {
        if (group.base_form && typeof group.base_form === "string") {
          return group.base_form;
        }
      }
      return null;
    }

    // ---------- Google Translate (plain text, single string) ----------
    // Reliable text translation, used to explain meanings in the user's native
    // language when the injected translateBatch (Lingva/MyMemory) is unavailable.
    async function googleTranslateText(text, sl, tl) {
      const q = String(text || "").trim();
      if (!q) return "";
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(googleLangCode(sl))}&tl=${encodeURIComponent(googleLangCode(tl))}&dt=t&q=${encodeURIComponent(q)}`;
      const data = await fetchJson(url);
      const segments = data && data[0];
      if (!Array.isArray(segments)) return "";
      return stripBidi(segments.map(s => (s && s[0]) || "").join("")).trim();
    }

    // ---------- Wiktionary REST API ----------
    async function fetchWiktionaryRest(word) {
      const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`;
      return fetchJson(url);
    }

    // Every entry on the page for the target language (Wiktionary REST groups
    // them by part of speech, e.g. "casa" → Noun + Verb). Returning them all is
    // what lets the Grammar tab show each part of speech instead of only the
    // first one.
    function extractWiktionaryEntries(data, targetLang) {
      if (!data || typeof data !== "object") return [];
      const wiktLang = wiktionaryLangName(targetLang);
      const out = [];
      for (const [langCode, entries] of Object.entries(data)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (entry.language === wiktLang || entry.language === targetLang) out.push(entry);
        }
      }
      return out;
    }

    function extractWiktionaryEntry(data, targetLang) {
      return extractWiktionaryEntries(data, targetLang)[0] || null;
    }

    function parseWiktionaryDefinitions(entry) {
      if (!entry || !entry.definitions) return [];
      
      const groups = new Map(); // pos -> { pos, translations[], definitions[] }
      let formOf = null;
      
      for (const def of entry.definitions) {
        const pos = entry.partOfSpeech || "";
        const rawDef = stripHtml(def.definition || "");
        if (!rawDef) continue;
        
        // Check if it's a form-of/inflection-of definition
        const formOfMatch = rawDef.match(/(?:form|inflection) of\s+([^\s.,;]+)/i);
        if (formOfMatch && !formOf) {
          formOf = { lemma: formOfMatch[1], description: rawDef };
        }
        
        // Also check for "female equivalent of" etc.
        const equivMatch = rawDef.match(/(?:female|male|masculine|feminine)\s+equivalent\s+of\s+([^\s.,;]+)/i);
        if (equivMatch && !formOf) {
          formOf = { lemma: equivMatch[1], description: rawDef };
        }
        
        let g = groups.get(pos);
        if (!g) {
          g = { pos, translations: [], definitions: [] };
          groups.set(pos, g);
        }
        
        // Extract translation from definition (first sentence before comma/semicolon)
        const transMatch = rawDef.match(/^([^.,;]+)/);
        if (transMatch) {
          const trans = transMatch[1].trim();
          if (trans && !g.translations.some(t => t.text === trans)) {
            g.translations.push({ text: trans, score: 1 });
          }
        }
        
        // Examples
        const examples = [];
        if (def.parsedExamples && Array.isArray(def.parsedExamples)) {
          for (const ex of def.parsedExamples.slice(0, 2)) {
            examples.push({
              text: stripHtml(ex.example || ""),
              translation: ex.translation ? stripHtml(ex.translation) : null
            });
          }
        } else if (def.examples && Array.isArray(def.examples)) {
          for (const ex of def.examples.slice(0, 2)) {
            examples.push({ text: stripHtml(ex), translation: null });
          }
        }
        
        g.definitions.push({
          text: rawDef,
          textNative: null,
          nativeAuto: false,
          examples
        });
      }
      
      // Attach formOf to the first group for later retrieval
      const isDatedText = (text) => /^\s*\((?:obsolete|archaic|dated)\b/i.test(String(text || ""));
      const result = Array.from(groups.values()).map((g) => {
        const active = g.definitions.filter((d) => !isDatedText(d.text));
        const dated = g.definitions.filter((d) => isDatedText(d.text));
        if (active.length && dated.length) {
          g.definitions = active.concat(dated);
          const datedFirst = new Set(dated.map((d) => {
            const m = d.text.match(/^([^.,;]+)/);
            return m ? m[1].trim() : "";
          }).filter(Boolean));
          const activeTrans = g.translations.filter((t) => !datedFirst.has(t.text));
          const datedTrans = g.translations.filter((t) => datedFirst.has(t.text));
          if (activeTrans.length) g.translations = activeTrans.concat(datedTrans);
        }
        return g;
      });
      if (formOf && result.length > 0) {
        result[0]._formOf = formOf;
      }
      return result;
    }

    function extractWiktionarySynonyms(entry) {
      // Wiktionary REST API doesn't directly provide synonyms in a clean way
      // Would need to parse from definitions or use MediaWiki API
      return [];
    }

    function extractWiktonaryAntonyms(entry) {
      return [];
    }

    function extractWiktionaryRelated(entry) {
      return [];
    }

    function extractWiktionaryIPA(entry) {
      // Not in REST API response
      return null;
    }

    function extractWiktionaryAudio(entry) {
      // Not in REST API response
      return null;
    }

    // ---------- Wiktionary curated translation tables ----------
    // Every language Wiktionary keeps a hand-edited translations table for the
    // words of that language (German: "Übersetzungen", French: "traductions",
    // Spanish: "Traducciones", English: "Translations", …). Because editors
    // curate it, it is far more reliable than Google's machine-generated dt=bd
    // glosses — so it is the preferred native-language meaning list, with Google
    // kept only as a fallback.
    const TRANSLATION_HEADING = /(translations?|traductions?|traducciones?|traduzioni|traduç(?:ão|ões)|übersetzungen?)/i;

    async function fetchWiktionaryWikitext(page, wikiLang) {
      // Keep "/" so translation subpages ("house/translations") resolve.
      const title = encodeURIComponent(page).replace(/%2F/gi, "/");
      const url = `https://${wikiLang}.wiktionary.org/w/api.php?action=parse&page=${title}&prop=wikitext&format=json&origin=*&redirects=1`;
      return fetchJson(url);
    }

    function wikitextOf(data) {
      return (data && data.parse && data.parse.wikitext && data.parse.wikitext["*"]) || "";
    }

    // Trim the wikitext down to the translations section so language links and
    // templates used elsewhere on the page cannot leak into the result.
    const WIKT_LOCAL_LANG_NAMES = {
      de: "Deutsch", en: "Englisch", fr: "Französisch", es: "Spanisch",
      it: "Italienisch", pt: "Portugiesisch", ru: "Russisch", ar: "Arabisch",
      ja: "Japanisch", ko: "Koreanisch", zh: "Chinesisch"
    };

    function translationSection(wikitext, sourceLang) {
      const lines = String(wikitext || "").split("\n");
      const hasSpracheMarker = sourceLang && lines.some((l) => /\{\{Sprache\|/.test(l));
      const targetSprache = WIKT_LOCAL_LANG_NAMES[sourceLang] || "";
      let inTargetLang = !hasSpracheMarker || !targetSprache;
      let start = -1;
      let level = 0;
      for (let i = 0; i < lines.length; i++) {
        if (hasSpracheMarker && targetSprache) {
          const sm = lines[i].match(/\{\{Sprache\|([^|}]+)/);
          if (sm) {
            inTargetLang = sm[1].trim() === targetSprache;
            continue;
          }
        }
        const m = lines[i].match(/^\s*(={2,6})\s*(.*?)\s*\1\s*$/);
        if (inTargetLang && m && TRANSLATION_HEADING.test(m[2])) { start = i + 1; level = m[1].length; break; }
      }
      if (start < 0) return "";
      const out = [];
      for (let i = start; i < lines.length; i++) {
        if (hasSpracheMarker && /\{\{Sprache\|/.test(lines[i])) break;
        const m = lines[i].match(/^\s*(={2,6})\s*(.*?)\s*\1\s*$/);
        if (m && m[1].length <= level) break;
        out.push(lines[i]);
      }
      return out.join("\n");
    }

    // Reduce a wiki translation value to a plain word: drop references, nested
    // templates, links and markup ("[[house]]", "{{l|en|house}}", "house<ref>").
    function cleanWikiWord(raw) {
      let s = stripBidi(raw);
      s = s.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, " ").replace(/<[^>]+>/g, " ");
      s = s.replace(/\{\{[^{}]*\}\}/g, " ");
      s = s.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1").replace(/\[\[([^\]]*)\]\]/g, "$1");
      // Drop anchors ("zig#zig" -> "zig") and trailing parenthetical qualifiers
      // ("zig (Französisch)" -> "zig") that some translation templates carry.
      s = s.replace(/\s*\([^)]*\)/g, " ").replace(/#.*$/, "");
      s = s.replace(/'{2,}/g, "");
      s = s.replace(/\s+/g, " ").trim();
      return s.replace(/[;,.·]+$/g, "").trim();
    }

    // Pull the curated translations for `nativeLang` out of a Wiktionary page's
    // translation table. Covers the template families in common use:
    //   de: {{Ü|en|house}} / {{Üt|fr|maison|x}}
    //   fr: {{trad+|fr|maison|f}} / {{trad|fr|maison}}
    //   en: {{t|de|Haus}} / {{t+|de|Haus}} / {{t|de|Haus|g=n}}
    //   es/pt: {{t|fr|a1=1|t1=maison|t2=…}}
    function extractCuratedTranslations(wikitext, nativeLang, sourceLang) {
      const code = String(nativeLang || "").toLowerCase();
      if (!code) return [];
      const section = translationSection(wikitext, sourceLang);
      if (!section) return [];
      const found = [];
      const add = (value) => {
        const word = cleanWikiWord(value);
        if (!word || isPlaceholder(word)) return;
        if (/^[^\p{L}]/u.test(word)) return;
        if (!found.some((w) => normalizeTerm(w) === normalizeTerm(word))) found.push(word);
      };
      let m;
      const ue = /\{\{Üt?\|([a-z-]+)\|([^|}]+)/gi;
      while ((m = ue.exec(section))) { if (m[1].toLowerCase() === code) add(m[2]); }
      const trad = /\{\{trad[+-]?\|([a-z-]+)\|([^|}]+)/gi;
      while ((m = trad.exec(section))) { if (m[1].toLowerCase() === code) add(m[2]); }
      const t = /\{\{t{1,2}[+-]?\|([a-z-]+)\|([^}]*)\}\}/gi;
      while ((m = t.exec(section))) {
        if (m[1].toLowerCase() !== code) continue;
        // The word is either the first positional arg ({{t|de|Haus}}) or a
        // t1/t2 named arg ({{t|de|a1=1|t1=Haus|t2=Wohnung}}).
        let positional = false;
        for (const part of m[2].split("|")) {
          const kv = part.match(/^([a-z]\d*)=(.+)$/i);
          if (kv) {
            if (/^t\d*$/i.test(kv[1])) add(kv[2]);
          } else if (!positional) {
            positional = true;
            add(part);
          }
        }
      }
      return found.slice(0, 6);
    }

    // Curated native-language translations for a word, from the Wiktionary of
    // its own language. English Wiktionary keeps its tables on a
    // "/translations" subpage, so follow that when the main page defers to it.
    // Cached by the caller; returns [] (never throws) when unavailable.
    async function fetchCuratedTranslations(word, lang, nativeLang) {
      if (!lang || !nativeLang || nativeLang === lang) return [];
      if (!(await hasOrigin(`https://${lang}.wiktionary.org/*`)) || breaker.isOpen("wiktcurated")) return [];
      const surface = cleanQuerySurface(word);
      const norm = normalizeTerm(word);
      const candidates = [surface || norm];
      if (norm && !candidates.includes(norm)) candidates.push(norm);
      if (lang === "de" && norm) {
        const cap = norm.charAt(0).toUpperCase() + norm.slice(1);
        if (!candidates.includes(cap)) candidates.push(cap);
      }
      try {
        for (const page of candidates) {
          let wikitext = "";
          try {
            wikitext = wikitextOf(await fetchWiktionaryWikitext(page, lang));
          } catch (inner) {
            if (page === candidates[candidates.length - 1]) throw inner;
            continue;
          }
          if (!wikitext) continue;
          breaker.recordSuccess("wiktcurated");
          let out = extractCuratedTranslations(wikitext, nativeLang, lang);
          if (out.length === 0 && /translation subpage/i.test(wikitext)) {
            const sub = wikitextOf(await fetchWiktionaryWikitext(`${page}/translations`, lang));
            out = extractCuratedTranslations(sub, nativeLang, lang);
          }
          if (out.length > 0) return out;
        }
        return [];
      } catch (e) {
        breaker.recordFailure("wiktcurated");
        return [];
      }
    }

    // ---------- FreeDictionaryAPI ----------
    async function fetchFreeDictionaryAPI(word, lang) {
      const url = `https://freedictionaryapi.com/api/v1/entries/${lang}/${encodeURIComponent(word)}`;
      return fetchJson(url);
    }

    function extractFreeDictionaryEntry(data, targetLang) {
      if (!data || !data.entries || !Array.isArray(data.entries)) return null;
      // Only accept an entry whose language actually matches targetLang (never leak
      // another language's homograph, e.g. English "gift" for German "Gift").
      for (const entry of data.entries) {
        if (entry.language && entry.language.code === targetLang) {
          return entry;
        }
      }
      return null;
    }

    function isDatedSense(sense) {
      const tags = Array.isArray(sense && sense.tags) ? sense.tags : [];
      if (tags.some((t) => /^(?:obsolete|archaic|dated)$/i.test(String(t || "")))) return true;
      return /^\s*\((?:obsolete|archaic|dated)\b/i.test(String((sense && sense.definition) || ""));
    }

    function parseFreeDictionarySenses(entry) {
      if (!entry || !entry.senses || !Array.isArray(entry.senses)) return [];
      
      const groups = new Map();
      // Place modern active senses ahead of obsolete/archaic/dated ones (e.g. German "aufhören").
      const activeSenses = entry.senses.filter((s) => !isDatedSense(s));
      const datedSenses = entry.senses.filter((s) => isDatedSense(s));
      const orderedSenses = activeSenses.length ? activeSenses.concat(datedSenses) : entry.senses;
      
      for (const sense of orderedSenses) {
        const pos = entry.partOfSpeech || sense.partOfSpeech || "";
        const rawDef = sense.definition || "";
        if (!rawDef) continue;
        
        let g = groups.get(pos);
        if (!g) {
          g = { pos, translations: [], definitions: [] };
          groups.set(pos, g);
        }
        
        g.translations.push({ text: rawDef, score: 1 });
        
        const examples = [];
        if (sense.examples && Array.isArray(sense.examples)) {
          for (const ex of sense.examples.slice(0, 2)) {
            examples.push({ text: String(ex), translation: null });
          }
        }
        
        g.definitions.push({
          text: rawDef,
          textNative: null,
          nativeAuto: false,
          examples
        });
      }
      
      return Array.from(groups.values());
    }

    function extractFreeDictionarySynonyms(entry) {
      if (!entry || !entry.senses) return [];
      const syns = new Set();
      for (const sense of entry.senses) {
        if (sense.synonyms && Array.isArray(sense.synonyms)) {
          for (const s of sense.synonyms) syns.add(s);
        }
      }
      return Array.from(syns).slice(0, 10);
    }

    function extractFreeDictionaryAntonyms(entry) {
      if (!entry || !entry.senses) return [];
      const ants = new Set();
      for (const sense of entry.senses) {
        if (sense.antonyms && Array.isArray(sense.antonyms)) {
          for (const a of sense.antonyms) ants.add(a);
        }
      }
      return Array.from(ants).slice(0, 10);
    }

    function extractFreeDictionaryIPA(entry) {
      if (!entry || !entry.pronunciations) return null;
      for (const p of entry.pronunciations) {
        if (p.type === "ipa" && p.text) return p.text;
      }
      return null;
    }

    // Inflected forms (plural, cases, gender, …) with their grammatical tags.
    function extractFreeDictionaryForms(entry) {
      if (!entry || !Array.isArray(entry.forms)) return [];
      const out = [];
      const seen = new Set();
      for (const f of entry.forms) {
        if (!f || !f.word) continue;
        if (isPlaceholder(f.word)) continue;
        const tags = (Array.isArray(f.tags) ? f.tags : [])
          .filter(t => t !== "table-tags" && t !== "inflection-template" && !isPlaceholder(t));
        if (tags.length === 0) continue; // skip inflection-table markers
        const key = f.word.toLowerCase() + "|" + tags.join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ word: f.word, tags });
      }
      return out.slice(0, 16);
    }

    // Grammatical tags such as neuter / masculine / strong / weak.
    function extractFreeDictionaryGrammarTags(entry) {
      if (!entry || !Array.isArray(entry.senses)) return [];
      const out = [];
      for (const sense of entry.senses) {
        for (const tag of sense.tags || []) {
          if (tag && !out.includes(tag)) out.push(tag);
        }
      }
      return out.slice(0, 6);
    }

    // ---------- Tatoeba ----------
    async function fetchTatoeba(word, fromLang, toLang) {
      const from = iso639_3(fromLang);
      const to = iso639_3(toLang);
      const url = `https://tatoeba.org/en/api_v0/search?from=${from}&to=${to}&query=${encodeURIComponent(word)}`;
      return fetchJson(url);
    }

    function parseTatoebaExamples(data, targetWord, nativeLang) {
      if (!data || !data.results || !Array.isArray(data.results)) return [];
      
      const results = [];
      for (const sent of data.results) {
        if (!sent.text) continue;
        if (!sent.text.toLowerCase().includes(targetWord.toLowerCase())) continue;
        
        let translation = null;
        let translationLang = null;
        let translationAuto = false;
        
        if (sent.translations && Array.isArray(sent.translations)) {
          // translations is an array of arrays (direct + indirect translations)
          for (const transArray of sent.translations) {
            if (!Array.isArray(transArray)) continue;
            for (const tr of transArray) {
              if (tr.lang === iso639_3(nativeLang)) {
                translation = tr.text;
                translationLang = nativeLang;
                break;
              }
            }
            if (translation) break;
          }
          // Fallback to English
          if (!translation) {
            for (const transArray of sent.translations) {
              if (!Array.isArray(transArray)) continue;
              for (const tr of transArray) {
                if (tr.lang === "eng") {
                  translation = tr.text;
                  translationLang = "en";
                  break;
                }
              }
              if (translation) break;
            }
          }
          // Never leak an unrelated third-language translation when neither native nor English exists;
          // auto-translation in full() will translate from the source sentence instead.
          if (!translation && nativeLang !== "en") {
            translationAuto = true;
          }
        }
        
        results.push({
          text: sent.text,
          translation,
          translationLang,
          translationAuto,
          source: "tatoeba",
          url: `https://tatoeba.org/en/sentences/show/${sent.id}`
        });
        
        if (results.length >= 5) break;
      }
      return results;
    }

    // ---------- Free Dictionary API (English only) ----------
    async function fetchFreeDictionary(word) {
      const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
      return fetchJson(url);
    }

    function parseFreeDictionary(data) {
      if (!data || !Array.isArray(data) || !data[0]) return null;
      const entry = data[0];
      
      const groups = new Map();
      if (entry.meanings && Array.isArray(entry.meanings)) {
        for (const meaning of entry.meanings) {
          const pos = meaning.partOfSpeech || "";
          let g = groups.get(pos);
          if (!g) {
            g = { pos, translations: [], definitions: [] };
            groups.set(pos, g);
          }
          if (meaning.definitions && Array.isArray(meaning.definitions)) {
            for (const def of meaning.definitions.slice(0, 5)) {
              const text = def.definition || "";
              if (text) {
                g.translations.push({ text, score: 1 });
                const examples = [];
                if (def.example) examples.push({ text: def.example, translation: null });
                g.definitions.push({ text, textNative: null, nativeAuto: false, examples });
              }
            }
          }
        }
      }
      
      return {
        groups: Array.from(groups.values()),
        synonyms: entry.synonyms || [],
        antonyms: entry.antonyms || [],
        ipa: entry.phonetic || (entry.phonetics && entry.phonetics[0]?.text),
        audioUrl: entry.phonetics?.find(p => p.audio)?.audio || null
      };
    }

    // ---------- Datamuse (English only) ----------
    async function fetchDatamuse(word) {
      const url = `https://api.datamuse.com/words?sp=${encodeURIComponent(word)}&md=d&max=5`;
      return fetchJson(url);
    }

    function parseDatamuse(data, targetWord) {
      if (!data || !Array.isArray(data)) return { synonyms: [], definitions: [] };
      
      const match = data.find(d => d.word === targetWord && d.defs && d.defs.length);
      if (!match) return { synonyms: [], definitions: [] };
      
      const definitions = [];
      for (const rawDef of match.defs.slice(0, 3)) {
        const parts = rawDef.split("\t");
        const pos = parts.length > 1 ? parts[0].replace(/\.$/, "").trim() : "";
        const defText = parts.length > 1 ? parts.slice(1).join(" ").trim() : rawDef;
        if (defText) {
          definitions.push({ pos, text: defText });
        }
      }
      
      // Also get synonyms from other entries
      const synonyms = data
        .filter(d => d.word !== targetWord && d.score > 1000)
        .map(d => d.word)
        .slice(0, 10);
      
      return { synonyms, definitions };
    }

    // ---------- Frequency rank ----------
    async function getFrequencyRank(word, lang) {
      try {
        const url = `data/words.${lang}.json`;
        const data = await fetchJson(url);
        if (Array.isArray(data)) {
          const idx = data.indexOf(normalizeTerm(word));
          if (idx >= 0) return idx + 1; // 1-based
        }
      } catch (e) {
        // Ignore
      }
      return null;
    }

    // ---------- External links ----------
    function buildExternalLinks(word, lang, nativeLang) {
      const links = [];
      const encWord = encodeURIComponent(word);
      const encNative = encodeURIComponent(nativeLang);
      const encLang = encodeURIComponent(lang);
      
      // Wiktionary with language anchor
      const wiktLang = wiktionaryLangName(lang);
      links.push({ name: "Wiktionary", url: `https://en.wiktionary.org/wiki/${encWord}#${wiktLang}` });
      
      // Google Translate
      links.push({ name: "Google Translate", url: `https://translate.google.com/?sl=${encLang}&tl=${encNative}&text=${encWord}` });
      
      // Reverso
      links.push({ name: "Reverso", url: `https://context.reverso.net/translation/${encLang}-${encNative}/${encWord}` });
      
      // Linguee
      links.push({ name: "Linguee", url: `https://www.linguee.com/${encLang}-${encNative}/search?query=${encWord}` });
      
      // WordReference
      links.push({ name: "WordReference", url: `https://www.wordreference.com/${encLang}${encNative}/${encWord}` });
      
      // Glosbe
      links.push({ name: "Glosbe", url: `https://glosbe.com/${encLang}/${encNative}/${encWord}` });
      
      // DWDS for German
      if (lang === "de") {
        links.push({ name: "DWDS", url: `https://www.dwds.de/wb/${encWord}` });
      }
      
      // Forvo
      links.push({ name: "Forvo", url: `https://forvo.com/word/${encWord}/` });
      
      return links;
    }

    // ---------- Main lookup functions ----------

    async function hover(word, lang, nativeLang) {
      const surfaceWord = cleanQuerySurface(word);
      const normWord = normalizeTerm(word);
      const queryWord = lang === "de" && surfaceWord ? surfaceWord : normWord;
      const cacheKey = `hover|v6|${lang}|${nativeLang}|${queryWord}`;
      const maxTrans = (settings && settings.hoverTranslations) || DEFAULT_HOVER_TRANSLATIONS;

      const result = await ttlCache.getOrFetch(cacheKey, async () => {
        // 1. Primary: Google Translate dictionary (dt=t&dt=bd&dt=at).
        let directTranslations = [];
        let googleLemma = null;
        let hasGoogleDict = false;
        if (nativeLang && nativeLang !== lang && (await hasOrigin("https://translate.googleapis.com/*")) && !breaker.isOpen("google")) {
          try {
            const googleData = await fetchGoogleDict(queryWord, lang, nativeLang);
            breaker.recordSuccess("google");
            hasGoogleDict = !!(googleData && Array.isArray(googleData.dict) && googleData.dict.length);
            googleLemma = extractGoogleLemma(googleData);
            directTranslations = extractGoogleTranslations(googleData, queryWord, nativeLang);
            if (hasGoogleDict && directTranslations.length > 0) {
              return {
                word: normWord,
                lemma: googleLemma,
                rank: await getFrequencyRank(normWord, lang),
                translations: directTranslations.slice(0, maxTrans).map((t) => ({ text: t.text, pos: t.pos || "", score: t.score })),
                status: "ok",
                source: "google-dictionary"
              };
            }
          } catch (e) {
            breaker.recordFailure("google");
          }
        }

        // 2. When Google lacks a real bilingual dictionary (e.g. de -> ar), prefer
        // human-curated Wiktionary translations, then POS-guided source->en->native
        // dictionary pivot, ahead of raw machine sentence guesses.
        if (nativeLang && nativeLang !== lang) {
          const [curatedSettled, pivotSettled] = await Promise.allSettled([
            fetchCuratedTranslations(queryWord, lang, nativeLang),
            (!hasGoogleDict && lang !== "en" && nativeLang !== "en" && (await hasOrigin("https://translate.googleapis.com/*")) && !breaker.isOpen("google"))
              ? translateViaEnglishDict(queryWord, lang, nativeLang, maxTrans)
              : Promise.resolve({ terms: [], preferDirect: false })
          ]);
          const curated = curatedSettled.status === "fulfilled" && Array.isArray(curatedSettled.value)
            ? curatedSettled.value.filter((t) => matchesTargetScript(t, nativeLang))
            : [];
          const pivotRes = pivotSettled.status === "fulfilled" && pivotSettled.value && Array.isArray(pivotSettled.value.terms)
            ? pivotSettled.value
            : { terms: [], preferDirect: false };
          const pivot = pivotRes.terms;

          const combined = [];
          const seenCombined = new Set();
          const pushUnique = (item) => {
            const norm = normalizeTerm(item.text);
            if (!norm || seenCombined.has(norm)) return;
            seenCombined.add(norm);
            combined.push(item);
          };
          curated.forEach((t) => pushUnique({ text: t, pos: "", score: 1 }));
          if (pivotRes.preferDirect && directTranslations.length) {
            directTranslations.forEach((t) => pushUnique({ text: t.text, pos: t.pos || "", score: t.score || 0.9 }));
          } else {
            pivot.forEach((t) => pushUnique({ text: t.text, pos: t.pos || "", score: t.score || 0.9 }));
          }
          // Only fall back to raw machine guesses when neither curated Wiktionary nor
          // the POS-guided English dictionary pivot returned any entry; otherwise raw
          // dt=t leaks pivot errors (e.g. "wer" -> WHO, "dem" -> DM, "nein" -> number).
          if (!combined.length) {
            directTranslations.forEach((t) => pushUnique({ text: t.text, pos: t.pos || "", score: t.score || 0.5 }));
          }

          if (combined.length > 0) {
            return {
              word: normWord,
              lemma: googleLemma,
              rank: await getFrequencyRank(normWord, lang),
              translations: combined.slice(0, maxTrans),
              status: "ok",
              source: curated.length
                ? "wiktionary-translations"
                : pivot.length && !pivotRes.preferDirect
                  ? "google-en-dictionary"
                  : "google-translate"
            };
          }
        }

        // 3. Fallback: FreeDictionaryAPI definitions ONLY when reading in English
        // or the same language (never dump English definitions into Arabic/etc.).
        if ((nativeLang === lang || nativeLang === "en") && await hasOrigin("https://freedictionaryapi.com/*")) {
          if (!breaker.isOpen("freedictapi")) {
            try {
              const data = await fetchFreeDictionaryAPI(normWord, lang);
              breaker.recordSuccess("freedictapi");

              const entry = extractFreeDictionaryEntry(data, lang);
              if (entry) {
                const groups = parseFreeDictionarySenses(entry);
                const translations = groups.flatMap((g) => g.translations.map((t) => t.text)).slice(0, maxTrans);
                if (translations.length > 0) {
                  return {
                    word: normWord,
                    lemma: null,
                    rank: await getFrequencyRank(normWord, lang),
                    translations: translations.map((t) => ({ text: t, pos: "", score: 1 })),
                    status: "ok",
                    source: "freedictionaryapi"
                  };
                }
              }
            } catch (e) {
              breaker.recordFailure("freedictapi");
            }
          }
        }

        return {
          word: normWord,
          lemma: null,
          rank: await getFrequencyRank(normWord, lang),
          translations: [],
          status: "offline",
          source: "offline"
        };
      });

      return sanitizeResult(result);
    }

    async function full(word, lang, nativeLang, { contextLine } = {}) {
      const surfaceWord = cleanQuerySurface(word);
      const normWord = normalizeTerm(word);
      const queryWord = lang === "de" && surfaceWord ? surfaceWord : normWord;
      const cacheKey = `full|v6|${lang}|${nativeLang}|${queryWord}`;
      
      const result = await ttlCache.getOrFetch(cacheKey, async () => {
        // Fetch from multiple sources in parallel
        const [
          googleData,
          wiktRestData,
          freeDictApiData,
          tatoebaData,
          freeDictData,
          datamuseData,
          curatedData
        ] = await Promise.allSettled([
          (async () => {
            if (await hasOrigin("https://translate.googleapis.com/*") && !breaker.isOpen("google")) {
              try {
                const d = await fetchGoogleDict(queryWord, lang, nativeLang);
                breaker.recordSuccess("google");
                return d;
              } catch (e) { breaker.recordFailure("google"); }
            }
            return null;
          })(),
          (async () => {
            if (await hasOrigin("https://en.wiktionary.org/*") && !breaker.isOpen("wiktionary")) {
              try {
                // German nouns are case-sensitive on Wiktionary ("Haus" vs imperative "haus",
                // "Gift" vs English "gift", "Größe" vs 404 "größe"). Try original case first,
                // then fall back to lowercase for sentence-initial non-nouns (e.g. "Gehen").
                let d = null;
                let primaryMissing = false;
                try {
                  d = await fetchWiktionaryRest(queryWord);
                  primaryMissing = !d || !extractWiktionaryEntries(d, lang).length;
                } catch (err) {
                  if (queryWord === normWord || !/\b404\b/.test(String((err && err.message) || err))) throw err;
                  primaryMissing = true;
                }
                if (primaryMissing && queryWord !== normWord) {
                  const lower = await fetchWiktionaryRest(normWord);
                  if (lower && extractWiktionaryEntries(lower, lang).length) d = lower;
                }
                breaker.recordSuccess("wiktionary");
                return d;
              } catch (e) { breaker.recordFailure("wiktionary"); }
            }
            return null;
          })(),
          (async () => {
            if (await hasOrigin("https://freedictionaryapi.com/*") && !breaker.isOpen("freedictapi")) {
              try {
                let d = null;
                let primaryMissing = false;
                try {
                  d = await fetchFreeDictionaryAPI(queryWord, lang);
                  primaryMissing = !d || !extractFreeDictionaryEntry(d, lang);
                } catch (err) {
                  if (queryWord === normWord || !/\b404\b/.test(String((err && err.message) || err))) throw err;
                  primaryMissing = true;
                }
                if (primaryMissing && queryWord !== normWord) {
                  const lower = await fetchFreeDictionaryAPI(normWord, lang);
                  if (lower && extractFreeDictionaryEntry(lower, lang)) d = lower;
                }
                breaker.recordSuccess("freedictapi");
                return d;
              } catch (e) { breaker.recordFailure("freedictapi"); }
            }
            return null;
          })(),
          (async () => {
            if (await hasOrigin("https://tatoeba.org/*") && !breaker.isOpen("tatoeba")) {
              try {
                const d = await fetchTatoeba(normWord, lang, nativeLang);
                breaker.recordSuccess("tatoeba");
                return d;
              } catch (e) { breaker.recordFailure("tatoeba"); }
            }
            return null;
          })(),
          (lang === "en" && await hasOrigin("https://api.dictionaryapi.dev/*") && !breaker.isOpen("freedict")) ? 
            (async () => {
              try {
                const d = await fetchFreeDictionary(normWord);
                breaker.recordSuccess("freedict");
                return d;
              } catch (e) { breaker.recordFailure("freedict"); }
            })() : Promise.resolve(null),
          (lang === "en" && await hasOrigin("https://api.datamuse.com/*") && !breaker.isOpen("datamuse")) ?
            (async () => {
              try {
                const d = await fetchDatamuse(normWord);
                breaker.recordSuccess("datamuse");
                return d;
              } catch (e) { breaker.recordFailure("datamuse"); }
            })() : Promise.resolve(null),
          fetchCuratedTranslations(queryWord, lang, nativeLang)
        ]);

        // Track sources
        const sources = [
          { name: "Google Translate", status: googleData.status === "fulfilled" && googleData.value ? "ok" : "missing", url: null, license: "Google ToS" },
          { name: "Wiktionary", status: wiktRestData.status === "fulfilled" && wiktRestData.value ? "ok" : "missing", url: `https://en.wiktionary.org/wiki/${encodeURIComponent(normWord)}`, license: "CC BY-SA 3.0" },
          { name: "FreeDictionaryAPI", status: freeDictApiData.status === "fulfilled" && freeDictApiData.value ? "ok" : "missing", url: null, license: "CC BY-SA 4.0" },
          { name: "Tatoeba", status: tatoebaData.status === "fulfilled" && tatoebaData.value ? "ok" : "missing", url: null, license: "CC BY 2.0 FR" },
          { name: "Free Dictionary API", status: freeDictData.status === "fulfilled" && freeDictData.value ? "ok" : "missing", url: null, license: "CC BY-SA 3.0" },
          { name: "Datamuse", status: datamuseData.status === "fulfilled" && datamuseData.value ? "ok" : "missing", url: null, license: "Datamuse ToS" },
          { name: "Wiktionary Translations", status: curatedData.status === "fulfilled" && Array.isArray(curatedData.value) && curatedData.value.length > 0 ? "ok" : "missing", url: `https://${lang}.wiktionary.org/wiki/${encodeURIComponent(normWord)}`, license: "CC BY-SA 3.0" }
        ];

        // Extract lemma from Google Translate (base_form)
        let googleLemma = null;
        if (googleData.status === "fulfilled" && googleData.value) {
          googleLemma = extractGoogleLemma(googleData.value);
        }

        // Parse the FreeDictionaryAPI entry once — reused for definitions,
        // pronunciation (IPA) and grammar (inflections + tags).
        const freeDictEntry = (freeDictApiData.status === "fulfilled" && freeDictApiData.value)
          ? extractFreeDictionaryEntry(freeDictApiData.value, lang)
          : null;

        // Build result from best available source
        let groups = [];
        let synonyms = [];
        let antonyms = [];
        let related = [];
        let ipa = null;
        let audioUrl = null;
        let lemma = null;
        let formOf = null;
        let gloss = [];

        // Try Wiktionary REST first (best structured data). Merge every entry
        // for the target language so all parts of speech are represented
        // (e.g. "casa" → Noun + Verb), not just the first one.
        if (wiktRestData.status === "fulfilled" && wiktRestData.value) {
          const entries = extractWiktionaryEntries(wiktRestData.value, lang);
          if (entries.length) {
            for (const entry of entries) {
              groups = groups.concat(parseWiktionaryDefinitions(entry));
            }
            // Check for form-of from parsed groups
            for (const g of groups) {
              if (g._formOf) {
                formOf = g._formOf;
                break;
              }
            }
            // Also check raw definitions as fallback
            if (!formOf) {
              for (const entry of entries) {
                for (const def of entry.definitions || []) {
                  const raw = stripHtml(def.definition || "");
                  const formMatch = raw.match(/(?:form|inflection) of\s+([^\s.,;]+)/i);
                  if (formMatch) {
                    formOf = { lemma: formMatch[1], description: raw };
                    break;
                  }
                  const equivMatch = raw.match(/(?:female|male|masculine|feminine)\s+equivalent\s+of\s+([^\s.,;]+)/i);
                  if (equivMatch) {
                    formOf = { lemma: equivMatch[1], description: raw };
                    break;
                  }
                }
                if (formOf) break;
              }
            }
            // Extract gloss (top 3 translations)
            for (const g of groups) {
              for (const t of g.translations.slice(0, 3)) {
                if (gloss.length < 3) gloss.push(t.text);
              }
            }
          }
        }

        // Supplement with FreeDictionaryAPI
        if (groups.length === 0 && freeDictEntry) {
          groups = parseFreeDictionarySenses(freeDictEntry);
          synonyms = extractFreeDictionarySynonyms(freeDictEntry);
          antonyms = extractFreeDictionaryAntonyms(freeDictEntry);
          for (const g of groups) {
            for (const t of g.translations.slice(0, 3)) {
              if (gloss.length < 3) gloss.push(t.text);
            }
          }
        }

        // Pronunciation (IPA) + audio: fill from any available source, even when
        // the definitions came from Wiktionary (which doesn't provide IPA).
        if (freeDictEntry) {
          if (!ipa) ipa = extractFreeDictionaryIPA(freeDictEntry);
          if (!audioUrl) {
            const pr = (freeDictEntry.pronunciations || []).find(p => p && p.audio);
            audioUrl = pr ? pr.audio : null;
          }
        }

        // English fallbacks
        if (lang === "en") {
          if (groups.length === 0 && freeDictData.status === "fulfilled" && freeDictData.value) {
            const parsed = parseFreeDictionary(freeDictData.value);
            groups = parsed.groups;
            synonyms = parsed.synonyms;
            antonyms = parsed.antonyms;
            ipa = parsed.ipa;
            audioUrl = parsed.audioUrl;
            for (const g of groups) {
              for (const t of g.translations.slice(0, 3)) {
                if (gloss.length < 3) gloss.push(t.text);
              }
            }
          }
          
          if (synonyms.length === 0 && datamuseData.status === "fulfilled" && datamuseData.value) {
            const parsed = parseDatamuse(datamuseData.value, normWord);
            synonyms = [...new Set([...synonyms, ...parsed.synonyms])].slice(0, 10);
            // Add datamuse definitions to groups if needed
          }
        }

        // Examples
        let examples = [];
        
        // Current text context (from subtitles)
        if (contextLine) {
          examples.push({
            text: contextLine,
            translation: null,
            translationAuto: false,
            source: "current",
            url: null
          });
        }
        
        // Tatoeba examples
        if (tatoebaData.status === "fulfilled" && tatoebaData.value) {
          const tatoebaExamples = parseTatoebaExamples(tatoebaData.value, normWord, nativeLang);
          examples.push(...tatoebaExamples);
        }

        // Google Translate example sentences — these come with a translation and
        // fill the Examples tab when Tatoeba/Wiktionary have nothing usable.
        if (googleData.status === "fulfilled" && googleData.value &&
            Array.isArray(googleData.value.sentences)) {
          for (const s of googleData.value.sentences) {
            if (s && s.orig && examples.length < 12) {
              examples.push({
                text: String(s.orig).trim(),
                translation: s.trans ? String(s.trans).trim() : null,
                translationLang: s.trans ? nativeLang : null,
                translationAuto: false,
                source: "google",
                url: null
              });
            }
          }
        }
        
        // Wiktionary examples (from groups)
        for (const g of groups) {
          for (const d of g.definitions) {
            for (const ex of d.examples) {
              if (examples.length < 10 && ex.text) {
                examples.push({
                  text: ex.text,
                  translation: ex.translation,
                  translationAuto: false,
                  source: "wiktionary",
                  url: null
                });
              }
            }
          }
        }

        // Prefer real sentences over one-word fragments (e.g. "Nicht."). Only
        // drop the fragments when doing so still leaves usable examples.
        const sentenceLike = (e) => {
          const t = String(e.text || e.src || "").trim();
          return t.split(/\s+/).length >= 2 && t.length >= 8;
        };
        const sentenceExamples = examples.filter(sentenceLike);
        if (sentenceExamples.length > 0) examples = sentenceExamples;

        // Ensure every example's translation is shown in the user's native
        // language. Sources such as Tatoeba / Wiktionary only provide an English
        // fallback when no native translation exists, which is why the muted
        // example line used to appear in English. Covers both the top-level
        // examples list and the examples nested under each definition.
        if (nativeLang && nativeLang !== lang) {
          const defExamples = [];
          for (const g of groups) {
            for (const d of g.definitions) {
              for (const ex of (d.examples || [])) defExamples.push(ex);
            }
          }
          const targets = [...examples, ...defExamples].filter((ex) =>
            ex && String(ex.text || ex.src || "").trim() && ex.translationLang !== nativeLang
          );
          const uniqTexts = [...new Set(targets.map((ex) => String(ex.text || ex.src).trim()))]
            .filter(Boolean)
            .slice(0, 12);
          const translated = new Map();
          if (uniqTexts.length > 0 && typeof translateBatch === "function") {
            try {
              const res = await translateBatch(uniqTexts, lang, nativeLang);
              const list = res && Array.isArray(res.translations) ? res.translations : [];
              uniqTexts.forEach((t, i) => {
                const tr = (list[i] || "").trim();
                if (tr) translated.set(t, tr);
              });
            } catch (e) {
              // Fall through to Google Translate below.
            }
          }
          for (const t of uniqTexts) {
            if (translated.has(t)) continue;
            try {
              const tr = await googleTranslateText(t, lang, nativeLang);
              if (tr) translated.set(t, tr);
            } catch (e) {
              // Leave this example's original translation untouched.
            }
          }
          for (const ex of targets) {
            const key = String(ex.text || ex.src).trim();
            const tr = translated.get(key);
            if (tr && normalizeTerm(tr) !== normalizeTerm(key)) {
              ex.translation = tr;
              ex.translationAuto = true;
              ex.translationLang = nativeLang;
            }
          }
        }

        // Native-language definitions: translate the (English) definition text so
        // users read meanings in their own language. Uses the injected translator
        // first, then falls back to Google Translate for anything left untranslated.
        if (nativeLang && nativeLang !== "en" && groups.length > 0) {
          const targets = [];
          for (const g of groups) {
            for (const d of g.definitions) {
              if (d.text && targets.length < 8) targets.push(d);
            }
          }
          if (targets.length > 0) {
            if (typeof translateBatch === "function") {
              try {
                const res = await translateBatch(targets.map(d => d.text), "en", nativeLang);
                const list = res && Array.isArray(res.translations) ? res.translations : [];
                targets.forEach((d, i) => {
                  const tr = list[i];
                  if (tr && tr.trim() && normalizeTerm(tr) !== normalizeTerm(d.text)) {
                    d.textNative = tr.trim();
                    d.nativeAuto = true;
                  }
                });
              } catch (e) {
                // Fall through to Google Translate below.
              }
            }
            // Google Translate fallback (works even when Lingva/MyMemory fail).
            for (const d of targets) {
              if (d.textNative) continue;
              try {
                const tr = await googleTranslateText(d.text, "en", nativeLang);
                if (tr && normalizeTerm(tr) !== normalizeTerm(d.text)) {
                  d.textNative = tr;
                  d.nativeAuto = true;
                }
              } catch (e) {
                // Keep the English definition text for this entry.
              }
            }
          }
        }

        // Grammar data (FreeDictionaryAPI): inflections + grammatical tags.
        let forms = [];
        let grammarTags = [];
        if (freeDictEntry) {
          forms = extractFreeDictionaryForms(freeDictEntry);
          grammarTags = extractFreeDictionaryGrammarTags(freeDictEntry);
        }

        // Usage notes: parenthetical remarks inside definitions, e.g.
        // "not (negates the meaning of a verb, adjective, or adverb)".
        const usageNotes = [];
        for (const g of groups) {
          for (const d of g.definitions) {
            const m = String(d.text || "").match(/\(([^)]{3,140})\)/);
            if (m) {
              const note = m[1].trim();
              if (note && !usageNotes.includes(note) && usageNotes.length < 4) usageNotes.push(note);
            }
          }
        }

        // Grammar / usage strings shown in the Grammar tab are English (part of
        // speech, grammatical tags, usage notes, inflection labels). Translate
        // them into the user's native language so English never leaks into the
        // drawer. Stored as an English → native dictionary for the UI to look up.
        let grammarNative = null;
        if (nativeLang && nativeLang !== "en") {
          const strings = new Set();
          for (const g of groups) {
            if (g.pos) strings.add(g.pos);
          }
          for (const t of grammarTags) strings.add(t);
          for (const f of forms) {
            for (const t of (f.tags || [])) strings.add(t);
          }
          for (const n of usageNotes) strings.add(n);
          if (formOf && formOf.description) strings.add(formOf.description);

          const list = [...strings].filter(s => s && !isPlaceholder(s)).slice(0, 40);
          if (list.length > 0) {
            const dict = {};
            if (typeof translateBatch === "function") {
              try {
                const res = await translateBatch(list, "en", nativeLang);
                const arr = res && Array.isArray(res.translations) ? res.translations : [];
                list.forEach((s, i) => {
                  const tr = (arr[i] || "").trim();
                  if (tr && normalizeTerm(tr) !== normalizeTerm(s)) dict[s] = tr;
                });
              } catch (e) {
                // Fall through to Google Translate below.
              }
            }
            for (const s of list) {
              if (dict[s]) continue;
              try {
                const tr = await googleTranslateText(s, "en", nativeLang);
                if (tr && normalizeTerm(tr) !== normalizeTerm(s)) dict[s] = tr;
              } catch (e) {
                // Keep the English string for this entry.
              }
            }
            if (Object.keys(dict).length > 0) grammarNative = { dict };
          }
        }

        // Native-language translations — the primary meaning list. When Google lacks
        // a direct bilingual dictionary (e.g. de -> ar), curated Wiktionary tables
        // and the POS-guided English dictionary pivot take priority over raw dt=t.
        let translations = [];
        const hasDirectDict = !!(
          googleData.status === "fulfilled" &&
          googleData.value &&
          Array.isArray(googleData.value.dict) &&
          googleData.value.dict.length
        );
        const directList = googleData.status === "fulfilled" && googleData.value
          ? extractGoogleTranslations(googleData.value, queryWord, nativeLang)
              .filter((t) => !isPlaceholder(t.text))
              .map((t) => ({ text: t.text, pos: t.pos || "", score: t.score }))
          : [];
        const curatedTranslations = (curatedData.status === "fulfilled" && Array.isArray(curatedData.value))
          ? curatedData.value.filter((ct) => matchesTargetScript(ct, nativeLang))
          : [];
        const pivotRes = (!hasDirectDict && lang !== "en" && nativeLang && nativeLang !== "en" && nativeLang !== lang &&
          (await hasOrigin("https://translate.googleapis.com/*")) && !breaker.isOpen("google"))
          ? await translateViaEnglishDict(queryWord, lang, nativeLang, 5).catch(() => ({ terms: [], preferDirect: false }))
          : { terms: [], preferDirect: false };
        const pivotTranslations = Array.isArray(pivotRes.terms) ? pivotRes.terms : [];

        const seenTrans = new Set();
        const pushTrans = (item) => {
          const normT = normalizeTerm(item && item.text);
          if (!normT || seenTrans.has(normT) || isPlaceholder(item.text)) return;
          seenTrans.add(normT);
          translations.push(item);
        };
        if (hasDirectDict) {
          directList.forEach(pushTrans);
          curatedTranslations.forEach((ct) => pushTrans({ text: ct, pos: "", score: 0.7 }));
        } else {
          curatedTranslations.forEach((ct) => pushTrans({ text: ct, pos: "", score: 1 }));
          if (pivotRes.preferDirect && directList.length) {
            directList.forEach(pushTrans);
          } else {
            pivotTranslations.forEach((pt) => pushTrans(pt));
          }
          if (!translations.length) {
            directList.forEach(pushTrans);
          }
        }

        // Fallback: when Google's dictionary returns no native term list (common
        // for non-English source languages), translate the word itself — using the
        // injected translator first, then Google Translate.
        if (translations.length === 0 && nativeLang && nativeLang !== lang) {
          let tr = "";
          if (typeof translateBatch === "function") {
            try {
              const res = await translateBatch([normWord], lang, nativeLang);
              const list = res && Array.isArray(res.translations) ? res.translations : [];
              tr = (list[0] || "").trim();
            } catch (e) {
              tr = "";
            }
          }
          if (!tr) {
            try {
              tr = await googleTranslateText(normWord, lang, nativeLang);
            } catch (e) {
              tr = "";
            }
          }
          if (tr && normalizeTerm(tr) !== normWord) {
            translations = [{ text: tr, pos: "", score: 1 }];
          }
        }

        // Drop placeholder ("0000") and CSS-junk glosses.
        gloss = gloss.filter(g => !isPlaceholder(g));

        const rank = await getFrequencyRank(normWord, lang);

        return sanitizeResult({
          word: normWord,
          lemma: lemma || googleLemma || normWord,
          formOf,
          rank,
          ipa,
          audioUrl,
          gloss: gloss.slice(0, 3),
          translations: translations.slice(0, 8),
          groups,
          forms,
          grammarTags,
          usageNotes,
          grammarNative,
          synonyms: synonyms.slice(0, 10),
          antonyms: antonyms.slice(0, 10),
          related: related.slice(0, 10),
          examples: examples.slice(0, 15),
          externalLinks: buildExternalLinks(normWord, lang, nativeLang),
          sources
        });
      });

      return sanitizeResult(result);
    }

    // Expose the core API
    return {
      hover,
      full,
      // Expose utilities for testing
      _utils: {
        normalizeTerm,
        extractGoogleTranslations,
        extractCuratedTranslations,
        extractWiktionaryEntry,
        extractWiktionaryEntries,
        parseWiktionaryDefinitions,
        parseFreeDictionarySenses,
        parseTatoebaExamples,
        getFrequencyRank,
        buildExternalLinks
      }
    };
  }

  // ============================================================
  // Export
  // ============================================================

  const TLRDictCore = { create: createCore };
  globalThis.TLRDictCore = TLRDictCore;

  // ES module export for bundlers (Vite, webpack, etc.)
  try { if (typeof exports !== "undefined") exports.TLRDictCore = TLRDictCore; } catch (e) {}

})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : self));