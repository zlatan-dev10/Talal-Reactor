/*
 * Talal Reactor - background service worker (classic, MV3).
 * Bootstraps the local profile on first run, wires context menus and relays messages
 * between extension views and chrome.storage.local. Online lookups are user-configurable.
 */
importScripts("lib/dictionary-core.js", "lib/language-sync.js", "lib/common.js", "lib/backup-core.js", "lib/backup.js");

const TLR = globalThis.TLR;
const TLRBackup = globalThis.TLRBackup;
const BACKUP_DEBOUNCE_MS = 3000;
let backupTimer = null;
let backupWriteQueue = Promise.resolve();

function scheduleAutoBackup(delayMs = BACKUP_DEBOUNCE_MS) {
  if (!TLRBackup) return;
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    backupTimer = null;
    backupWriteQueue = backupWriteQueue.then(async () => {
      const meta = await TLRBackup.readMeta();
      if (!meta.configured || meta.paused) return;
      await TLRBackup.runSave();
    }).catch((err) => {
      if (TLRBackup) {
        TLRBackup.writeMeta({
          status: "error",
          lastError: "Auto-backup failed: " + ((err && err.message) || err),
          dirty: true
        }).then((next) => TLRBackup.updateBadge(next)).catch(() => {});
      }
    });
  }, delayMs);
}

async function flushDirtyBackup() {
  if (!TLRBackup) return;
  try {
    const meta = await TLRBackup.readMeta();
    TLRBackup.updateBadge(meta);
    if (meta.configured && meta.dirty && !meta.paused) {
      await TLRBackup.runSave();
    }
  } catch (err) {
    /* badge & meta already updated by runSave */
  }
}

if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !TLRBackup) return;
    if (changes[TLR.STATE_KEY] || changes[TLRBackup.core.EXTRAS_KEY]) {
      TLRBackup.readMeta().then((meta) => {
        if (!meta.configured) return;
        TLRBackup.writeMeta({ dirty: true }).then(() => {
          if (!meta.paused) scheduleAutoBackup();
        }).catch(() => {});
      }).catch(() => {});
    } else if (changes[TLRBackup.core.META_KEY]) {
      TLRBackup.updateBadge(changes[TLRBackup.core.META_KEY].newValue);
    }
  });
}
const TX_KEY = "tlr_tx_cache";
const TX_MAX = 4000;
const ANIME_SUBS_KEY = TLR.ANIME_SUBS_KEY || "tlr_anime_subs";
const TAB_CONTEXTS_SESSION_KEY = "tlr_tab_contexts";
let txQueue = Promise.resolve();
let animeSubQueue = Promise.resolve();
const tabContexts = new Map();
const autoSyncTabs = new Map();
const inFlightAutoFetches = new Map();
const autoFetchStatuses = new Map();
const kitsunekkoDirCache = new Map();
const txKey = (source, destination, text) => source + "|" + destination + "|" + text;

// Anime subtitles are session-only (in memory). Let content scripts observe session
// storage changes, and wipe any subtitle library older versions wrote to disk.
if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.setAccessLevel === "function") {
  chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }).catch(() => {});
}
if (chrome.storage && chrome.storage.local) {
  chrome.storage.local.remove(ANIME_SUBS_KEY).catch(() => {});
}

function detectAnimeSite(rawUrl) {
  try {
    const host = new URL(String(rawUrl || "")).hostname;
    if (/(^|\.)anime\.nexus$/i.test(host)) return "anime.nexus";
    if (/(^|\.)aniworld\.to$/i.test(host)) return "aniworld";
  } catch (e) { /* invalid URL */ }
  return "";
}

async function saveTabContextToSession(tabId, context) {
  try {
    if (!chrome.storage || !chrome.storage.session) return;
    const got = await chrome.storage.session.get(TAB_CONTEXTS_SESSION_KEY);
    const map = Object.assign({}, got && got[TAB_CONTEXTS_SESSION_KEY]);
    if (context) map[String(tabId)] = context;
    else delete map[String(tabId)];
    await chrome.storage.session.set({ [TAB_CONTEXTS_SESSION_KEY]: map });
  } catch (e) { /* session storage optional */ }
}

async function readTabContext(tabId, senderTab) {
  if (tabId && tabContexts.has(tabId)) return tabContexts.get(tabId);
  try {
    if (tabId && chrome.storage && chrome.storage.session) {
      const got = await chrome.storage.session.get(TAB_CONTEXTS_SESSION_KEY);
      const map = got && got[TAB_CONTEXTS_SESSION_KEY];
      if (map && map[String(tabId)]) {
        tabContexts.set(tabId, map[String(tabId)]);
        return map[String(tabId)];
      }
    }
  } catch (e) { /* ignore */ }
  let tab = senderTab;
  if ((!tab || !tab.url) && tabId && chrome.tabs && typeof chrome.tabs.get === "function") {
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (e) { /* ignore */ }
  }
  const site = tab && tab.url ? detectAnimeSite(tab.url) : "";
  if (site) {
    const parsed = TLR.anime.parseEpisodeMetadata({ url: tab.url, title: tab.title || "" });
    const ctx = Object.assign({ tabId, site, pageUrl: tab.url, pending: true, updatedAt: Date.now() }, parsed);
    if (tabId) tabContexts.set(tabId, ctx);
    return ctx;
  }
  return null;
}

// Subtitle tracks live in chrome.storage.session only: they stay in memory for the
// current browsing session and are gone once the browser closes, so no episode's
// subtitles are ever kept on disk.
async function animeSubRead() {
  const got = await chrome.storage.session.get(ANIME_SUBS_KEY);
  return TLR.anime.ensureStore(got && got[ANIME_SUBS_KEY]);
}

function animeSubMutate(fn) {
  const run = animeSubQueue.then(async () => {
    const store = await animeSubRead();
    const result = await fn(store);
    await chrome.storage.session.set({ [ANIME_SUBS_KEY]: store });
    return { store, result };
  });
  animeSubQueue = run.catch(() => {});
  return run;
}

function summarizeAnimeStore(store) {
  return {
    version: store.version,
    aliases: store.aliases,
    manualSelections: store.manualSelections,
    offsets: store.offsets,
    items: store.items.map((item) => ({
      id: item.id,
      title: item.title,
      normalizedTitle: item.normalizedTitle,
      altTitles: item.altTitles || [],
      season: item.season,
      episode: item.episode,
      episodeKey: item.episodeKey,
      sourceSite: item.sourceSite,
      sourceUrl: item.sourceUrl,
      savedAt: item.savedAt,
      updatedAt: item.updatedAt,
      defaultTrackIndex: item.defaultTrackIndex || 0,
      tracks: (item.tracks || []).map((t) => ({
        id: t.id,
        lang: t.lang || "",
        label: t.label || "",
        format: t.format || "vtt",
        cueCount: t.cueCount || 0
      }))
    }))
  };
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    tabContexts.delete(tabId);
    saveTabContextToSession(tabId, null);
    autoFetchStatuses.delete(tabId);
    const syncTask = autoSyncTabs.get(tabId);
    if (syncTask) {
      autoSyncTabs.delete(tabId);
      clearTimeout(syncTask.timer);
      syncTask.resolve({ ok: false, reason: "tab-closed" });
    }
    for (const [nexusId, task] of autoSyncTabs.entries()) {
      if (task.sourceTabId === tabId) {
        autoSyncTabs.delete(nexusId);
        clearTimeout(task.timer);
        if (chrome.tabs && typeof chrome.tabs.remove === "function") {
          chrome.tabs.remove(nexusId).catch(() => {});
        }
        task.resolve({ ok: false, reason: "source-closed" });
      }
    }
  });
}

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo && changeInfo.url && !detectAnimeSite(changeInfo.url)) {
      tabContexts.delete(tabId);
      saveTabContextToSession(tabId, null);
    }
  });
}

/* ------------------------- Multi-source auto subtitle fetcher ------------------------- */
async function fetchWithTimeout(url, options = {}, timeoutMs = 6500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonSafe(url, options = {}, timeoutMs = 6500) {
  try {
    const res = await fetchWithTimeout(url, options, timeoutMs);
    if (!res || !res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

async function fetchTextSafe(url, options = {}, timeoutMs = 6500) {
  try {
    const res = await fetchWithTimeout(url, options, timeoutMs);
    if (!res || !res.ok) return "";
    return await res.text();
  } catch (e) {
    return "";
  }
}

function decodeHtmlEntitiesBasic(str) {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

function emitAutoFetchStatus(tabId, payload) {
  if (tabId) autoFetchStatuses.set(tabId, Object.assign({ updatedAt: Date.now() }, payload));
  if (tabId && chrome.tabs && typeof chrome.tabs.sendMessage === "function") {
    chrome.tabs.sendMessage(tabId, Object.assign({ type: "tlr:autoFetchStatus" }, payload)).catch(() => {});
  }
}

async function saveAnimeSubEntry(entry, aliasMeta) {
  const incomingTracks = Array.isArray(entry && entry.tracks) ? entry.tracks : [];
  const cleanTracks = [];
  for (const t of incomingTracks) {
    if (!t || !t.raw) continue;
    const raw = String(t.raw).replace(/^\uFEFF/, "").trim();
    const cues = TLR.subs.parse(raw);
    if (!cues.length) continue;
    const lang = TLR.anime.detectLangFromHint(t.lang || t.label || t.url || "") || (t.lang || "");
    cleanTracks.push({
      id: t.id || TLR.utils.uuid(),
      lang,
      label: String(t.label || "").trim(),
      format: t.format === "srt" ? "srt" : t.format === "ass" ? "ass" : "vtt",
      url: String(t.url || "").slice(0, 500),
      raw,
      cueCount: cues.length
    });
  }
  if (!cleanTracks.length) return { ok: false, error: "no-valid-tracks" };

  const meta = TLR.anime.parseEpisodeMetadata({
    seriesTitle: entry.seriesTitle || entry.displayTitle,
    title: entry.title,
    altTitles: entry.altTitles,
    season: entry.season,
    episode: entry.episode,
    url: entry.sourceUrl
  });
  const itemId = (meta.normalizedTitle || meta.slugNormalized || "anime") + `::s${meta.season}e${meta.episode}`;
  const now = Date.now();
  const { store, result } = await animeSubMutate((current) => {
    const idx = current.items.findIndex((it) =>
      it &&
      (it.id === itemId ||
        (it.normalizedTitle === meta.normalizedTitle &&
          Number(it.season) === Number(meta.season) &&
          Number(it.episode) === Number(meta.episode)))
    );
    const existing = idx !== -1 ? current.items[idx] : null;
    const mergedTracks = existing && Array.isArray(existing.tracks) ? existing.tracks.slice() : [];
    cleanTracks.forEach((nt) => {
      const sameContent = mergedTracks.findIndex((et) => et.raw === nt.raw);
      if (sameContent !== -1) {
        if (!mergedTracks[sameContent].lang && nt.lang) mergedTracks[sameContent].lang = nt.lang;
        if (!mergedTracks[sameContent].label && nt.label) mergedTracks[sameContent].label = nt.label;
        return;
      }
      const sameSlot = mergedTracks.findIndex((et) =>
        (nt.lang && et.lang === nt.lang && et.label === nt.label) ||
        (nt.url && et.url && nt.url === et.url)
      );
      if (sameSlot !== -1) mergedTracks[sameSlot] = nt;
      else mergedTracks.push(nt);
    });
    const extraAlts = aliasMeta
      ? [aliasMeta.normalizedTitle, aliasMeta.slugNormalized, ...(Array.isArray(aliasMeta.altTitles) ? aliasMeta.altTitles : [])]
      : [];
    const altSet = new Set([
      ...(existing && Array.isArray(existing.altTitles) ? existing.altTitles : []),
      ...(meta.altTitles || []),
      ...extraAlts
    ].filter(Boolean));
    const savedItem = {
      id: existing ? existing.id : itemId,
      title: entry.displayTitle || meta.title,
      normalizedTitle: meta.normalizedTitle,
      altTitles: Array.from(altSet),
      season: meta.season,
      episode: meta.episode,
      episodeKey: meta.episodeKey,
      sourceSite: entry.sourceSite || "anime.nexus",
      sourceUrl: String(entry.sourceUrl || "").slice(0, 500),
      savedAt: existing ? existing.savedAt : now,
      updatedAt: now,
      defaultTrackIndex: existing ? existing.defaultTrackIndex || 0 : 0,
      tracks: mergedTracks
    };
    if (aliasMeta && savedItem.normalizedTitle) {
      [aliasMeta.normalizedTitle, aliasMeta.slugNormalized].filter(Boolean).forEach((norm) => {
        if (norm !== savedItem.normalizedTitle) current.aliases[norm] = savedItem.normalizedTitle;
      });
    }
    if (idx !== -1) current.items.splice(idx, 1);
    current.items.unshift(savedItem);
    // Keep only the episode currently being saved — older episodes are dropped, so
    // tracks never pile up. Stale offsets/selections/aliases for other episodes go too,
    // except the series-wide sync offsets, which are remembered across episodes.
    current.items = current.items.filter((it) => it && it.id === savedItem.id);
    Object.keys(current.offsets).forEach((k) => {
      if (k.indexOf("series::") === 0) return;
      if (k !== savedItem.id && k !== savedItem.episodeKey) delete current.offsets[k];
    });
    Object.keys(current.manualSelections).forEach((k) => {
      if (current.manualSelections[k] !== savedItem.id) delete current.manualSelections[k];
    });
    Object.keys(current.aliases).forEach((k) => {
      if (current.aliases[k] !== savedItem.normalizedTitle) delete current.aliases[k];
    });
    return savedItem;
  });
  return { ok: true, item: result, totalCount: store.items.length };
}

async function resolveAnimeMetadata(query) {
  const candidates = [];
  const pushTerm = (t) => {
    const clean = String(t || "").replace(/[-_]+/g, " ").trim();
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };
  pushTerm(query.title);
  pushTerm(query.slugNormalized);
  (Array.isArray(query.altTitles) ? query.altTitles : []).forEach(pushTerm);

  const titles = candidates.slice();
  const addTitle = (t) => {
    const s = String(t || "").trim();
    if (s && !titles.includes(s)) titles.push(s);
  };
  let anilistId = null;
  let malId = null;
  let imdbId = "";

  // 1. AniList GraphQL (resolves English, Romaji, Native, Synonyms, MAL ID)
  for (const term of candidates.slice(0, 3)) {
    const gql = await fetchJsonSafe("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: "query($s:String){Media(search:$s,type:ANIME){id idMal title{romaji english native} synonyms}}",
        variables: { s: term }
      })
    }, 6000);
    const media = gql && gql.data && gql.data.Media;
    if (media) {
      anilistId = media.id || null;
      malId = media.idMal || null;
      if (media.title) {
        addTitle(media.title.english);
        addTitle(media.title.romaji);
        addTitle(media.title.native);
      }
      if (Array.isArray(media.synonyms)) media.synonyms.slice(0, 6).forEach(addTitle);
      break;
    }
  }

  // 2. AniZip mappings (resolves IMDB ID + German/English/Romaji localized titles)
  if (anilistId) {
    const aniZip = await fetchJsonSafe(`https://api.ani.zip/mappings?anilist_id=${anilistId}`, {}, 6000);
    if (aniZip) {
      if (aniZip.mappings && aniZip.mappings.imdb_id) imdbId = aniZip.mappings.imdb_id;
      if (aniZip.titles) {
        ["en", "de", "x-jat", "ja", "es", "fr", "it"].forEach((k) => addTitle(aniZip.titles[k]));
      }
    }
  }

  // 3. Kitsu fallback (if AniList missed a German/English title or IMDB ID)
  if (!imdbId || titles.length <= 1) {
    for (const term of candidates.slice(0, 2)) {
      const kitsu = await fetchJsonSafe(
        `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(term)}&page[limit]=3`,
        { headers: { Accept: "application/vnd.api+json" } },
        6000
      );
      const hit = kitsu && Array.isArray(kitsu.data) && kitsu.data[0];
      if (hit && hit.attributes) {
        const attr = hit.attributes;
        if (attr.titles) {
          addTitle(attr.titles.en);
          addTitle(attr.titles.en_jp);
          addTitle(attr.titles.ja_jp);
        }
        addTitle(attr.canonicalTitle);
        if (!imdbId && hit.id) {
          const kz = await fetchJsonSafe(`https://api.ani.zip/mappings?kitsu_id=${hit.id}`, {}, 5000);
          if (kz && kz.mappings && kz.mappings.imdb_id) imdbId = kz.mappings.imdb_id;
        }
        break;
      }
    }
  }

  // 4. Stremio Cinemeta fallback for IMDB ID
  if (!imdbId) {
    const kind = Number(query.season) === 0 ? "movie" : "series";
    for (const term of titles.slice(0, 3)) {
      const normTerm = TLR.anime.normalizeTitle(term);
      if (!normTerm) continue;
      const cinemeta = await fetchJsonSafe(
        `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(term)}.json`,
        {},
        6000
      );
      const metas = cinemeta && Array.isArray(cinemeta.metas) ? cinemeta.metas : [];
      if (metas.length) {
        let best = null;
        let bestScore = 0;
        for (const m of metas.slice(0, 8)) {
          const score = TLR.anime.titlesMatchScore(normTerm, TLR.anime.normalizeTitle(m.name || ""));
          if (score > bestScore) {
            bestScore = score;
            best = m;
          }
        }
        if (best && bestScore >= 0.6 && (best.imdb_id || best.id)) {
          imdbId = best.imdb_id || best.id;
          addTitle(best.name);
          break;
        }
      }
    }
  }

  return {
    titles,
    normalizedTitles: Array.from(new Set(titles.map((t) => TLR.anime.normalizeTitle(t)).filter(Boolean))),
    imdbId,
    anilistId,
    malId,
    season: Number.isFinite(Number(query.season)) ? Number(query.season) : 1,
    episode: Number.isFinite(Number(query.episode)) ? Number(query.episode) : 1
  };
}

function pickSubCandidatesByLang(items, getLang, targetLang, nativeLang, limitPerLang = 2) {
  const chosen = [];
  const want = [targetLang, nativeLang, "en"].filter(Boolean);
  const seenUrls = new Set();
  for (const lang of want) {
    let count = 0;
    for (const item of items) {
      const code = TLR.anime.detectLangFromHint(getLang(item)) || "";
      if (code !== lang) continue;
      const url = item.url || item.SubDownloadLink || "";
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);
      chosen.push({ item, lang: code });
      if (++count >= limitPerLang) break;
    }
  }
  if (!chosen.length && items.length) {
    const first = items[0];
    const code = TLR.anime.detectLangFromHint(getLang(first)) || "";
    chosen.push({ item: first, lang: code });
  }
  return chosen;
}

async function fetchFromOpenSubtitlesV3(resolved, targetLang, nativeLang) {
  if (!resolved.imdbId) return [];
  const isMovie = resolved.season === 0;
  const attempts = isMovie
    ? [`https://opensubtitles-v3.strem.io/subtitles/movie/${resolved.imdbId}.json`]
    : [
        `https://opensubtitles-v3.strem.io/subtitles/series/${resolved.imdbId}:${resolved.season}:${resolved.episode}.json`,
        ...(resolved.season > 1
          ? [`https://opensubtitles-v3.strem.io/subtitles/series/${resolved.imdbId}:1:${resolved.episode}.json`]
          : [])
      ];
  for (const url of attempts) {
    const data = await fetchJsonSafe(url, {}, 6500);
    const subs = data && Array.isArray(data.subtitles) ? data.subtitles : [];
    if (!subs.length) continue;
    const candidates = pickSubCandidatesByLang(subs, (s) => s.lang || "", targetLang, nativeLang);
    const tracks = [];
    for (const { item, lang } of candidates) {
      const raw = await fetchTextSafe(item.url, {}, 7000);
      if (raw && TLR.subs.parse(raw).length) {
        tracks.push({
          lang,
          label: item.subtitleFileName || `OpenSubtitles (${lang || "sub"})`,
          format: /\.vtt(?:$|[?#])/i.test(item.url) ? "vtt" : "srt",
          url: item.url,
          raw
        });
      }
    }
    if (tracks.length) return tracks;
  }
  return [];
}

async function fetchGzipOrText(url, timeoutMs = 7000) {
  try {
    const res = await fetchWithTimeout(url, {}, timeoutMs);
    if (!res || !res.ok) return "";
    const isGz = /\.gz(?:$|[?#])/i.test(url) ||
      /gzip/i.test(res.headers ? res.headers.get("content-encoding") || res.headers.get("content-type") || "" : "");
    if (isGz && typeof DecompressionStream === "function" && res.body) {
      try {
        const decompressed = new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
        return await decompressed.text();
      } catch (e) {
        /* fallback below */
      }
    }
    return await res.text();
  } catch (e) {
    return "";
  }
}

async function fetchFromOpenSubtitlesRest(resolved, targetLang, nativeLang) {
  const numImdb = String(resolved.imdbId || "").replace(/^tt/i, "");
  const endpoints = [];
  if (numImdb) {
    endpoints.push(`https://rest.opensubtitles.org/search/imdbid-${numImdb}/season-${Math.max(1, resolved.season)}/episode-${resolved.episode}`);
  }
  for (const title of resolved.titles.slice(0, 2)) {
    const q = encodeURIComponent(title.toLowerCase());
    endpoints.push(`https://rest.opensubtitles.org/search/episode-${resolved.episode}/query-${q}/season-${Math.max(1, resolved.season)}`);
  }
  for (const endpoint of endpoints) {
    const list = await fetchJsonSafe(endpoint, { headers: { "X-User-Agent": "TemporaryUserAgent" } }, 6500);
    if (!Array.isArray(list) || !list.length) continue;
    const valid = list.filter((s) => s && s.SubDownloadLink && /^(?:srt|vtt|ass|ssa)$/i.test(s.SubFormat || "srt"));
    if (!valid.length) continue;
    const candidates = pickSubCandidatesByLang(valid, (s) => s.SubLanguageID || s.LanguageName || "", targetLang, nativeLang);
    const tracks = [];
    for (const { item, lang } of candidates) {
      const raw = await fetchGzipOrText(item.SubDownloadLink, 7000);
      if (raw && TLR.subs.parse(raw).length) {
        tracks.push({
          lang,
          label: item.SubFileName || `OpenSubtitles (${lang || "sub"})`,
          format: String(item.SubFormat || "srt").toLowerCase() === "ass" ? "ass" : "srt",
          url: item.SubDownloadLink,
          raw
        });
      }
    }
    if (tracks.length) return tracks;
  }
  return [];
}

async function getKitsunekkoFolders(langBucket) {
  const cached = kitsunekkoDirCache.get(langBucket);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached.folders;
  const html = await fetchTextSafe(`https://kitsunekko.net/dirlist.php?dir=subtitles%2F${langBucket}%2F`, {}, 7500);
  if (!html) return [];
  const folders = [];
  const re = /href="(\/?dirlist\.php\?dir=subtitles%2F(?:japanese|english)%2F[^"]+)"[^>]*>([^<]+)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const name = decodeHtmlEntitiesBasic(m[2]).trim();
    const href = m[1].startsWith("/") ? m[1] : "/" + m[1];
    if (name && name !== "..") {
      folders.push({ name, norm: TLR.anime.normalizeTitle(name), href });
    }
  }
  if (folders.length) kitsunekkoDirCache.set(langBucket, { at: Date.now(), folders });
  return folders;
}

function matchEpisodeFileName(fileName, season, episode) {
  const s = String(fileName || "");
  const ep = Number(episode);
  const sn = Number(season);
  const sxe = s.match(/S(\d{1,2})E(\d{1,4})/i);
  if (sxe) {
    return parseInt(sxe[2], 10) === ep && (sn === 0 || parseInt(sxe[1], 10) === sn);
  }
  const epMatch = s.match(/(?:^|[\s._\-\[\(])(?:ep?|episode)?0*(\d{1,4})(?:v\d+)?(?:[\s._\-\]\)]|\.(?:srt|ass|vtt)$)/i);
  return epMatch ? parseInt(epMatch[1], 10) === ep : false;
}

async function fetchFromKitsunekko(resolved, targetLang, nativeLang) {
  const buckets = [];
  if (targetLang === "ja" || nativeLang === "ja") buckets.push({ bucket: "japanese", lang: "ja" });
  if (targetLang === "en" || nativeLang === "en" || !buckets.length) buckets.push({ bucket: "english", lang: "en" });
  if (!buckets.some((b) => b.bucket === "japanese")) buckets.push({ bucket: "japanese", lang: "ja" });

  const tracks = [];
  for (const { bucket, lang } of buckets) {
    const folders = await getKitsunekkoFolders(bucket);
    if (!folders.length) continue;
    let bestFolder = null;
    let bestScore = 0;
    for (const f of folders) {
      if (!f.norm) continue;
      for (const qt of resolved.normalizedTitles) {
        const score = TLR.anime.titlesMatchScore(qt, f.norm);
        if (score > bestScore && score >= 0.65) {
          bestScore = score;
          bestFolder = f;
        }
      }
    }
    if (!bestFolder) continue;
    const dirHtml = await fetchTextSafe(`https://kitsunekko.net${bestFolder.href}`, {}, 7000);
    if (!dirHtml) continue;
    const fileRe = /href="([^"]+\.(?:srt|ass|ssa|vtt))"/gi;
    let fm;
    let matchedUrl = "";
    while ((fm = fileRe.exec(dirHtml)) !== null) {
      const rel = fm[1];
      const decoded = decodeURIComponent(rel);
      if (matchEpisodeFileName(decoded, resolved.season, resolved.episode)) {
        matchedUrl = rel.startsWith("http") ? rel : `https://kitsunekko.net/${rel.replace(/^\/+/, "")}`;
        break;
      }
    }
    if (!matchedUrl) continue;
    const raw = await fetchTextSafe(matchedUrl, {}, 7500);
    if (raw && TLR.subs.parse(raw).length) {
      tracks.push({
        lang,
        label: `Kitsunekko (${bestFolder.name})`,
        format: /\.(?:ass|ssa)(?:$|[?#])/i.test(matchedUrl) ? "ass" : /\.vtt(?:$|[?#])/i.test(matchedUrl) ? "vtt" : "srt",
        url: matchedUrl,
        raw
      });
      if (lang === targetLang) break;
    }
  }
  return tracks;
}

async function fetchFromSubtitleCat(resolved, targetLang, nativeLang) {
  const epTag = `S${String(Math.max(1, resolved.season)).padStart(2, "0")}E${String(resolved.episode).padStart(2, "0")}`;
  const wantLangs = Array.from(new Set([targetLang, nativeLang, "en"].filter(Boolean)));
  for (const title of resolved.titles.slice(0, 2)) {
    const q = encodeURIComponent(`${title} ${epTag}`);
    const searchHtml = await fetchTextSafe(`https://www.subtitlecat.com/index.php?search=${q}`, {}, 7000);
    if (!searchHtml) continue;
    const pageRe = /href="(subs\/[^"]+\.html)"/gi;
    let pm;
    let pageUrl = "";
    while ((pm = pageRe.exec(searchHtml)) !== null) {
      const href = pm[1];
      const normHref = TLR.anime.normalizeTitle(href.replace(/[._-]+/g, " "));
      if (href.toUpperCase().includes(epTag) || resolved.normalizedTitles.some((t) => TLR.anime.titlesMatchScore(t, normHref) >= 0.5)) {
        pageUrl = `https://www.subtitlecat.com/${href}`;
        break;
      }
    }
    if (!pageUrl) continue;
    const pageHtml = await fetchTextSafe(pageUrl, {}, 7000);
    if (!pageHtml) continue;
    const links = new Map();
    const srtRe = /href="(\/subs\/[^"]+-([a-z]{2,3})\.srt)"/gi;
    let sm;
    while ((sm = srtRe.exec(pageHtml)) !== null) {
      const langCode = TLR.anime.detectLangFromHint(sm[2]);
      if (langCode && !links.has(langCode)) links.set(langCode, `https://www.subtitlecat.com${sm[1]}`);
    }
    const tracks = [];
    for (const lang of wantLangs) {
      const dl = links.get(lang);
      if (!dl) continue;
      const raw = await fetchTextSafe(dl, {}, 7000);
      if (raw && TLR.subs.parse(raw).length) {
        tracks.push({
          lang,
          label: `SubtitleCat (${lang})`,
          format: "srt",
          url: dl,
          raw
        });
      }
    }
    if (tracks.length) return tracks;
  }
  return [];
}

// Providers below index subtitles by a language word rather than an ISO code.
const LANG_WORD = {
  de: "german", en: "english", es: "spanish", fr: "french", it: "italian",
  pt: "portuguese", ru: "russian", ko: "korean", zh: "chinese", ar: "arabic",
  ja: "japanese", nl: "dutch", pl: "polish", tr: "turkish", sv: "swedish",
  da: "danish", fi: "finnish", no: "norwegian", cs: "czech", hu: "hungarian",
  el: "greek", he: "hebrew", hi: "hindi", id: "indonesian", th: "thai",
  uk: "ukrainian", vi: "vietnamese", ro: "romanian", bg: "bulgarian"
};
function langCapitalizedName(code) {
  const w = LANG_WORD[code];
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : "";
}
function absoluteUrl(url, origin) {
  const s = decodeHtmlEntitiesBasic(String(url || "").trim());
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("//")) return "https:" + s;
  if (s.startsWith("/")) return origin + s;
  return origin + "/" + s;
}

// Gestdown / Addic7ed proxy (public JSON API, no key).
async function fetchFromGestdown(resolved, targetLang, nativeLang) {
  const season = Math.max(1, resolved.season);
  const episode = resolved.episode;
  let show = null;
  for (const term of resolved.titles.slice(0, 3)) {
    const search = await fetchJsonSafe(`https://api.gestdown.info/shows/search/${encodeURIComponent(term)}`, {}, 7000);
    const shows = search && Array.isArray(search.shows) ? search.shows : [];
    if (!shows.length) continue;
    const qn = TLR.anime.normalizeTitle(term);
    let best = null;
    let bestScore = 0;
    for (const s of shows) {
      const score = TLR.anime.titlesMatchScore(qn, TLR.anime.normalizeTitle(s.name || ""));
      if (score > bestScore) { bestScore = score; best = s; }
    }
    if (best && bestScore >= 0.6) { show = best; break; }
    if (!show) show = shows[0];
  }
  if (!show || !show.id) return [];
  const wantLangs = Array.from(new Set([targetLang, nativeLang, "en"].filter(Boolean)));
  const tracks = [];
  for (const lang of wantLangs) {
    const name = langCapitalizedName(lang);
    if (!name) continue;
    const data = await fetchJsonSafe(
      `https://api.gestdown.info/subtitles/get/${encodeURIComponent(show.id)}/${season}/${episode}/${encodeURIComponent(name)}`,
      {}, 7000
    );
    const subs = data && Array.isArray(data.matchingSubtitles) ? data.matchingSubtitles : [];
    let picked = false;
    for (const sub of subs.slice(0, 3)) {
      if (!sub || !sub.subtitleId) continue;
      const url = `https://api.gestdown.info/subtitles/download/${encodeURIComponent(sub.subtitleId)}`;
      const raw = await fetchTextSafe(url, {}, 7000);
      if (raw && TLR.subs.parse(raw).length) {
        tracks.push({
          lang,
          label: `Gestdown${sub.version ? " " + sub.version : ""} (${lang})`,
          format: "srt",
          url,
          raw
        });
        picked = true;
        break;
      }
    }
    if (picked && lang === targetLang) break;
  }
  return tracks;
}

// Podnapisi.net (public XML API, no key).
async function fetchFromPodnapisi(resolved, targetLang, nativeLang) {
  const wantLangs = Array.from(new Set([targetLang, nativeLang, "en"].filter(Boolean)));
  const season = Math.max(1, resolved.season);
  const tracks = [];
  for (const lang of wantLangs) {
    let picked = false;
    for (const term of resolved.titles.slice(0, 2)) {
      const url = "https://www.podnapisi.net/ppodnapisi/search?sK=" + encodeURIComponent(term) +
        "&sJ=" + encodeURIComponent(lang) +
        "&sTS=" + season + "&sTE=" + resolved.episode + "&sXML=1";
      const xml = await fetchTextSafe(url, { headers: { Accept: "application/xml,text/xml,*/*" } }, 8000);
      if (!xml) continue;
      const blocks = xml.match(/<subtitle>[\s\S]*?<\/subtitle>/gi) || [];
      for (const block of blocks.slice(0, 4)) {
        const urlM = block.match(/<url>([\s\S]*?)<\/url>/i);
        if (!urlM) continue;
        const pageUrl = absoluteUrl(urlM[1], "https://www.podnapisi.net");
        if (!pageUrl) continue;
        const dlUrl = /\/download\/?$/i.test(pageUrl) ? pageUrl : pageUrl.replace(/\/+$/, "") + "/download";
        const raw = await fetchTextSafe(dlUrl, {}, 8000);
        if (raw && TLR.subs.parse(raw).length) {
          tracks.push({ lang, label: `Podnapisi (${lang})`, format: "srt", url: dlUrl, raw });
          picked = true;
          break;
        }
      }
      if (picked) break;
    }
    if (picked && lang === targetLang) break;
  }
  return tracks;
}

// Subf2m.co (HTML scrape).
async function fetchFromSubf2m(resolved, targetLang, nativeLang) {
  let slug = "";
  for (const term of resolved.titles.slice(0, 3)) {
    const html = await fetchTextSafe(`https://subf2m.co/subtitles/searchbytitle?query=${encodeURIComponent(term)}`, {}, 8000);
    if (!html) continue;
    const re = /href="\/subtitles\/([^"\/?#]+)"/gi;
    const qn = TLR.anime.normalizeTitle(term);
    const seen = new Set();
    let best = "";
    let bestScore = 0;
    let m;
    while ((m = re.exec(html)) !== null) {
      const s = m[1];
      if (seen.has(s)) continue;
      seen.add(s);
      const score = TLR.anime.titlesMatchScore(qn, TLR.anime.normalizeTitle(s.replace(/-/g, " ")));
      if (score > bestScore) { bestScore = score; best = s; }
    }
    if (best && bestScore >= 0.5) { slug = best; break; }
  }
  if (!slug) return [];
  const wantLangs = Array.from(new Set([targetLang, nativeLang, "en"].filter(Boolean)));
  const tracks = [];
  for (const lang of wantLangs) {
    const langSlug = LANG_WORD[lang];
    if (!langSlug) continue;
    const listHtml = await fetchTextSafe(`https://subf2m.co/subtitles/${slug}/${langSlug}`, {}, 8000);
    if (!listHtml) continue;
    const detailRe = new RegExp(`href="(/subtitles/${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/${langSlug}/\\d+)"`, "gi");
    let dm;
    let picked = false;
    while ((dm = detailRe.exec(listHtml)) !== null && !picked) {
      const detailHtml = await fetchTextSafe("https://subf2m.co" + dm[1], {}, 8000);
      if (!detailHtml) continue;
      const dlM = detailHtml.match(/href="([^"]*\/download[^"]*)"/i);
      const rawM = dlM ? null : detailHtml.match(/href="(https?:\/\/[^"]*\.srt[^"]*)"/i);
      const dlUrl = absoluteUrl(dlM ? dlM[1] : rawM ? rawM[1] : "", "https://subf2m.co");
      if (!dlUrl) continue;
      const raw = await fetchTextSafe(dlUrl, {}, 8000);
      if (raw && TLR.subs.parse(raw).length) {
        tracks.push({ lang, label: `Subf2m (${lang})`, format: "srt", url: dlUrl, raw });
        picked = true;
      }
    }
    if (picked && lang === targetLang) break;
  }
  return tracks;
}

async function findAnimeNexusEpisodeUrl(resolved) {
  const showCandidates = [];
  const seenShowIds = new Set();
  for (const term of resolved.titles.slice(0, 4)) {
    const json = await fetchJsonSafe(
      `https://api.anime.nexus/api/anime/shows?search=${encodeURIComponent(term)}`,
      {},
      6500
    );
    const list = json && Array.isArray(json.data) ? json.data : [];
    for (const show of list) {
      if (!show || !show.id || seenShowIds.has(show.id) || !(show.episode_count > 0)) continue;
      seenShowIds.add(show.id);
      showCandidates.push(show);
    }
    if (showCandidates.length >= 6) break;
  }
  if (!showCandidates.length) return null;

  const isMovie = resolved.season === 0;
  const matching = showCandidates.filter((show) => {
    if (isMovie && show.type !== "Movie") return false;
    const norms = [show.name, show.name_alt].map((n) => TLR.anime.normalizeTitle(n || "")).filter(Boolean);
    return norms.some((sn) => resolved.normalizedTitles.some((qt) => TLR.anime.titlesMatchScore(qt, sn) >= 0.6));
  });
  const pool = matching.length ? matching : showCandidates;
  const tvSorted = pool
    .filter((s) => isMovie || s.type === "TV" || !s.type)
    .sort((a, b) => String(a.release_date || "9999").localeCompare(String(b.release_date || "9999")));

  let chosenShow = null;
  if (!isMovie && resolved.season > 1) {
    chosenShow = tvSorted.find((s) => {
      const combined = `${s.name || ""} ${s.name_alt || ""}`;
      return new RegExp(`\\b(?:season\\s*${resolved.season}|${resolved.season}(?:nd|rd|th)\\s+season|part\\s*${resolved.season})\\b`, "i").test(combined);
    }) || tvSorted[resolved.season - 1] || tvSorted[0] || pool[0];
  } else {
    chosenShow = tvSorted[0] || pool[0];
  }
  if (!chosenShow) return null;

  const firstPage = await fetchJsonSafe(
    `https://api.anime.nexus/api/anime/details/episodes?id=${encodeURIComponent(chosenShow.id)}`,
    {},
    6500
  );
  if (!firstPage || !Array.isArray(firstPage.data)) return null;
  const findEp = (list) => list.find((ep) => ep && Number(ep.number) === Number(resolved.episode));
  let epObj = findEp(firstPage.data);
  if (!epObj && firstPage.meta && firstPage.meta.last_page > 1) {
    const total = Number(firstPage.meta.total) || chosenShow.episode_count || 15;
    const perPage = Number(firstPage.meta.per_page) || 15;
    const lastPage = Number(firstPage.meta.last_page) || 1;
    const estPage = Math.max(2, Math.min(lastPage, Math.ceil((total - resolved.episode + 1) / perPage)));
    const pagesToCheck = Array.from(new Set([estPage, Math.max(2, estPage - 1), Math.min(lastPage, estPage + 1)]));
    for (const p of pagesToCheck) {
      const pageData = await fetchJsonSafe(
        `https://api.anime.nexus/api/anime/details/episodes?id=${encodeURIComponent(chosenShow.id)}&page=${p}`,
        {},
        6500
      );
      if (pageData && Array.isArray(pageData.data)) {
        epObj = findEp(pageData.data);
        if (epObj) break;
      }
    }
  }
  if (!epObj || !epObj.id) return null;
  return {
    watchUrl: `https://anime.nexus/watch/${epObj.id}/${epObj.slug || ""}`,
    showTitle: chosenShow.name || resolved.titles[0] || "Anime"
  };
}

async function captureFromAnimeNexusTab(watchUrl, queryMeta, sourceTabId) {
  if (!chrome.tabs || typeof chrome.tabs.create !== "function") {
    return { ok: false, reason: "tabs-unavailable" };
  }
  emitAutoFetchStatus(sourceTabId, { status: "loading-nexus", watchUrl });
  let nexusTab;
  try {
    nexusTab = await chrome.tabs.create({ url: watchUrl, active: false });
  } catch (e) {
    return { ok: false, reason: "tab-create-failed" };
  }
  if (!nexusTab || !nexusTab.id) return { ok: false, reason: "tab-create-failed" };

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      autoSyncTabs.delete(nexusTab.id);
      emitAutoFetchStatus(sourceTabId, {
        status: "needs-interaction",
        watchUrl,
        nexusTabId: nexusTab.id
      });
      resolve({ ok: false, reason: "needs-interaction", watchUrl, nexusTabId: nexusTab.id });
    }, 15000);
    autoSyncTabs.set(nexusTab.id, {
      sourceTabId,
      queryMeta,
      watchUrl,
      timer,
      resolve
    });
  });
}

async function autoFetchSubtitlesForEpisode(query, targetLang, nativeLang, sourceTabId, opts = {}) {
  const key = (query && query.episodeKey) || JSON.stringify([query && query.normalizedTitle, query && query.season, query && query.episode]);
  if (!opts.force && inFlightAutoFetches.has(key)) return inFlightAutoFetches.get(key);

  const run = (async () => {
    emitAutoFetchStatus(sourceTabId, { status: "searching", episodeKey: key });
    const resolved = await resolveAnimeMetadata(query);
    const enrichedQuery = Object.assign({}, query, {
      altTitles: Array.from(new Set([...(query.altTitles || []), ...resolved.normalizedTitles]))
    });

    const collectedTracks = [];
    const sourcesUsed = [];
    const mergeTracks = (list, sourceName) => {
      if (!Array.isArray(list) || !list.length) return;
      sourcesUsed.push(sourceName);
      list.forEach((t) => {
        if (!collectedTracks.some((e) => e.raw === t.raw)) collectedTracks.push(t);
      });
    };
    const hasTargetLang = () => targetLang && collectedTracks.some((t) => t.lang === targetLang);

    if (!opts.preferAnimeNexus) {
      // Try fast direct subtitle sources in parallel/cascade
      const directResults = await Promise.allSettled([
        fetchFromOpenSubtitlesV3(resolved, targetLang, nativeLang),
        fetchFromKitsunekko(resolved, targetLang, nativeLang)
      ]);
      if (directResults[0].status === "fulfilled") mergeTracks(directResults[0].value, "OpenSubtitles");
      if (directResults[1].status === "fulfilled") mergeTracks(directResults[1].value, "Kitsunekko");

      if (!hasTargetLang()) {
        const restTracks = await fetchFromOpenSubtitlesRest(resolved, targetLang, nativeLang);
        mergeTracks(restTracks, "OpenSubtitles REST");
      }
      if (!hasTargetLang()) {
        const catTracks = await fetchFromSubtitleCat(resolved, targetLang, nativeLang);
        mergeTracks(catTracks, "SubtitleCat");
      }
      if (!hasTargetLang()) {
        const gestdownTracks = await fetchFromGestdown(resolved, targetLang, nativeLang);
        mergeTracks(gestdownTracks, "Gestdown");
      }
      if (!hasTargetLang()) {
        const podnapisiTracks = await fetchFromPodnapisi(resolved, targetLang, nativeLang);
        mergeTracks(podnapisiTracks, "Podnapisi");
      }
      if (!hasTargetLang()) {
        const subf2mTracks = await fetchFromSubf2m(resolved, targetLang, nativeLang);
        mergeTracks(subf2mTracks, "Subf2m");
      }
    }

    if (collectedTracks.length && (hasTargetLang() || !opts.preferAnimeNexus)) {
      const saved = await saveAnimeSubEntry({
        seriesTitle: query.title || resolved.titles[0],
        displayTitle: query.title || resolved.titles[0],
        title: query.title || resolved.titles[0],
        altTitles: resolved.titles,
        season: resolved.season,
        episode: resolved.episode,
        sourceSite: sourcesUsed[0] || "auto",
        sourceUrl: query.pageUrl || "",
        tracks: collectedTracks
      }, enrichedQuery);
      if (saved && saved.ok) {
        emitAutoFetchStatus(sourceTabId, { status: "saved", source: sourcesUsed.join(", "), episodeKey: key });
        if (sourceTabId && chrome.tabs && typeof chrome.tabs.sendMessage === "function") {
          chrome.tabs.sendMessage(sourceTabId, { type: "tlr:applyAnimeSub", episodeKey: key }).catch(() => {});
        }
        return { ok: true, item: saved.item, source: sourcesUsed.join(", ") };
      }
    }

    // Fallback (or explicit request): anime.nexus catalog search + quiet background tab capture
    const nexusInfo = await findAnimeNexusEpisodeUrl(resolved);
    if (nexusInfo && nexusInfo.watchUrl) {
      const cap = await captureFromAnimeNexusTab(nexusInfo.watchUrl, enrichedQuery, sourceTabId);
      if (cap && cap.ok) return cap;
      if (cap && cap.reason === "needs-interaction") return cap;
    }

    emitAutoFetchStatus(sourceTabId, { status: "not-found", episodeKey: key });
    return { ok: false, reason: "not-found" };
  })();

  inFlightAutoFetches.set(key, run);
  run.finally(() => inFlightAutoFetches.delete(key));
  return run;
}

async function txRead() {
  const got = await chrome.storage.local.get(TX_KEY);
  return got[TX_KEY] || { order: [], map: {} };
}

function txMerge(entries) {
  const run = txQueue.then(async () => {
    const cache = await txRead();
    let dirty = false;
    for (const [key, value] of entries) {
      if (!value || cache.map[key]) continue;
      cache.map[key] = value;
      cache.order.push(key);
      dirty = true;
    }
    if (!dirty) return;
    while (cache.order.length > TX_MAX) delete cache.map[cache.order.shift()];
    await chrome.storage.local.set({ [TX_KEY]: cache });
  });
  txQueue = run.catch(() => {});
  return run;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await TLR.storage.ensure(); // create the default local learner profile on first run
  buildMenus();
  await chrome.action.setBadgeText({ text: "" });
  flushDirtyBackup();
  if (details && details.reason === "install") {
    // First-run welcome: open the options page so the user can pick their language pair.
    chrome.runtime.openOptionsPage();
  }
});

chrome.runtime.onStartup.addListener(() => {
  TLR.storage.ensure().then(() => {
    chrome.action.setBadgeText({ text: "" });
    flushDirtyBackup();
  });
  buildMenus();
});

// Flush any pending backup when the MV3 service worker wakes up.
flushDirtyBackup();

chrome.permissions.onAdded.addListener(async () => {
  const tabs = await chrome.tabs.query({});
  tabs.forEach((tab) => {
    if (tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: "tlr:retryTranslation" }).catch(() => {});
    }
  });
});

function buildMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tlr-save-selection",
      title: "Save to Talal Reactor",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: "tlr-open-website",
      title: "Open Talal Reactor companion website",
      contexts: ["action"]
    });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "tlr-open-website") {
    await openCompanionWebsite();
    return;
  }
  if (info.menuItemId === "tlr-save-selection") {
    const state = await TLR.storage.ensure();
    const lang = state.settings.targetLang;
    const term = (info.selectionText || "").trim();
    if (!term) return;
    const isWord = !/\s/.test(term) && term.length <= 40;
    const res = isWord
      ? await TLR.dict.lookup(term, lang, state.settings)
      : { translation: "", pos: "", lemma: TLR.utils.normalizeTerm(term) };
    await TLR.vocab.add(term, lang, {
      translation: res.translation || "",
      pos: res.pos || "",
      lemma: res.lemma || TLR.utils.normalizeTerm(term),
      context: term,
      sourceUrl: (tab && tab.url) || "",
      sourceTitle: (tab && tab.title) || ""
    });
    notifyTab(tab, term);
  }
});

function notifyTab(tab, term) {
  if (!tab || !tab.id) return;
  chrome.tabs
    .sendMessage(tab.id, { type: "tlr:saved", term: term })
    .catch(() => {
      /* content script may not be present */
    });
}

// The old default pointed at the Vite dev server; treat it as "use the bundled site".
const LEGACY_WEBSITE_URLS = new Set(["http://localhost:5173/", "http://127.0.0.1:5173/"]);

function bundledSiteUrl() {
  return chrome.runtime.getURL("site/index.html");
}

async function openCompanionWebsite() {
  const state = await TLR.storage.ensure();
  const configured = state.settings.websiteUrl;
  let url;
  if (!configured || LEGACY_WEBSITE_URLS.has(configured)) {
    // Default to the companion website bundled inside the extension - no server needed.
    url = new URL(bundledSiteUrl());
  } else {
    try {
      url = new URL(configured);
    } catch (e) {
      url = new URL(bundledSiteUrl());
    }
  }
  url.searchParams.set("tlrExtensionId", chrome.runtime.id);
  await chrome.tabs.create({ url: url.toString() });
}

/* ------------------------- messaging ------------------------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case "tlr:write": {
          const ops = {
            add: TLR.vocab.add,
            remove: TLR.vocab.remove,
            addStudy: TLR.vocab.addStudy,
            removeStudy: TLR.vocab.removeStudy,
            patchSettings: TLR.storage.patchSettings
          };
          if (!msg || !Object.prototype.hasOwnProperty.call(ops, msg.op)) throw new Error("bad-op");
          const result = await ops[msg.op].apply(null, Array.isArray(msg.args) ? msg.args : []);
          sendResponse({ ok: true, item: result && result.item });
          break;
        }
        case "tlr:lookupHover": {
          const state = await TLR.storage.ensure();
          const result = await TLR.dict.lookupHover(
            String(msg.term || "").slice(0, 80),
            msg.lang || state.settings.targetLang,
            state.settings
          );
          sendResponse({ ok: true, result: result });
          break;
        }
        case "tlr:lookup": {
          const state = await TLR.storage.ensure();
          const result = await TLR.dict.lookup(
            String(msg.term || "").slice(0, 80),
            msg.lang || state.settings.targetLang,
            state.settings,
            { offlineOnly: !!msg.offlineOnly }
          );
          sendResponse({ ok: true, result: result });
          break;
        }
        case "tlr:translate": {
          const state = await TLR.storage.ensure();
          const text = String(msg.text || "").slice(0, 500);
          const targetLanguage = state.settings.nativeLang || "en";
          const sourceLanguage = msg.sourceLang || state.settings.targetLang || "en";
          if (!text || sourceLanguage === targetLanguage || state.settings.dictionaryProvider === "offline") {
            sendResponse({ ok: true, translation: sourceLanguage === targetLanguage ? text : null });
            break;
          }
          if (!(await TLR.dict.hasAnyTranslator())) {
            sendResponse({ ok: true, translation: null, error: "permission" });
            break;
          }
          const result = await TLR.dict.translateTextWithMeta(text, sourceLanguage, targetLanguage, state.settings);
          sendResponse({
            ok: true,
            translation: result ? result.translation : null,
            source: result ? result.source : null,
            language: targetLanguage
          });
          break;
        }
        case "tlr:translateBatch": {
          const state = await TLR.storage.ensure();
          const texts = Array.isArray(msg.texts) ? msg.texts.slice(0, 12).map((t) => String(t || "").slice(0, 300)) : [];
          const sourceLanguage = msg.sourceLang || state.settings.targetLang || "en";
          const targetLanguage = state.settings.nativeLang || "en";
          if (!texts.length || sourceLanguage === targetLanguage) {
            sendResponse({ ok: true, translations: texts, language: targetLanguage, source: null });
            break;
          }
          if (state.settings.dictionaryProvider === "offline") {
            sendResponse({ ok: true, translations: [], error: "offline", language: targetLanguage });
            break;
          }
          if (!(await TLR.dict.hasAnyTranslator())) {
            sendResponse({ ok: true, translations: [], error: "permission", language: targetLanguage });
            break;
          }
          const cache = await txRead();
          const translations = new Array(texts.length).fill("");
          const misses = [];
          const missIndexes = [];
          texts.forEach((text, index) => {
            if (!text) return;
            const key = txKey(sourceLanguage, targetLanguage, text);
            if (cache.map[key]) {
              translations[index] = cache.map[key];
            } else {
              misses.push(text);
              missIndexes.push(index);
            }
          });
          if (!misses.length) {
            sendResponse({
              ok: true,
              translations: translations,
              source: null,
              cached: true,
              language: targetLanguage
            });
            break;
          }
          const translated = await TLR.dict.translateBatch(
            misses,
            sourceLanguage,
            targetLanguage,
            state.settings
          );
          const newEntries = [];
          let source = null;
          const translatedLines = Array.isArray(translated && translated.translations)
            ? translated.translations
            : [];
          misses.forEach((text, index) => {
            const translation = String(translatedLines[index] || "").trim();
            translations[missIndexes[index]] = translation;
            if (translation) newEntries.push([txKey(sourceLanguage, targetLanguage, text), translation]);
            if (translated && translated.source) source = translated.source;
          });
          await txMerge(newEntries).catch((error) =>
            console.warn("Talal Reactor: translation cache write failed", error)
          );
          sendResponse({
            ok: true,
            translations: translations,
            source: source,
            cached: false,
            language: targetLanguage
          });
          break;
        }
        case "tlr:openWebsite": {
          await openCompanionWebsite();
          sendResponse({ ok: true });
          break;
        }
        case "tlr:backupRequestSave": {
          scheduleAutoBackup(msg.immediate ? 50 : BACKUP_DEBOUNCE_MS);
          sendResponse({ ok: true });
          break;
        }
        case "tlr:backupStatusSync": {
          if (TLRBackup) {
            const meta = await TLRBackup.readMeta();
            TLRBackup.updateBadge(meta);
          }
          sendResponse({ ok: true });
          break;
        }
        case "tlr:openOptions": {
          if (msg.hash) {
            chrome.tabs.create({ url: chrome.runtime.getURL("options/options.html#" + msg.hash) });
          } else {
            chrome.runtime.openOptionsPage();
          }
          sendResponse({ ok: true });
          break;
        }
        case "tlr:setTabContext": {
          const tabId = sender && sender.tab && sender.tab.id;
          const site = msg.site || detectAnimeSite(msg.pageUrl || (sender && sender.tab && sender.tab.url));
          if (!tabId || !site) {
            sendResponse({ ok: false, error: "invalid-tab-context" });
            break;
          }
          const context = Object.assign({}, msg.context || {}, {
            tabId,
            site,
            pageUrl: msg.pageUrl || (sender.tab && sender.tab.url) || "",
            pending: false,
            updatedAt: Date.now()
          });
          tabContexts.set(tabId, context);
          saveTabContextToSession(tabId, context);
          if (chrome.tabs && typeof chrome.tabs.sendMessage === "function") {
            chrome.tabs.sendMessage(tabId, { type: "tlr:tabContextUpdated", context }).catch(() => {});
          }
          sendResponse({ ok: true, context });
          break;
        }
        case "tlr:getTabContext": {
          const tabId = msg.tabId || (sender && sender.tab && sender.tab.id);
          const context = await readTabContext(tabId, sender && sender.tab);
          sendResponse({ ok: true, context });
          break;
        }
        case "tlr:animeSubSave": {
          const entry = msg.entry && typeof msg.entry === "object" ? msg.entry : {};
          const senderTabId = sender && sender.tab && sender.tab.id;
          const syncTask = senderTabId ? autoSyncTabs.get(senderTabId) : null;
          const saved = await saveAnimeSubEntry(entry, syncTask ? syncTask.queryMeta : null);
          if (!saved || !saved.ok) {
            sendResponse(saved || { ok: false, error: "no-valid-tracks" });
            break;
          }
          if (syncTask) {
            autoSyncTabs.delete(senderTabId);
            clearTimeout(syncTask.timer);
            if (chrome.tabs && typeof chrome.tabs.remove === "function") {
              chrome.tabs.remove(senderTabId).catch(() => {});
            }
            emitAutoFetchStatus(syncTask.sourceTabId, {
              status: "saved",
              source: "anime.nexus",
              episodeKey: syncTask.queryMeta && syncTask.queryMeta.episodeKey
            });
            if (syncTask.sourceTabId && chrome.tabs && typeof chrome.tabs.sendMessage === "function") {
              chrome.tabs.sendMessage(syncTask.sourceTabId, {
                type: "tlr:applyAnimeSub",
                episodeKey: syncTask.queryMeta && syncTask.queryMeta.episodeKey
              }).catch(() => {});
            }
            syncTask.resolve({ ok: true, item: saved.item, source: "anime.nexus" });
          }
          sendResponse(saved);
          break;
        }
        case "tlr:autoFetchAnimeSub": {
          const tabId = msg.tabId || (sender && sender.tab && sender.tab.id);
          const ctx = msg.query || (tabId ? await readTabContext(tabId, sender && sender.tab) : null);
          if (!ctx) {
            sendResponse({ ok: false, reason: "no-context" });
            break;
          }
          const state = await TLR.storage.ensure();
          const targetLang = msg.targetLang || (state && state.settings && state.settings.targetLang) || "en";
          const nativeLang = msg.nativeLang || (state && state.settings && state.settings.nativeLang) || "en";
          const result = await autoFetchSubtitlesForEpisode(ctx, targetLang, nativeLang, tabId, {
            preferAnimeNexus: !!msg.preferAnimeNexus,
            force: !!msg.force
          });
          sendResponse(result);
          break;
        }
        case "tlr:getAutoFetchStatus": {
          const tabId = msg.tabId || (sender && sender.tab && sender.tab.id);
          sendResponse({ ok: true, status: tabId ? (autoFetchStatuses.get(tabId) || null) : null });
          break;
        }
        case "tlr:focusTab": {
          if (msg.tabId && chrome.tabs && typeof chrome.tabs.update === "function") {
            await chrome.tabs.update(msg.tabId, { active: true }).catch(() => {});
          }
          sendResponse({ ok: true });
          break;
        }
        case "tlr:animeSubList": {
          const store = await animeSubRead();
          sendResponse({
            ok: true,
            store: msg.summaryOnly ? summarizeAnimeStore(store) : store
          });
          break;
        }
        case "tlr:animeSubMatch": {
          const tabId = msg.tabId || (sender && sender.tab && sender.tab.id);
          const ctx = msg.query || (tabId ? await readTabContext(tabId, sender && sender.tab) : null);
          const store = await animeSubRead();
          const match = ctx ? TLR.anime.findBestMatch(store, ctx) : null;
          const readOffset = (key) =>
            key && Object.prototype.hasOwnProperty.call(store.offsets, key)
              ? Number(store.offsets[key]) || 0
              : null;
          // Precedence: an episode-specific tweak wins over the series-wide default,
          // which in turn wins over an offset stored against the matched item id.
          let offset = 0;
          let offsetSource = "none";
          const episodeOffset = ctx ? readOffset(ctx.episodeKey) : null;
          const seriesOffset = ctx ? readOffset(TLR.anime.seriesKey(ctx)) : null;
          const itemOffset = match && match.item ? readOffset(match.item.id) : null;
          if (episodeOffset !== null) {
            offset = episodeOffset;
            offsetSource = "episode";
          } else if (seriesOffset !== null) {
            offset = seriesOffset;
            offsetSource = "series";
          } else if (itemOffset !== null) {
            offset = itemOffset;
            offsetSource = "item";
          }
          sendResponse({
            ok: true,
            match: match ? { item: match.item, matchType: match.matchType, offset, offsetSource } : null,
            savedCount: store.items.length,
            query: ctx
          });
          break;
        }
        case "tlr:animeSubSetOffset": {
          const offsetKey = String(msg.offsetKey || "");
          const seriesKey = String(msg.seriesKey || "");
          const offset = Math.round((Number(msg.offset) || 0) * 10) / 10;
          if (offsetKey || seriesKey) {
            await animeSubMutate((store) => {
              [offsetKey, seriesKey].filter(Boolean).forEach((key) => {
                if (offset === 0) delete store.offsets[key];
                else store.offsets[key] = offset;
              });
            });
          }
          if (msg.tabId && chrome.tabs && typeof chrome.tabs.sendMessage === "function") {
            chrome.tabs.sendMessage(msg.tabId, {
              type: "tlr:animeSubOffsetUpdated",
              offset,
              offsetKey
            }).catch(() => {});
          }
          sendResponse({ ok: true, offset, offsetKey });
          break;
        }
        default:
          sendResponse({ ok: false, error: "unknown-message" });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
    }
  })();
  return true; // async response
});

const SYNCABLE = [
  "targetFontSize", "nativeFontSize", "subtitleBgOpacity",
  "showTarget", "showNative", "blurNative", "blurTarget", "highlightSavedWords", "playbackRate",
  "readerTheme"
];

const pickSettings = (incoming, current) => {
  const out = Object.assign({}, current);
  SYNCABLE.forEach((key) => {
    if (incoming && key in incoming) out[key] = incoming[key];
  });
  if (globalThis.TLRLanguageSync) {
    delete out.languageUpdatedAt;
    const resolved = globalThis.TLRLanguageSync.resolveLanguagePair(current, incoming);
    out.targetLang = resolved.targetLang;
    out.nativeLang = resolved.nativeLang;
    if (resolved.languageUpdatedAt) out.languageUpdatedAt = resolved.languageUpdatedAt;
  } else if (incoming) {
    if ("targetLang" in incoming) out.targetLang = incoming.targetLang;
    if ("nativeLang" in incoming) out.nativeLang = incoming.nativeLang;
  }
  return out;
};

function isLocalOrigin(origin) {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch (error) {
    return false;
  }
}

async function isPaired(port, token) {
  try {
    const sender = (port && port.sender) || {};
    // The companion website bundled inside the extension connects from a
    // chrome-extension://<id>/site/... page and is trusted automatically.
    if (sender.id === chrome.runtime.id && typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL("site/"))) {
      return true;
    }
    let origin = "";
    try {
      origin = new URL(port.sender.url).origin;
    } catch (error) {
      origin = (port.sender && port.sender.origin) || "";
    }
    if (!origin) return false;
    const stored = await chrome.storage.local.get("tlr_pairing");
    const pairing = stored && stored.tlr_pairing;
    if (pairing && origin === pairing.origin) {
      // A generated pairing token still wins when the website sends a matching one.
      return !token || token === pairing.token;
    }
    // The manifest's externally_connectable already restricts which origins may connect.
    // Accept the locally served companion website so saving syncs without a manual token.
    if (isLocalOrigin(origin)) return true;
    try {
      const state = await TLR.storage.ensure();
      const configured = state && state.settings && state.settings.websiteUrl;
      if (configured && new URL(configured).origin === origin) return true;
    } catch (error) {
      /* fall through to reject */
    }
    return false;
  } catch (error) {
    return false;
  }
}

function validWebsiteState(state) {
  if (!state || typeof state !== "object" || !state.settings || !Array.isArray(state.savedItems)) return false;
  try {
    return JSON.stringify(state).length <= 8 * 1024 * 1024;
  } catch (e) {
    return false;
  }
}

function syncItemKey(item) {
  return TLR.vocab.keyFor(item.term, item.lang);
}

function mergeItemLists(first, second) {
  const items = new Map();
  [...(first || []), ...(second || [])].forEach((item) => {
    if (!item || !item.term) return;
    const key = syncItemKey(item);
    const previous = items.get(key);
    if (!previous || Number(item.updatedAt || item.createdAt || 0) > Number(previous.updatedAt || previous.createdAt || 0)) {
      items.set(key, item);
    }
  });
  return Array.from(items.values());
}

function mergeRecordLists(first, second) {
  const records = new Map();
  [...(first || []), ...(second || [])].forEach((record) => {
    if (!record) return;
    let key = record.id;
    if (!key) {
      try {
        key = JSON.stringify(record);
      } catch (e) {
        return;
      }
    }
    records.set(key, record);
  });
  return Array.from(records.values());
}

function mergeInitialWebsiteState(extensionState, websiteState) {
  const savedItems = mergeItemLists(extensionState.savedItems, websiteState.savedItems);
  const studyItems = mergeItemLists(extensionState.studyItems, websiteState.studyItems);
  const savedByKey = new Map(savedItems.map((item) => [syncItemKey(item), item]));
  const filteredStudy = studyItems.filter((item) => {
    const saved = savedByKey.get(syncItemKey(item));
    if (!saved) return true;
    if (Number(item.updatedAt || item.createdAt || 0) > Number(saved.updatedAt || saved.createdAt || 0)) {
      savedByKey.delete(syncItemKey(item));
      return true;
    }
    return false;
  });
  const extensionStats = extensionState.stats && typeof extensionState.stats === "object" ? extensionState.stats : {};
  const websiteStats = websiteState.stats && typeof websiteState.stats === "object" ? websiteState.stats : {};
  const stats = Object.assign({}, extensionStats, websiteStats);
  ["wordsSaved", "phrasesSaved", "reviewsDone"].forEach((key) => {
    stats[key] = Math.max(Number(websiteStats[key] || 0), Number(extensionStats[key] || 0));
  });
  stats.lastActive = Math.max(Number(websiteStats.lastActive || 0), Number(extensionStats.lastActive || 0));
  return Object.assign({}, extensionState, {
    settings: pickSettings(websiteState.settings, extensionState.settings),
    savedItems: Array.from(savedByKey.values()),
    studyItems: filteredStudy,
    history: mergeRecordLists(extensionState.history, websiteState.history),
    lessons: Array.isArray(websiteState.lessons) ? websiteState.lessons :
      (Array.isArray(extensionState.lessons) ? extensionState.lessons : []),
    stats: stats
  });
}

function mergeWebsiteUpdate(extensionState, websiteState) {
  const extensionStats = extensionState.stats && typeof extensionState.stats === "object" ? extensionState.stats : {};
  const websiteStats = websiteState.stats && typeof websiteState.stats === "object" ? websiteState.stats : {};
  const stats = Object.assign({}, extensionStats, websiteStats);
  stats.lastActive = Math.max(
    Number(extensionStats.lastActive || 0),
    Number(websiteStats.lastActive || 0)
  );
  return Object.assign({}, extensionState, {
    settings: pickSettings(websiteState.settings, extensionState.settings),
    savedItems: Array.isArray(websiteState.savedItems) ? websiteState.savedItems : extensionState.savedItems,
    studyItems: Array.isArray(websiteState.studyItems) ? websiteState.studyItems :
      (Array.isArray(extensionState.studyItems) ? extensionState.studyItems : []),
    history: Array.isArray(websiteState.history) ? websiteState.history :
      (Array.isArray(extensionState.history) ? extensionState.history : []),
    lessons: Array.isArray(websiteState.lessons) ? websiteState.lessons :
      (Array.isArray(extensionState.lessons) ? extensionState.lessons : []),
    stats: stats
  });
}

function stableStateJSON(value) {
  if (Array.isArray(value)) return "[" + value.map(stableStateJSON).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableStateJSON(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function handleWebsiteSyncPort(port) {
  let initialized = false;
  let authenticated = false;
  let disconnected = false;
  let writeQueue = Promise.resolve();
  const sendState = (state) => {
    if (!initialized || disconnected) return;
    try {
      port.postMessage({ type: "tlr:extension:state", state });
    } catch (e) {
      /* the website port may have closed */
    }
  };
  const unsubscribe = TLR.storage.subscribe(sendState);

  port.onDisconnect.addListener(() => {
    disconnected = true;
    unsubscribe();
  });
  port.onMessage.addListener((message) => {
    writeQueue = writeQueue.then(async () => {
      if (!authenticated) {
        if (!message || message.type !== "tlr:website:hello" || !(await isPaired(port, message.token))) {
          disconnected = true;
          unsubscribe();
          port.disconnect();
          return;
        }
        authenticated = true;
      }
      if (!message || !validWebsiteState(message.state)) return;
      if (message.type === "tlr:website:hello" && !initialized) {
        if (TLRBackup && Array.isArray(message.state.savedBooks)) {
          TLRBackup.writeExtras({ savedBooks: message.state.savedBooks }).catch(() => {});
        }
        const merged = await TLR.storage.mutate((current) => {
          const next = mergeInitialWebsiteState(current, message.state);
          Object.assign(current, next);
          return current;
        });
        initialized = true;
        sendState(merged);
      } else if (message.type === "tlr:website:state" && initialized) {
        if (TLRBackup && Array.isArray(message.state.savedBooks)) {
          TLRBackup.writeExtras({ savedBooks: message.state.savedBooks }).catch(() => {});
        }
        await TLR.storage.mutate((current) => {
          const updated = mergeWebsiteUpdate(current, message.state);
          if (stableStateJSON(updated) !== stableStateJSON(current)) Object.assign(current, updated);
          return current;
        });
      }
    }).catch((error) => {
      console.warn("Talal Reactor website sync failed:", error);
    });
  });
}

// (1) External connections: the companion site served from localhost or a custom origin.
chrome.runtime.onConnectExternal.addListener((port) => {
  if (port.name !== "tlr-website") {
    port.disconnect();
    return;
  }
  handleWebsiteSyncPort(port);
});

// (2) Internal connections: the companion site bundled inside the extension loads from
// chrome-extension://<id>/site/ and connects through onConnect, not onConnectExternal.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "tlr-website") return; // ignore unrelated ports without disconnecting them
  const sender = port.sender || {};
  if (sender.id !== chrome.runtime.id) return;
  if (typeof sender.url !== "string" || !sender.url.startsWith(chrome.runtime.getURL("site/"))) return;
  handleWebsiteSyncPort(port);
});
