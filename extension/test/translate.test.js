"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const extensionRoot = path.resolve(__dirname, "..");
const commonSource = fs.readFileSync(path.join(extensionRoot, "lib", "common.js"), "utf8");
const backgroundSource = fs.readFileSync(path.join(extensionRoot, "background.js"), "utf8");

function jsonResponse(data, status) {
  return {
    ok: status === undefined || (status >= 200 && status < 300),
    status: status === undefined ? 200 : status,
    json: async () => data
  };
}

function failedResponse(status) {
  return { ok: false, status: status || 503, json: async () => ({}) };
}

function loadDictionary(fetch, hasPermission) {
  const context = vm.createContext({
    chrome: {
      permissions: { contains: hasPermission || (async () => true) },
      runtime: { getURL: (file) => file }
    },
    fetch,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    URL
  });
  vm.runInContext(commonSource, context, { filename: "lib/common.js" });
  return context.TLR.dict;
}

function googleResponse(translation) {
  return jsonResponse([[[translation, "", null, null, 1]], null, "en"]);
}

async function testGooglePrimarySuccess() {
  const dict = loadDictionary(async (url) => {
    assert.match(url, /translate\.googleapis\.com/);
    return googleResponse("hola");
  });
  const result = await dict.translateTextWithMeta("hello", "en", "es", {});
  assert.equal(result.translation, "hola");
  assert.equal(result.source, "Google Translate");
}

async function testGoogleBreakerFallsThrough() {
  const calls = { google: 0, lingva: 0, mymemory: 0 };
  const dict = loadDictionary(async (url) => {
    if (url.includes("translate.googleapis.com")) {
      calls.google++;
      return failedResponse();
    }
    if (url.includes("lingva.ml")) {
      calls.lingva++;
      return jsonResponse({ translation: "hola" });
    }
    calls.mymemory++;
    return failedResponse();
  });

  await dict.translateTextWithMeta("hello", "en", "es", {});
  await dict.translateTextWithMeta("world", "en", "es", {});
  const result = await dict.translateTextWithMeta("again", "en", "es", {});

  assert.equal(result.source, "Lingva");
  assert.equal(calls.google, 2, "the open Google breaker skips the third request");
  assert.equal(calls.lingva, 3);
  const breakerDuration = dict._breaker.gtx.until - Date.now();
  assert(breakerDuration > 0 && breakerDuration <= 90000);
}

async function testEmptyResponsesKeepBreakerClosed() {
  let googleCalls = 0;
  const dict = loadDictionary(async (url) => {
    if (url.includes("translate.googleapis.com")) {
      googleCalls++;
      return jsonResponse([[], null, "en"]);
    }
    if (url.includes("lingva.ml")) return jsonResponse({ translation: "hola" });
    return failedResponse();
  });

  await dict.translateTextWithMeta("first line", "en", "es", {});
  await dict.translateTextWithMeta("second line", "en", "es", {});
  const third = await dict.translateTextWithMeta("third line", "en", "es", {});

  assert.equal(third.source, "Lingva");
  assert.equal(googleCalls, 3, "HTTP 200 without a usable result must not open the breaker");
  assert.equal(dict._breaker.gtx.fails, 0);
  assert.equal(dict._breaker.gtx.until, 0);
}

async function testMyMemoryQuotaCountsAsOutage() {
  const dict = loadDictionary(
    async () => jsonResponse({ responseStatus: 429 }),
    async ({ origins }) => origins[0].includes("api.mymemory.translated.net")
  );
  await dict.translateTextWithMeta("hello", "en", "es", {});
  assert.equal(dict._breaker.mymemory.fails, 1);

  const warningDict = loadDictionary(
    async () => jsonResponse({
      responseStatus: 403,
      responseData: { translatedText: "MYMEMORY WARNING: quota exceeded" }
    }),
    async ({ origins }) => origins[0].includes("api.mymemory.translated.net")
  );
  await warningDict.translateTextWithMeta("hello", "en", "es", {});
  assert.equal(warningDict._breaker.mymemory.fails, 1);
}

async function testAllProvidersFail() {
  const dict = loadDictionary(async () => failedResponse());
  const result = await dict.translateTextWithMeta("hello", "en", "es", {});
  assert.equal(result.translation, null);
}

async function testBatchStopsAfterAllProvidersFail() {
  const calls = { google: 0, lingva: 0, mymemory: 0 };
  const dict = loadDictionary(async (url) => {
    if (url.includes("translate.googleapis.com")) calls.google++;
    else if (url.includes("lingva.ml")) calls.lingva++;
    else calls.mymemory++;
    return failedResponse();
  });

  const result = await dict.translateBatch(
    ["one", "two", "three", "four", "five"],
    "en",
    "es",
    {}
  );

  assert.deepEqual(Array.from(result.translations), ["", "", "", "", ""]);
  assert.equal(calls.google + calls.lingva + calls.mymemory, 6);
  assert.equal(calls.google, 2);
  assert.equal(calls.lingva, 2);
  assert.equal(calls.mymemory, 2);
}

async function testBatchNewlineAndPerLineFallback() {
  const batchDict = loadDictionary(async (url) => {
    const text = new URL(url).searchParams.get("q");
    return googleResponse(text.split("\n").map((line) => "tr:" + line).join("\n"));
  });
  const batch = await batchDict.translateBatch(["one", "two", "three"], "en", "es", {});
  assert.deepEqual(Array.from(batch.translations), ["tr:one", "tr:two", "tr:three"]);

  const fallbackDict = loadDictionary(async (url) => {
    const text = new URL(url).searchParams.get("q");
    return googleResponse(text.includes("\n") ? "combined response" : "tr:" + text);
  });
  const fallback = await fallbackDict.translateBatch(["one", "two", "three"], "en", "es", {});
  assert.deepEqual(Array.from(fallback.translations), ["tr:one", "tr:two", "tr:three"]);
}

async function testBatchContinuesAfterOneLineFails() {
  const dict = loadDictionary(async (url) => {
    const text = new URL(url).searchParams.get("q");
    if (text.includes("\n")) return googleResponse("combined response");
    if (text === "two") return failedResponse();
    return googleResponse("tr:" + text);
  });
  const result = await dict.translateBatch(["one", "two", "three"], "en", "es", {});
  assert.deepEqual(Array.from(result.translations), ["tr:one", "", "tr:three"]);
}

async function testNoTranslatorPermission() {
  const dict = loadDictionary(async () => {
    throw new Error("fetch should not run");
  }, async () => false);
  assert.equal(await dict.hasAnyTranslator(), false);
}

async function testPersistentBackgroundCache() {
  const stored = new Map();
  let storageWrites = 0;
  let failCacheWrites = false;
  const warnings = [];
  let onMessage;
  const event = { addListener() {} };
  const context = vm.createContext({
    chrome: {
      permissions: { onAdded: event },
      runtime: {
        onInstalled: event,
        onStartup: event,
        onMessage: { addListener(listener) { onMessage = listener; } },
        onConnectExternal: event,
        onConnect: event,
        id: "test-extension",
        getURL: (url) => url,
        openOptionsPage() {}
      },
      storage: {
        local: {
          async get(key) { return stored.has(key) ? { [key]: stored.get(key) } : {}; },
          async set(values) {
            storageWrites++;
            if (failCacheWrites && Object.prototype.hasOwnProperty.call(values, "tlr_tx_cache")) {
              throw new Error("storage unavailable");
            }
            Object.entries(values).forEach(([key, value]) => stored.set(key, value));
          },
          async remove(keys) { (Array.isArray(keys) ? keys : [keys]).forEach((key) => stored.delete(key)); }
        },
        onChanged: event
      },
      contextMenus: {
        onClicked: event,
        removeAll(callback) { if (callback) callback(); },
        create() {}
      },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      tabs: {
        async query() { return []; },
        async sendMessage() {},
        async create() {}
      }
    },
    fetch: async () => failedResponse(),
    console: Object.assign({}, console, {
      warn(...args) { warnings.push(args); }
    }),
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    importScripts() {}
  });
  vm.runInContext(commonSource, context, { filename: "lib/common.js" });
  context.TLR.storage.ensure = async () => ({
    settings: { targetLang: "es", nativeLang: "fr", dictionaryProvider: "wiktionary" },
    savedItems: []
  });
  context.TLR.storage.subscribe = () => () => {};
  context.TLR.dict.hasAnyTranslator = async () => true;
  let translateCalls = 0;
  context.TLR.dict.translateBatch = async (texts) => {
    translateCalls++;
    return {
      translations: texts.map((text) => "translated:" + text),
      source: "Google Translate"
    };
  };
  vm.runInContext(backgroundSource, context, { filename: "background.js" });

  const request = (text) => new Promise((resolve) => {
    onMessage({
      type: "tlr:translateBatch",
      texts: [text || "hola"],
      sourceLang: "es"
    }, {}, resolve);
  });
  const first = await request();
  assert.equal(storageWrites, 1);
  const second = await request();

  assert.equal(first.translations[0], "translated:hola");
  assert.equal(first.cached, false);
  assert.equal(second.translations[0], "translated:hola");
  assert.equal(second.cached, true);
  assert.equal(translateCalls, 1, "the second request is served from chrome.storage.local");
  assert.equal(storageWrites, 1, "a pure cache hit does not write storage");

  failCacheWrites = true;
  const uncached = await request("adios");
  assert.equal(uncached.ok, true);
  assert.equal(uncached.translations[0], "translated:adios");
  assert.equal(storageWrites, 2);
  assert.equal(warnings[0][0], "Talal Reactor: translation cache write failed");
}

(async () => {
  await testGooglePrimarySuccess();
  await testGoogleBreakerFallsThrough();
  await testEmptyResponsesKeepBreakerClosed();
  await testMyMemoryQuotaCountsAsOutage();
  await testAllProvidersFail();
  await testBatchStopsAfterAllProvidersFail();
  await testBatchNewlineAndPerLineFallback();
  await testBatchContinuesAfterOneLineFails();
  await testNoTranslatorPermission();
  await testPersistentBackgroundCache();
  console.log("Translation tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
