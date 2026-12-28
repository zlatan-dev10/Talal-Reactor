import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  buildStatusSets,
  groupAlphabetical,
  groupByFrequency,
  loadWordList,
  normalizeForSearch,
  statusOf,
  supportsAlphabetical
} from "../src/lib/words.js";

const dataDirectory = fileURLToPath(new URL("../public/data/", import.meta.url));

test("alphabetical grouping removes Latin accents and keeps Spanish ñ separate", () => {
  const groups = groupAlphabetical(["ñandú", "zorro", "éclair", "nube", "arbol", "zebra"], "es");
  assert.deepEqual(groups.map((group) => group.label), ["A", "E", "N", "Ñ", "Z"]);
  assert.deepEqual(groups.find((group) => group.label === "E").words, ["éclair"]);
  assert.deepEqual(groups.find((group) => group.label === "Z").words, ["zebra", "zorro"]);
});

test("frequency groups preserve order, labels, and one-based ranks", () => {
  const groups = groupByFrequency(["ich", "sie", "das", "ist", "und"], 2);
  assert.deepEqual(groups.map((group) => group.label), ["1–2", "3–4", "5–5"]);
  assert.deepEqual(groups[1].words, [{ word: "das", rank: 3 }, { word: "ist", rank: 4 }]);
});

test("status sets include terms and lemmas, study wins, and statusOf resolves in priority order", () => {
  const sets = buildStatusSets({
    savedItems: [
      { lang: "de", term: "ging", lemma: "gehen" },
      { lang: "de", term: "hallo" },
      { lang: "fr", term: "bonjour", lemma: "bonjour" }
    ],
    studyItems: [{ lang: "de", term: "gehen", lemma: "gehen" }, { lang: "de", term: "sprechen" }]
  }, "de");
  assert.equal(sets.savedKeys.has("ging::de"), true);
  assert.equal(sets.savedKeys.has("gehen::de"), false);
  assert.equal(sets.studyKeys.has("gehen::de"), true);
  assert.equal(statusOf("ging", "de", sets), "saved");
  assert.equal(statusOf("gehen", "de", sets), "study");
  assert.equal(statusOf("bonjour", "de", sets), "new");
});

test("search normalization strips Latin diacritics and Chinese has no alphabetical mode", () => {
  assert.equal(normalizeForSearch("Été Ñandú"), "ete nandu");
  assert.equal(supportsAlphabetical("zh"), false);
  assert.equal(supportsAlphabetical("de"), true);
});

test("word-list loader distinguishes unsupported languages from network failures", async () => {
  await assert.rejects(loadWordList("ja"), { code: "NO_LIST" });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 503 });
  try {
    await assert.rejects(loadWordList("en"), { code: "NETWORK" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("every generated frequency file is a non-empty array of unique lowercase words", async () => {
  const files = (await readdir(dataDirectory)).filter((name) => /^words\.[a-z]+\.json$/.test(name));
  assert.equal(files.length, 10);
  for (const file of files) {
    const words = JSON.parse(await readFile(path.join(dataDirectory, file), "utf8"));
    assert.ok(Array.isArray(words) && words.length > 0, `${file} should contain words`);
    assert.equal(new Set(words).size, words.length, `${file} should not contain duplicates`);
    assert.ok(words.every((word) => typeof word === "string" && word === word.toLowerCase()), `${file} should be lowercase`);
  }
});

test("German word list excludes meaningless fillers and foreign/proper-name leaks", async () => {
  const de = new Set(JSON.parse(await readFile(path.join(dataDirectory, "words.de.json"), "utf8")));
  const banned = [
    "äh", "ähm", "öh", "hm", "hä", "pst", "bla", "oh", "ah", "eh", "ha", "ho", "na", "ne", "nö", "nee", "hi", "wow", "tja", "okay", "re",
    "sir", "miss", "dad", "mom", "bye", "monsieur", "madame", "captain", "sergeant", "colonel", "commander", "darling", "cop", "cops",
    "city", "beach", "lake", "aliens", "loser", "thanksgiving", "halloween", "sam", "frank", "henry", "robert", "laura", "kate", "superman", "manhattan", "queen"
  ];
  for (const word of banned) {
    assert.equal(de.has(word), false, `words.de.json should not contain "${word}"`);
  }
  const keep = ["ich", "haus", "zeit", "kind", "problem", "größe", "alter", "gift", "see", "last", "hell", "bad", "still", "fit", "war", "will"];
  for (const word of keep) {
    assert.equal(de.has(word), true, `words.de.json should keep genuine German word "${word}"`);
  }
});
