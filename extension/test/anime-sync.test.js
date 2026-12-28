"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const extensionRoot = path.resolve(__dirname, "..");
const commonSource = fs.readFileSync(path.join(extensionRoot, "lib", "common.js"), "utf8");
const backgroundSource = fs.readFileSync(path.join(extensionRoot, "background.js"), "utf8");

function createMockEnv(opts = {}) {
  const localStore = new Map();
  const sessionStore = new Map();
  const tabMessages = [];
  const createdTabs = [];
  const removedTabs = [];
  let onMessage;
  const noopEvent = { addListener() {} };

  const context = vm.createContext({
    chrome: {
      permissions: { onAdded: noopEvent, contains: async () => true },
      runtime: {
        onInstalled: noopEvent,
        onStartup: noopEvent,
        onMessage: { addListener(fn) { onMessage = fn; } },
        onConnectExternal: noopEvent,
        onConnect: noopEvent,
        id: "test-extension",
        getURL: (file) => file,
        openOptionsPage() {}
      },
      storage: {
        local: {
          async get(key) { return localStore.has(key) ? { [key]: localStore.get(key) } : {}; },
          async set(values) { Object.entries(values).forEach(([k, v]) => localStore.set(k, v)); },
          async remove(keys) { (Array.isArray(keys) ? keys : [keys]).forEach((k) => localStore.delete(k)); }
        },
        session: {
          async get(key) { return sessionStore.has(key) ? { [key]: sessionStore.get(key) } : {}; },
          async set(values) { Object.entries(values).forEach(([k, v]) => sessionStore.set(k, v)); },
          async remove(keys) { (Array.isArray(keys) ? keys : [keys]).forEach((k) => sessionStore.delete(k)); },
          async setAccessLevel() {}
        },
        onChanged: noopEvent
      },
      contextMenus: {
        onClicked: noopEvent,
        removeAll(cb) { if (cb) cb(); },
        create() {}
      },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      tabs: {
        onRemoved: noopEvent,
        onUpdated: noopEvent,
        async query() { return []; },
        async sendMessage(tabId, msg) { tabMessages.push({ tabId, msg }); },
        async create(createProps) {
          const tab = { id: 900 + createdTabs.length, url: createProps.url, active: !!createProps.active };
          createdTabs.push(tab);
          if (opts.onTabCreated) setTimeout(() => opts.onTabCreated(tab, sendMessage), 10);
          return tab;
        },
        async remove(tabId) { removedTabs.push(tabId); },
        async update() {},
        async get() { return null; }
      }
    },
    fetch: opts.fetch || (async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" })),
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    Response,
    importScripts() {}
  });

  vm.runInContext(commonSource, context, { filename: "lib/common.js" });
  vm.runInContext(backgroundSource, context, { filename: "background.js" });

  const sendMessage = (msg, sender = {}) => new Promise((resolve) => {
    onMessage(msg, sender, resolve);
  });

  return { TLR: context.TLR, sendMessage, localStore, sessionStore, tabMessages, createdTabs, removedTabs };
}

async function testSubtitleParsingWithShortVttTimestamps() {
  const { TLR } = createMockEnv();
  const vtt = "\uFEFFWEBVTT\n\nNOTE comment\n\n01:02.500 --> 01:05.000 align:middle\n<c.cyan>Hallo Welt!</c>\n\n00:02:10.000 --> 00:02:13.250\n{\\an8}Wie geht&apos;s?";
  const cues = TLR.subs.parse(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 62.5);
  assert.equal(cues[0].end, 65);
  assert.equal(cues[0].text, "Hallo Welt!");
  assert.equal(cues[1].start, 130);
  assert.equal(cues[1].text, "Wie geht's?");
}

async function testMetadataNormalizationAndMatching() {
  const { TLR } = createMockEnv();
  const nexusMeta = TLR.anime.parseEpisodeMetadata({
    url: "https://anime.nexus/watch/attack-on-titan-2nd-season/episode-5",
    title: "Watch Attack on Titan 2nd Season Episode 5 - Anime Nexus"
  });
  assert.equal(nexusMeta.normalizedTitle, "attack on titan");
  assert.equal(nexusMeta.season, 2);
  assert.equal(nexusMeta.episode, 5);

  const aniworldMeta = TLR.anime.parseEpisodeMetadata({
    url: "https://aniworld.to/anime/stream/attack-on-titan/staffel-2/episode-5",
    title: "Staffel 2 Episode 5 von Attack on Titan | AniWorld.to - Serien streamen",
    h1: "Attack on Titan"
  });
  assert.equal(aniworldMeta.normalizedTitle, "attack on titan");
  assert.equal(aniworldMeta.season, 2);
  assert.equal(aniworldMeta.episode, 5);

  const store = TLR.anime.ensureStore({
    items: [
      {
        id: "attack-on-titan::s2e5",
        title: "Attack on Titan",
        normalizedTitle: "attack on titan",
        altTitles: ["shingeki no kyojin"],
        season: 2,
        episode: 5,
        tracks: [{ lang: "de", format: "vtt", raw: "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHallo" }]
      }
    ]
  });

  const exact = TLR.anime.findBestMatch(store, aniworldMeta);
  assert.equal(exact.matchType, "exact");
  assert.equal(exact.item.id, "attack-on-titan::s2e5");

  const wrongSeason = TLR.anime.findBestMatch(store, {
    normalizedTitle: "attack on titan",
    season: 1,
    episode: 5
  });
  // Exact season+ep doesn't exist, and cross-season fallback matches same title + episode
  assert.equal(wrongSeason.item.id, "attack-on-titan::s2e5");

  const wrongEpisode = TLR.anime.findBestMatch(store, {
    normalizedTitle: "attack on titan",
    season: 2,
    episode: 6
  });
  assert.equal(wrongEpisode, null);
}

async function testAssParsingAndLeadingFranchiseAndEpisodeH1() {
  const { TLR, sendMessage } = createMockEnv();
  const ass = [
    "[Script Info]",
    "Title: Frieren",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    "Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\pos(320,240)\\i1}Hallo{\\i0}\\NFrieren!",
    "Dialogue: 0,0:00:04.00,0:00:05.00,Signs,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}"
  ].join("\n");
  const cues = TLR.subs.parse(ass);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 1);
  assert.equal(cues[0].end, 3.5);
  assert.equal(cues[0].text, "Hallo\nFrieren!");

  // Episode-only h1 must not override seriesTitle on anime.nexus
  const nexusEpMeta = TLR.anime.parseEpisodeMetadata({
    url: "https://anime.nexus/watch/ab12cd34?ep=7",
    seriesTitle: "Frieren: Beyond Journey's End",
    h1: "Episode 7: Like a Fairy Tale",
    title: "Watch Frieren: Beyond Journey's End Episode 7 - Anime Nexus"
  });
  assert.equal(nexusEpMeta.normalizedTitle, "frieren beyond journeys end");
  assert.equal(nexusEpMeta.episode, 7);

  await sendMessage({
    type: "tlr:animeSubSave",
    entry: {
      seriesTitle: "Frieren: Beyond Journey's End",
      title: nexusEpMeta.title,
      season: 1,
      episode: 7,
      sourceSite: "anime.nexus",
      sourceUrl: "https://anime.nexus/watch/ab12cd34?ep=7",
      tracks: [{ lang: "de", format: "ass", raw: ass }]
    }
  });

  // Matches German aniworld.to title sharing the leading franchise word ("Frieren")
  const aniMatch = await sendMessage({
    type: "tlr:animeSubMatch",
    query: TLR.anime.parseEpisodeMetadata({
      url: "https://aniworld.to/anime/stream/frieren-nach-dem-ende-der-reise/staffel-1/episode-7",
      title: "Staffel 1 Episode 7 von Frieren - Nach dem Ende der Reise | AniWorld.to",
      h1: "Frieren - Nach dem Ende der Reise"
    })
  });
  assert.equal(aniMatch.ok, true);
  assert(aniMatch.match && aniMatch.match.item);
  assert.equal(aniMatch.match.matchType, "fuzzy");
  assert.equal(aniMatch.match.item.tracks[0].format, "ass");
}

async function testEndToEndCrossSiteStorageAndFallback() {
  const { sendMessage, localStore, sessionStore, tabMessages } = createMockEnv();

  // 1. Save subtitle while visiting anime.nexus
  const vttRaw = "WEBVTT\n\n00:00:10.000 --> 00:00:12.500\nDas ist ein Test.\n\n00:00:15.000 --> 00:00:18.000\nGuten Morgen!";
  const saveRes = await sendMessage({
    type: "tlr:animeSubSave",
    entry: {
      title: "Case Closed Episode 12",
      displayTitle: "Case Closed",
      season: 1,
      episode: 12,
      sourceSite: "anime.nexus",
      sourceUrl: "https://anime.nexus/watch/case-closed/episode-12",
      tracks: [{ lang: "de", label: "Deutsch", format: "vtt", raw: vttRaw }]
    }
  });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.totalCount, 1);
  // Tracks are kept in session storage only; nothing is written to disk.
  assert(sessionStore.has("tlr_anime_subs"));
  assert.equal(localStore.has("tlr_anime_subs"), false);

  // 2. Open aniworld.to with German title ("Detektiv Conan") & embedded third-party iframe
  const aniworldMeta = {
    site: "aniworld",
    pageUrl: "https://aniworld.to/anime/stream/detektiv-conan/staffel-1/episode-12",
    title: "Detektiv Conan",
    normalizedTitle: "detektiv conan",
    slugNormalized: "detektiv conan",
    altTitles: ["detektiv conan"],
    season: 1,
    episode: 12,
    episodeKey: "detektiv conan::s1e12"
  };
  await sendMessage(
    { type: "tlr:setTabContext", site: "aniworld", pageUrl: aniworldMeta.pageUrl, context: aniworldMeta },
    { tab: { id: 42, url: aniworldMeta.pageUrl } }
  );

  // Embedded iframe (on another domain) reads context for tab 42
  const iframeCtx = await sendMessage({ type: "tlr:getTabContext" }, { tab: { id: 42, url: aniworldMeta.pageUrl } });
  assert.equal(iframeCtx.ok, true);
  assert.equal(iframeCtx.context.title, "Detektiv Conan");

  // With only one recent Episode 12 saved, it auto-matches via recent episode fallback
  const recentMatch = await sendMessage({ type: "tlr:animeSubMatch" }, { tab: { id: 42, url: aniworldMeta.pageUrl } });
  assert.equal(recentMatch.ok, true);
  assert.equal(recentMatch.match.matchType, "recent");
  assert.equal(recentMatch.match.item.id, saveRes.item.id);

  // 3. Timing offset adjustment (+2.5s) persists and broadcasts to iframe
  const offRes = await sendMessage({
    type: "tlr:animeSubSetOffset",
    tabId: 42,
    offsetKey: aniworldMeta.episodeKey,
    offset: 2.5
  });
  assert.equal(offRes.ok, true);
  assert.equal(offRes.offset, 2.5);
  assert(tabMessages.some((m) => m.tabId === 42 && m.msg.type === "tlr:animeSubOffsetUpdated" && m.msg.offset === 2.5));

  const matchedNow = await sendMessage({ type: "tlr:animeSubMatch" }, { tab: { id: 42, url: aniworldMeta.pageUrl } });
  assert.equal(matchedNow.match.item.id, saveRes.item.id);
  assert.equal(matchedNow.match.offset, 2.5);

  // 4. Saving a newer episode replaces the previous one so tracks never pile up.
  const secondSave = await sendMessage({
    type: "tlr:animeSubSave",
    entry: {
      title: "Other Show Episode 12",
      displayTitle: "Other Show",
      season: 1,
      episode: 12,
      sourceSite: "anime.nexus",
      sourceUrl: "https://anime.nexus/watch/other-show/episode-12",
      tracks: [{ lang: "de", format: "vtt", raw: vttRaw }]
    }
  });
  assert.equal(secondSave.ok, true);
  assert.equal(secondSave.totalCount, 1, "only the current episode is kept");
  assert.notEqual(secondSave.item.id, saveRes.item.id);

  const switched = await sendMessage({ type: "tlr:animeSubMatch" }, { tab: { id: 42, url: aniworldMeta.pageUrl } });
  assert.equal(switched.ok, true);
  assert(switched.match, "the newly saved episode is available");
  assert.equal(switched.match.item.id, secondSave.item.id);
  // The previous episode was dropped, so its stored offset is gone too.
  assert.equal(switched.match.offset, 0);
}

async function testStoryboardThumbnailTracksAreIgnored() {
  const { TLR } = createMockEnv();
  // Storyboard/thumbnail WebVTT (used for seek previews) must never be treated as subtitles.
  const storyboard = [
    "WEBVTT",
    "",
    "00:00:00.000 --> 00:00:05.000",
    "https://assets.anime.nexus/storage/app/thumbnails/public/685/770/712/685770712b887860932726.jpg#xywh=0,0,320,180",
    "",
    "00:00:05.000 --> 00:00:10.000",
    "https://assets.anime.nexus/storage/app/thumbnails/public/685/770/712/685770712b887860932726.jpg#xywh=320,0,320,180"
  ].join("\n");
  assert.equal(TLR.subs.parse(storyboard).length, 0);
  assert.equal(TLR.subs.isStoryboardCueText("https://cdn.example.com/a.png#xywh=0,0,160,90"), true);
  assert.equal(TLR.subs.isStoryboardCueText("Guten Morgen!"), false);

  // Genuine subtitles still parse fine when nothing else is wrong.
  const realVtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHallo Welt";
  assert.equal(TLR.subs.parse(realVtt).length, 1);
}

async function testMultiSourceAutoFetchPipeline() {
  const sampleSrt = "1\n00:00:02,000 --> 00:00:04,500\nDas hat automatisch geklappt!\n";
  // 1. Direct OpenSubtitles v3 path via AniList + AniZip IMDB mapping
  const env1 = createMockEnv({
    fetch: async (url) => {
      if (url.includes("graphql.anilist.co")) {
        return {
          ok: true,
          json: async () => ({
            data: { Media: { id: 154587, idMal: 52991, title: { romaji: "Sousou no Frieren", english: "Frieren: Beyond Journey's End", native: "葬送のフリーレン" }, synonyms: [] } }
          })
        };
      }
      if (url.includes("api.ani.zip")) {
        return {
          ok: true,
          json: async () => ({
            mappings: { imdb_id: "tt22248376" },
            titles: { en: "Frieren: Beyond Journey's End", de: "Frieren: Nach dem Ende der Reise" }
          })
        };
      }
      if (url.includes("opensubtitles-v3.strem.io/subtitles/series/tt22248376:1:4.json")) {
        return {
          ok: true,
          json: async () => ({
            subtitles: [{ url: "https://subs5.strem.io/sub/de.srt", lang: "deu", subtitleFileName: "Frieren.S01E04.de.srt" }]
          })
        };
      }
      if (url === "https://subs5.strem.io/sub/de.srt") {
        return { ok: true, text: async () => sampleSrt };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
  });

  const autoRes = await env1.sendMessage({
    type: "tlr:autoFetchAnimeSub",
    tabId: 77,
    targetLang: "de",
    nativeLang: "en",
    query: env1.TLR.anime.parseEpisodeMetadata({
      url: "https://aniworld.to/anime/stream/frieren/staffel-1/episode-4",
      title: "Staffel 1 Episode 4 von Frieren | AniWorld.to",
      h1: "Frieren"
    })
  });
  assert.equal(autoRes.ok, true);
  assert.match(autoRes.source, /OpenSubtitles/);
  assert.equal(autoRes.item.tracks[0].lang, "de");
  assert.equal(env1.createdTabs.length, 0, "direct source does not open any tab");

  // Immediately available via local match on subsequent visits
  const localMatch = await env1.sendMessage({
    type: "tlr:animeSubMatch",
    query: env1.TLR.anime.parseEpisodeMetadata({
      url: "https://aniworld.to/anime/stream/frieren/staffel-1/episode-4",
      h1: "Frieren"
    })
  });
  assert.equal(localMatch.match.item.id, autoRes.item.id);

  // 2. Fallback to anime.nexus catalog + quiet background tab + auto-close when direct sources miss
  const env2 = createMockEnv({
    fetch: async (url) => {
      if (url.includes("api.anime.nexus/api/anime/shows")) {
        return {
          ok: true,
          json: async () => ({
            data: [{ id: "show-1", name: "Solo Leveling", name_alt: "Ore dake Level Up na Ken", episode_count: 12, type: "TV", release_date: "2024-01-07" }]
          })
        };
      }
      if (url.includes("api.anime.nexus/api/anime/details/episodes")) {
        return {
          ok: true,
          json: async () => ({
            data: [{ id: "ep-99", number: 3, slug: "episode-3" }],
            meta: { current_page: 1, last_page: 1, per_page: 15, total: 12 }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    },
    onTabCreated: (tab, send) => {
      send({
        type: "tlr:animeSubSave",
        entry: {
          seriesTitle: "Solo Leveling",
          title: "Solo Leveling Episode 3",
          season: 1,
          episode: 3,
          sourceSite: "anime.nexus",
          sourceUrl: tab.url,
          tracks: [{ lang: "en", format: "vtt", raw: "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nArise." }]
        }
      }, { tab: { id: tab.id, url: tab.url } });
    }
  });

  const nexusAuto = await env2.sendMessage({
    type: "tlr:autoFetchAnimeSub",
    tabId: 88,
    targetLang: "en",
    nativeLang: "en",
    query: env2.TLR.anime.parseEpisodeMetadata({
      url: "https://aniworld.to/anime/stream/solo-leveling/staffel-1/episode-3",
      h1: "Solo Leveling"
    })
  });
  assert.equal(nexusAuto.ok, true);
  assert.equal(nexusAuto.source, "anime.nexus");
  assert.equal(env2.createdTabs.length, 1);
  assert.equal(env2.createdTabs[0].active, false);
  assert.deepEqual(env2.removedTabs, [env2.createdTabs[0].id]);
}

async function testSubtitleOffsetEstimation() {
  const { TLR } = createMockEnv();
  // A reference track that is already perfectly synced to the video.
  const reference = [
    { start: 10, end: 12 }, { start: 14, end: 16 }, { start: 20, end: 22 },
    { start: 30, end: 33 }, { start: 40, end: 42 }, { start: 50, end: 52 },
    { start: 60, end: 62 }, { start: 70, end: 73 }
  ];
  // The cross-release target carries the same dialogue but 2.5s early, so it needs +2.5s.
  const earlyTarget = reference.map((c) => ({ start: c.start - 2.5, end: c.end - 2.5 }));
  const est = TLR.subs.estimateOffset(reference, earlyTarget, { minOffset: -10, maxOffset: 10, step: 0.5 });
  assert(est, "a constant offset should be detected");
  assert(Math.abs(est.offset - 2.5) < 0.2, "expected ~+2.5s, got " + est.offset);
  assert(est.score > 0.9, "aligned cues should score high, got " + est.score);

  // A late target needs a negative offset.
  const lateTarget = reference.map((c) => ({ start: c.start + 1.5, end: c.end + 1.5 }));
  const estLate = TLR.subs.estimateOffset(reference, lateTarget, { minOffset: -10, maxOffset: 10, step: 0.5 });
  assert(Math.abs(estLate.offset + 1.5) < 0.2, "expected ~-1.5s, got " + estLate.offset);

  // Cues that sit in the gaps between reference cues must not produce a confident match.
  const disjoint = [
    { start: 12.5, end: 13.2 }, { start: 16.5, end: 17.2 }, { start: 23, end: 23.7 },
    { start: 34, end: 34.7 }, { start: 43, end: 43.7 }, { start: 53, end: 53.7 },
    { start: 63, end: 63.7 }, { start: 74, end: 74.7 }
  ];
  const none = TLR.subs.estimateOffset(reference, disjoint, { minOffset: -10, maxOffset: 10, step: 0.5, minScore: 0.6 });
  assert.equal(none, null);

  // Too little data to be trusted.
  assert.equal(TLR.subs.estimateOffset(reference.slice(0, 3), earlyTarget.slice(0, 3)), null);
}

async function testPerSeriesOffsetMemory() {
  const { TLR, sendMessage } = createMockEnv();
  const seriesCtx = (ep) => TLR.anime.parseEpisodeMetadata({
    url: "https://aniworld.to/anime/stream/attack-on-titan/staffel-1/episode-" + ep,
    title: "Staffel 1 Episode " + ep + " von Attack on Titan | AniWorld.to",
    h1: "Attack on Titan"
  });
  const saveEpisode = (ep) => sendMessage({
    type: "tlr:animeSubSave",
    entry: {
      seriesTitle: "Attack on Titan",
      title: "Attack on Titan Episode " + ep,
      season: 1,
      episode: ep,
      sourceSite: "anime.nexus",
      sourceUrl: "https://anime.nexus/watch/aot/episode-" + ep,
      tracks: [{ lang: "de", format: "vtt", raw: "WEBVTT\n\n00:00:05.000 --> 00:00:08.000\nHallo" }]
    }
  });

  await saveEpisode(1);
  const ep1 = seriesCtx(1);
  assert.equal(ep1.episodeKey, TLR.anime.episodeKey(ep1));
  assert.equal(TLR.anime.seriesKey(ep1), "series::attack on titan");

  // A correction on episode 1 is stored for the episode and remembered for the series.
  await sendMessage({
    type: "tlr:animeSubSetOffset",
    offsetKey: ep1.episodeKey,
    seriesKey: TLR.anime.seriesKey(ep1),
    offset: -1.5
  });
  const m1 = await sendMessage({ type: "tlr:animeSubMatch", query: ep1 });
  assert.equal(m1.match.offset, -1.5);
  assert.equal(m1.match.offsetSource, "episode");

  // Saving a later episode drops the per-episode offset but keeps the series default,
  // so episode 2 inherits the same sync automatically.
  await saveEpisode(2);
  const ep2 = seriesCtx(2);
  const m2 = await sendMessage({ type: "tlr:animeSubMatch", query: ep2 });
  assert(m2.match, "episode 2 should match");
  assert.equal(m2.match.offset, -1.5);
  assert.equal(m2.match.offsetSource, "series");
}

async function testSelectTrackOverride() {
  const { TLR } = createMockEnv();
  const item = {
    tracks: [
      { lang: "de", label: "OpenSubtitles (de)", format: "srt", raw: "x" },
      { lang: "de", label: "GerDub transcript", format: "srt", raw: "y" },
      { lang: "ar", label: "Arabic", format: "srt", raw: "z" }
    ]
  };
  // Automatic selection: target = the German track, native = the Arabic one.
  const auto = TLR.anime.selectTrack(item, "de", "ar");
  assert.equal(auto.targetTrack, item.tracks[0]);
  assert.equal(auto.nativeTrack, item.tracks[2]);

  // An explicit pick (the second German file, e.g. a dub transcript) wins over the default.
  const forced = TLR.anime.selectTrack(item, "de", "ar", item.tracks[1]);
  assert.equal(forced.targetTrack, item.tracks[1]);
  assert.equal(forced.nativeTrack, item.tracks[2]);

  // A pick in a non-target language is honoured (needed for dub-vs-sub overrides).
  const cross = TLR.anime.selectTrack(item, "de", "ar", item.tracks[2]);
  assert.equal(cross.targetTrack, item.tracks[2]);
  assert.equal(cross.nativeTrack, null);

  // A stale track object that is not part of the item falls back to automatic selection.
  const stale = TLR.anime.selectTrack(item, "de", "ar", { lang: "de", raw: "gone" });
  assert.equal(stale.targetTrack, item.tracks[0]);
}

async function testMergeSentenceFragments() {
  const { TLR } = createMockEnv();

  // A lone word that finishes the previous, still-open sentence is rejoined (the reported
  // "…nach außen zu" / "tragen." split).
  const split = TLR.subs.mergeSentenceFragments([
    { start: 242.0, end: 243.6, text: "Religion, seinen Glauben nach außen zu" },
    { start: 243.7, end: 244.4, text: "tragen." }
  ]);
  assert.equal(split.length, 1);
  assert.equal(split[0].text, "Religion, seinen Glauben nach außen zu tragen.");
  assert.equal(split[0].start, 242.0);
  assert.equal(split[0].end, 244.4);

  // A punctuation-less lone word that opens the next sentence is prepended to it.
  const forward = TLR.subs.mergeSentenceFragments([
    { start: 10.0, end: 10.5, text: "Ich" },
    { start: 10.6, end: 12.0, text: "gehe jetzt nach Hause." }
  ]);
  assert.equal(forward.length, 1);
  assert.equal(forward[0].text, "Ich gehe jetzt nach Hause.");

  // A finished sentence is never stretched by a following standalone line.
  const kept = TLR.subs.mergeSentenceFragments([
    { start: 0, end: 1, text: "Guten Tag." },
    { start: 1.1, end: 2, text: "Ja." }
  ]);
  assert.equal(kept.length, 2);
  assert.equal(kept[1].text, "Ja.");

  // Long punctuation-less cues (typical auto-captions) are left alone.
  const longCues = TLR.subs.mergeSentenceFragments([
    { start: 0, end: 1, text: "das ist ein langer satz ohne punkt" },
    { start: 1.1, end: 2, text: "und noch so einer ohne punkt" }
  ]);
  assert.equal(longCues.length, 2);

  // A big timing gap means the lines are unrelated; do not merge.
  const gap = TLR.subs.mergeSentenceFragments([
    { start: 0, end: 1, text: "Religion, seinen Glauben nach außen zu" },
    { start: 5, end: 6, text: "tragen." }
  ]);
  assert.equal(gap.length, 2);
}

(async () => {
  await testSubtitleParsingWithShortVttTimestamps();
  await testMetadataNormalizationAndMatching();
  await testAssParsingAndLeadingFranchiseAndEpisodeH1();
  await testEndToEndCrossSiteStorageAndFallback();
  await testStoryboardThumbnailTracksAreIgnored();
  await testMultiSourceAutoFetchPipeline();
  await testSubtitleOffsetEstimation();
  await testPerSeriesOffsetMemory();
  await testSelectTrackOverride();
  await testMergeSentenceFragments();
  console.log("Anime sync tests passed");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
