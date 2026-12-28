import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/lib/backup-core.js";

const CORE = globalThis.TLRBackupCore;
const rootDir = fileURLToPath(new URL("../../", import.meta.url));

function makeSampleState(savedCount = 8, studyCount = 2) {
  const savedItems = Array.from({ length: savedCount }, (_, i) => ({
    id: `w-${i}`,
    term: `wort${i}`,
    lemma: `wort${i}`,
    lang: "de",
    translation: `word${i}`,
    srs: { box: 1, due: 1000, reps: i, lapses: 0 }
  }));
  const studyItems = Array.from({ length: studyCount }, (_, i) => ({
    id: `s-${i}`,
    term: `lernen${i}`,
    lemma: `lernen${i}`,
    lang: "de",
    translation: `study${i}`
  }));
  return {
    version: 2,
    profile: { id: "local-test", name: "Local Learner", createdAt: 1000, local: true },
    settings: { targetLang: "de", nativeLang: "en", readerTheme: "dark", showTarget: true },
    savedItems,
    studyItems,
    savedBooks: [{ id: "gutenberg:2229", title: "Faust", authors: ["Goethe"] }],
    history: [{ id: "h-1", at: 1234, action: "review" }],
    stats: { wordsSaved: savedCount, phrasesSaved: 0, reviewsDone: 5, lastActive: 2000 },
    lessons: [{ id: "l-1", title: "Lesson 1" }]
  };
}

function makeSampleExtras(apiKey = "AIzaSyTestFakeKey12345678901234567890") {
  return {
    savedBooks: [{ id: "gutenberg:2229", title: "Faust", authors: ["Goethe"] }],
    readingProgress: { "https://www.gutenberg.org/cache/epub/2229/pg2229.txt": { paragraph: 14, at: 5000 } },
    wordsPrefs: { sort: "alphabetical", view: "rows", filters: ["saved"] },
    readerFontPx: 20,
    youtubeApiKey: apiKey
  };
}

function makeMockHandle({ initialText = "", permission = "granted", failWrite = null, name = "talal-reactor-backup.json" } = {}) {
  let content = initialText;
  let perm = permission;
  let writeCount = 0;
  return {
    name,
    get content() { return content; },
    get writeCount() { return writeCount; },
    setPermission(next) { perm = next; },
    async queryPermission() { return perm; },
    async requestPermission() { return perm; },
    async getFile() {
      return {
        size: Buffer.byteLength(content, "utf8"),
        async text() { return content; }
      };
    },
    async createWritable() {
      if (failWrite) throw failWrite;
      let buf = "";
      return {
        async write(data) { buf += String(data); },
        async close() {
          content = buf;
          writeCount++;
        }
      };
    }
  };
}

test("backup payload includes all study data, reading progress, preferences, and settings", () => {
  const state = makeSampleState(3, 1);
  const extras = makeSampleExtras();
  const payload = CORE.buildBackupPayload(state, extras, { includeApiKey: false, exportedAt: "2026-12-23T12:00:00.000Z" });

  assert.equal(payload.savedItems.length, 3);
  assert.equal(payload.studyItems.length, 1);
  assert.equal(payload.history.length, 1);
  assert.equal(payload.lessons.length, 1);
  assert.equal(payload.savedBooks.length, 1);
  assert.equal(payload.readingProgress["https://www.gutenberg.org/cache/epub/2229/pg2229.txt"].paragraph, 14);
  assert.deepEqual(payload.wordsPrefs, { sort: "alphabetical", view: "rows", filters: ["saved"] });
  assert.equal(payload.readerFontPx, 20);
  assert.equal(payload.settings.targetLang, "de");
  assert.equal(payload.stats.reviewsDone, 5);
  assert.equal(payload.backupMeta.format, "talal-reactor-backup");
  assert.equal(payload.backupMeta.counts.totalWords, 4);
});

test("API key is strictly excluded when unticked and included only when ticked", () => {
  const secretKey = "AIzaSyDoNotLeakThisKey0000000000000000";
  const state = makeSampleState(2, 0);
  const extras = makeSampleExtras(secretKey);

  const withoutKey = CORE.buildBackupPayload(state, extras, { includeApiKey: false });
  assert.equal(Object.prototype.hasOwnProperty.call(withoutKey, "youtubeApiKey"), false);
  assert.equal(JSON.stringify(withoutKey).includes(secretKey), false);
  assert.equal(withoutKey.backupMeta.includeApiKey, false);

  const withKey = CORE.buildBackupPayload(state, extras, { includeApiKey: true });
  assert.equal(withKey.youtubeApiKey, secretKey);
  assert.equal(withKey.backupMeta.includeApiKey, true);
});

test("fresh install with empty state never overwrites an existing backup that has data", async () => {
  const oldBackup = CORE.buildBackupPayload(makeSampleState(10, 3), makeSampleExtras(), { includeApiKey: false });
  const oldJson = JSON.stringify(oldBackup, null, 2);
  const handle = makeMockHandle({ initialText: oldJson, permission: "granted" });

  const emptyState = {
    version: 2,
    profile: { id: "local-new", name: "Local Learner", local: true },
    settings: { targetLang: "es", nativeLang: "en" },
    savedItems: [],
    studyItems: [],
    savedBooks: [],
    history: [],
    stats: { wordsSaved: 0, phrasesSaved: 0, reviewsDone: 0 },
    lessons: []
  };

  const res = await CORE.writeBackupToHandle(handle, emptyState, {}, { includeApiKey: false });
  assert.equal(res.ok, false);
  assert.equal(res.status, "paused-empty");
  assert.equal(res.reason, "empty-overwrite");
  assert.equal(handle.writeCount, 0);
  assert.equal(handle.content, oldJson);
  assert.equal(res.previousCounts.savedWords, 10);
  assert.equal(res.previousCounts.studyWords, 3);
});

test("sharp drop guard pauses auto-backup on large saved-word reduction, allows small edits", async () => {
  const oldBackup = CORE.buildBackupPayload(makeSampleState(10, 2), {}, { includeApiKey: false });
  const handle = makeMockHandle({ initialText: JSON.stringify(oldBackup), permission: "granted" });

  // Dropping 10 -> 3 saved words must pause.
  const sharpDrop = await CORE.writeBackupToHandle(handle, makeSampleState(3, 2), {}, { includeApiKey: false });
  assert.equal(sharpDrop.ok, false);
  assert.equal(sharpDrop.status, "paused-drop");
  assert.equal(handle.writeCount, 0);

  // Small edit (10 -> 9) is allowed and updates the file.
  const smallEdit = await CORE.writeBackupToHandle(handle, makeSampleState(9, 2), {}, { includeApiKey: false });
  assert.equal(smallEdit.ok, true);
  assert.equal(smallEdit.status, "saved");
  assert.equal(handle.writeCount, 1);
});

test("permission lost returns needs-reconnect without writing, then saves after reconnect", async () => {
  const handle = makeMockHandle({ initialText: "", permission: "prompt" });
  const state = makeSampleState(4, 1);

  const lost = await CORE.writeBackupToHandle(handle, state, makeSampleExtras(), { includeApiKey: false });
  assert.equal(lost.ok, false);
  assert.equal(lost.status, "needs-reconnect");
  assert.match(lost.error, /Allow on every visit/i);
  assert.equal(handle.writeCount, 0);

  // Simulate user clicking Reconnect file and granting permission.
  handle.setPermission("granted");
  const saved = await CORE.writeBackupToHandle(handle, state, makeSampleExtras(), { includeApiKey: false });
  assert.equal(saved.ok, true);
  assert.equal(saved.status, "saved");
  assert.equal(handle.writeCount, 1);
  assert.equal(handle.content.includes("AIzaSy"), false);
});

test("write failure returns error status instead of failing silently", async () => {
  const handle = makeMockHandle({ permission: "granted", failWrite: new Error("Disk full") });
  const res = await CORE.writeBackupToHandle(handle, makeSampleState(2, 0), {}, { includeApiKey: false });
  assert.equal(res.ok, false);
  assert.equal(res.status, "error");
  assert.match(res.error, /Disk full/);
});

test("save -> clear -> restore round-trip matches every backed-up field", async () => {
  const secretKey = "AIzaSyRoundTripKey00000000000000000000";
  const originalState = makeSampleState(6, 2);
  const originalExtras = makeSampleExtras(secretKey);
  const handle = makeMockHandle({ permission: "granted" });

  const saveRes = await CORE.writeBackupToHandle(handle, originalState, originalExtras, { includeApiKey: true });
  assert.equal(saveRes.ok, true);

  const parsed = CORE.parseBackupText(handle.content);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.empty, false);

  const clearedState = { version: 2, profile: { id: "fresh" }, settings: { targetLang: "es", nativeLang: "en" }, savedItems: [], studyItems: [], savedBooks: [], history: [], stats: {}, lessons: [] };
  const restored = CORE.buildRestoredData(parsed.data, clearedState, { id: "fallback" });

  assert.equal(restored.state.savedItems.length, 6);
  assert.equal(restored.state.studyItems.length, 2);
  assert.equal(restored.state.savedBooks[0].id, "gutenberg:2229");
  assert.equal(restored.state.history.length, 1);
  assert.equal(restored.state.lessons.length, 1);
  assert.equal(restored.state.stats.reviewsDone, 5);
  assert.equal(restored.state.settings.targetLang, "de");
  assert.equal(restored.extras.readingProgress["https://www.gutenberg.org/cache/epub/2229/pg2229.txt"].paragraph, 14);
  assert.deepEqual(restored.extras.wordsPrefs, { sort: "alphabetical", view: "rows", filters: ["saved"] });
  assert.equal(restored.extras.readerFontPx, 20);
  assert.equal(restored.youtubeApiKey, secretKey);
});

test("legacy backup JSON formats parse cleanly and snapshot filenames are formatted", () => {
  const legacyArray = CORE.parseBackupText(JSON.stringify([{ term: "Haus", lang: "de" }]));
  assert.equal(legacyArray.ok, true);
  assert.equal(legacyArray.data.savedItems.length, 1);

  const bad = CORE.parseBackupText("{not json");
  assert.equal(bad.ok, false);

  const name = CORE.snapshotFilename("backup", new Date(2026, 11, 23, 16, 40, 5));
  assert.equal(name, "talal-reactor-previous-backup-2026-12-23-164005.json");
});

test("writeBackupToHandle pauses and leaves file untouched when non-empty file cannot be read or parsed as a backup", async () => {
  const state = makeSampleState(3, 1);

  // 1. Invalid JSON
  const garbageHandle = makeMockHandle({ initialText: "{corrupted json!!!", permission: "granted" });
  const r1 = await CORE.writeBackupToHandle(garbageHandle, state, {}, { includeApiKey: false });
  assert.equal(r1.ok, false);
  assert.equal(r1.status, "paused-unreadable");
  assert.equal(r1.reason, "unrecognized-backup");
  assert.match(r1.error, /choose another backup file/i);
  assert.equal(garbageHandle.writeCount, 0);
  assert.equal(garbageHandle.content, "{corrupted json!!!");

  // 2. Valid JSON, but NOT a Talal Reactor backup
  const foreignJson = JSON.stringify({ hello: "world", count: 42 });
  const foreignHandle = makeMockHandle({ initialText: foreignJson, permission: "granted" });
  const r2 = await CORE.writeBackupToHandle(foreignHandle, state, {}, { includeApiKey: false });
  assert.equal(r2.ok, false);
  assert.equal(r2.status, "paused-unreadable");
  assert.equal(r2.reason, "unrecognized-backup");
  assert.equal(foreignHandle.writeCount, 0);
  assert.equal(foreignHandle.content, foreignJson);

  // 3. Non-empty file whose text() read throws
  const unreadableHandle = {
    name: "locked.json",
    writeCount: 0,
    async queryPermission() { return "granted"; },
    async getFile() {
      return {
        size: 128,
        async text() { throw new Error("I/O read error"); }
      };
    },
    async createWritable() {
      this.writeCount++;
      throw new Error("Should never attempt to write");
    }
  };
  const r3 = await CORE.writeBackupToHandle(unreadableHandle, state, {}, { includeApiKey: false });
  assert.equal(r3.ok, false);
  assert.equal(r3.status, "paused-unreadable");
  assert.equal(r3.reason, "unreadable-file");
  assert.match(r3.error, /choose another backup file/i);
  assert.equal(unreadableHandle.writeCount, 0);
});

test("safety copy before restore in website backup.js and options.js obeys includeApiKey", async () => {
  const webBackupSrc = await readFile(path.join(rootDir, "website/src/lib/backup.js"), "utf8");
  const optionsSrc = await readFile(path.join(rootDir, "extension/options/options.js"), "utf8");

  // Website restoreFromParsedBackup must check meta.includeApiKey === true instead of hardcoding true.
  const webRestoreBlock = webBackupSrc.slice(webBackupSrc.indexOf("export async function restoreFromParsedBackup"));
  assert.match(webRestoreBlock, /includeApiKey:\s*meta\.includeApiKey\s*===\s*true/);
  assert.doesNotMatch(webRestoreBlock, /buildCurrentSnapshotPayload\(\{\s*includeApiKey:\s*true\s*\}\)/);

  // Options applyRestore must check meta.includeApiKey === true instead of hardcoding true.
  const optRestoreBlock = optionsSrc.slice(optionsSrc.indexOf("async function applyRestore"), optionsSrc.indexOf("async function finalizeConnect"));
  assert.match(optRestoreBlock, /includeApiKey:\s*meta\.includeApiKey\s*===\s*true/);
  assert.doesNotMatch(optRestoreBlock, /buildBackupPayload\(state,\s*extras,\s*\{\s*includeApiKey:\s*true\s*\}\)/);
});

test("gitignore and pack.sh exclude backup JSON files", async () => {
  const rootGitignore = await readFile(path.join(rootDir, ".gitignore"), "utf8");
  const webGitignore = await readFile(path.join(rootDir, "website/.gitignore"), "utf8");
  const packSh = await readFile(path.join(rootDir, "scripts/pack.sh"), "utf8");
  const manifest = JSON.parse(await readFile(path.join(rootDir, "extension/manifest.json"), "utf8"));

  assert.match(rootGitignore, /\*backup\*\.json/);
  assert.match(webGitignore, /\*backup\*\.json/);
  assert.match(packSh, /\*backup\*\.json/);
  assert.equal(Object.prototype.hasOwnProperty.call(manifest, "key"), false);
});

test("popup places Save backup button between Open companion website and Settings with Change file", async () => {
  const popupHtml = await readFile(path.join(rootDir, "extension/popup/popup.html"), "utf8");
  const popupJs = await readFile(path.join(rootDir, "extension/popup/popup.js"), "utf8");
  const optionsJs = await readFile(path.join(rootDir, "extension/options/options.js"), "utf8");

  const openWebIdx = popupHtml.indexOf('id="openWebsite"');
  const saveIdx = popupHtml.indexOf('id="saveBackupBtn"');
  const changeIdx = popupHtml.indexOf('id="changeBackupFileBtn"');
  const settingsIdx = popupHtml.indexOf('id="openOptions"');

  assert.ok(openWebIdx > -1 && saveIdx > -1 && changeIdx > -1 && settingsIdx > -1);
  assert.ok(openWebIdx < saveIdx && saveIdx < settingsIdx, "Save button must sit between Open companion website and Settings");
  assert.ok(saveIdx < changeIdx && changeIdx < settingsIdx, "Change file button must sit next to Save backup before Settings");

  // Handles unconfigured/moved/permission-lost states without silently creating stray files.
  assert.match(popupJs, /handle\.queryPermission\(\{\s*mode:\s*"readwrite"\s*\}\)/);
  assert.match(popupJs, /err\.name\s*===\s*"NotFoundError"/);
  assert.match(popupJs, /Click Change file to locate it/);
  assert.match(popupJs, /B\.runSave\(\)/);
  assert.match(popupJs, /openBackupSettings\("changeBackup"\)/);

  // Export JSON remembers the chosen file handle and respects includeApiKey when falling back.
  const exportBlock = optionsJs.slice(optionsJs.indexOf('$("#exportJson").addEventListener'));
  assert.match(exportBlock, /B\.pickSaveHandle\(\)/);
  assert.match(exportBlock, /B\.saveHandle\(handle\)/);
  assert.match(exportBlock, /B\.runSave\(\{\s*force:\s*true\s*\}\)/);
  assert.match(exportBlock, /includeApiKey:\s*meta\.includeApiKey\s*===\s*true/);
  assert.match(optionsJs, /location\.hash\s*===\s*"#changeBackup"/);
});

test("extension backup.js mirrors localStorage YouTube API key when opted in and strips when opted out", async () => {
  const vm = await import("node:vm");
  const coreSrc = await readFile(path.join(rootDir, "extension/lib/backup-core.js"), "utf8");
  const backupSrc = await readFile(path.join(rootDir, "extension/lib/backup.js"), "utf8");
  const optionsSrc = await readFile(path.join(rootDir, "extension/options/options.js"), "utf8");

  const secretKey = "AIzaSyExtensionBackupKey1234567890123456";
  const storage = new Map([
    ["tlr_state", makeSampleState(4, 1)],
    [CORE.META_KEY, { configured: true, fileName: "backup.json", includeApiKey: true, status: "saved", paused: false }],
    [CORE.EXTRAS_KEY, { readingProgress: {} }] // Key missing from extras (e.g. after re-ticking checkbox in Options)
  ]);
  const ls = new Map([["tlr_youtube_api_key", secretKey]]);
  const mockHandle = makeMockHandle({ permission: "granted", name: "backup.json" });

  const idbStore = {
    put(val, key) { const r = { result: val, onsuccess: null, onerror: null }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
    get() { const r = { result: mockHandle, onsuccess: null, onerror: null }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
    delete() { const r = { result: undefined, onsuccess: null, onerror: null }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; }
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const tx = { objectStore: () => idbStore, oncomplete: null, onerror: null };
      setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
      return tx;
    },
    close() {}
  };
  const ctx = vm.createContext({
    chrome: {
      storage: {
        local: {
          async get(k) { return storage.has(k) ? { [k]: storage.get(k) } : {}; },
          async set(obj) { Object.entries(obj).forEach(([k, v]) => storage.set(k, v)); }
        }
      },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} }
    },
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v))
    },
    indexedDB: {
      open() {
        const req = { result: fakeDb, onupgradeneeded: null, onsuccess: null, onerror: null };
        setTimeout(() => req.onsuccess && req.onsuccess(), 0);
        return req;
      }
    },
    TLR: { STATE_KEY: "tlr_state" },
    setTimeout,
    clearTimeout,
    Date,
    Object,
    Array,
    JSON,
    Promise,
    console
  });
  vm.runInContext(coreSrc, ctx, { filename: "extension/lib/backup-core.js" });
  vm.runInContext(backupSrc, ctx, { filename: "extension/lib/backup.js" });

  // 1. With includeApiKey: true, runSave reads localStorage key, writes it to file, and mirrors into extras.
  const savedOn = await ctx.TLRBackup.runSave({ force: true });
  assert.equal(savedOn.ok, true);
  assert.equal(savedOn.includeApiKey, true);
  assert.equal(JSON.parse(mockHandle.content).youtubeApiKey, secretKey);
  assert.equal(storage.get(CORE.EXTRAS_KEY).youtubeApiKey, secretKey);

  // 2. With includeApiKey: false, runSave removes key from file and extras, keeping localStorage intact.
  storage.set(CORE.META_KEY, { configured: true, fileName: "backup.json", includeApiKey: false, status: "saved", paused: false });
  const savedOff = await ctx.TLRBackup.runSave({ force: true });
  assert.equal(savedOff.ok, true);
  assert.equal(savedOff.includeApiKey, false);
  assert.equal(mockHandle.content.includes(secretKey), false);
  assert.equal(Object.prototype.hasOwnProperty.call(storage.get(CORE.EXTRAS_KEY), "youtubeApiKey"), false);
  assert.equal(ls.get("tlr_youtube_api_key"), secretKey);

  // 3. options.js applyRestore restores youtubeApiKey into localStorage and syncs on includeKeyBox toggle.
  const optRestoreBlock = optionsSrc.slice(optionsSrc.indexOf("async function applyRestore"), optionsSrc.indexOf("async function finalizeConnect"));
  assert.match(optRestoreBlock, /B\.writeLocalYouTubeApiKey\(restored\.youtubeApiKey\)/);
  assert.match(optionsSrc, /B\.syncLocalYouTubeApiKey\(checked\)/);
});

test("Layout.jsx banner Reconnect file button actually reconnects instead of just linking to /settings", async () => {
  const layoutSrc = await readFile(path.join(rootDir, "website/src/components/Layout.jsx"), "utf8");
  assert.match(layoutSrc, /async function handleBannerReconnect\(\)/);
  assert.match(layoutSrc, /await loadHandle\(\)/);
  assert.match(layoutSrc, /await ensureWritePermission\(handle\)/);
  assert.match(layoutSrc, /await performBackupWrite\(\)/);
  assert.match(layoutSrc, /document\.getElementById\("auto-backup"\)/);
  assert.match(layoutSrc, /onClick=\{handleBannerReconnect\}/);
});
