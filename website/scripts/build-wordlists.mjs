// build-wordlists.mjs - generates public/data/words.<lang>.json (most common words, frequency order)
// Source: hermitdave/FrequencyWords (OpenSubtitles 2018). Content licence: CC-BY-SA-4.0 (attribution required).
// German validation: enz/german-wordlist (inflected forms) + igerman98 Hunspell dictionary
// (proper-noun detection & filtering English/foreign subtitle leaks).
// Filters out meaningless hesitation/filler sounds (e.g. "äh", "ähm", "hm"), OCR glitches,
// abbreviations, proper-name-only entries, and foreign words while preserving genuine
// target-language vocabulary.
import { writeFile, mkdir } from "node:fs/promises";

const SOURCES = {
  es: "es", en: "en", fr: "fr", de: "de", it: "it",
  pt: "pt", ru: "ru", ko: "ko", ar: "ar", zh: "zh_cn"
}; // ja has no list upstream
const TOP = 5000;
const BASE = "https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018";
const GERMAN_WORDLIST_URL = "https://raw.githubusercontent.com/enz/german-wordlist/main/words";
const GERMAN_HUNSPELL_URL = "https://raw.githubusercontent.com/wooorm/dictionaries/main/dictionaries/de/index.dic";

const SCRIPT_RE = {
  ru: /^[\u0400-\u04FF]+$/,
  ar: /^[\u0600-\u06FF]+$/,
  ko: /^[\uAC00-\uD7AF]+$/,
  zh: /^[\u3400-\u9FFF]+$/
};

const SINGLE_LETTER_ALLOWED = {
  en: new Set(["a", "i"]),
  es: new Set(["y", "o", "a", "u", "e"]),
  fr: new Set(["à", "y", "a"]),
  it: new Set(["e", "a", "o", "i", "è"]),
  pt: new Set(["e", "a", "o", "é"]),
  de: new Set([])
};

// Colloquial German words/contractions missing from enz/german-wordlist.
const DE_ALLOWLIST = new Set([
  "gibts", "gehts", "nen", "nem", "ner", "rausfinden", "hierbleiben"
]);

// Genuine German words that are absent as roots in igerman98 (inflected forms or
// well-established German words) or flagged /S-only despite being normal words.
const DE_IG98_ALLOW = new Set([
  "war", "will", "allen", "bring", "hole", "leg", "red", "rate", "find",
  "drum", "tests", "details", "bravo", "amen", "vampire", "gib", "uni", "cola"
]);

// Genuine target-language words that happen to share spelling with a much
// higher-frequency English word (exempt from the English-leak ratio filter).
const HOMOGRAPH_ALLOW = {
  de: new Set(["see", "last", "hell", "all", "still", "bad", "front", "mine", "half", "such", "find", "start", "real"]),
  es: new Set(["come", "comes", "use", "once", "as"]),
  fr: new Set(["but", "lot", "or", "an", "four", "trouble"]),
  it: new Set(["chance"]),
  pt: new Set(["come", "use", "face"])
};

// Universal meaningless subtitle noise, hesitation sounds, abbreviations, and OCR fragments.
const UNIVERSAL_NOISE = new Set([
  "uh", "uhh", "uhm", "um", "erm", "hm", "hmm", "mhm", "mm", "mmm", "mm-hm", "mm-hmm", "mmm-hmm",
  "oh", "ohh", "ah", "ahh", "aah", "eh", "ooh", "whoa", "woah", "wow", "woo", "yay",
  "shh", "pst", "ugh", "argh", "hmph", "hmpf", "mph", "pff", "tsk",
  "bla", "blah", "blabla", "chffffff", "oops", "ups",
  "yep", "yup", "nope", "yeah", "yea", "yah",
  "sdh", "srt", "fbi", "cia", "dna", "tv", "sms",
  "mr", "mrs", "ms", "dr", "sr", "st", "lt", "ls", "lf", "ln", "dl", "mn",
  "km", "kg", "cm", "pm", "lls", "pt-pt"
]);

// Per-language meaningless fillers, non-word interjections, OCR glitches, or abbreviations.
// Kept per-language so genuine grammar words (e.g. Spanish "he"/"ha", Italian "ho"/"ha") stay intact.
const LANG_NOISE = {
  de: new Set([
    "äh", "ähm", "öh", "öhm", "hä", "hm", "hmm", "mhm",
    "ha", "he", "hi", "ho", "hu", "ey", "hey", "na", "ne", "nö", "nee",
    "tja", "aha", "au", "aua", "oje", "ohje", "bäh", "huch", "hoppla",
    "ok", "okay", "oki", "la", "yo", "oy", "ay", "zack", "klack", "plop", "plopp",
    "peng", "bumm", "rums", "plumps", "krach"
  ]),
  es: new Set(["ud", "ed", "ee", "ja", "jo", "ho", "ei", "ey", "ha", "ok", "ia", "io", "ok"]),
  fr: new Set(["ha", "ho", "hé", "ii", "ie", "ia", "ed", "ya", "yo", "jo", "bo", "el", "oû", "ok", "ll"]),
  it: new Set(["ii", "ie", "ia", "yo", "jo", "na", "bo", "mo", "el", "ok", "ll"]),
  pt: new Set(["ha", "hã", "ed", "el", "mo", "ma", "bo", "ja", "al", "ok"]),
  en: new Set(["don", "ll", "ve", "re", "ii", "fu", "ew", "aw", "ow", "ok", "al", "ed", "da", "jo", "el", "le", "ln", "oi", "li", "bo", "mo", "mi", "di", "en", "et", "lo", "ay", "si", "un"])
};

// Foreign words, titles, and common subtitle character/place names that leak into German subtitles.
const NON_TARGET_DE = new Set([
  "sir", "miss", "dad", "daddy", "mom", "mommy", "mum", "bye", "lady", "lord", "duke",
  "monsieur", "madame", "madam", "mister", "master", "reverend", "gentleman", "gentlemen",
  "captain", "sergeant", "colonel", "commander", "darling", "cop", "cops",
  "city", "county", "avenue", "beach", "lake", "college", "motel", "cowboy",
  "thanksgiving", "halloween", "baseball", "football", "whiskey", "scotch", "pardon",
  "aliens", "loser", "freak", "superman", "manhattan", "virginia", "jersey", "rom",
  "bob", "dan", "sam", "frank", "henry", "bill", "robert", "roger", "louis", "tim",
  "oliver", "albert", "klaus", "jean", "hans", "oscar", "colt", "kurt", "gloria",
  "michel", "ford", "yang", "pablo", "lee", "ken", "han", "jen", "nick", "laura",
  "kate", "ross", "jonathan", "penny", "karen", "rick", "molly", "earl", "donna",
  "holmes", "walker", "nelson", "parker", "grant", "ethan", "steven", "walt",
  "juan", "blake", "stuart", "fox", "ellen", "tara", "wade", "luke", "maya", "ally",
  "greg", "chad", "fred", "tony", "mark", "jack", "john", "paul", "mary", "lisa",
  "anna", "tom", "ben", "joe", "jim", "mike", "pete", "max", "alex", "chris", "steve",
  "dave", "adam", "matt", "ryan", "bobby", "harry", "george", "charles", "charlie",
  "david", "michael", "peter", "thomas", "sarah", "emma", "julia", "sophie", "alice",
  "claire", "lucy", "grace", "rachel", "hannah", "helen", "nancy", "linda", "susan",
  "carol", "diane", "julie", "kelly", "megan", "jessica", "jennifer", "amanda", "nicole",
  "paris", "london", "berlin", "york", "texas", "florida", "chicago", "boston", "miami",
  "seattle", "vegas", "tokio", "moskau", "wien", "münchen", "hamburg", "köln",
  "van", "ais", "re", "don", "turner", "hall", "queen"
]);

const clean = (w, lang) => {
  w = w.normalize("NFC").toLowerCase().trim();
  if (!w || /[0-9_@#$%&*+=<>\/\\|~^`[\]{}()"“”«»…!?¿¡.,;:]/.test(w)) return null;
  if (/^['’\-]|['’\-]$/.test(w)) return null;
  if (UNIVERSAL_NOISE.has(w)) return null;
  if (LANG_NOISE[lang] && LANG_NOISE[lang].has(w)) return null;
  // Drop stretched subtitle vocalizations like "mmm", "aaaah", "chffffff".
  if (/(.)\1\1/.test(w)) return null;

  if (SCRIPT_RE[lang]) {
    if (!SCRIPT_RE[lang].test(w)) return null;
    if (lang !== "zh" && [...w].length < 2) return null;
    return w;
  }

  const allowedSingle = SINGLE_LETTER_ALLOWED[lang];
  if ([...w].length < 2 && !(allowedSingle && allowedSingle.has(w))) return null;
  if (lang === "de" && /['’]/.test(w)) return null;
  return w;
};

async function fetchFreqEntries(folder) {
  const res = await fetch(`${BASE}/${folder}/${folder}_50k.txt`);
  if (!res.ok) throw new Error(`${folder} HTTP ${res.status}`);
  const entries = [];
  const counts = new Map();
  let total = 0;
  for (const line of (await res.text()).split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    const raw = (parts[0] || "").normalize("NFC").toLowerCase();
    const count = Number(parts[1]) || 0;
    if (!raw || !count) continue;
    entries.push({ raw, count });
    counts.set(raw, (counts.get(raw) || 0) + count);
    total += count;
  }
  return { entries, counts, total };
}

async function fetchGermanDict() {
  const res = await fetch(GERMAN_WORDLIST_URL);
  if (!res.ok) throw new Error(`german-wordlist HTTP ${res.status}`);
  const dict = new Set();
  for (const line of (await res.text()).split(/\r?\n/)) {
    const w = line.trim().normalize("NFC").toLowerCase();
    if (w) dict.add(w);
  }
  return dict;
}

async function fetchGermanHunspell() {
  const res = await fetch(GERMAN_HUNSPELL_URL);
  if (!res.ok) throw new Error(`de hunspell HTTP ${res.status}`);
  const byRoot = new Map();
  for (const line of (await res.text()).split(/\r?\n/).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [word, flags = ""] = trimmed.split("/");
    if (!word) continue;
    const norm = word.normalize("NFC");
    const lo = norm.toLowerCase();
    const isCap = norm[0] !== lo[0];
    if (!byRoot.has(lo)) byRoot.set(lo, []);
    byRoot.get(lo).push({ isCap, flags });
  }
  const properOnly = new Set();
  for (const [lo, entries] of byRoot) {
    if (entries.every((e) => e.isCap && /^[SE]*$/.test(e.flags))) {
      properOnly.add(lo);
    }
  }
  return { roots: new Set(byRoot.keys()), properOnly };
}

await mkdir("public/data", { recursive: true });

// Load English frequency stats + German dictionaries first to detect leaks & proper names.
const [enData, germanDict, germanHunspell] = await Promise.all([
  fetchFreqEntries(SOURCES.en),
  fetchGermanDict(),
  fetchGermanHunspell()
]);
const enTop = new Set();
for (const { raw } of enData.entries) {
  const w = clean(raw, "en");
  if (w && !enTop.has(w)) {
    enTop.add(w);
    if (enTop.size >= TOP) break;
  }
}
const enRateOf = (w) => (enData.counts.get(w) || 0) / enData.total;

const isEnglishLeak = (w, lang, langRate) => {
  if (lang === "en" || SCRIPT_RE[lang]) return false;
  if (!enTop.has(w)) return false;
  if (HOMOGRAPH_ALLOW[lang] && HOMOGRAPH_ALLOW[lang].has(w)) return false;
  if (lang === "de" && !germanHunspell.roots.has(w) && !DE_IG98_ALLOW.has(w)) return true;
  return enRateOf(w) / (langRate || 1e-12) > 12;
};

for (const [lang, folder] of Object.entries(SOURCES)) {
  const data = lang === "en" ? enData : await fetchFreqEntries(folder);
  const seen = new Set();
  const out = [];
  let dropped = 0;

  for (const { raw, count } of data.entries) {
    const w = clean(raw, lang);
    if (!w || seen.has(w)) continue;
    const langRate = (data.counts.get(raw) || count) / data.total;

    if (lang === "de") {
      if (NON_TARGET_DE.has(w)) {
        dropped++;
        continue;
      }
      if (!germanDict.has(w) && !DE_ALLOWLIST.has(w)) {
        dropped++;
        continue;
      }
      if (germanHunspell.properOnly.has(w) && !DE_IG98_ALLOW.has(w)) {
        dropped++;
        continue;
      }
    }
    if (isEnglishLeak(w, lang, langRate)) {
      dropped++;
      continue;
    }

    seen.add(w);
    out.push(w);
    if (out.length >= TOP) break;
  }

  await writeFile(`public/data/words.${lang}.json`, JSON.stringify(out));
  console.log(`${lang}: ${out.length} words (filtered ${dropped} foreign/non-dictionary tokens)`);
}
