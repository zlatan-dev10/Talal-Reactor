import test from "node:test";
import assert from "node:assert/strict";
import { isLanguageLesson, matchesLanguage, acceptBook } from "../src/lib/discover/filters.js";
import { parseIsoDuration } from "../src/lib/discover/youtube.js";
import { createFeed } from "../src/lib/discover/feed.js";
import { seedsForTab } from "../src/lib/discover/seeds.js";
import { GUTENBERG_SEED, GUTENBERG_FAMOUS_SEED, fetchBookPage } from "../src/lib/discover/books.js";

test("language lesson filter rejects lesson and exam material, accepts normal content", () => {
  assert.equal(isLanguageLesson({ title: "Spanish Grammar Lesson A1 | Learn Spanish" }), true);
  assert.equal(isLanguageLesson({ title: "Aprende inglés rápido - curso para principiantes" }), true);
  assert.equal(isLanguageLesson({ title: "DELE B2 exam tips" }), true);
  assert.equal(isLanguageLesson({ title: "Mi día en Madrid | vlog" }), false);
  assert.equal(isLanguageLesson({ title: "Entrevista con un astronauta | Podcast #45" }), false);
  assert.equal(isLanguageLesson({ title: "Collected poems", subjects: ["Language and languages"] }, "book"), true);
});

test("language matching uses metadata, scripts, stop words, and accepts no signal", () => {
  assert.equal(matchesLanguage({ defaultAudioLanguage: "es-MX" }, "es"), true);
  assert.equal(matchesLanguage({ defaultLanguage: "pt-BR" }, "es"), false);
  assert.equal(matchesLanguage({ language: "spa" }, "es"), true);
  assert.equal(matchesLanguage({ title: "今日は東京を歩きます" }, "ja"), true);
  assert.equal(matchesLanguage({ title: "오늘은 서울에서 친구를 만나요" }, "ko"), true);
  assert.equal(matchesLanguage({ title: "El perro está en la casa y los niños juegan con una pelota" }, "es"), true);
  assert.equal(matchesLanguage({ title: "O livro está na casa e as pessoas estão aqui" }, "pt"), true);
  assert.equal(matchesLanguage({ title: "The dog and the cat are with their friends" }, "en"), true);
  assert.equal(matchesLanguage({ title: "Mi día en Madrid | vlog" }, "fr"), true);
});

test("YouTube ISO-8601 duration parser handles hours, minutes, and seconds", () => {
  assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
  assert.equal(parseIsoDuration("PT45S"), 45);
  assert.equal(parseIsoDuration("PT20M"), 1200);
});

test("German video discovery includes documentary channels similar to Simplicissimus", () => {
  const seeds = seedsForTab("videos", "de");
  assert.ok(seeds.some((seed) => seed.includes("Simplicissimus")));
  assert.ok(seeds.some((seed) => seed.includes("MrWissen2go")));
  assert.ok(seeds.some((seed) => seed.includes("Terra X")));
});

test("book acceptance keeps target-language titles and rejects Latin leakage", () => {
  assert.equal(acceptBook({ title: "Die Verwandlung", language: "ger" }, "de"), true);
  // A Latin-only title is rejected for a non-Latin target even if the catalog
  // claims the item is in that language.
  assert.equal(acceptBook({ title: "Cryptonomicon", language: "jpn" }, "ja"), false);
  assert.equal(acceptBook({ title: "吾輩は猫である", language: "jpn" }, "ja"), true);
  assert.equal(acceptBook({ title: "Евгений Онегин", language: "rus" }, "ru"), true);
});

test("book discovery uses Gutenberg for covered languages and curated subjects otherwise", () => {
  // Gutenberg titles are always fully readable, so covered languages lead with
  // a curated classics seed and then a random catalogue page for fresh results.
  const german = seedsForTab("books", "de");
  assert.equal(german.length, 2);
  assert.equal(german[0], GUTENBERG_FAMOUS_SEED);
  assert.ok(german[1].startsWith(GUTENBERG_SEED + ":"));
  assert.equal(seedsForTab("books", "en")[0], GUTENBERG_FAMOUS_SEED);
  // Languages Gutenberg does not cover stay on the curated OpenLibrary
  // subjects, which keep results in the learning language.
  const japanese = seedsForTab("books", "ja");
  assert.equal(japanese.length, 5);
  assert.ok(japanese.includes("japanese_literature"));
  japanese.forEach((seed) => assert.ok(seed.startsWith("japanese_")));
});

test("famous books seed returns readable classics in the learning language", async () => {
  const german = await fetchBookPage(GUTENBERG_FAMOUS_SEED, null, "de", true, undefined);
  assert.ok(german.items.length > 0);
  assert.equal(german.nextCursor, null);
  german.items.forEach((item) => {
    assert.equal(item.ebookAccess, "public");
    assert.equal(item.language, "de");
    assert.ok(item.readUrl.startsWith("https://www.gutenberg.org/"));
    assert.ok(acceptBook(item, "de"));
  });
  // Curated classics surface genuine cover art from OpenLibrary, backed only by
  // Gutenberg's real scanned cover (never the auto-generated template).
  assert.ok(german.items.some((item) => item.coverUrl.startsWith("https://covers.openlibrary.org/")));
  german.items.forEach((item) => {
    assert.ok(item.coverUrl.startsWith("https://"));
    if (item.coverUrl.startsWith("https://covers.openlibrary.org/")) {
      assert.ok(item.coverFallback.startsWith("https://www.gutenberg.org/files/"));
    }
  });
  // A non-Latin target keeps its own script and passes the Latin-leak filter.
  const chinese = await fetchBookPage(GUTENBERG_FAMOUS_SEED, null, "zh", true, undefined);
  assert.ok(chinese.items.length > 0);
  chinese.items.forEach((item) => assert.ok(acceptBook(item, "zh")));
});

test("feed advances seeds and deduplicates results", async () => {
  const calls = [];
  const feed = createFeed({
    seeds: ["first", "second"],
    minPerLoad: 2,
    fetchPage: async (seed, cursor) => {
      calls.push([seed, cursor]);
      if (seed === "first" && cursor == null) {
        return { items: [{ id: "a" }], nextCursor: "next" };
      }
      if (seed === "first") {
        return { items: [{ id: "a" }, { id: "b" }], nextCursor: null };
      }
      return cursor == null
        ? { items: [{ id: "b" }, { id: "c" }], nextCursor: "second-next" }
        : { items: [{ id: "b" }, { id: "c" }], nextCursor: null };
    }
  });
  await feed.loadMore();
  assert.deepEqual(feed.getSnapshot().items.map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(calls, [["first", null], ["second", null]]);
  assert.equal(feed.getSnapshot().done, false);
  await feed.loadMore();
  assert.deepEqual(feed.getSnapshot().items.map((item) => item.id), ["a", "b", "c"]);
  assert.deepEqual(calls.slice(2), [["first", "next"], ["second", "second-next"]]);
  assert.equal(feed.getSnapshot().done, true);
});

test("feed retries filtered-empty pages up to maxFetchesPerLoad", async () => {
  let calls = 0;
  const feed = createFeed({
    seeds: ["one"],
    minPerLoad: 2,
    maxFetchesPerLoad: 3,
    accept: (item) => item.keep,
    fetchPage: async () => {
      calls++;
      return { items: [{ id: String(calls), keep: false }], nextCursor: String(calls + 1) };
    }
  });
  await feed.loadMore();
  assert.equal(calls, 3);
  assert.deepEqual(feed.getSnapshot().items, []);
  assert.equal(feed.getSnapshot().done, false);
});

test("feed stops after the final seed and ignores responses resolved after abort", async () => {
  const finalFeed = createFeed({
    seeds: ["last"],
    fetchPage: async () => ({ items: [{ id: "last" }], nextCursor: null })
  });
  await finalFeed.loadMore();
  assert.equal(finalFeed.getSnapshot().done, true);

  let resolvePage;
  const feed = createFeed({
    seeds: ["slow"],
    fetchPage: () => new Promise((resolve) => { resolvePage = resolve; })
  });
  const loading = feed.loadMore();
  feed.reset();
  resolvePage({ items: [{ id: "stale" }], nextCursor: null });
  await loading;
  assert.deepEqual(feed.getSnapshot().items, []);
});
