import test from "node:test";
import assert from "node:assert/strict";
import "../src/lib/dictionary-core.js";

const core = globalThis.TLRDictCore.create({
  fetchJson: async () => ({}),
  fetchText: async () => "",
  cache: { get: async () => null, set: async () => {} },
  hasOrigin: async () => true,
  translateBatch: async () => ({ ok: true, translations: [] }),
  settings: {}
});

const { extractCuratedTranslations } = core._utils;

test("curated translations: German-style {{Ü|…}} templates", () => {
  const wikitext = [
    "== German ==",
    "==== {{Übersetzungen}} ====",
    "{{Ü-Tabelle|1|Ü-Liste=",
    "* {{en}}: {{Ü|en|house}}",
    "* {{fr}}: {{Ü|fr|maison}} {{f}}",
    "* {{zh}}: {{Üt|zh|房子|fángzi}}",
    "}}",
    "",
    "== French ==",
    "* {{de}}: {{Ü|de|Haus}}"
  ].join("\n");
  assert.deepEqual(extractCuratedTranslations(wikitext, "en"), ["house"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "fr"), ["maison"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "zh"), ["房子"]);
});

test("curated translations: French-style {{trad|…}} templates", () => {
  const wikitext = [
    "== {{S|traductions}} ==",
    "{{trad-début}}",
    "* {{T|de}} : {{trad+|de|Haus|n}}",
    "* {{T|en}} : {{trad+|en|house}}",
    "* {{T|ar}} : {{trad|ar|بيت|m|tr=bayt}}"
  ].join("\n");
  assert.deepEqual(extractCuratedTranslations(wikitext, "de"), ["Haus"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "en"), ["house"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "ar"), ["بيت"]);
});

test("curated translations: Spanish-style {{t|…|t1=…}} templates", () => {
  const wikitext = [
    "==== Traducciones ====",
    "{{t|de|a1=1|t1=Haus|t2=Wohnung}}",
    "{{t|en|a1=1|t1=house}}"
  ].join("\n");
  assert.deepEqual(extractCuratedTranslations(wikitext, "de"), ["Haus", "Wohnung"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "en"), ["house"]);
});

test("curated translations: English-style {{t|…|word}} templates", () => {
  const wikitext = [
    "===Translations===",
    "{{trans-top|residence}}",
    "* German: {{t+|de|Haus|n}}, {{t|de|Wohnung}}",
    "* French: {{t+|fr|maison|f}}",
    "* Russian: {{t|ru|дом|tr=dom}}",
    "{{trans-bottom}}"
  ].join("\n");
  assert.deepEqual(extractCuratedTranslations(wikitext, "de"), ["Haus", "Wohnung"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "fr"), ["maison"]);
  assert.deepEqual(extractCuratedTranslations(wikitext, "ru"), ["дом"]);
});

test("curated translations: ignores language links outside the translations table", () => {
  const wikitext = [
    "=== Etymology ===",
    "Cognate with {{m|fr|maison}} and {{Ü|fr|maison}}.",
    "==== Übersetzungen ====",
    "* {{en}}: {{Ü|en|house}}"
  ].join("\n");
  assert.deepEqual(extractCuratedTranslations(wikitext, "fr"), []);
  assert.deepEqual(extractCuratedTranslations(wikitext, "en"), ["house"]);
});

test("curated translations: strips anchors and parenthetical qualifiers", () => {
  const wikitext = [
    "==== {{Übersetzungen}} ====",
    "* {{fr}}: {{Ü|fr|type}} {{m}}, {{Ü|fr|zig#zig (Französisch)|zig}} {{m}}"
  ].join("\n");
  assert.deepEqual(extractCuratedTranslations(wikitext, "fr"), ["type", "zig"]);
});

