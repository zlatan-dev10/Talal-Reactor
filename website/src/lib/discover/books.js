import { cacheKey, getCached, setCached } from "./cache.js";

const LANG_ISO1 = {
  es: "es", en: "en", fr: "fr", de: "de", it: "it", pt: "pt",
  ru: "ru", ja: "ja", ko: "ko", zh: "zh", ar: "ar"
};
// OpenLibrary curates per-language literary subjects ("German fiction", ...).
// Querying one of those keeps every result in the target language, unlike a
// plain language filter, which matches works that merely have a translation
// (the reason English novels used to appear in the German list).
const SUBJECT_LANGUAGES = {
  es: "spanish", en: "english", fr: "french", de: "german", it: "italian",
  pt: "portuguese", ru: "russian", ja: "japanese", ko: "korean", zh: "chinese", ar: "arabic"
};
const SUBJECT_KINDS = ["fiction", "literature", "drama", "poetry", "short_stories"];
const FIELDS = "key,title,author_name,cover_i,first_publish_year,ebook_access,has_fulltext,ia,subject,language";

const PAGE_SIZE = 24;
const REQUEST_TIMEOUT_MS = 12000;

const READER_HOSTS = ["archive.org", "gutenberg.org"];

// Project Gutenberg texts are fully public domain, so every title reads in the
// in-site reader with no borrowing wall (an OpenLibrary scan hits a "limited
// view" when its first catalogued copy is a lending one). The catalogue is read
// from the Internet Archive's Gutenberg mirror: its search API answers in about
// a second and filters cleanly by language, whereas the usual Gutendex API
// stalls for many seconds and then forced a slow, repeated fallback page.
// Languages the mirror covers too thinly keep using OpenLibrary subjects below.
export const GUTENBERG_SEED = "gutenberg";
const GUTENBERG_IA = {
  en: { marc: "eng", pages: 400 },
  fr: { marc: "fre", pages: 60 },
  de: { marc: "ger", pages: 16 },
  pt: { marc: "por", pages: 16 },
  zh: { marc: "chi", pages: 12 },
  es: { marc: "spa", pages: 9 },
  it: { marc: "ita", pages: 9 }
};
const IA_SEARCH_URL = "https://archive.org/advancedsearch.php";
const IA_FIELDS = ["identifier", "title", "creator", "year", "subject"];
// The Archive rejects requests that reach past its 10 000-result paging limit,
// so pages are capped well inside it.
const IA_MAX_PAGE = Math.floor(10000 / PAGE_SIZE);
// Real scanned covers live at /files/<id>/<id>-h/images/cover.jpg and return
// HTTP 404 when a book has no real scan. Project Gutenberg's
// /cache/epub/<id>/pg<id>.cover.medium.jpg auto-generates a bright geometric
// template with a "Project Gutenberg" watermark when no scan exists, so we
// never embed that placeholder.
const gutenbergRealCover = (id) => `https://www.gutenberg.org/files/${id}/${id}-h/images/cover.jpg`;
const gutenbergRead = (id) => `https://www.gutenberg.org/cache/epub/${id}/pg${id}-images.html`;
// Every Gutenberg ebook mirrors a plain-text edition next to the HTML one. The
// reader renders it locally so each word can be hovered/clicked for a lookup.
const gutenbergText = (id) => `https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`;
const gutenbergPage = (id) => `https://www.gutenberg.org/ebooks/${id}`;
const openLibraryCover = (id) => `https://covers.openlibrary.org/b/id/${id}-L.jpg`;
const GENERATED_GUTENBERG_COVER_RE = /\/cache\/epub\/\d+\/pg\d+\.cover\.(?:medium|small)\.jpg(?:[?#]|$)/i;
const REAL_COVER_CACHE_PREFIX = "real-cover-v3";
const MAX_CONCURRENT_COVER_TASKS = 6;

export function isGeneratedGutenbergCover(url) {
  return GENERATED_GUTENBERG_COVER_RE.test(String(url || ""));
}

export function gutenbergIdFromBook(item) {
  const match = /^gutenberg:(\d+)$/.exec(String((item && item.id) || ""));
  return match ? Number(match[1]) : 0;
}

export function realGutenbergCoverFor(item) {
  const id = gutenbergIdFromBook(item);
  return id ? gutenbergRealCover(id) : "";
}

// A seed that surfaces a hand-picked batch of famous, fully readable classics in
// the learning language ahead of the rotating catalogue page, so the Books tab
// always leads with titles a learner recognises.
export const GUTENBERG_FAMOUS_SEED = GUTENBERG_SEED + ":famous";

// Famous public-domain classics per learning language, keyed by Gutenberg number
// as [id, title, authors, openLibraryCoverId]. Every entry is a complete text, so
// it opens directly in the in-site reader. Titles are stored in the learning
// language — the German list carries Machiavelli's "Der Fürst", the Chinese list
// Sun Tzu's 孫子兵法 — which is why they are curated by hand: the archive's
// language metadata is too patchy to find these translations automatically. Each
// cover id points at an edition in the same language (so the German list shows a
// German Faust, not the English reprint), and a null id means OpenLibrary has no
// scan, so the Gutenberg cover is used. (Robert Greene's "48 Laws of Power" is
// copyrighted and cannot be included.)
const FAMOUS_BOOKS = {
  en: [
    [15, "Moby Dick", ["Herman Melville"], 10544254],
    [98, "A Tale of Two Cities", ["Charles Dickens"], 13301713],
    [150, "The Republic", ["Plato"], 14418448],
    [1232, "The Prince", ["Niccolò Machiavelli"], 12726168],
    [17405, "The Art of War", ["Sun Tzu"], 4849549],
    [2680, "Meditations", ["Marcus Aurelius"], 13202688],
    [216, "The Tao Teh King", ["Laozi"], 662232],
    [1342, "Pride and Prejudice", ["Jane Austen"], 14348537],
    [84, "Frankenstein", ["Mary Shelley"], 12356249],
    [11, "Alice's Adventures in Wonderland", ["Lewis Carroll"], 10527843],
    [174, "The Picture of Dorian Gray", ["Oscar Wilde"], 14314858],
    [2600, "War and Peace", ["Leo Tolstoy"], 12621906],
    [74, "The Adventures of Tom Sawyer", ["Mark Twain"], 12043351],
    [76, "The Adventures of Huckleberry Finn", ["Mark Twain"], 8157718],
    [46, "A Christmas Carol", ["Charles Dickens"], 12875748],
    [1063, "The Cask of Amontillado", ["Edgar Allan Poe"], 11887418],
    [14522, "The Canterville Ghost", ["Oscar Wilde"], 6960817]
  ],
  de: [
    [2229, "Faust: Der Tragödie erster Teil", ["Johann Wolfgang von Goethe"], 12149511],
    [2407, "Die Leiden des jungen Werther", ["Johann Wolfgang von Goethe"], 6647282],
    [7205, "Also sprach Zarathustra", ["Friedrich Nietzsche"], 13865672],
    [22367, "Die Verwandlung", ["Franz Kafka"], 11619985],
    [21593, "Das Urteil", ["Franz Kafka"], 12791587],
    [34811, "Buddenbrooks", ["Thomas Mann"], 1022932],
    [12108, "Der Tod in Venedig", ["Thomas Mann"], 995573],
    [24249, "Die Harzreise", ["Heinrich Heine"], 13009196],
    [15028, "Selbstbetrachtungen", ["Marc Aurel"], 9929759],
    [39816, "Macchiavellis Buch vom Fürsten", ["Niccolò Machiavelli"], null]
  ],
  fr: [
    [14155, "Madame Bovary", ["Gustave Flaubert"], 3096551],
    [5423, "L'Homme qui rit", ["Victor Hugo"], 11644620],
    [5711, "Germinal", ["Émile Zola"], 3096631],
    [6497, "L'Assommoir", ["Émile Zola"], 3087236],
    [800, "Le tour du monde en quatre-vingts jours", ["Jules Verne"], 15720415],
    [799, "De la Terre à la Lune", ["Jules Verne"], 14540979],
    [4791, "Voyage au centre de la Terre", ["Jules Verne"], 12658263],
    [5097, "Vingt mille lieues sous les mers", ["Jules Verne"], 11127872],
    [17989, "Le comte de Monte-Cristo", ["Alexandre Dumas"], 14564982],
    [6099, "Les Fleurs du Mal", ["Charles Baudelaire"], 11169507]
  ],
  es: [
    [2000, "Don Quijote", ["Miguel de Cervantes"], 13478610],
    [17073, "La Regenta", ["Leopoldo Alas Clarín"], 4136064],
    [25956, "La desheredada", ["Benito Pérez Galdós"], 5370838],
    [21906, "Cádiz", ["Benito Pérez Galdós"], 4427251],
    [28002, "Electra", ["Benito Pérez Galdós"], 4318091],
    [13210, "El Comendador Mendoza", ["Juan Valera"], 4912430],
    [32315, "Historia de la vida del Buscón", ["Francisco de Quevedo"], 14246471],
    [15115, "Novelas y teatro", ["Miguel de Cervantes"], null]
  ],
  it: [
    [997, "La Divina Commedia: Inferno", ["Dante Alighieri"], 14491172],
    [998, "La Divina Commedia: Purgatorio", ["Dante Alighieri"], 15288958],
    [999, "La Divina Commedia: Paradiso", ["Dante Alighieri"], 15623539],
    [1000, "La Divina Commedia", ["Dante Alighieri"], 15288958],
    [45334, "I promessi sposi", ["Alessandro Manzoni"], 13505597]
  ],
  pt: [
    [27236, "Os Lusíadas", ["Luís de Camões"], 5760064],
    [55752, "Dom Casmurro", ["Machado de Assis"], 4534095],
    [40409, "Os Maias", ["Eça de Queirós"], 104218],
    [31971, "O crime do padre Amaro", ["Eça de Queirós"], 15622331],
    [23145, "A Illustre Casa de Ramires", ["Eça de Queirós"], 598175],
    [27637, "A correspondência de Fradique Mendes", ["Eça de Queirós"], 15722909],
    [24401, "Viagens na Minha Terra", ["Almeida Garrett"], 15740901],
    [9654, "Lendas e Narrativas", ["Alexandre Herculano"], 6319294]
  ],
  zh: [
    [23864, "孫子兵法", ["孫武"], 15712553],
    [23839, "論語", ["孔子"], null],
    [24264, "紅樓夢", ["曹雪芹"], null],
    [23950, "三國志演義", ["羅貫中"], null],
    [23962, "西遊記", ["吳承恩"], null],
    [23863, "水滸傳", ["施耐庵"], null]
  ]
};

// Only a handful of the classics lead each load, so reopening the tab still
// shows a different mix instead of the exact same row every time.
const FAMOUS_PER_LOAD = 8;

export function usesGutenberg(language) {
  return Object.prototype.hasOwnProperty.call(GUTENBERG_IA, language);
}

/* A random catalogue page, so every fresh feed starts somewhere new. */
function randomStartPage(language) {
  const config = GUTENBERG_IA[language];
  const pages = Math.min(config ? config.pages : 1, IA_MAX_PAGE);
  return 1 + Math.floor(Math.random() * pages);
}

/* A seed that carries a random catalogue page so every feed creation differs. */
export function gutenbergSeed(language) {
  return GUTENBERG_SEED + ":" + randomStartPage(language);
}

function isGutenbergSeed(seed) {
  return typeof seed === "string" && seed.startsWith(GUTENBERG_SEED);
}

/* Read the page encoded in a seed, falling back to a random one. */
function seedStartPage(seed, language) {
  const page = Number(String(seed).slice(GUTENBERG_SEED.length + 1));
  return Number.isFinite(page) && page > 0 ? page : randomStartPage(language);
}

/* The curated OpenLibrary subjects that hold a language's own literature. */
export function bookSubjects(language) {
  const name = SUBJECT_LANGUAGES[language];
  return name ? SUBJECT_KINDS.map((kind) => `${name}_${kind}`) : [];
}

/* Only allow the reader to embed the public book hosts, never an arbitrary URL. */
export function safeReaderUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:") return "";
    const host = url.hostname.toLowerCase();
    const allowed = READER_HOSTS.some((base) => host === base || host.endsWith("." + base));
    return allowed ? url.href : "";
  } catch (error) {
    return "";
  }
}

/* Plain-text edition of the book, when the provider exposes a predictable one.
   Only Project Gutenberg qualifies: its cache/epub/<id>/pg<id>-images.html
   mirrors to pg<id>.txt. Archive.org embeds have no such pattern, so those
   books keep the framed page only. */
export function bookTextUrl(item) {
  const match = /^gutenberg:(\d+)$/.exec(String((item && item.id) || ""));
  return match ? safeReaderUrl(gutenbergText(match[1])) : "";
}

export function readerHref(item) {
  const src = safeReaderUrl(item.readUrl);
  if (!src) return "";
  const params = new URLSearchParams({
    u: src,
    t: item.title || "",
    a: (item.authors || []).join(", "),
    o: item.url || ""
  });
  const text = bookTextUrl(item);
  if (text) params.set("x", text);
  return "/read?" + params.toString();
}

/* Stable identity for a catalogue book, used to remember it for later. */
export function bookKey(item) {
  return String((item && item.id) || (item && item.url) || "");
}

/* Add or remove a book on the "read later" shelf, mutating and returning the
   state's savedBooks array (the shared state-mutation pattern used elsewhere). */
export function toggleSavedBook(state, item) {
  const key = bookKey(item);
  const list = Array.isArray(state.savedBooks) ? state.savedBooks : [];
  if (!key) {
    state.savedBooks = list;
    return state.savedBooks;
  }
  const exists = list.some((entry) => bookKey(entry) === key);
  state.savedBooks = exists
    ? list.filter((entry) => bookKey(entry) !== key)
    : [{ ...item, savedAt: Date.now() }, ...list];
  return state.savedBooks;
}

function normalizeOpenLibrary(doc, language) {
  const ia = Array.isArray(doc.ia) ? String(doc.ia[0] || "") : "";
  // Public-domain scans can be read in the in-site reader with no account;
  // borrowing-library scans would show a login wall, so they stay external.
  const embeddable = doc.ebook_access === "public" && ia ? `https://archive.org/embed/${ia}` : "";
  return {
    id: doc.key,
    title: doc.title || "Untitled",
    authors: Array.isArray(doc.author_name) ? doc.author_name.slice(0, 4) : [],
    coverId: Number(doc.cover_i) || null,
    year: Number(doc.first_publish_year) || null,
    ebookAccess: doc.ebook_access || "",
    hasFulltext: !!doc.has_fulltext,
    subjects: Array.isArray(doc.subject) ? doc.subject.slice(0, 30) : [],
    language: LANG_ISO1[language] || language,
    url: "https://openlibrary.org" + String(doc.key || ""),
    readUrl: embeddable
  };
}

/* Archive mirror identifiers end in the zero-padded Gutenberg number, e.g.
   "siegfriedderheld22209gut" -> 22209 or "georgianpoetry1909484gut" -> 9484,
   which yields a stable reader URL on gutenberg.org. */
function gutenbergId(identifier) {
  const match = /(\d+)gut$/.exec(String(identifier || ""));
  if (!match) return 0;
  const id = Number(match[1].slice(-5));
  return Number.isFinite(id) && id > 0 ? id : 0;
}

function normalizeGutenberg(doc, language) {
  const id = gutenbergId(doc && doc.identifier);
  if (!id) return null;
  const rawCreator = Array.isArray(doc.creator) ? doc.creator : (doc.creator ? [doc.creator] : []);
  const authors = rawCreator
    .map((name) => String(name).replace(/,\s*\d{3,4}(?:-\d{3,4})?\.?$/, "").trim())
    .filter(Boolean)
    .slice(0, 4);
  const rawTitle = Array.isArray(doc.title) ? doc.title[0] : doc.title;
  return {
    id: "gutenberg:" + id,
    title: rawTitle || "Untitled",
    authors,
    coverUrl: gutenbergRealCover(id),
    coverFallback: "",
    coverId: null,
    year: Number(doc.year) || null,
    ebookAccess: "public",
    hasFulltext: true,
    subjects: Array.isArray(doc.subject) ? doc.subject.slice(0, 30) : [],
    language: LANG_ISO1[language] || language,
    url: gutenbergPage(id),
    readUrl: gutenbergRead(id)
  };
}

function isFamousSeed(seed) {
  return seed === GUTENBERG_FAMOUS_SEED;
}

function normalizeFamous([id, title, authors, coverId], language) {
  return {
    id: "gutenberg:" + id,
    title,
    authors,
    coverUrl: coverId ? openLibraryCover(coverId) : gutenbergRealCover(id),
    // Fall back only to a real scanned cover on Gutenberg, never the
    // auto-generated geometric template.
    coverFallback: coverId ? gutenbergRealCover(id) : "",
    coverId: null,
    year: null,
    ebookAccess: "public",
    hasFulltext: true,
    subjects: [],
    language: LANG_ISO1[language] || language,
    url: gutenbergPage(id),
    readUrl: gutenbergRead(id)
  };
}

function normalizeCoverMatchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, " ")
    .trim();
}

function cleanLookupTitle(title) {
  // Drop subtitles after ":" or ";" and trailing edition tags for better matching.
  return String(title || "").split(/[:;]/)[0].replace(/\s*\([^)]*\)\s*/g, " ").trim();
}

// Drop words corrupted by "?" or replacement characters (e.g. "R?tsel", "D?hring")
// so OpenLibrary and Wikipedia queries match the real spelling.
function cleanQueryWords(value, maxWords = 5) {
  return String(value || "")
    .replace(/\([^)]*\)/g, " ")
    .split(/[\s,;:]+/)
    .filter((word) => word && !/[?\uFFFD]/.test(word) && !/^\d{3,4}-\d{0,4}$/.test(word) && !/^\[.*\]$/.test(word))
    .slice(0, maxWords);
}

function primaryAuthorSurname(item) {
  const first = Array.isArray(item && item.authors) && item.authors[0] ? String(item.authors[0]) : "";
  if (!first) return "";
  const cleaned = first.replace(/\[[^\]]*\]/g, "").replace(/\b\d{3,4}(?:-\d{0,4})?\b/g, "").trim();
  const part = cleaned.includes(",") ? cleaned.split(",")[0] : cleaned.split(/\s+/).slice(-1)[0];
  const words = cleanQueryWords(part, 2);
  return words.join(" ").trim();
}

function titleWordsForMatch(value) {
  const STOP = new Set(["der", "die", "das", "ein", "eine", "einen", "einem", "einer", "und", "von", "zu", "in", "im", "auf", "mit", "the", "a", "an", "of", "and", "to", "le", "la", "les", "de", "du", "el", "los", "las", "il", "lo", "gli", "o", "os", "as"]);
  return normalizeCoverMatchText(value)
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/[?\uFFFD]/.test(w));
}

function isGutenbergTemplatePixels(pixels, width, height) {
  // Project Gutenberg's auto-generated cover template has:
  //   1. A solid saturated stripe across the very top edge
  //   2. A pure white top header (~8%..30% height) with small black text
  //   3. A bright saturated flat-colored bottom artwork area (~40%..100%)
  const satAt = (idx) => {
    const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    return { r, g, b, mx, sat: mx > 0 ? (mx - mn) / mx : 0 };
  };
  let topSat = 0;
  for (let x = 0; x < width; x++) {
    const p = satAt(x * 4);
    if (p.sat > 0.45 && p.mx > 80) topSat++;
  }
  const topSatRatio = topSat / width;

  const yWhiteStart = Math.floor(height * 0.08);
  const yWhiteEnd = Math.floor(height * 0.30);
  let whiteCount = 0;
  let whiteTotal = 0;
  for (let y = yWhiteStart; y < yWhiteEnd; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (pixels[idx] > 235 && pixels[idx + 1] > 235 && pixels[idx + 2] > 235) whiteCount++;
      whiteTotal++;
    }
  }
  const whiteRatio = whiteTotal ? whiteCount / whiteTotal : 0;

  const yBotStart = Math.floor(height * 0.40);
  let botSat = 0;
  let botTotal = 0;
  for (let y = yBotStart; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = satAt((y * width + x) * 4);
      if (p.sat > 0.45 && p.mx > 80) botSat++;
      botTotal++;
    }
  }
  const botSatRatio = botTotal ? botSat / botTotal : 0;

  return (topSatRatio >= 0.65 && whiteRatio >= 0.70 && botSatRatio >= 0.70) ||
    (whiteRatio >= 0.80 && botSatRatio >= 0.85);
}

const coverCheckCache = new Map();

async function inspectCoverUrl(url) {
  if (!url || isGeneratedGutenbergCover(url)) return false;
  if (coverCheckCache.has(url)) return coverCheckCache.get(url);

  const task = (async () => {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
    try {
      const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (!response || !response.ok) return false;
      const blob = await response.blob();
      if (!blob || blob.size < 1200) return false;
      if (typeof createImageBitmap !== "function") return true;
      const bitmap = await createImageBitmap(blob);
      try {
        // Reject tiny 1x1 or icon placeholders.
        if (bitmap.width < 40 || bitmap.height < 40) return false;
        const w = 32;
        const h = 48;
        let ctx = null;
        if (typeof OffscreenCanvas !== "undefined") {
          const canvas = new OffscreenCanvas(w, h);
          ctx = canvas.getContext("2d", { willReadFrequently: true });
        } else if (typeof document !== "undefined") {
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          ctx = canvas.getContext("2d", { willReadFrequently: true });
        }
        if (!ctx) return true;
        ctx.drawImage(bitmap, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        return !isGutenbergTemplatePixels(data, w, h);
      } finally {
        if (bitmap && typeof bitmap.close === "function") bitmap.close();
      }
    } catch (error) {
      // Distinguish a hard 404 from a browser CORS block on localhost dev mode.
      if (typeof error === "object" && error && error.name === "TypeError") {
        // On localhost, cross-origin fetch to gutenberg.org fails with TypeError (CORS).
        // Treat CORS-blocked non-Gutenberg URLs as unknown; skip Gutenberg unverified ones.
        return !/gutenberg\.org/i.test(url);
      }
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();

  coverCheckCache.set(url, task);
  return task;
}

async function queryOpenLibraryDocs(query) {
  const params = new URLSearchParams({
    q: query,
    limit: "10",
    fields: "title,author_name,cover_i"
  });
  const data = await fetchWithTimeout(
    "https://openlibrary.org/search.json?" + params,
    undefined,
    6000
  );
  return Array.isArray(data && data.docs) ? data.docs : [];
}

async function findOpenLibraryCovers(item) {
  const fullWords = cleanQueryWords(cleanLookupTitle(item.title), 5);
  const shortWords = cleanQueryWords(cleanLookupTitle(item.title), 3);
  const author = primaryAuthorSurname(item);
  const fullQuery = [...fullWords, author].filter(Boolean).join(" ").trim();
  const shortQuery = [...shortWords, author].filter(Boolean).join(" ").trim();
  if (!fullQuery) return [];

  try {
    // Run the full title query and, for long titles without colons (e.g.
    // "Darwinismus und Sozialismus Der Kampf um das Dasein..."), a shorter
    // 3-word query in parallel so editions catalogued under the short title match.
    const queries = [fullQuery];
    if (shortQuery && shortQuery !== fullQuery) queries.push(shortQuery);
    const results = await Promise.allSettled(queries.map(queryOpenLibraryDocs));
    const docs = [];
    for (const res of results) {
      if (res.status === "fulfilled") docs.push(...res.value);
    }

    const targetTitleWords = titleWordsForMatch(cleanLookupTitle(item.title));
    const shortTargetWords = targetTitleWords.slice(0, 3);
    const targetAuthor = normalizeCoverMatchText(author);
    const scored = [];
    const seen = new Set();
    for (const doc of docs) {
      const coverId = Number(doc && doc.cover_i);
      if (!coverId || coverId <= 0 || seen.has(coverId)) continue;
      const docWords = titleWordsForMatch(cleanLookupTitle(doc.title));
      const overlap = targetTitleWords.length
        ? targetTitleWords.filter((w) => docWords.some((dw) => dw === w || dw.startsWith(w) || w.startsWith(dw))).length
        : 0;
      const shortOverlap = shortTargetWords.length
        ? shortTargetWords.filter((w) => docWords.some((dw) => dw === w || dw.startsWith(w) || w.startsWith(dw))).length
        : 0;
      const ratio = targetTitleWords.length ? overlap / targetTitleWords.length : 0;
      const shortRatio = shortTargetWords.length ? shortOverlap / shortTargetWords.length : 0;
      const docAuthors = Array.isArray(doc.author_name) ? doc.author_name.map(normalizeCoverMatchText) : [];
      const authorMatch = !!(targetAuthor && docAuthors.some((a) => a.includes(targetAuthor) || targetAuthor.includes(a)));
      const firstWord = targetTitleWords[0] || "";
      const firstMatch = firstWord && docWords.some((dw) => dw === firstWord || dw.startsWith(firstWord));
      const strongMatch = ratio >= 0.5 || (authorMatch && (firstMatch || shortRatio >= 0.66));
      if (!strongMatch) continue;
      seen.add(coverId);
      scored.push({
        url: `https://covers.openlibrary.org/b/id/${coverId}-M.jpg`,
        score: ratio * 10 + shortRatio * 4 + (authorMatch ? 6 : 0) + (firstMatch ? 2 : 0)
      });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 6).map((entry) => entry.url);
  } catch (error) {
    return [];
  }
}

async function findArchiveCover(item) {
  const shortTitle = cleanQueryWords(cleanLookupTitle(item.title), 4).join(" ").trim();
  const author = primaryAuthorSurname(item);
  if (!shortTitle || shortTitle.length < 3) return "";
  try {
    // Search Internet Archive texts for non-Gutenberg scanned editions (e.g.
    // Google Books scans "bub_gb_*"), skipping "*gut" items which carry PG templates.
    const authorClause = author ? ` AND creator:(${author})` : "";
    const params = new URLSearchParams({
      q: `title:("${shortTitle}")${authorClause} AND mediatype:texts NOT identifier:*gut`,
      rows: "5",
      output: "json"
    });
    params.append("fl[]", "identifier");
    params.append("fl[]", "title");
    const data = await fetchWithTimeout(IA_SEARCH_URL + "?" + params, undefined, 5500);
    const docs = Array.isArray(data && data.response && data.response.docs) ? data.response.docs : [];
    const targetWords = titleWordsForMatch(shortTitle);
    const match = docs.find((doc) => {
      const id = String((doc && doc.identifier) || "");
      if (!id || /gut$/i.test(id)) return false;
      const docWords = titleWordsForMatch(Array.isArray(doc.title) ? doc.title[0] : doc.title);
      if (!targetWords.length) return false;
      const overlap = targetWords.filter((w) => docWords.some((dw) => dw === w || dw.startsWith(w))).length;
      return overlap >= Math.min(2, targetWords.length);
    });
    return match ? `https://archive.org/services/img/${encodeURIComponent(match.identifier)}` : "";
  } catch (error) {
    return "";
  }
}

async function findWikipediaCover(item) {
  const titleWords = cleanQueryWords(cleanLookupTitle(item.title), 4);
  const author = primaryAuthorSurname(item);
  const query = [...titleWords, author].filter(Boolean).join(" ").trim();
  if (!query) return "";
  const lang = /^[a-z]{2}$/.test(item.language || "") ? item.language : "en";
  try {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      generator: "search",
      gsrsearch: query,
      gsrlimit: "3",
      prop: "pageimages",
      piprop: "thumbnail",
      pithumbsize: "400"
    });
    const data = await fetchWithTimeout(
      `https://${lang}.wikipedia.org/w/api.php?` + params,
      undefined,
      5000
    );
    const pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : [];
    const targetTitleWords = titleWordsForMatch(cleanLookupTitle(item.title));
    const sorted = pages
      .filter((p) => p && p.thumbnail && p.thumbnail.source && !/\.svg(?:[?#]|$)/i.test(p.thumbnail.source))
      .sort((a, b) => (a.index || 99) - (b.index || 99));
    for (const page of sorted) {
      const pageWords = titleWordsForMatch(page.title);
      const overlap = targetTitleWords.filter((w) => pageWords.some((pw) => pw === w || pw.startsWith(w))).length;
      if (overlap >= 1 && (targetTitleWords.length <= 2 || overlap >= Math.ceil(targetTitleWords.length * 0.5))) {
        return page.thumbnail.source;
      }
    }
    return "";
  } catch (error) {
    return "";
  }
}

let activeCoverTasks = 0;
const coverWaitQueue = [];
function runCoverLimited(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeCoverTasks++;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activeCoverTasks--;
          const next = coverWaitQueue.shift();
          if (next) next();
        });
    };
    if (activeCoverTasks < MAX_CONCURRENT_COVER_TASKS) start();
    else coverWaitQueue.push(start);
  });
}

function realCoverCacheKey(item) {
  return cacheKey([REAL_COVER_CACHE_PREFIX, bookKey(item) || item.title]);
}

export function getCachedRealCover(item) {
  if (!item) return null;
  return getCached(realCoverCacheKey(item));
}

const inFlightCoverResolutions = new Map();

/**
 * Resolve a genuine, non-template cover thumbnail for a book as quickly as possible.
 * Checks initial candidates, rejects Project Gutenberg's auto-generated geometric
 * covers by pixel fingerprint, then searches OpenLibrary and Wikipedia in parallel.
 */
export function resolveRealBookCover(item) {
  if (!item) return Promise.resolve("");
  const key = realCoverCacheKey(item);
  const cached = getCached(key);
  if (cached !== null) return Promise.resolve(cached);
  if (inFlightCoverResolutions.has(key)) return inFlightCoverResolutions.get(key);

  const task = runCoverLimited(async () => {
    const initialCandidates = [];
    const pushUnique = (u) => {
      const s = String(u || "").trim();
      if (s && !isGeneratedGutenbergCover(s) && !initialCandidates.includes(s)) {
        initialCandidates.push(s);
      }
    };
    pushUnique(item.coverUrl);
    if (item.coverId) pushUnique(`https://covers.openlibrary.org/b/id/${item.coverId}-M.jpg`);
    pushUnique(item.coverFallback);
    const realGutenberg = realGutenbergCoverFor(item);
    if (realGutenberg) pushUnique(realGutenberg);

    // 1. Validate the book's own candidate URL(s) in parallel for speed.
    if (initialCandidates.length) {
      const checks = await Promise.all(initialCandidates.map((u) => inspectCoverUrl(u).then((ok) => (ok ? u : ""))));
      const hit = checks.find(Boolean);
      if (hit) {
        setCached(key, hit);
        return hit;
      }
    }

    // 2. Nothing valid locally — search OpenLibrary, Wikipedia, and Internet Archive in parallel.
    const [olResult, wikiResult, iaResult] = await Promise.allSettled([
      findOpenLibraryCovers(item),
      findWikipediaCover(item),
      findArchiveCover(item)
    ]);
    const olUrls = olResult.status === "fulfilled" ? olResult.value : [];
    const wikiUrl = wikiResult.status === "fulfilled" ? wikiResult.value : "";
    const iaUrl = iaResult.status === "fulfilled" ? iaResult.value : "";

    // Test all OpenLibrary cover candidates in parallel so we skip any imported
    // Gutenberg template (e.g. cover_i 15727910) and pick a real scan (e.g. 1758160).
    if (olUrls.length) {
      const olChecks = await Promise.all(olUrls.map((u) => inspectCoverUrl(u).then((ok) => (ok ? u : ""))));
      const olHit = olChecks.find(Boolean);
      if (olHit) {
        setCached(key, olHit);
        return olHit;
      }
    }

    if (wikiUrl && (await inspectCoverUrl(wikiUrl))) {
      setCached(key, wikiUrl);
      return wikiUrl;
    }

    // Internet Archive non-Gutenberg editions (e.g. Google Books scans) load
    // directly in <img> without CORS inspection since *gut items were excluded.
    if (iaUrl) {
      setCached(key, iaUrl);
      return iaUrl;
    }

    // Confirmed miss: cache so we don't repeat network requests on every render.
    setCached(key, "");
    return "";
  }).finally(() => {
    inFlightCoverResolutions.delete(key);
  });

  inFlightCoverResolutions.set(key, task);
  return task;
}

/** Backwards-compatible single-source lookup helper. */
export async function lookupOpenLibraryCover(item) {
  return resolveRealBookCover(item);
}

// Shuffle the classics and take a handful, so reopening the tab shows a fresh
// arrangement while still guaranteeing recognisable titles near the top.
function famousItems(language) {
  const list = FAMOUS_BOOKS[language] || [];
  const items = list.map((entry) => normalizeFamous(entry, language));
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items.slice(0, FAMOUS_PER_LOAD);
}

async function fetchJson(url, signal) {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error && error.name === "AbortError") throw error;
    throw new Error("Network error contacting the book catalog. Retry.");
  }
  if (!response.ok) throw new Error("Book catalog returned HTTP " + response.status + ". Retry.");
  try {
    return await response.json();
  } catch (error) {
    throw new Error("Book catalog returned an unreadable response.");
  }
}

async function fetchWithTimeout(url, signal, timeoutMs) {
  if (typeof AbortController === "undefined") return fetchJson(url, signal);
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    return await fetchJson(url, controller.signal);
  } catch (error) {
    // A stall must surface as a normal error (with Retry); only a real abort
    // from the caller should stay silent.
    if (timedOut && !(signal && signal.aborted)) {
      throw new Error("The book catalog took too long to respond. Retry.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", forwardAbort);
  }
}

async function fetchOpenLibraryPage(seed, cursor, language, freeOnly, signal) {
  const page = cursor && cursor.page ? cursor.page : 1;
  const params = new URLSearchParams({
    q: `subject:${seed}`,
    page: String(page),
    limit: String(PAGE_SIZE),
    fields: FIELDS
  });
  if (freeOnly) {
    // Restrict to works with a public-domain scan so every result is free to
    // read without an account.
    params.set("has_fulltext", "true");
    params.set("public_scan_b", "true");
  }
  const requestKey = cacheKey(["openlibrary", seed, freeOnly ? "free" : "all", page]);
  const cached = getCached(requestKey);
  if (cached) return cached;
  const data = await fetchWithTimeout("https://openlibrary.org/search.json?" + params, signal, REQUEST_TIMEOUT_MS);
  const result = {
    items: (data.docs || []).map((doc) => normalizeOpenLibrary(doc, language)),
    nextCursor: page * PAGE_SIZE < (Number(data.numFound) || 0) ? { page: page + 1 } : null
  };
  setCached(requestKey, result);
  return result;
}

// Gutenberg pages are fetched fresh (no cache) so every reload shows new books.
async function fetchGutenbergPage(seed, cursor, language, signal) {
  const config = GUTENBERG_IA[language];
  if (!config) return { items: [], nextCursor: null };
  const page = cursor && cursor.page ? cursor.page : seedStartPage(seed, language);
  const params = new URLSearchParams({
    q: `collection:(gutenberg) AND language:(${config.marc})`,
    rows: String(PAGE_SIZE),
    page: String(page),
    output: "json"
  });
  IA_FIELDS.forEach((field) => params.append("fl[]", field));
  const data = await fetchWithTimeout(IA_SEARCH_URL + "?" + params, signal, REQUEST_TIMEOUT_MS);
  if (!data || !data.response) throw new Error("Book catalog returned an unreadable response.");
  const response = data.response;
  const items = (response.docs || []).map((doc) => normalizeGutenberg(doc, language)).filter(Boolean);
  const numFound = Number(response.numFound) || 0;
  const hasMore = page * PAGE_SIZE < numFound && page < IA_MAX_PAGE;
  return { items, nextCursor: hasMore ? { page: page + 1 } : null };
}

export async function fetchBookPage(seed, cursor, language, freeOnly, signal) {
  // The famous seed is answered from the curated list with no network call, so
  // the well-known titles appear immediately; the rotating catalogue page then
  // fills the rest of the feed.
  if (usesGutenberg(language) && isFamousSeed(seed)) {
    return { items: famousItems(language), nextCursor: null };
  }
  if (!isGutenbergSeed(seed) || !usesGutenberg(language)) {
    return fetchOpenLibraryPage(seed, cursor, language, freeOnly, signal);
  }
  try {
    return await fetchGutenbergPage(seed, cursor, language, signal);
  } catch (error) {
    if (signal && signal.aborted) throw error;
    // The Archive is momentarily unreachable — fall back to the OpenLibrary
    // catalogue so the feed still fills; a total outage surfaces through the
    // existing Retry state.
    const subjects = bookSubjects(language);
    return fetchOpenLibraryPage(subjects[0] || "fiction", cursor, language, freeOnly, signal);
  }
}
