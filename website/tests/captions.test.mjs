import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));
const commonSource = readFileSync(path.join(rootDir, "extension", "lib", "common.js"), "utf8");

function loadSubs() {
  const context = vm.createContext({
    chrome: { runtime: { getURL: (file) => file } },
    console,
    setTimeout,
    clearTimeout,
    URL
  });
  vm.runInContext(commonSource, context, { filename: "extension/lib/common.js" });
  return context.TLR.subs;
}

test("collapses exact screenshot rolling sequence into a single clean cue", () => {
  const subs = loadSubs();
  const updates = [
    { t: 6.0, text: "Halt den Mund, er hat meine Größe genommen. Es sieht aus wie Yo, was" },
    { t: 7.0, text: "genommen. Es sieht aus wie Yo, was" },
    { t: 7.1, text: "genommen. Es sieht aus wie Yo, was ist" },
    { t: 7.2, text: "genommen. Es sieht aus wie Yo, was ist los" },
    { t: 7.3, text: "genommen. Es sieht aus wie Yo, was ist los," },
    { t: 8.0, text: "genommen. Es sieht aus wie Yo, was ist los, Alter" },
    { t: 8.1, text: "genommen. Es sieht aus wie Yo, was ist los, Alter?" }
  ];

  const cues = [];
  for (const u of updates) {
    subs.upsertRollingCue(cues, u.text, u.t, { defaultDuration: 4 });
  }

  assert.equal(cues.length, 1);
  assert.equal(
    cues[0].text,
    "Halt den Mund, er hat meine Größe genommen. Es sieht aus wie Yo, was ist los, Alter?"
  );
  assert.equal(cues[0].start, 6.0);
  assert.ok(cues[0].end >= 12.1);

  // Batch collapse should produce the exact same single cue.
  const batch = subs.collapseRollingCues(updates.map((u) => ({ start: u.t, end: u.t + 4, text: u.text })));
  assert.equal(batch.length, 1);
  assert.equal(batch[0].text, cues[0].text);
});

test("starts a second cue after sentence end and strips outgoing cue[n-2] prefix", () => {
  const subs = loadSubs();
  const updates = [
    { t: 6.0, text: "Halt den Mund, er hat meine Größe genommen. Es sieht aus wie Yo, was" },
    { t: 7.0, text: "genommen. Es sieht aus wie Yo, was ist los, Alter" },
    { t: 8.0, text: "was ist los, Alter? Ich kann" },
    { t: 8.2, text: "was ist los, Alter? Ich kann das" },
    { t: 8.4, text: "was ist los, Alter? Ich kann das nicht glauben." }
  ];

  const cues = [];
  for (const u of updates) {
    subs.upsertRollingCue(cues, u.text, u.t, { defaultDuration: 4 });
  }

  assert.equal(cues.length, 2);
  assert.equal(
    cues[0].text,
    "Halt den Mund, er hat meine Größe genommen. Es sieht aus wie Yo, was ist los, Alter?"
  );
  assert.equal(cues[1].text, "Ich kann das nicht glauben.");
});

test("applies punctuation update even when top line scrolls off without new words", () => {
  const subs = loadSubs();
  const cues = [];
  subs.upsertRollingCue(
    cues,
    "Halt den Mund, er hat meine Größe genommen. Es sieht aus wie Yo, was ist los, Alter",
    6.0,
    { defaultDuration: 4 }
  );
  const res = subs.upsertRollingCue(
    cues,
    "genommen. Es sieht aus wie Yo, was ist los, Alter?",
    7.0,
    { defaultDuration: 4 }
  );

  assert.equal(cues.length, 1);
  assert.equal(res.changed, true);
  assert.equal(
    cues[0].text,
    "Halt den Mund, er hat meine Größe genommen. Es sieht aus wie Yo, was ist los, Alter?"
  );

  // Repeating identical scroll-off suffix reports changed: false.
  const repeat = subs.upsertRollingCue(
    cues,
    "genommen. Es sieht aus wie Yo, was ist los, Alter?",
    7.2,
    { defaultDuration: 4 }
  );
  assert.equal(cues.length, 1);
  assert.equal(repeat.changed, false);
});

test("does not falsely treat word substrings as suffix/prefix matches", () => {
  const subs = loadSubs();
  const cues = [];
  subs.upsertRollingCue(cues, "was ist los", 1.0, { defaultDuration: 4 });
  const r1 = subs.upsertRollingCue(cues, "os", 1.5, { defaultDuration: 4 });
  assert.equal(r1.changed, true);
  assert.equal(cues.length, 2);

  const cues2 = [];
  subs.upsertRollingCue(cues2, "was ist los", 1.0, { defaultDuration: 4 });
  const r2 = subs.upsertRollingCue(cues2, "wa", 1.5, { defaultDuration: 4 });
  assert.equal(r2.changed, true);
  assert.equal(cues2.length, 2);
});

test("ignores brief flicker back to shorter prefix", () => {
  const subs = loadSubs();
  const cues = [];
  subs.upsertRollingCue(cues, "Das ist ein langer Satz", 1.0, { defaultDuration: 4 });
  const flicker = subs.upsertRollingCue(cues, "Das ist ein", 1.5, { defaultDuration: 4 });
  assert.equal(flicker.changed, false);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, "Das ist ein langer Satz");
});

test("splits long running text on maxWords and maxDuration", () => {
  const subs = loadSubs();
  const cues = [];
  let text = "one two three four five";
  subs.upsertRollingCue(cues, text, 0, { maxWords: 8, maxDuration: 10 });
  text += " six seven eight nine";
  subs.upsertRollingCue(cues, text, 1.0, { maxWords: 8, maxDuration: 10 });
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, "one two three four five");
  assert.equal(cues[1].text, "six seven eight nine");

  const timed = [];
  subs.upsertRollingCue(timed, "hello world", 0, { maxWords: 18, maxDuration: 5 });
  subs.upsertRollingCue(timed, "hello world again", 6.5, { maxWords: 18, maxDuration: 5 });
  assert.equal(timed.length, 2);
  assert.equal(timed[0].text, "hello world");
  assert.equal(timed[1].text, "again");
});

test("passes normal non-rolling human subtitles through untouched, including 1-word coincidence", () => {
  const subs = loadSubs();
  const input = [
    { start: 0.0, end: 2.0, text: "Wir treffen uns heute Abend im Park." },
    { start: 2.2, end: 4.5, text: "Park ist direkt neben dem Bahnhof." },
    { start: 5.0, end: 7.5, text: "Hast du die Tickets schon gekauft?" },
    { start: 8.0, end: 10.0, text: "Ja, ich habe sie auf meinem Handy." }
  ];
  const out = subs.collapseRollingCues(input);
  assert.deepEqual(
    Array.from(out, (c) => c.text),
    input.map((c) => c.text)
  );
});

test("handles unsorted and duplicate-timestamp cues cleanly", () => {
  const subs = loadSubs();
  const input = [
    { start: 2.0, end: 5.0, text: "Hallo Welt wie geht" },
    { start: 1.0, end: 4.0, text: "Hallo Welt" },
    { start: 2.0, end: 5.0, text: "Hallo Welt wie geht es" },
    { start: 1.5, end: 4.5, text: "Hallo Welt wie" }
  ];
  const out = subs.collapseRollingCues(input);
  assert.equal(out.length, 1);
  assert.equal(out[0].text, "Hallo Welt wie geht es");
});

test("handles standalone punctuation tokens during prefix extension", () => {
  const subs = loadSubs();
  const cues = [];
  subs.upsertRollingCue(cues, "- Hallo Welt", 1.0, { defaultDuration: 4 });
  subs.upsertRollingCue(cues, "- Hallo Welt wie gehts", 1.5, { defaultDuration: 4 });
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, "- Hallo Welt wie gehts");
});

const pageBridgeSource = readFileSync(path.join(rootDir, "extension", "pageBridge.js"), "utf8");

function loadPageBridge({ href, player, ytInitialPlayerResponse, fetchImpl }) {
  const messageHandlers = [];
  const posted = [];
  const button = {
    attrs: { "aria-pressed": "true" },
    getAttribute(name) { return this.attrs[name] ?? null; },
    clicked: 0,
    click() {
      this.clicked++;
      this.attrs["aria-pressed"] = this.attrs["aria-pressed"] === "true" ? "false" : "true";
    }
  };
  const win = {
    location: new URL(href || "https://www.youtube.com/watch?v=abc123"),
    ytInitialPlayerResponse,
    fetch: fetchImpl || (async () => ({ ok: false, status: 404, text: async () => "" })),
    XMLHttpRequest: function () {},
    addEventListener(type, fn) { if (type === "message") messageHandlers.push(fn); },
    postMessage(msg) { posted.push(msg); }
  };
  win.XMLHttpRequest.prototype = { open() {}, addEventListener() {} };
  const doc = {
    getElementById(id) { return id === "movie_player" ? player || null : null; },
    querySelector(sel) { return sel === ".ytp-subtitles-button" ? button : null; }
  };
  const context = vm.createContext({
    window: win,
    document: doc,
    URL,
    Date,
    Promise,
    Map,
    Set,
    setTimeout,
    clearTimeout,
    console
  });
  vm.runInContext(pageBridgeSource, context, { filename: "extension/pageBridge.js" });
  const send = (type, payload) =>
    new Promise((resolve, reject) => {
      const id = "t-" + Math.random().toString(36).slice(2);
      const listener = (msg) => {
        if (msg && msg.id === id) {
          if (msg.ok) resolve(msg.result);
          else reject(new Error(msg.error || "bridge error"));
        }
      };
      const origPost = win.postMessage;
      win.postMessage = (msg) => {
        origPost(msg);
        listener(msg);
      };
      for (const h of messageHandlers) {
        h({
          source: win,
          data: Object.assign({ __tlr: true, from: "tlr-content", type, id }, payload)
        });
      }
    });
  return { win, posted, button, send };
}

test("pageBridge returns hasTracks: null (not false) while player response is still loading on refresh", async () => {
  const bridge = loadPageBridge({
    href: "https://www.youtube.com/watch?v=refresh1",
    player: null,
    ytInitialPlayerResponse: null
  });
  const res = await bridge.send("getCaptions", { targetLanguage: "de", nativeLanguage: "ar" });
  assert.equal(res.hasTracks, null);
  assert.equal(res.playerReady, false);

  const en = await bridge.send("enableCaptions", { targetLanguage: "de" });
  assert.equal(en.pressed, true);
  assert.equal(en.hasResponse, false);
  assert.equal(bridge.button.clicked, 0);
});

test("pageBridge loads captions module before reading tracklist in enableCaptions", async () => {
  const order = [];
  let loaded = false;
  const track = {
    languageCode: "de",
    vssId: ".de",
    baseUrl: "https://www.youtube.com/api/timedtext?v=refresh2&lang=de"
  };
  const player = {
    loadModule(name) {
      order.push("loadModule:" + name);
      loaded = true;
    },
    getOption(mod, key) {
      order.push("getOption:" + mod + ":" + key);
      return loaded && mod === "captions" && key === "tracklist" ? [track] : [];
    },
    setOption(mod, key, val) {
      order.push("setOption:" + mod + ":" + key + ":" + (val && val.languageCode));
    },
    getPlayerResponse() {
      return {
        videoDetails: { videoId: "refresh2" },
        captions: { playerCaptionsTracklistRenderer: { captionTracks: [track] } }
      };
    }
  };
  const bridge = loadPageBridge({
    href: "https://www.youtube.com/watch?v=refresh2",
    player
  });
  const res = await bridge.send("enableCaptions", { targetLanguage: "de" });
  assert.equal(res.tracks.length, 1);
  assert.equal(res.hasResponse, true);
  assert.equal(order[0], "loadModule:captions");
  assert.ok(order.indexOf("loadModule:captions") < order.indexOf("getOption:captions:tracklist"));
});

test("pageBridge notifies content script when YouTube timedtext response arrives without self-looping", async () => {
  const body = JSON.stringify({
    events: [{ tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: "Hallo Welt" }] }]
  });
  let rawFetchCalls = 0;
  const bridge = loadPageBridge({
    href: "https://www.youtube.com/watch?v=refresh3",
    player: {
      loadModule() {},
      setOption() {},
      getPlayerResponse() {
        return {
          videoDetails: { videoId: "refresh3" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [{
                languageCode: "de",
                vssId: ".de",
                baseUrl: "https://www.youtube.com/api/timedtext?v=refresh3&lang=de"
              }]
            }
          }
        };
      }
    },
    fetchImpl: async () => {
      rawFetchCalls++;
      return {
        ok: true,
        status: 200,
        clone() { return { text: async () => body }; },
        text: async () => body
      };
    }
  });

  // Simulate YouTube itself fetching timedtext on page refresh.
  await bridge.win.fetch("https://www.youtube.com/api/timedtext?v=refresh3&lang=de&fmt=json3");
  await new Promise((r) => setTimeout(r, 20));
  const notifications = bridge.posted.filter((m) => m && m.type === "youtubeCaptionCaptured");
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].videoId, "refresh3");
  assert.equal(notifications[0].language, "de");

  // getCaptions uses the captured response (and rawFetch would bypass wrapper anyway).
  const res = await bridge.send("getCaptions", { targetLanguage: "de", nativeLanguage: "de" });
  assert.equal(res.target.length, 1);
  assert.equal(res.target[0].text, "Hallo Welt");
  assert.equal(rawFetchCalls, 1);
  assert.equal(bridge.posted.filter((m) => m && m.type === "youtubeCaptionCaptured").length, 1);
});

test("pageBridge disableCaptions turns pressed CC button off and is a no-op when already off", async () => {
  const bridge = loadPageBridge({
    href: "https://www.youtube.com/watch?v=off1",
    player: null
  });
  assert.equal(bridge.button.getAttribute("aria-pressed"), "true");
  const first = await bridge.send("disableCaptions", {});
  assert.equal(first.hasButton, true);
  assert.equal(first.pressed, false);
  assert.equal(bridge.button.clicked, 1);

  const second = await bridge.send("disableCaptions", {});
  assert.equal(second.hasButton, true);
  assert.equal(second.pressed, false);
  assert.equal(bridge.button.clicked, 1);
});

test("content.js persists youtubeCaptionsDisabled across refresh, navigation, and extension toggle", () => {
  const contentSource = readFileSync(path.join(rootDir, "extension", "content.js"), "utf8");
  assert.match(contentSource, /S\.youtubeCaptionsUserDisabled\s*=\s*isYouTubeHost\s*&&\s*!!S\.settings\.youtubeCaptionsDisabled;/);
  assert.match(contentSource, /updateSetting\("youtubeCaptionsDisabled",\s*wantDisabled,\s*true\)/);
  assert.match(contentSource, /function onYoutubeCaptionsClick\(event\)[\s\S]*?!event\.isTrusted/);
  assert.match(contentSource, /function onYoutubeCaptionKeydown\(event\)[\s\S]*?!event\.isTrusted/);
  assert.match(contentSource, /function onNavigate\(\)[\s\S]*?S\.youtubeCaptionsUserDisabled\s*=\s*isYouTubeHost\s*&&\s*!!S\.settings\.youtubeCaptionsDisabled;/);
  assert.match(contentSource, /async function gatherCues\(video\)[\s\S]*?if\s*\(isYouTubeHost\s*&&\s*S\.youtubeCaptionsUserDisabled\)\s*return;/);
  assert.match(contentSource, /async function toggleExtension\(\)[\s\S]*?S\.youtubeCaptionsEnabled\s*=\s*!S\.youtubeCaptionsUserDisabled;/);
});

test("aniworld translates exact target lines instead of pairing mismatched native tracks", () => {
  const contentSource = readFileSync(path.join(rootDir, "extension", "content.js"), "utf8");
  const applyStart = contentSource.indexOf("function applyMatchedAnimeSub(");
  const applyEnd = contentSource.indexOf("function currentSeriesKey(", applyStart);
  const applyBlock = contentSource.slice(applyStart, applyEnd);
  assert.match(applyBlock, /S\.nativeCues\s*=\s*\[\];/);
  assert.match(applyBlock, /S\.nativeTranslationError\s*=\s*"no-native-track";/);
  assert.match(applyBlock, /S\.fallbackQueueRunId\+\+;/);
  assert.match(applyBlock, /startFallbackTranslation\(/);
});

test("nativeForCue joins overlapping native cues and never falls back to distant unrelated cues", () => {
  const contentSource = readFileSync(path.join(rootDir, "extension", "content.js"), "utf8");
  const fnStart = contentSource.indexOf("function nativeForCue(");
  const fnEnd = contentSource.indexOf("async function translateCueBatch(", fnStart);
  const fnCode = contentSource.slice(fnStart, fnEnd);

  const ctx = vm.createContext({
    S: {
      settings: { targetLang: "de", nativeLang: "ar" },
      nativeCues: [],
      fallbackNativeMap: new Map()
    },
    TLR: null,
    fallbackCueKey: (c) => `de|ar|${(c.text || "").trim()}`
  });
  vm.runInContext(commonSource, ctx, { filename: "common.js" });
  vm.runInContext(fnCode, ctx, { filename: "nativeForCue.js" });

  // Multi-sentence German cue spanning two Arabic cues -> joins both sentences cleanly.
  ctx.S.nativeCues = [
    { start: 10.0, end: 11.8, text: "شكراً على الطعام." },
    { start: 11.9, end: 14.0, text: "أود مواصلة المحادثة." },
    { start: 30.0, end: 32.0, text: "أكيد" }
  ];
  const joined = ctx.nativeForCue({ start: 10.0, end: 14.0, text: "Danke fürs Essen. Ich würde fortsetzen." });
  assert.equal(joined.text, "شكراً على الطعام. أود مواصلة المحادثة.");

  // Target cue far away from any native cue -> returns null instead of leaking "أكيد".
  const distant = ctx.nativeForCue({ start: 20.0, end: 22.0, text: "Tut mir leid." });
  assert.equal(distant, null);
});
