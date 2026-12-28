import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/lib/language-sync.js";
import "../src/lib/backup-core.js";

const SYNC = globalThis.TLRLanguageSync;
const BACKUP = globalThis.TLRBackupCore;
const rootDir = fileURLToPath(new URL("../../", import.meta.url));

test("fresh website (default es -> en) + configured extension (de -> ar, no timestamp): extension wins", () => {
  const extSettings = { targetLang: "de", nativeLang: "ar", showTarget: true };
  const webSettings = { targetLang: "es", nativeLang: "en", showTarget: false };

  const mergedOnExt = SYNC.mergeWebsiteSettings(extSettings, webSettings);
  assert.equal(mergedOnExt.targetLang, "de");
  assert.equal(mergedOnExt.nativeLang, "ar");
  // Non-language syncable setting still updates normally.
  assert.equal(mergedOnExt.showTarget, false);

  // Website receiving extension state also keeps de -> ar.
  const mergedOnWeb = SYNC.mergeWebsiteSettings(webSettings, { ...extSettings, targetLang: "de", nativeLang: "ar" });
  assert.equal(mergedOnWeb.targetLang, "de");
  assert.equal(mergedOnWeb.nativeLang, "ar");
});

test("fresh extension (default es -> en) + configured website (fr -> ar, no timestamp): website wins", () => {
  const extSettings = { targetLang: "es", nativeLang: "en", showTarget: true };
  const webSettings = { targetLang: "fr", nativeLang: "ar", showTarget: true };

  const resolved = SYNC.resolveLanguagePair(extSettings, webSettings);
  assert.equal(resolved.targetLang, "fr");
  assert.equal(resolved.nativeLang, "ar");
});

test("newest user choice wins in both directions, including explicitly choosing es -> en", () => {
  // Website picked ja -> en more recently than extension picked de -> ar.
  const webNewer = SYNC.resolveLanguagePair(
    { targetLang: "de", nativeLang: "ar", languageUpdatedAt: 1000 },
    { targetLang: "ja", nativeLang: "en", languageUpdatedAt: 2000 }
  );
  assert.deepEqual(webNewer, { targetLang: "ja", nativeLang: "en", languageUpdatedAt: 2000 });

  // Extension picked it -> de more recently than website picked ja -> en.
  const extNewer = SYNC.resolveLanguagePair(
    { targetLang: "it", nativeLang: "de", languageUpdatedAt: 3000 },
    { targetLang: "ja", nativeLang: "en", languageUpdatedAt: 2000 }
  );
  assert.deepEqual(extNewer, { targetLang: "it", nativeLang: "de", languageUpdatedAt: 3000 });

  // User explicitly chose default es -> en MORE recently than de -> ar: es -> en wins!
  const explicitDefault = SYNC.resolveLanguagePair(
    { targetLang: "de", nativeLang: "ar", languageUpdatedAt: 1000 },
    { targetLang: "es", nativeLang: "en", languageUpdatedAt: 5000 }
  );
  assert.deepEqual(explicitDefault, { targetLang: "es", nativeLang: "en", languageUpdatedAt: 5000 });

  // Unstamped default es -> en NEVER overwrites a timestamped choice (even older timestamp).
  const unstampedDefault = SYNC.resolveLanguagePair(
    { targetLang: "de", nativeLang: "ar", languageUpdatedAt: 1000 },
    { targetLang: "es", nativeLang: "en" }
  );
  assert.deepEqual(unstampedDefault, { targetLang: "de", nativeLang: "ar", languageUpdatedAt: 1000 });

  // Reverse: timestamped extension choice survives unstamped default from website.
  const stampedVsUnstamped = SYNC.resolveLanguagePair(
    { targetLang: "es", nativeLang: "en" },
    { targetLang: "ko", nativeLang: "en", languageUpdatedAt: 1500 }
  );
  assert.deepEqual(stampedVsUnstamped, { targetLang: "ko", nativeLang: "en", languageUpdatedAt: 1500 });
});

test("stampLanguageChoice only stamps when targetLang or nativeLang changes", () => {
  const noLang = SYNC.stampLanguageChoice({ showTarget: false }, 9999);
  assert.equal("languageUpdatedAt" in noLang, false);

  const withTarget = SYNC.stampLanguageChoice({ targetLang: "de" }, 12345);
  assert.equal(withTarget.languageUpdatedAt, 12345);

  const preserveExplicit = SYNC.stampLanguageChoice({ nativeLang: "fr", languageUpdatedAt: 555 }, 9999);
  assert.equal(preserveExplicit.languageUpdatedAt, 555);
});

test("isFreshInstall detects fresh defaults and clears once user picks a language or has data", () => {
  assert.equal(SYNC.isFreshInstall({
    settings: { targetLang: "es", nativeLang: "en" },
    savedItems: [],
    studyItems: [],
    lessons: [],
    history: [],
    savedBooks: []
  }), true);

  // Configured language pair without words is no longer a fresh install.
  assert.equal(SYNC.isFreshInstall({
    settings: { targetLang: "de", nativeLang: "ar" },
    savedItems: []
  }), false);

  // Explicit choice of es -> en sets languageUpdatedAt so banner hides.
  assert.equal(SYNC.isFreshInstall({
    settings: { targetLang: "es", nativeLang: "en", languageUpdatedAt: 1000 },
    savedItems: []
  }), false);

  // Having saved words hides the fresh-install banner.
  assert.equal(SYNC.isFreshInstall({
    settings: { targetLang: "es", nativeLang: "en" },
    savedItems: [{ term: "hola", lang: "es" }]
  }), false);
});

test("auto-backup saves language pair and timestamp, and restore wins over stale local pair", () => {
  const originalState = {
    version: 2,
    profile: { id: "p-1", name: "Local Learner", local: true },
    settings: { targetLang: "de", nativeLang: "ar", languageUpdatedAt: 1000 },
    savedItems: [{ id: "1", term: "Haus", lang: "de", translation: "بيت" }],
    studyItems: [],
    savedBooks: [],
    history: [],
    stats: { wordsSaved: 1 },
    lessons: []
  };

  const backup = BACKUP.buildBackupPayload(originalState, {}, { includeApiKey: false });
  assert.equal(backup.settings.targetLang, "de");
  assert.equal(backup.settings.nativeLang, "ar");
  assert.equal(backup.settings.languageUpdatedAt, 1000);

  // Even if local state had a newer different pair before restore, restoring applies backup's pair.
  const newerLocal = {
    version: 2,
    profile: { id: "p-2", name: "Local Learner", local: true },
    settings: { targetLang: "fr", nativeLang: "en", languageUpdatedAt: 2000 },
    savedItems: [],
    studyItems: []
  };
  const restored = BACKUP.buildRestoredData(backup, newerLocal, { id: "fallback" });
  assert.equal(restored.state.settings.targetLang, "de");
  assert.equal(restored.state.settings.nativeLang, "ar");
  assert.ok(restored.state.settings.languageUpdatedAt >= 2000);

  // Merging the restored state with the older local/remote pair keeps the restored pair.
  const afterSync = SYNC.resolveLanguagePair(newerLocal.settings, restored.state.settings);
  assert.equal(afterSync.targetLang, "de");
  assert.equal(afterSync.nativeLang, "ar");
});

test("background.js and common.js wire shared language sync without changing manifest key", async () => {
  const bg = await readFile(path.join(rootDir, "extension/background.js"), "utf8");
  const common = await readFile(path.join(rootDir, "extension/lib/common.js"), "utf8");
  const manifest = JSON.parse(await readFile(path.join(rootDir, "extension/manifest.json"), "utf8"));

  assert.match(bg, /importScripts\([^)]*lib\/language-sync\.js/);
  assert.match(bg, /TLRLanguageSync\.resolveLanguagePair/);
  assert.match(common, /stampLanguageChoice|languageUpdatedAt/);
  assert.equal(Object.prototype.hasOwnProperty.call(manifest, "key"), false);
});
