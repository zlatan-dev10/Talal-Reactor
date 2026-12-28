import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));
const extDictCore = readFileSync(path.join(rootDir, "extension", "lib", "dictionary-core.js"), "utf8");
const webDictCore = readFileSync(path.join(rootDir, "website", "src", "lib", "dictionary-core.js"), "utf8");
const commonSource = readFileSync(path.join(rootDir, "extension", "lib", "common.js"), "utf8");

test("extension and website dictionary-core.js stay identical", () => {
  assert.equal(extDictCore, webDictCore);
});

test("TTLCache in dictionary-core does not cache offline/error hover results", async () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const writes = [];
  let attempts = 0;
  const core = ctx.TLRDictCore.create({
    fetchJson: async () => {
      attempts++;
      if (attempts <= 2) throw new Error("network down");
      return { sentences: [{ trans: "منزل" }] };
    },
    fetchText: async () => { throw new Error("network down"); },
    cache: {
      get: async () => null,
      set: async (k, v) => { writes.push({ k, v }); }
    },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const first = await core.hover("Haus", "de", "ar");
  assert.equal(first.status, "offline");
  assert.equal(writes.length, 0, "offline hover result must not be written to cache");
});

test("dictionary-core maps zh to zh-CN and strips bidi markers in google requests", async () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const requestedUrls = [];
  const core = ctx.TLRDictCore.create({
    fetchJson: async (url) => {
      requestedUrls.push(url);
      if (url.includes("translate.googleapis.com")) {
        return { sentences: [{ trans: "\u200E你好\u200F" }] };
      }
      throw new Error("not found");
    },
    fetchText: async () => { throw new Error("not found"); },
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const res = await core.hover("hello", "en", "zh");
  const googleUrl = requestedUrls.find((u) => u.includes("translate.googleapis.com"));
  assert.ok(googleUrl);
  assert.match(googleUrl, /tl=zh-CN/);
  assert.equal(res.translations[0].text, "你好");
});

test("parseTatoebaExamples never leaks unrelated third-language translations", () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const core = ctx.TLRDictCore.create({
    fetchJson: async () => ({}),
    fetchText: async () => "",
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const parsed = core._utils.parseTatoebaExamples(
    {
      results: [
        {
          id: 42,
          text: "Das Haus ist groß.",
          translations: [[{ lang: "tur", text: "Ev büyük." }]]
        }
      ]
    },
    "Haus",
    "ar"
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].translation, null);
  assert.equal(parsed[0].translationAuto, true);
});

test("common.js localizeGloss translates examples using result.lang, not gloss language", async () => {
  const calls = [];
  const ctx = vm.createContext({
    chrome: {
      permissions: { contains: async () => true },
      runtime: { getURL: (f) => f }
    },
    fetch: async (url) => {
      const u = new URL(url);
      calls.push({ sl: u.searchParams.get("sl"), tl: u.searchParams.get("tl"), q: u.searchParams.get("q") });
      return {
        ok: true,
        status: 200,
        json: async () => [[["tr:" + u.searchParams.get("q"), "", null, null, 1]], null, u.searchParams.get("sl")]
      };
    },
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    URL
  });
  vm.runInContext(commonSource, ctx, { filename: "extension/lib/common.js" });

  const localized = await ctx.TLR.dict.localizeGloss(
    {
      term: "Haus",
      lang: "de",
      translation: "house",
      translationLanguage: "en",
      examples: [{ src: "Das Haus ist groß.", tr: "" }]
    },
    { nativeLang: "ar", dictionaryProvider: "wiktionary" }
  );

  const exampleCall = calls.find((c) => c.q && c.q.includes("Das Haus ist groß."));
  assert.ok(exampleCall, "example sentence should be translated");
  assert.equal(exampleCall.sl, "de");
  assert.equal(exampleCall.tl, "ar");
  assert.equal(localized.examples[0].tr, "tr:Das Haus ist groß.");

  // Even when gloss language equals nativeLang (en -> en), German examples must translate de -> en.
  calls.length = 0;
  const localizedEn = await ctx.TLR.dict.localizeGloss(
    {
      term: "Haus",
      lang: "de",
      translation: "house",
      translationLanguage: "en",
      examples: [{ src: "Das Haus ist groß.", tr: "" }]
    },
    { nativeLang: "en", dictionaryProvider: "wiktionary" }
  );
  const enExampleCall = calls.find((c) => c.q && c.q.includes("Das Haus ist groß."));
  assert.ok(enExampleCall);
  assert.equal(enExampleCall.sl, "de");
  assert.equal(enExampleCall.tl, "en");
  assert.equal(localizedEn.examples[0].tr, "tr:Das Haus ist groß.");
});

test("website dictionary.js rejects MyMemory quota warnings and prefers Google in lookup", () => {
  const webDictSource = readFileSync(path.join(rootDir, "website", "src", "lib", "dictionary.js"), "utf8");
  assert.match(webDictSource, /MYMEMORY WARNING:/);
  assert.match(webDictSource, /responseStatus\)\s*===\s*429/);
  assert.match(webDictSource, /name:\s*"Google Translate",\s*url:\s*"https:\/\/translate\.google\.com\/"/);
});

test("full() preserves German capitalization for Wiktionary and FreeDictionaryAPI with lowercase fallback", async () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const urls = [];
  const core = ctx.TLRDictCore.create({
    fetchJson: async (url) => {
      urls.push(url);
      if (url.includes("/page/definition/Haus")) {
        return { de: [{ language: "German", partOfSpeech: "Noun", definitions: [{ definition: "house" }] }] };
      }
      if (url.includes("/api/v1/entries/de/Haus")) {
        return { entries: [{ language: { code: "de" }, partOfSpeech: "noun", senses: [{ definition: "house" }] }] };
      }
      if (url.includes("/page/definition/haus")) {
        return { de: [{ language: "German", partOfSpeech: "Verb", definitions: [{ definition: "singular imperative of hausen" }] }] };
      }
      if (url.includes("/page/definition/Gehen")) {
        throw new Error("HTTP 404");
      }
      if (url.includes("/page/definition/gehen")) {
        return { de: [{ language: "German", partOfSpeech: "Verb", definitions: [{ definition: "to go" }] }] };
      }
      if (url.includes("translate.googleapis.com")) {
        return { sentences: [{ trans: "منزل" }] };
      }
      throw new Error("not found");
    },
    fetchText: async () => { throw new Error("not found"); },
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async (texts) => ({ translations: texts.map((t) => "ar:" + t) }),
    settings: {}
  });

  const haus = await core.full("Haus", "de", "ar");
  assert.equal(haus.groups[0].pos, "Noun");
  assert.match(haus.groups[0].definitions[0].text, /house/i);
  assert.ok(urls.some((u) => u.includes("/page/definition/Haus")));
  assert.ok(!urls.some((u) => u.includes("/page/definition/haus")));

  const gehen = await core.full("Gehen", "de", "ar");
  assert.equal(gehen.groups[0].pos, "Verb");
  assert.match(gehen.groups[0].definitions[0].text, /to go/i);

  // HTTP 429 on capitalized "Haus" must NOT fall back to lowercase "haus" (wrong verb sense).
  const rateUrls = [];
  const rateCore = ctx.TLRDictCore.create({
    fetchJson: async (url) => {
      rateUrls.push(url);
      if (url.includes("/page/definition/Haus")) throw new Error("HTTP 429");
      if (url.includes("/page/definition/haus")) {
        return { de: [{ language: "German", partOfSpeech: "Verb", definitions: [{ definition: "singular imperative of hausen" }] }] };
      }
      if (url.includes("translate.googleapis.com")) return { sentences: [{ trans: "منزل" }] };
      throw new Error("not found");
    },
    fetchText: async () => { throw new Error("not found"); },
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async (texts) => ({ translations: texts.map((t) => "ar:" + t) }),
    settings: {}
  });
  const rateHaus = await rateCore.full("Haus", "de", "ar");
  assert.equal(rateHaus.groups.length, 0);
  assert.ok(!rateUrls.some((u) => u.includes("/page/definition/haus")));
});

test("extractGoogleTranslations drops non-target-script leaks for Arabic", () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const core = ctx.TLRDictCore.create({
    fetchJson: async () => ({}),
    fetchText: async () => "",
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const res = core._utils.extractGoogleTranslations(
    {
      sentences: [{ trans: "شارع" }],
      alternative_translations: [
        {
          alternative: [
            { word_postproc: "شارع" },
            { word_postproc: "street" },
            { word_postproc: "الطريق" }
          ]
        }
      ]
    },
    "straße",
    "ar"
  );
  const texts = Array.from(res, (r) => r.text);
  assert.deepEqual(texts, ["شارع", "الطريق"]);
});

test("hover() uses POS-guided English dictionary pivot and omits noisy raw dt=t guesses", async () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const core = ctx.TLRDictCore.create({
    fetchJson: async (url) => {
      if (url.includes("sl=de&tl=ar")) {
        // No dt=bd dict; noisy raw guesses like WHO for German "wer".
        return {
          sentences: [{ trans: "من" }],
          alternative_translations: [{ alternative: [{ word_postproc: "من" }, { word_postproc: "منظمة الصحة العالمية" }] }]
        };
      }
      if (url.includes("sl=de&tl=en")) {
        return {
          dict: [{ pos: "pronoun", terms: ["who", "anyone"], entry: [{ score: 0.9 }, { score: 0.6 }] }]
        };
      }
      if (url.includes("sl=en&tl=ar")) {
        return [[["من\nأي شخص", "who\nanyone", null, null, 1]], null, "en"];
      }
      throw new Error("not found");
    },
    fetchText: async () => { throw new Error("not found"); },
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const wer = await core.hover("wer", "de", "ar");
  assert.equal(wer.source, "google-en-dictionary");
  const texts = Array.from(wer.translations, (t) => t.text);
  assert.deepEqual(texts, ["من", "أي شخص"]);
  assert.ok(!texts.includes("منظمة الصحة العالمية"));
});

test("hover() drops ultra-rare pivot senses and preserves direct German participle translations", async () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const core = ctx.TLRDictCore.create({
    fetchJson: async (url) => {
      // 1. gegeben (participle tagged adjective): should prefer direct de->ar ("منح"), never "واقعي".
      if (url.includes("sl=de&tl=ar") && url.includes("gegeben")) {
        return {
          sentences: [{ trans: "منح" }],
          alternative_translations: [{ alternative: [{ word_postproc: "منح" }, { word_postproc: "معين" }] }]
        };
      }
      if (url.includes("sl=de&tl=en") && url.includes("gegeben")) {
        return {
          dict: [{ pos: "adjective", base_form: "gegeben", terms: ["given", "factual"], entry: [{ score: 0.185 }, { score: 0.000005 }] }]
        };
      }
      // 2. gesagt (wrong umlaut base_form "gesägt"): should prefer direct de->ar ("قال"), never "مسنن".
      if (url.includes("sl=de&tl=ar") && url.includes("gesagt")) {
        return {
          sentences: [{ trans: "قال" }],
          alternative_translations: [{ alternative: [{ word_postproc: "قال" }, { word_postproc: "- قال" }] }]
        };
      }
      if (url.includes("sl=de&tl=en") && url.includes("gesagt")) {
        return {
          dict: [{ pos: "adjective", base_form: "gesägt", terms: ["serrated"], entry: [{ score: 0.01 }] }]
        };
      }
      // 3. schlüssel (rare secondary sense "wrench" 0.0228 vs "key" 0.5028): drop "wrench".
      if (url.includes("sl=de&tl=ar") && url.includes("schl%C3%BCssel")) {
        return { sentences: [{ trans: "مفتاح" }] };
      }
      if (url.includes("sl=de&tl=en") && url.includes("schl%C3%BCssel")) {
        return {
          dict: [{ pos: "noun", base_form: "Schlüssel", terms: ["key", "wrench", "code"], entry: [{ score: 0.5028 }, { score: 0.0228 }, { score: 0.0094 }] }]
        };
      }
      if (url.includes("sl=en&tl=ar")) {
        return [[["المفتاح", "the key", null, null, 1]], null, "en"];
      }
      throw new Error("not found");
    },
    fetchText: async () => { throw new Error("not found"); },
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const gegeben = await core.hover("gegeben", "de", "ar");
  assert.equal(gegeben.translations[0].text, "منح");
  assert.ok(!Array.from(gegeben.translations, (t) => t.text).includes("واقعي"));

  const gesagt = await core.hover("gesagt", "de", "ar");
  assert.deepEqual(Array.from(gesagt.translations, (t) => t.text), ["قال"]);

  const schluessel = await core.hover("schlüssel", "de", "ar");
  assert.deepEqual(Array.from(schluessel.translations, (t) => t.text), ["المفتاح"]);

  // Short German imperative "red" (from "reden") must still use the English pivot
  // rather than raw de->ar (which confuses it with English color "red").
  const redCore = ctx.TLRDictCore.create({
    fetchJson: async (url) => {
      if (url.includes("sl=de&tl=ar")) return { sentences: [{ trans: "أحمر" }] };
      if (url.includes("sl=de&tl=en")) {
        return { dict: [{ pos: "verb", base_form: "reden", terms: ["talk"], entry: [{ score: 0.4 }] }] };
      }
      if (url.includes("sl=en&tl=ar")) return [[["للتحدث", "to talk", null, null, 1]], null, "en"];
      throw new Error("not found");
    },
    fetchText: async () => { throw new Error("not found"); },
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });
  const red = await redCore.hover("red", "de", "ar");
  assert.deepEqual(Array.from(red.translations, (t) => t.text), ["للتحدث"]);
});

test("parseFreeDictionarySenses and parseWiktionaryDefinitions rank active senses ahead of obsolete ones", () => {
  const ctx = vm.createContext({ URL, Date, Map, Set, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(extDictCore, ctx, { filename: "dictionary-core.js" });
  const core = ctx.TLRDictCore.create({
    fetchJson: async () => ({}),
    fetchText: async () => "",
    cache: { get: async () => null, set: async () => {} },
    hasOrigin: async () => true,
    translateBatch: async () => ({ translations: [] }),
    settings: {}
  });

  const fdaGroups = core._utils.parseFreeDictionarySenses({
    partOfSpeech: "verb",
    senses: [
      { definition: "(obsolete) to listen up", tags: ["obsolete", "weak"] },
      { definition: "(intransitive) to stop; to quit; to cease", tags: ["intransitive", "weak"] }
    ]
  });
  assert.match(fdaGroups[0].definitions[0].text, /to stop/);
  assert.match(fdaGroups[0].definitions[1].text, /obsolete/);

  const wiktGroups = core._utils.parseWiktionaryDefinitions({
    partOfSpeech: "Verb",
    definitions: [
      { definition: "(obsolete) to listen up" },
      { definition: "(intransitive) to stop, quit" }
    ]
  });
  assert.match(wiktGroups[0].definitions[0].text, /to stop/);
  assert.match(wiktGroups[0].definitions[1].text, /obsolete/);
});
