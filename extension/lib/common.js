/*
 * Talal Reactor - shared library (loaded in content script, popup, options and the
 * background service worker). It deliberately uses a single global namespace so it can
 * run as a classic script in every MV3 context with no build step.
 *
 * Learning data stays local. Online lookups automatically chain across Wiktionary,
 * Free Dictionary API, FreeDictionaryAPI, Datamuse, Jisho, MyMemory, and Lingva
 * (falling back to multiple bundled offline dictionaries) when online sources are enabled.
 */
(function () {
  "use strict";

  const NS = (globalThis.TLR = globalThis.TLR || {});
  if (NS.__loaded) return; // guard against double-injection
  NS.__loaded = true;
  NS.VERSION = "1.0.0";
  NS.STATE_KEY = "tlr_state";
  NS.ANIME_SUBS_KEY = "tlr_anime_subs";
  NS.TRANSLATE_ORIGINS = [
    "https://translate.googleapis.com/*",
    "https://lingva.ml/*",
    "https://api.mymemory.translated.net/*"
  ];
  NS.DEFAULT_PROFILE_NAME = "Local Learner";

  /* ------------------------------------------------------------------ *
   * Languages
   * ------------------------------------------------------------------ */
  NS.LANGS = [
    { code: "es", name: "Spanish", bcp47: "es-ES" },
    { code: "en", name: "English", bcp47: "en-US" },
    { code: "fr", name: "French", bcp47: "fr-FR" },
    { code: "de", name: "German", bcp47: "de-DE" },
    { code: "it", name: "Italian", bcp47: "it-IT" },
    { code: "pt", name: "Portuguese", bcp47: "pt-BR" },
    { code: "ru", name: "Russian", bcp47: "ru-RU" },
    { code: "ja", name: "Japanese", bcp47: "ja-JP" },
    { code: "ko", name: "Korean", bcp47: "ko-KR" },
    { code: "zh", name: "Chinese", bcp47: "zh-CN" },
    { code: "ar", name: "Arabic", bcp47: "ar-SA" }
  ];
  NS.langName = (code) => (NS.LANGS.find((l) => l.code === code) || { name: code }).name;
  NS.langToBcp47 = (code) => (NS.LANGS.find((l) => l.code === code) || { bcp47: code }).bcp47;

  /* ------------------------------------------------------------------ *
   * Default settings
   * ------------------------------------------------------------------ */
  NS.DEFAULT_SETTINGS = {
    targetLang: "es",
    nativeLang: "en",
    targetFontSize: 24,
    nativeFontSize: 16,
    // Opacity of the subtitle line background, as a percentage (0-100).
    subtitleBgOpacity: 50,
    subtitlePosition: { x: 0.5, y: 0.62 },
    showTarget: true,
    showNative: true,
    blurNative: false, // blur native line until revealed / hovered
    blurTarget: false,
    autoPause: true,
    autoPauseAfterReplay: false,
    playbackRate: 1,
    // Online dictionary sources are on by default; Offline remains user-selectable.
    dictionaryProvider: "wiktionary", // "wiktionary" | "offline" | "custom"
    dictionaryEndpoint: "http://localhost:8000/lookup",
    requestTimeoutMs: 4000,
    lookupChoiceMade: true,
    showControls: true,
    extensionEnabled: true,
    highlightSavedWords: true,
    autoScrollSubtitles: true,
    // Empty means "use the companion website bundled inside the extension".
    // Set a full http(s) URL only to point at a self-hosted website instead.
    websiteUrl: "",
    enabledSites: { youtube: true }
  };

  NS.settings = (state) => Object.assign({}, NS.DEFAULT_SETTINGS, (state && state.settings) || {});

  /* ------------------------------------------------------------------ *
   * Small utilities
   * ------------------------------------------------------------------ */
  NS.utils = {
    uuid() {
      if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
      return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    },
    now() {
      return Date.now();
    },
    clamp(n, min, max) {
      return Math.min(max, Math.max(min, n));
    },
    escapeHtml(str) {
      return String(str == null ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    },
    normalizeTerm(term) {
      return String(term || "")
        .toLowerCase()
        .replace(/[\u2018\u2019']/g, "'")
        .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "")
        .trim();
    },
    debounce(fn, wait) {
      let t = null;
      return function () {
        const args = arguments;
        clearTimeout(t);
        t = setTimeout(() => fn.apply(this, args), wait);
      };
    },
    throttle(fn, wait) {
      let last = 0;
      let timer = null;
      return function () {
        const now = Date.now();
        const args = arguments;
        const self = this;
        clearTimeout(timer);
        if (now - last >= wait) {
          last = now;
          fn.apply(self, args);
        } else {
          timer = setTimeout(() => {
            last = Date.now();
            fn.apply(self, args);
          }, wait - (now - last));
        }
      };
    },
    srtTimeToSeconds(t) {
      const s = String(t || "").trim();
      let m = s.match(/(\d+):(\d+):(\d+)[,.](\d+)/);
      if (m) {
        return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + parseInt(m[4], 10) / 1000;
      }
      m = s.match(/(\d+):(\d+)[,.](\d+)/);
      if (m) {
        return parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + parseInt(m[3], 10) / 1000;
      }
      return 0;
    },
    secondsToSrtTime(sec) {
      sec = Math.max(0, Number(sec) || 0);
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = Math.floor(sec % 60);
      const ms = Math.round((sec - Math.floor(sec)) * 1000);
      const p = (n, l) => String(n).padStart(l, "0");
      return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)},${p(ms, 3)}`;
    },
    formatClock(sec) {
      sec = Math.max(0, Number(sec) || 0);
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${m}:${String(s).padStart(2, "0")}`;
    }
  };
  NS.validateEndpoint = (raw) => {
    try {
      const url = new URL(raw);
      const loopback = url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname);
      const allowedProtocol = url.protocol === "https:" || loopback;
      return !url.username && !url.password && allowedProtocol ? url.href : null;
    } catch (error) {
      return null;
    }
  };

  /* ------------------------------------------------------------------ *
   * Sentence / word segmentation (Intl.Segmenter with regex fallback)
   * ------------------------------------------------------------------ */
  NS.segment = {
    words(text, lang) {
      const out = [];
      const src = String(text || "");
      if (typeof Intl !== "undefined" && Intl.Segmenter) {
        try {
          const seg = new Intl.Segmenter(lang || undefined, { granularity: "word" });
          for (const part of seg.segment(src)) {
            out.push({ text: part.segment, isWord: part.isWordLike === true, index: part.index });
          }
          return out;
        } catch (e) {
          /* fall through to regex */
        }
      }
      const re = /[\p{L}\p{N}']+|[\s\S]/gu;
      let m;
      let idx = 0;
      while ((m = re.exec(src))) {
        const isWord = /[\p{L}\p{N}']/u.test(m[0]) && m[0].trim().length > 0;
        out.push({ text: m[0], isWord, index: idx });
        idx += m[0].length;
      }
      return out;
    },
  };

  /* ------------------------------------------------------------------ *
   * Subtitle parsing (SRT + WebVTT)
   * ------------------------------------------------------------------ */
  NS.subs = {
    cleanCueText(raw) {
      return String(raw || "")
        .replace(/\{\\[^}]*\}/g, "")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#0*39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
    },
    // Storyboard/thumbnail WebVTT tracks (used for seek previews) carry image URLs as cue
    // text, often with a "#xywh=" media fragment. They are never real subtitles.
    isStoryboardCueText(raw) {
      const s = String(raw || "").trim();
      if (!s) return false;
      if (/#xywh=/i.test(s)) return true;
      return /^https?:\/\/\S+$/i.test(s) && /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#]\S*)?$/i.test(s);
    },
    dropStoryboardCues(cues) {
      return (Array.isArray(cues) ? cues : []).filter((c) => c && !NS.subs.isStoryboardCueText(c.text));
    },
    parseSRT(text) {
      const cues = [];
      const blocks = String(text || "").replace(/^\uFEFF/, "").replace(/\r/g, "").split(/\n{2,}/);
      for (const block of blocks) {
        const lines = block.split("\n").filter((l) => l.trim() !== "");
        if (!lines.length) continue;
        let ti = 0;
        if (/^\d+$/.test(lines[0].trim())) ti = 1;
        const timeLine = lines[ti];
        if (!timeLine || timeLine.indexOf("-->") === -1) continue;
        const [a, b] = timeLine.split("-->");
        const start = NS.utils.srtTimeToSeconds(a);
        const end = NS.utils.srtTimeToSeconds((b || "").trim().split(/\s+/)[0]);
        const txt = NS.subs.cleanCueText(lines.slice(ti + 1).join("\n"));
        if (txt && end > start) cues.push({ start, end, text: txt });
        else if (txt && end === start && start > 0) cues.push({ start, end: start + 2, text: txt });
      }
      return NS.subs.dropStoryboardCues(cues);
    },
    assTimeToSeconds(t) {
      const m = String(t || "").trim().match(/(\d+):(\d+):(\d+)[.,](\d+)/);
      if (!m) return 0;
      const frac = m[4].length === 2 ? parseInt(m[4], 10) / 100 : parseInt(m[4], 10) / Math.pow(10, m[4].length);
      return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + frac;
    },
    parseASS(text) {
      const cues = [];
      const lines = String(text || "").replace(/^\uFEFF/, "").replace(/\r/g, "").split("\n");
      let inEvents = false;
      let startIdx = 1;
      let endIdx = 2;
      let textIdx = 9;
      let seenFormat = false;
      const seen = new Set();
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^\[/.test(line)) {
          inEvents = /^\[Events\]$/i.test(line);
          continue;
        }
        if (inEvents && /^Format\s*:/i.test(line)) {
          const cols = line.slice(line.indexOf(":") + 1).split(",").map((c) => c.trim().toLowerCase());
          const si = cols.indexOf("start");
          const ei = cols.indexOf("end");
          const ti = cols.indexOf("text");
          if (si !== -1 && ei !== -1 && ti !== -1) {
            startIdx = si;
            endIdx = ei;
            textIdx = ti;
            seenFormat = true;
          }
          continue;
        }
        if (!/^Dialogue\s*:/i.test(line)) continue;
        const payload = line.slice(line.indexOf(":") + 1);
        const parts = [];
        let pos = 0;
        const maxSplit = seenFormat ? textIdx : 9;
        for (let i = 0; i < maxSplit; i++) {
          const comma = payload.indexOf(",", pos);
          if (comma === -1) break;
          parts.push(payload.slice(pos, comma).trim());
          pos = comma + 1;
        }
        parts.push(payload.slice(pos));
        if (parts.length <= Math.max(startIdx, endIdx)) continue;
        const rawText = parts[textIdx] !== undefined ? parts[textIdx] : parts[parts.length - 1];
        if (!rawText || /\{\\p[1-9]\d*\}/.test(rawText)) continue; // skip ASS vector drawings
        const start = NS.subs.assTimeToSeconds(parts[startIdx]);
        const end = NS.subs.assTimeToSeconds(parts[endIdx]);
        const cleaned = NS.subs.cleanCueText(
          String(rawText)
            .replace(/\\[Nn]/g, "\n")
            .replace(/\\h/g, " ")
        );
        if (!cleaned || !(end > start)) continue;
        const dedupKey = start.toFixed(2) + "|" + end.toFixed(2) + "|" + cleaned;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        cues.push({ start, end, text: cleaned });
      }
      cues.sort((a, b) => a.start - b.start);
      return NS.subs.dropStoryboardCues(cues);
    },
    parseVTT(text) {
      const cues = [];
      const body = String(text || "")
        .replace(/^\uFEFF/, "")
        .replace(/\r/g, "")
        .replace(/^WEBVTT[^\n]*\n/, "");
      const blocks = body.split(/\n{2,}/);
      for (const block of blocks) {
        const trimmed = block.trim();
        if (!trimmed || /^(?:NOTE|STYLE|REGION)\b/i.test(trimmed)) continue;
        const lines = block.split("\n").filter((l) => l.trim() !== "" && !/^NOTE\b/i.test(l));
        if (!lines.length) continue;
        const tIdx = lines.findIndex((l) => l.indexOf("-->") !== -1);
        if (tIdx === -1) continue;
        const [a, b] = lines[tIdx].split("-->");
        const start = NS.utils.srtTimeToSeconds(a);
        const end = NS.utils.srtTimeToSeconds((b || "").trim().split(/\s+/)[0]);
        const txt = NS.subs.cleanCueText(lines.slice(tIdx + 1).join("\n"));
        if (txt && end > start) cues.push({ start, end, text: txt });
      }
      return NS.subs.dropStoryboardCues(cues);
    },
    parse(text) {
      const t = String(text || "").replace(/^\uFEFF/, "");
      if (/^\[Script Info\]/im.test(t) || /^Dialogue\s*:/im.test(t)) {
        const ass = NS.subs.parseASS(t);
        if (ass.length) return ass;
      }
      if (/^WEBVTT/i.test(t.trim()) || (t.indexOf("-->") !== -1 && t.indexOf(",") === -1)) {
        const vtt = NS.subs.parseVTT(t);
        if (vtt.length) return vtt;
      }
      const srt = NS.subs.parseSRT(t);
      return srt.length ? srt : NS.subs.parseVTT(t);
    },
    cuesToVTT(cues) {
      const fmt = (sec) => {
        sec = Math.max(0, Number(sec) || 0);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        const ms = Math.round((sec - Math.floor(sec)) * 1000);
        const p = (n, l) => String(n).padStart(l, "0");
        return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)}.${p(ms, 3)}`;
      };
      const lines = ["WEBVTT", ""];
      (cues || []).forEach((c) => {
        if (!c || !c.text) return;
        const start = Number(c.start);
        const end = Number(c.end);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return;
        lines.push(`${fmt(start)} --> ${fmt(Math.max(start + 0.1, end))}`);
        lines.push(String(c.text).trim());
        lines.push("");
      });
      return lines.join("\n");
    },
    activeAt(cues, time) {
      if (!cues || !cues.length) return -1;
      let lo = 0;
      let hi = cues.length - 1;
      let last = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cues[mid].start <= time) {
          last = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (last === -1) return 0;
      for (let i = last; i >= Math.max(0, last - 16); i--) {
        if (time < cues[i].end) return i;
      }
      return last;
    },
    // YouTube sometimes splits one spoken sentence across cues, leaving a single stray word
    // on its own line. Translating that lone word loses the sentence it belongs to, so a
    // short fragment is rejoined with the neighbouring line it completes (or opens).
    mergeSentenceFragments(cues, opts) {
      const list = (Array.isArray(cues) ? cues : [])
        .filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.end))
        .map((c) => ({ start: c.start, end: c.end, text: String(c.text || "").trim() }))
        .filter((c) => c.text)
        .sort((a, b) => a.start - b.start);
      if (list.length < 2) return list;
      const options = opts || {};
      const maxGap = Number.isFinite(options.maxGap) ? options.maxGap : 0.8;
      const maxWords = Number.isFinite(options.maxWords) ? options.maxWords : 2;
      const endsSentence = (text) => /[.!?\u2026](["'\u201d\u2019)\]]*)\s*$/.test(String(text || ""));
      const wordCount = (text) => {
        const m = String(text || "").match(/[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*/gu);
        return m ? m.length : 0;
      };
      const isFragment = (text) => {
        const n = wordCount(text);
        return n > 0 && n <= maxWords;
      };
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const cue = list[i];
        const prev = out[out.length - 1];
        // A stray word that finishes the previous, still-open sentence.
        if (prev && isFragment(cue.text) && !endsSentence(prev.text) && cue.start - prev.end <= maxGap) {
          prev.text = (prev.text + " " + cue.text).trim();
          prev.end = Math.max(prev.end, cue.end);
          continue;
        }
        // A punctuation-less stray word that actually opens the next sentence.
        const next = list[i + 1];
        if (
          next &&
          isFragment(cue.text) &&
          !endsSentence(cue.text) &&
          !isFragment(next.text) &&
          next.start - cue.end <= maxGap
        ) {
          list[i + 1] = {
            start: Math.min(cue.start, next.start),
            end: Math.max(cue.end, next.end),
            text: (cue.text + " " + next.text).trim()
          };
          continue;
        }
        out.push(cue);
      }
      return out;
    },
    // Collapse progressive / rolling YouTube captions (where words arrive one by one
    // and the outgoing line stays visible while the next line builds) into clean,
    // line-by-line cues without word-by-word duplicates.
    _normWordToken(raw) {
      return String(raw || "")
        .toLowerCase()
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    },
    _wordOverlap(prevNorm, nextNorm) {
      const maxK = Math.min(prevNorm.length, nextNorm.length);
      for (let k = maxK; k >= 1; k--) {
        let match = true;
        for (let i = 0; i < k; i++) {
          if (!prevNorm[prevNorm.length - k + i] || prevNorm[prevNorm.length - k + i] !== nextNorm[i]) {
            match = false;
            break;
          }
        }
        if (match) return k;
      }
      return 0;
    },
    _endsSentenceWord(raw) {
      return /[.!?\u2026]["'\u201d\u2019)\]]*$/.test(String(raw || "").trim());
    },
    _tokenizeCaption(text) {
      return String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    },
    // Update `cues` in place when a rolling/live caption snapshot `rawText` arrives at `time`.
    // Returns { cues, activeCue, changed }.
    upsertRollingCue(cues, rawText, time, opts) {
      const list = Array.isArray(cues) ? cues : [];
      const text = String(rawText || "").replace(/\s+/g, " ").trim();
      if (!text) return { cues: list, activeCue: list[list.length - 1] || null, changed: false };

      const options = opts || {};
      const maxWords = Number.isFinite(options.maxWords) ? options.maxWords : 18;
      const maxDuration = Number.isFinite(options.maxDuration) ? options.maxDuration : 10;
      const defaultDur = Number.isFinite(options.defaultDuration) ? options.defaultDuration : 4;
      const t = Number.isFinite(time) ? time : 0;
      const end = Number.isFinite(options.end) && options.end > t ? options.end : t + defaultDur;

      const normTok = NS.subs._normWordToken;
      const endsSentence = NS.subs._endsSentenceWord;
      const overlapOf = NS.subs._wordOverlap;

      if (!list.length) {
        const first = { start: t, end, text };
        list.push(first);
        return { cues: list, activeCue: first, changed: true };
      }

      let curRaw = NS.subs._tokenizeCaption(text);
      let curNorm = curRaw.map(normTok);
      const prev = list[list.length - 1];
      const prevRaw = NS.subs._tokenizeCaption(prev.text);
      const prevNorm = prevRaw.map(normTok);

      // Exact text match: nothing new to render.
      if (text === prev.text) {
        prev.end = Math.max(prev.end, end);
        return { cues: list, activeCue: prev, changed: false };
      }

      // If YouTube is still displaying the tail of the cue BEFORE `prev` while `prev`
      // keeps growing (e.g. cue[0]="...Alter?", cue[1]="Ich kann", new="...Alter? Ich kann das"),
      // strip the already-emitted cue[0] prefix so we match directly against `prev`.
      if (list.length >= 2) {
        const before = list[list.length - 2];
        const beforeNorm = NS.subs._tokenizeCaption(before.text).map(normTok);
        const leadOverlap = overlapOf(beforeNorm, curNorm);
        if (leadOverlap >= 1 && leadOverlap < curRaw.length && curNorm.length > leadOverlap) {
          const afterLead = curNorm.slice(leadOverlap);
          const matchesPrev =
            afterLead.length >= 1 &&
            (prevNorm.slice(0, Math.min(prevNorm.length, afterLead.length))
              .every((w, i) => w === afterLead[i]));
          if (matchesPrev) {
            curRaw = curRaw.slice(leadOverlap);
            curNorm = afterLead;
          }
        }
      }

      const curText = curRaw.join(" ");
      const curKey = curNorm.filter(Boolean).join(" ");
      const prevKey = prevNorm.filter(Boolean).join(" ");

      // 1. Same normalized words (punctuation/casing refinement, e.g. "los" -> "los," / "Alter" -> "Alter?").
      if (curKey && curKey === prevKey) {
        prev.text = curText;
        prev.end = Math.max(prev.end, end);
        return { cues: list, activeCue: prev, changed: true };
      }

      // 2. Pure suffix of previous cue (outgoing top line scrolled off, no new words yet).
      const prevClean = prevNorm.filter(Boolean);
      const curClean = curNorm.filter(Boolean);
      const isTokenSuffix = (haystack, needle) => {
        if (!needle.length || needle.length >= haystack.length) return false;
        const offset = haystack.length - needle.length;
        for (let i = 0; i < needle.length; i++) {
          if (haystack[offset + i] !== needle[i]) return false;
        }
        return true;
      };
      const isTokenPrefix = (haystack, needle) => {
        if (!needle.length || needle.length >= haystack.length) return false;
        for (let i = 0; i < needle.length; i++) {
          if (haystack[i] !== needle[i]) return false;
        }
        return true;
      };
      if (isTokenSuffix(prevClean, curClean)) {
        prev.end = Math.max(prev.end, end);
        // Still apply punctuation/casing refinements on the visible tail after top-line scroll-off.
        if (curRaw.length <= prevRaw.length) {
          const tailOffset = prevRaw.length - curRaw.length;
          let rawMatches = true;
          for (let i = 0; i < curRaw.length; i++) {
            if (prevNorm[tailOffset + i] !== curNorm[i]) {
              rawMatches = false;
              break;
            }
          }
          if (rawMatches) {
            const merged = prevRaw.slice(0, tailOffset).concat(curRaw).join(" ");
            if (merged !== prev.text) {
              prev.text = merged;
              return { cues: list, activeCue: prev, changed: true };
            }
          }
        }
        return { cues: list, activeCue: prev, changed: false };
      }

      // 3. Pure prefix of previous cue (brief flicker back to shorter text).
      if (isTokenPrefix(prevClean, curClean) && t - prev.start <= 3.5) {
        prev.end = Math.max(prev.end, end);
        return { cues: list, activeCue: prev, changed: false };
      }

      // 4. Direct prefix extension ("...Yo, was" -> "...Yo, was ist" -> "...Yo, was ist los").
      if (prevClean.length > 0 && curClean.length > prevClean.length && isTokenPrefix(curClean, prevClean)) {
        let addedStart = prevRaw.length;
        if (curNorm.length < prevRaw.length || !prevNorm.every((w, i) => w === curNorm[i])) {
          let seen = 0;
          addedStart = 0;
          while (addedStart < curNorm.length && seen < prevClean.length) {
            if (curNorm[addedStart]) seen++;
            addedStart++;
          }
        }
        const addedWords = curRaw.slice(addedStart);
        const lastPrevWord = prevRaw[prevRaw.length - 1] || "";
        const startsNewSentenceAfterBreak = endsSentence(lastPrevWord) && (prevRaw.length >= 6 || t - prev.start >= 3);
        if (!startsNewSentenceAfterBreak && curRaw.length <= maxWords && t - prev.start <= maxDuration) {
          prev.text = curText;
          prev.end = Math.max(prev.end, end);
          return { cues: list, activeCue: prev, changed: true };
        }
        prev.end = Math.max(prev.start + 0.2, Math.min(prev.end, t));
        const nextCue = { start: t, end, text: addedWords.join(" ") };
        list.push(nextCue);
        return { cues: list, activeCue: nextCue, changed: true };
      }

      // 5. Rolling window overlap (tail of `prev` equals head of `cur`).
      const k = overlapOf(prevNorm, curNorm);
      const strongOverlap = k >= 2 || (k === 1 && prevNorm.length === 1 && t - prev.start <= 2.5);
      if (strongOverlap) {
        const tailRaw = curRaw.slice(k);
        if (!tailRaw.length) {
          // Pure scroll-off with optional punctuation refinement on overlapping tail.
          const merged = prevRaw.slice(0, prevRaw.length - k).concat(curRaw).join(" ");
          if (merged !== prev.text) {
            prev.text = merged;
            prev.end = Math.max(prev.end, end);
            return { cues: list, activeCue: prev, changed: true };
          }
          prev.end = Math.max(prev.end, end);
          return { cues: list, activeCue: prev, changed: false };
        }
        const overlapEndWord = curRaw[k - 1] || "";
        const shouldSplit =
          endsSentence(overlapEndWord) ||
          prevRaw.length + tailRaw.length > maxWords ||
          t - prev.start > maxDuration;
        if (!shouldSplit) {
          prev.text = prevRaw.slice(0, prevRaw.length - k).concat(curRaw).join(" ");
          prev.end = Math.max(prev.end, end);
          return { cues: list, activeCue: prev, changed: true };
        }
        // Keep any updated punctuation on the last word of `prev` before starting the new line.
        const refinedPrev = prevRaw.slice(0, prevRaw.length - k).concat(curRaw.slice(0, k)).join(" ");
        if (refinedPrev) prev.text = refinedPrev;
        prev.end = Math.max(prev.start + 0.2, Math.min(prev.end, t));
        const nextCue = { start: t, end, text: tailRaw.join(" ") };
        list.push(nextCue);
        return { cues: list, activeCue: nextCue, changed: true };
      }

      // 6. Completely new line.
      prev.end = Math.max(prev.start + 0.2, Math.min(prev.end, t));
      const nextCue = { start: t, end, text: curText };
      list.push(nextCue);
      return { cues: list, activeCue: nextCue, changed: true };
    },
    collapseRollingCues(cues, opts) {
      const sorted = (Array.isArray(cues) ? cues : [])
        .filter((c) => c && Number.isFinite(c.start) && c.text && String(c.text).trim())
        .map((c) => ({ start: c.start, end: Number.isFinite(c.end) && c.end > c.start ? c.end : c.start + 4, text: String(c.text).trim() }))
        .sort((a, b) => a.start - b.start);
      if (sorted.length < 2) return sorted;
      const out = [];
      for (const cue of sorted) {
        NS.subs.upsertRollingCue(out, cue.text, cue.start, Object.assign({}, opts, { end: cue.end }));
      }
      return out;
    },
    // Estimate the constant time offset between a reference subtitle track (already
    // synced to the video) and a target track from another release. It is purely
    // language-agnostic: only cue boundaries are compared, so a perfect reference in any
    // language can align a target in any other language.
    estimateOffset(referenceCues, targetCues, opts) {
      const clean = (list) => (Array.isArray(list) ? list : [])
        .filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
        .slice()
        .sort((a, b) => a.start - b.start);
      const ref = clean(referenceCues);
      const tgt = clean(targetCues);
      if (ref.length < 6 || tgt.length < 6) return null;
      const options = opts || {};
      const minOffset = Number.isFinite(options.minOffset) ? options.minOffset : -60;
      const maxOffset = Number.isFinite(options.maxOffset) ? options.maxOffset : 60;
      const coarseStep = Number.isFinite(options.step) && options.step > 0 ? options.step : 0.5;
      const minScore = Number.isFinite(options.minScore) ? options.minScore : 0.5;
      const tolerance = Number.isFinite(options.tolerance) ? options.tolerance : 0.2;

      const refStarts = ref.map((c) => c.start);
      const refEnds = ref.map((c) => c.end).sort((a, b) => a - b);
      const distToNearest = (sorted, t) => {
        let lo = 0;
        let hi = sorted.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (sorted[mid] < t) lo = mid + 1;
          else hi = mid - 1;
        }
        let best = Infinity;
        if (lo < sorted.length) best = Math.min(best, Math.abs(sorted[lo] - t));
        if (lo - 1 >= 0) best = Math.min(best, Math.abs(sorted[lo - 1] - t));
        return best;
      };

      // A correct constant offset moves every target cue boundary on top of a reference
      // boundary, which produces a sharp peak (unlike interval overlap, which plateaus).
      const scoreAt = (offset) => {
        let hits = 0;
        for (let i = 0; i < tgt.length; i++) {
          const c = tgt[i];
          if (distToNearest(refStarts, c.start + offset) <= tolerance) hits++;
          if (distToNearest(refEnds, c.end + offset) <= tolerance) hits++;
        }
        return hits / (tgt.length * 2);
      };

      let bestOffset = 0;
      let bestScore = -1;
      for (let o = minOffset; o <= maxOffset + 1e-6; o += coarseStep) {
        const s = scoreAt(o);
        if (s > bestScore) {
          bestScore = s;
          bestOffset = o;
        }
      }
      const fineStep = coarseStep / 5;
      for (let o = bestOffset - coarseStep; o <= bestOffset + coarseStep + 1e-6; o += fineStep) {
        const s = scoreAt(o);
        if (s > bestScore) {
          bestScore = s;
          bestOffset = o;
        }
      }
      if (bestScore < minScore) return null;
      return { offset: Math.round(bestOffset * 10) / 10, score: Math.round(bestScore * 1000) / 1000 };
    }
  };

  /* ------------------------------------------------------------------ *
   * Cross-site anime subtitle normalization & matching (anime.nexus <-> aniworld.to)
   * ------------------------------------------------------------------ */
  const ANIME_STOPWORDS = new Set(["the", "a", "an", "and", "of", "in", "on", "to", "no", "wa", "ga", "wo", "ni", "de", "der", "die", "das", "und", "von", "zu", "im"]);
  const LANG_ALIASES = {
    de: "de", deu: "de", ger: "de", german: "de", deutsch: "de",
    en: "en", eng: "en", english: "en", englisch: "en",
    ja: "ja", jpn: "ja", jap: "ja", japanese: "ja", japanisch: "ja",
    es: "es", spa: "es", spanish: "es", espanol: "es", spanisch: "es",
    fr: "fr", fre: "fr", fra: "fr", french: "fr", franzosisch: "fr",
    it: "it", ita: "it", italian: "it", italienisch: "it",
    pt: "pt", por: "pt", pob: "pt", portuguese: "pt",
    ru: "ru", rus: "ru", russian: "ru",
    ko: "ko", kor: "ko", korean: "ko",
    zh: "zh", zho: "zh", chi: "zh", zht: "zh", zhs: "zh", chinese: "zh",
    ar: "ar", ara: "ar", arabic: "ar"
  };

  NS.anime = {
    ensureStore(raw) {
      const store = raw && typeof raw === "object" ? raw : {};
      return {
        version: 1,
        items: Array.isArray(store.items) ? store.items : [],
        aliases: store.aliases && typeof store.aliases === "object" ? store.aliases : {},
        manualSelections: store.manualSelections && typeof store.manualSelections === "object" ? store.manualSelections : {},
        offsets: store.offsets && typeof store.offsets === "object" ? store.offsets : {}
      };
    },
    detectLangFromHint(hint) {
      const raw = String(hint || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
      if (!raw) return "";
      const direct = LANG_ALIASES[raw.trim()];
      if (direct) return direct;
      const tokens = raw.split(/[^a-z0-9]+/).filter(Boolean);
      for (let i = tokens.length - 1; i >= 0; i--) {
        if (LANG_ALIASES[tokens[i]]) return LANG_ALIASES[tokens[i]];
      }
      return "";
    },
    stripSiteBoilerplate(raw) {
      return String(raw || "")
        .replace(/\s*\|\s*(?:aniworld\.to|anime\s*nexus|watch\s+anime).*$/i, "")
        .replace(/\s*[-–—]\s*(?:anime\s*nexus|aniworld(?:\.to)?|watch\s+online|stream\s+online).*$/i, "")
        .replace(/^\s*(?:watch|stream)\s+/i, "")
        .replace(/\s+(?:online|free|subbed|dubbed|ger\s*sub|eng\s*sub|german\s*dub|english\s*sub|deutsch)\s*$/i, "")
        .replace(/\s*[\[(](?:sub|dub|subbed|dubbed|ger\s*sub|eng\s*sub|hd|1080p|720p)[\])]\s*/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    },
    normalizeTitle(raw) {
      let s = NS.anime.stripSiteBoilerplate(raw)
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      s = s.replace(/&/g, " and ");
      s = s.replace(/\b(?:season|staffel)\s*\d+\b/gi, " ");
      s = s.replace(/\b\d+(?:st|nd|rd|th)\s+season\b/gi, " ");
      s = s.replace(/\bs0*(\d+)\b(?=\s*$)/gi, " ");
      s = s.replace(/['’`]/g, "");
      s = s.replace(/[^\p{L}\p{N}\s]+/gu, " ");
      return s.replace(/\s+/g, " ").trim();
    },
    parseEpisodeMetadata(input) {
      const data = input && typeof input === "object" ? input : {};
      const urlStr = String(data.url || "");
      let pathname = "";
      let searchParams = null;
      try {
        const u = new URL(urlStr, "https://localhost");
        pathname = u.pathname || "";
        searchParams = u.searchParams;
      } catch (e) {
        pathname = urlStr;
      }

      let season = Number.isFinite(Number(data.season)) && Number(data.season) >= 0 ? Number(data.season) : null;
      let episode = Number.isFinite(Number(data.episode)) && Number(data.episode) > 0 ? Number(data.episode) : null;
      let slug = "";

      // aniworld.to patterns
      let m = pathname.match(/\/anime\/stream\/([^/]+)\/staffel-(\d+)\/episode-(\d+)/i);
      if (m) {
        slug = m[1];
        if (season === null) season = parseInt(m[2], 10);
        if (episode === null) episode = parseInt(m[3], 10);
      } else if ((m = pathname.match(/\/anime\/stream\/([^/]+)\/filme\/film-(\d+)/i))) {
        slug = m[1];
        if (season === null) season = 0;
        if (episode === null) episode = parseInt(m[2], 10);
      } else if ((m = pathname.match(/\/anime\/stream\/([^/]+)(?:\/episode-(\d+))?/i))) {
        slug = m[1];
        if (episode === null && m[2]) episode = parseInt(m[2], 10);
      }

      // anime.nexus / generic patterns
      if (!slug) {
        m = pathname.match(/\/(?:watch|anime)\/([^/]+?)\/(?:season-(\d+)\/)?(?:episode|ep)[\/-](\d+)/i);
        if (m) {
          slug = m[1];
          if (season === null && m[2]) season = parseInt(m[2], 10);
          if (episode === null) episode = parseInt(m[3], 10);
        } else if ((m = pathname.match(/\/(?:watch|anime)\/([^/]+?)-(?:episode|ep)-(\d+)/i))) {
          slug = m[1];
          if (episode === null) episode = parseInt(m[2], 10);
        } else if ((m = pathname.match(/\/(?:watch|anime)\/([^/]+)\/(\d+)(?:\/|$)/i))) {
          slug = m[1];
          if (episode === null) episode = parseInt(m[2], 10);
        } else if ((m = pathname.match(/\/(?:watch|anime)\/([^/]+)/i))) {
          slug = m[1];
        }
      }

      if (searchParams) {
        const qEp = searchParams.get("ep") || searchParams.get("episode") || searchParams.get("e");
        const qSeason = searchParams.get("season") || searchParams.get("s");
        if (episode === null && qEp && /^\d+$/.test(qEp)) episode = parseInt(qEp, 10);
        if (season === null && qSeason && /^\d+$/.test(qSeason)) season = parseInt(qSeason, 10);
      }

      if (slug && (/^\d+$/.test(slug) || /^[0-9a-f]{16,}$/i.test(slug))) slug = "";
      let slugTitle = slug ? slug.replace(/[-_]+/g, " ").trim() : "";
      if (slugTitle) {
        const slugSeasonMatch = slugTitle.match(/\b(?:(\d+)(?:st|nd|rd|th)\s+season|season\s+(\d+)|staffel\s+(\d+))\b/i);
        if (slugSeasonMatch && season === null) {
          season = parseInt(slugSeasonMatch[1] || slugSeasonMatch[2] || slugSeasonMatch[3], 10);
        }
      }

      const isEpOnlyTitle = (s) => /^(?:episode|ep\.?|folge|#)\s*\d+\b/i.test(String(s || "").trim()) ||
        /^anime\s*nexus$/i.test(String(s || "").trim());

      const rawCandidates = [data.seriesTitle, data.h1, data.ogTitle, data.title]
        .map((v) => NS.anime.stripSiteBoilerplate(v))
        .filter(Boolean);
      const preferred = rawCandidates.filter((v) => !isEpOnlyTitle(v));
      const candidates = preferred.length ? preferred.concat(rawCandidates) : rawCandidates;

      let chosenTitle = candidates[0] || slugTitle || "";

      // Extract season/episode and clean title from raw title strings
      for (const raw of candidates) {
        // AniWorld format: "Staffel 1 Episode 5 von Attack on Titan" or "Episode 5 Staffel 1 von Attack on Titan"
        let am = raw.match(/^(?:staffel|season)\s*(\d+)\s*(?:episode|folge|ep\.?)\s*(\d+)\s+von\s+(.+)$/i);
        if (am) {
          if (season === null) season = parseInt(am[1], 10);
          if (episode === null) episode = parseInt(am[2], 10);
          chosenTitle = am[3].trim();
          break;
        }
        am = raw.match(/^(?:episode|folge|ep\.?)\s*(\d+)\s*(?:staffel|season)\s*(\d+)\s+von\s+(.+)$/i);
        if (am) {
          if (episode === null) episode = parseInt(am[1], 10);
          if (season === null) season = parseInt(am[2], 10);
          chosenTitle = am[3].trim();
          break;
        }
        const sxe = raw.match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
        if (sxe) {
          if (season === null) season = parseInt(sxe[1], 10);
          if (episode === null) episode = parseInt(sxe[2], 10);
        }
        const sMatch = raw.match(/\b(?:(\d+)(?:st|nd|rd|th)\s+season|(?:season|staffel)\s*(\d+))\b/i);
        if (sMatch && season === null) {
          season = parseInt(sMatch[1] || sMatch[2], 10);
        }
        const eMatch = raw.match(/\b(?:episode|folge|ep\.?)\s*(\d+)\b/i) || raw.match(/\s[-–—]\s(\d{1,4})(?:\s|$)/);
        if (eMatch && episode === null) {
          episode = parseInt(eMatch[1], 10);
        }
      }

      const cleanDisplayTitle = (raw) => String(raw || "")
        .replace(/\bS\d{1,2}\s*E\d{1,4}\b.*$/i, "")
        .replace(/\s*[-–—:]?\s*\b(?:episode|folge|ep\.?)\s*\d+\b.*$/i, "")
        .replace(/\s[-–—]\s\d{1,4}$/i, "")
        .replace(/\s+/g, " ")
        .trim();

      const displayTitle = cleanDisplayTitle(chosenTitle) || cleanDisplayTitle(slugTitle) || "Anime";
      const normalizedTitle = NS.anime.normalizeTitle(displayTitle);
      const slugNormalized = slugTitle ? NS.anime.normalizeTitle(slugTitle) : "";

      const altSet = new Set();
      [slugNormalized, normalizedTitle]
        .concat((Array.isArray(data.altTitles) ? data.altTitles : []).map((t) => NS.anime.normalizeTitle(cleanDisplayTitle(t))))
        .concat(candidates.map((t) => NS.anime.normalizeTitle(cleanDisplayTitle(t))))
        .forEach((norm) => {
          if (norm) {
            altSet.add(norm);
            const noPart = norm.replace(/\b(?:part|cour)\s*\d+\b/gi, "").replace(/\s+/g, " ").trim();
            if (noPart) altSet.add(noPart);
          }
        });

      const finalSeason = season === null ? 1 : season;
      const finalEpisode = episode === null ? 1 : episode;
      const meta = {
        rawTitle: data.title || displayTitle,
        title: displayTitle,
        normalizedTitle: normalizedTitle || slugNormalized,
        slugNormalized,
        altTitles: Array.from(altSet),
        season: finalSeason,
        episode: finalEpisode,
        url: urlStr
      };
      meta.episodeKey = NS.anime.episodeKey(meta);
      return meta;
    },
    episodeKey(meta) {
      const m = meta || {};
      const base = m.slugNormalized || m.normalizedTitle || "unknown";
      const s = Number.isFinite(Number(m.season)) ? Number(m.season) : 1;
      const e = Number.isFinite(Number(m.episode)) ? Number(m.episode) : 1;
      return `${base}::s${s}e${e}`;
    },
    // Key used to remember a manual/auto sync offset for a whole series, so a single
    // correction applies to every episode of the same show.
    seriesKey(meta) {
      const m = meta || {};
      const base = m.slugNormalized || m.normalizedTitle || "unknown";
      return `series::${base}`;
    },
    titleTokens(norm) {
      const tokens = String(norm || "").split(/\s+/).filter(Boolean);
      const filtered = tokens.filter((t) => !ANIME_STOPWORDS.has(t) && t.length > 1);
      return filtered.length ? filtered : tokens;
    },
    titlesMatchScore(a, b) {
      if (!a || !b) return 0;
      if (a === b) return 1;
      if (a.length >= 4 && b.length >= 4) {
        if ((" " + a + " ").includes(" " + b + " ") || (" " + b + " ").includes(" " + a + " ")) {
          const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
          return Math.max(0.75, ratio);
        }
      }
      const ta = NS.anime.titleTokens(a);
      const tb = NS.anime.titleTokens(b);
      if (!ta.length || !tb.length) return 0;
      const setB = new Set(tb);
      let shared = 0;
      ta.forEach((t) => { if (setB.has(t)) shared++; });
      if (!shared) return 0;
      const overlapShort = shared / Math.min(ta.length, tb.length);
      const jaccard = shared / (ta.length + tb.length - shared);
      if (shared >= 2 && overlapShort >= 0.65) return Math.max(jaccard, 0.7);
      if (jaccard >= 0.6) return jaccard;
      // Distinctive leading franchise word (e.g. "frieren beyond journeys end" vs "frieren nach dem ende der reise")
      if (ta[0] && tb[0] && ta[0] === tb[0] && ta[0].length >= 5) return 0.65;
      return 0;
    },
    findBestMatch(rawStore, query) {
      const store = NS.anime.ensureStore(rawStore);
      const items = store.items;
      if (!items.length || !query) return null;

      const keysToCheck = [
        query.episodeKey,
        query.normalizedTitle ? `${query.normalizedTitle}::s${query.season}e${query.episode}` : "",
        query.slugNormalized ? `${query.slugNormalized}::s${query.season}e${query.episode}` : ""
      ].filter(Boolean);

      for (const k of keysToCheck) {
        const manualId = store.manualSelections[k];
        if (manualId) {
          const manualItem = items.find((it) => it && it.id === manualId);
          if (manualItem) return { item: manualItem, matchType: "manual" };
        }
      }

      const queryTitles = Array.from(new Set([
        query.normalizedTitle,
        query.slugNormalized,
        ...(Array.isArray(query.altTitles) ? query.altTitles : [])
      ].filter(Boolean)));

      // Check saved series aliases
      const aliasedTitles = [];
      for (const qt of queryTitles) {
        if (store.aliases[qt]) aliasedTitles.push(store.aliases[qt]);
      }

      const matchByPool = (pool) => {
        for (const aliasNorm of aliasedTitles) {
          const hit = pool.find((it) =>
            it.normalizedTitle === aliasNorm ||
            (Array.isArray(it.altTitles) && it.altTitles.includes(aliasNorm))
          );
          if (hit) return { item: hit, matchType: "alias" };
        }

        for (const item of pool) {
          const itemTitles = [item.normalizedTitle, ...(Array.isArray(item.altTitles) ? item.altTitles : [])].filter(Boolean);
          for (const qt of queryTitles) {
            if (itemTitles.includes(qt)) {
              return { item, matchType: "exact" };
            }
          }
        }

        let bestFuzzy = null;
        let bestScore = 0;
        for (const item of pool) {
          const itemTitles = [item.normalizedTitle, ...(Array.isArray(item.altTitles) ? item.altTitles : [])].filter(Boolean);
          for (const qt of queryTitles) {
            for (const itTitle of itemTitles) {
              const score = NS.anime.titlesMatchScore(qt, itTitle);
              if (score > bestScore && score >= 0.6) {
                bestScore = score;
                bestFuzzy = item;
              }
            }
          }
        }
        return bestFuzzy ? { item: bestFuzzy, matchType: "fuzzy" } : null;
      };

      const exactSeasonPool = items.filter((it) =>
        it &&
        Number(it.season) === Number(query.season) &&
        Number(it.episode) === Number(query.episode)
      );
      const exactSeasonMatch = matchByPool(exactSeasonPool);
      if (exactSeasonMatch) return exactSeasonMatch;

      // Cross-season fallback: MAL/anime.nexus often treats sequel seasons as Season 1 Ep 1..N
      // while aniworld.to uses Staffel 2+ Ep 1..N.
      const anySeasonSameEpPool = items.filter((it) =>
        it && Number(it.episode) === Number(query.episode)
      );
      const crossSeasonMatch = matchByPool(anySeasonSameEpPool);
      if (crossSeasonMatch) return crossSeasonMatch;

      // Recent/single-item episode fallback when German and English titles share no tokens
      const now = Date.now();
      if (anySeasonSameEpPool.length === 1) {
        const only = anySeasonSameEpPool[0];
        const ageMs = now - Number(only.updatedAt || only.savedAt || 0);
        if (items.length <= 3 || ageMs <= 30 * 60 * 1000) {
          return { item: only, matchType: "recent" };
        }
      }
      if (items.length === 1) {
        const only = items[0];
        const ageMs = now - Number(only.updatedAt || only.savedAt || 0);
        if (ageMs <= 15 * 60 * 1000) {
          return { item: only, matchType: "recent" };
        }
      }
      return null;
    },
    selectTrack(item, targetLang, nativeLang, targetOverride) {
      const tracks = item && Array.isArray(item.tracks) ? item.tracks : [];
      if (!tracks.length) return { targetTrack: null, nativeTrack: null };
      const reqTarget = String(targetLang || "").split("-")[0].toLowerCase();
      const reqNative = String(nativeLang || "").split("-")[0].toLowerCase();
      // Tracks store a normalized lang, but fall back to a label/url hint when it is
      // missing so a German track without a code is still recognized as German.
      const langOf = (t) =>
        NS.anime.detectLangFromHint((t && (t.lang || t.label || t.url)) || "") ||
        String((t && t.lang) || "").split("-")[0].toLowerCase();
      const matchLang = (t, code) => code && langOf(t) === code;
      // A track the user explicitly picked (the in-panel track picker) always wins, even
      // when its language differs from the learner's target, so a dub-matching file can
      // be forced into the target line.
      const override = targetOverride && tracks.indexOf(targetOverride) !== -1 ? targetOverride : null;
      // The target line must always be the language the learner chose. If that track is
      // missing we only accept a track whose language is unknown; never a track whose
      // known language differs (that used to leak e.g. English into the learning line).
      const targetTrack = override ||
        tracks.find((t) => matchLang(t, reqTarget)) ||
        tracks.find((t) => !langOf(t)) ||
        null;
      const nativeTrack = reqNative && reqNative !== reqTarget
        ? tracks.find((t) => t !== targetTrack && matchLang(t, reqNative)) || null
        : null;
      return { targetTrack, nativeTrack };
    },
    formatOffset(seconds) {
      const n = Math.round((Number(seconds) || 0) * 10) / 10;
      const sign = n > 0 ? "+" : "";
      return `${sign}${n.toFixed(1)}s`;
    }
  };

  /* ------------------------------------------------------------------ *
   * Persistence (chrome.storage.local) + first-run bootstrap
   * ------------------------------------------------------------------ */
  NS.createInitialState = function () {
    const now = NS.utils.now();
    return {
      version: 1,
      profile: {
        id: "local-" + Math.random().toString(36).slice(2, 10),
        name: NS.DEFAULT_PROFILE_NAME,
        createdAt: now,
        local: true
      },
      settings: JSON.parse(JSON.stringify(NS.DEFAULT_SETTINGS)),
      savedItems: [],
      studyItems: [],
      history: [],
      lessons: [],
      stats: { wordsSaved: 0, phrasesSaved: 0, reviewsDone: 0, lastActive: now }
    };
  };

  NS.storage = {
    async read() {
      const obj = await chrome.storage.local.get(NS.STATE_KEY);
      return obj && obj[NS.STATE_KEY] ? obj[NS.STATE_KEY] : null;
    },
    async write(state) {
      state.stats = state.stats || {};
      try {
        await chrome.storage.local.set({ [NS.STATE_KEY]: state });
      } catch (error) {
        if (/QUOTA/i.test(String((error && error.message) || error))) {
          throw new Error("Talal Reactor could not save because local storage is full. Export a backup and remove unused data.");
        }
        throw error;
      }
      return state;
    },
    // Guarantees a usable state exists (creates the default local profile on first run).
    async ensure() {
      let state = await NS.storage.read();
      let changed = false;
      if (!state) {
        state = NS.createInitialState();
        changed = true;
      }
      if (!state.profile) {
        state.profile = NS.createInitialState().profile;
        changed = true;
      }
      if (!state.settings) {
        state.settings = JSON.parse(JSON.stringify(NS.DEFAULT_SETTINGS));
        changed = true;
      }
      if (!Array.isArray(state.savedItems)) {
        state.savedItems = [];
        changed = true;
      }
      if (!Array.isArray(state.studyItems)) {
        state.studyItems = [];
        changed = true;
      }
      // Move any words that were previously flagged "study" inside savedItems into the
      // dedicated study list, so they are no longer counted/listed as saved words.
      const legacyStudy = state.savedItems.filter((it) => it && it.study);
      if (legacyStudy.length) {
        state.savedItems = state.savedItems.filter((it) => !(it && it.study));
        legacyStudy.forEach((it) => {
          delete it.study;
          state.studyItems.push(it);
        });
        changed = true;
      }
      if (!Array.isArray(state.lessons)) {
        state.lessons = [];
        changed = true;
      }
      for (const key of ["chatMessages", "memories"]) {
        if (Object.prototype.hasOwnProperty.call(state, key)) {
          delete state[key];
          changed = true;
        }
      }
      for (const key of ["chatProvider", "chatEndpoint", "llmEndpoint", "llmModel"]) {
        if (Object.prototype.hasOwnProperty.call(state.settings, key)) {
          delete state.settings[key];
          changed = true;
        }
      }
      // Replace the old default dictionary provider once, without overriding later choices.
      if ((state.version || 1) < 2) {
        if (state.settings.dictionaryProvider === "offline") {
          state.settings.dictionaryProvider = "wiktionary";
        }
        state.version = 2;
        changed = true;
      }
      if ((state.version || 1) < 3) {
        if (state.settings.lookupChoiceMade !== true) {
          state.settings.dictionaryProvider = "wiktionary";
          state.settings.lookupChoiceMade = true;
        }
        state.version = 3;
        changed = true;
      }
      // migrate / fill any newly added settings keys
      const merged = Object.assign({}, NS.DEFAULT_SETTINGS, state.settings);
      delete merged.shortcutsEnabled;
      delete merged.shortcuts;
      if (JSON.stringify(merged) !== JSON.stringify(state.settings)) {
        state.settings = merged;
        changed = true;
      }
      if (changed) await NS.storage.write(state);
      return state;
    },
    subscribe(cb) {
      if (!chrome.storage || !chrome.storage.onChanged) return () => {};
      const handler = (changes, area) => {
        const change = changes[NS.STATE_KEY];
        if (area === "local" && change && change.newValue) cb(change.newValue, change.oldValue);
      };
      chrome.storage.onChanged.addListener(handler);
      return () => chrome.storage.onChanged.removeListener(handler);
    }
  };
  let mutationQueue = Promise.resolve();
  NS.storage.mutate = function (fn) {
    const run = mutationQueue.then(async () => {
      const state = await NS.storage.ensure();
      const result = await fn(state);
      await NS.storage.write(state);
      return result;
    });
    mutationQueue = run.catch(() => {});
    return run;
  };
  NS.storage.patchSettings = (patch) => NS.storage.mutate((state) => {
    const stamped = globalThis.TLRLanguageSync
      ? globalThis.TLRLanguageSync.stampLanguageChoice(patch)
      : (patch && typeof patch === "object" &&
        (Object.prototype.hasOwnProperty.call(patch, "targetLang") ||
          Object.prototype.hasOwnProperty.call(patch, "nativeLang")) &&
        !(Number(patch.languageUpdatedAt) > 0)
          ? Object.assign({}, patch, { languageUpdatedAt: Date.now() })
          : patch);
    Object.assign(state.settings, stamped);
  });

  /* ------------------------------------------------------------------ *
   * Saved vocabulary helpers
   * ------------------------------------------------------------------ */
  NS.vocab = {
    keyFor(term, lang) {
      return NS.utils.normalizeTerm(term) + "::" + (lang || "");
    },
    findIn(list, term, lang) {
      const k = NS.vocab.keyFor(term, lang);
      return (list || []).find((it) => NS.vocab.keyFor(it.term, it.lang) === k) || null;
    },
    find(state, term, lang) {
      return NS.vocab.findIn(state.savedItems, term, lang);
    },
    isSaved(state, term, lang) {
      return !!NS.vocab.find(state, term, lang);
    },
    // Study words are a separate collection: they are NOT saved words. They are shown in
    // orange on any video's subtitles so the learner can recognise them, until they are
    // turned into a saved (green) word.
    findStudy(state, term, lang) {
      return NS.vocab.findIn(state.studyItems, term, lang);
    },
    isStudy(state, term, lang) {
      return !!NS.vocab.findStudy(state, term, lang);
    },
    studyCount(state) {
      return (state.studyItems || []).length;
    },
    async addStudy(term, lang, extra) {
      return NS.storage.mutate((state) => {
        const clean = NS.utils.normalizeTerm(term);
        if (!clean) return { state, item: null };
        state.studyItems = state.studyItems || [];
        const existing = NS.vocab.findStudy(state, clean, lang);
        const now = NS.utils.now();
        if (existing) {
          Object.assign(existing, extra || {}, { updatedAt: now });
          return { state, item: existing };
        }
        const item = Object.assign(
          {
            id: NS.utils.uuid(),
            term: clean,
            surface: term,
            lemma: clean,
            lang: lang,
            translation: "",
            pos: "",
            context: "",
            sourceUrl: "",
            sourceTitle: "",
            createdAt: now,
            updatedAt: now
          },
          extra || {}
        );
        state.studyItems.unshift(item);
        return { state, item };
      });
    },
    async removeStudy(term, lang) {
      return NS.storage.mutate((state) => {
        const k = NS.vocab.keyFor(term, lang);
        state.studyItems = (state.studyItems || []).filter((it) => NS.vocab.keyFor(it.term, it.lang) !== k);
        return { state };
      });
    },
    async add(term, lang, extra) {
      return NS.storage.mutate((state) => {
        const clean = NS.utils.normalizeTerm(term);
        if (!clean) return { state, item: null };
        const existing = NS.vocab.find(state, clean, lang);
        const now = NS.utils.now();
        state.stats = state.stats || {};
        state.stats.lastActive = now;
        if (existing) {
          Object.assign(existing, extra || {}, { updatedAt: now });
          return { state, item: existing };
        }
        const item = Object.assign(
          {
            id: NS.utils.uuid(),
            term: clean,
            surface: term,
            lemma: clean,
            lang: lang,
            translation: "",
            pos: "",
            context: "",
            contextTranslation: "",
            sourceUrl: "",
            sourceTitle: "",
            tags: [],
            createdAt: now,
            updatedAt: now,
            srs: { box: 1, due: now, reps: 0, lapses: 0 }
          },
          extra || {}
        );
        state.savedItems.unshift(item);
        state.stats.wordsSaved = (state.stats.wordsSaved || 0) + (/\s/.test(clean) ? 0 : 1);
        if (/\s/.test(clean)) state.stats.phrasesSaved = (state.stats.phrasesSaved || 0) + 1;
        return { state, item };
      });
    },
    async remove(idOrTerm, lang) {
      return NS.storage.mutate((state) => {
        const before = state.savedItems.length;
        if (lang !== undefined && lang !== null) {
          const k = NS.vocab.keyFor(idOrTerm, lang);
          state.savedItems = state.savedItems.filter((it) => NS.vocab.keyFor(it.term, it.lang) !== k);
        } else {
          state.savedItems = state.savedItems.filter((it) => it.id !== idOrTerm);
        }
        return { state, removed: before - state.savedItems.length };
      });
    },
    async update(id, patch) {
      return NS.storage.mutate((state) => {
        const item = state.savedItems.find((it) => it.id === id);
        if (item) Object.assign(item, patch, { updatedAt: NS.utils.now() });
        return item;
      });
    }
  };

  /* ------------------------------------------------------------------ *
   * Multi-source dictionary (bundled offline layers + online fallbacks)
   * ------------------------------------------------------------------ */
  NS.dict = {
    TRANSLATORS: [
      { id: "gtx", name: "Google Translate", origin: "https://translate.googleapis.com/*", fn: "translateGoogleGtx" },
      { id: "lingva", name: "Lingva", origin: "https://lingva.ml/*", fn: "translateLingva" },
      { id: "mymemory", name: "MyMemory", origin: "https://api.mymemory.translated.net/*", fn: "translateMyMemory" }
    ],
    _breaker: {},
    _lastOutage: false,
    _cache: {},
    _extraCache: null,
    _foldedCache: new Map(),
    _reverseCache: {},
    _wiktionaryCache: new Map(),
    _freeDictionaryCache: new Map(),
    _freeDictV1Cache: new Map(),
    _datamuseCache: new Map(),
    _jishoCache: new Map(),
    _glossTranslationCache: new Map(),
    _lingvaCache: new Map(),
    _googleGtxCache: new Map(),
    providerUp(id) {
      const breaker = this._breaker[id];
      return !breaker || breaker.until <= Date.now();
    },
    noteProvider(id, ok) {
      const breaker = this._breaker[id] || (this._breaker[id] = { fails: 0, until: 0 });
      if (ok) {
        breaker.fails = 0;
        breaker.until = 0;
      } else if (++breaker.fails >= 2) {
        breaker.until = Date.now() + 90000;
        breaker.fails = 0;
      }
    },
    cachePut(cache, key, value) {
      cache.set(key, value);
      while (cache.size > 200) cache.delete(cache.keys().next().value);
      return value;
    },
    stripDiacritics(str) {
      return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    },
    async load(lang) {
      if (this._cache[lang]) return this._cache[lang];
      const url = chrome.runtime.getURL(`data/dict.${lang}.json`);
      try {
        const res = await fetch(url);
        const json = await res.json();
        this._cache[lang] = json;
      } catch (e) {
        this._cache[lang] = { lang: lang, entries: {} };
      }
      return this._cache[lang];
    },
    async loadExtra() {
      if (this._extraCache) return this._extraCache;
      const url = chrome.runtime.getURL("data/dict.extra.json");
      try {
        const res = await fetch(url);
        const json = await res.json();
        this._extraCache = json && json.langs ? json : { langs: {} };
      } catch (e) {
        this._extraCache = { langs: {} };
      }
      return this._extraCache;
    },
    // Conservative suffix fallbacks keep look-ups from applying English rules to other languages.
    candidates(term, lang) {
      const t = NS.utils.normalizeTerm(term);
      const set = new Set([t]);
      if (lang === "en") {
        if (/ies$/.test(t)) set.add(t.replace(/ies$/, "y"));
        if (/(s|x|ch|sh)es$/.test(t)) set.add(t.slice(0, -2));
        if (/s$/.test(t)) set.add(t.slice(0, -1));
        if (/ing$/.test(t)) set.add(t.slice(0, -3));
        if (/ed$/.test(t)) set.add(t.slice(0, -2));
      } else if (["es", "pt", "it", "fr"].includes(lang)) {
        if (/s$/.test(t) && t.length > 3) set.add(t.slice(0, -1));
        if (/es$/.test(t) && t.length > 4) set.add(t.slice(0, -2));
      } else if (lang === "de") {
        if (/en$/.test(t) && t.length > 4) set.add(t.slice(0, -2));
        if (/n$/.test(t) && t.length > 3) set.add(t.slice(0, -1));
      }
      const folded = this.stripDiacritics(t);
      if (folded && folded !== t) set.add(folded);
      return Array.from(set).filter(Boolean);
    },
    matchEntries(entries, cacheTag, term, lang) {
      if (!entries) return null;
      const candidates = NS.dict.candidates(term, lang);
      for (const c of candidates) {
        if (entries[c]) return Object.assign({ lemma: c }, entries[c]);
      }
      let foldedMap = this._foldedCache.get(cacheTag);
      if (!foldedMap) {
        foldedMap = new Map();
        for (const key of Object.keys(entries)) {
          const fk = this.stripDiacritics(key.toLowerCase());
          if (fk && !foldedMap.has(fk)) foldedMap.set(fk, key);
        }
        this._foldedCache.set(cacheTag, foldedMap);
      }
      for (const c of candidates) {
        const matchKey = foldedMap.get(this.stripDiacritics(c));
        if (matchKey && entries[matchKey]) {
          return Object.assign({ lemma: matchKey }, entries[matchKey]);
        }
      }
      return null;
    },
    async lookupOffline(term, lang, settings) {
      const data = await NS.dict.load(lang);
      const entries = (data && data.entries) || {};
      const dictTarget = data && data.meta && data.meta.target;
      const nativeLang = (settings && settings.nativeLang) || "en";
      // dict.en.json targets Spanish ("es"); skip it when looking up English for another native language.
      if (dictTarget && dictTarget !== "en" && dictTarget !== nativeLang) return null;
      const hit = this.matchEntries(entries, "core:" + lang, term, lang);
      if (!hit) return null;
      if (dictTarget && dictTarget !== "en" && dictTarget === nativeLang) {
        hit.translationLanguage = dictTarget;
      }
      return hit;
    },
    async lookupOfflineExtra(term, lang, settings) {
      const extra = await this.loadExtra();
      const bucket = extra && extra.langs && extra.langs[lang];
      if (!bucket || !bucket.entries) return null;
      const dictTarget = bucket.target || "en";
      const nativeLang = (settings && settings.nativeLang) || "en";
      if (dictTarget !== "en" && dictTarget !== nativeLang) return null;
      const hit = this.matchEntries(bucket.entries, "extra:" + lang, term, lang);
      if (!hit) return null;
      return Object.assign({}, hit, {
        term: term,
        lang: lang,
        source: "Offline Extended",
        translationLanguage: dictTarget
      });
    },
    async buildReverseIndex(dictLang) {
      if (this._reverseCache[dictLang]) return this._reverseCache[dictLang];
      const index = new Map();
      const data = await this.load(dictLang);
      const extra = await this.loadExtra();
      const sources = [
        (data && data.entries) || {},
        (extra && extra.langs && extra.langs[dictLang] && extra.langs[dictLang].entries) || {}
      ];
      for (const entries of sources) {
        for (const [word, entry] of Object.entries(entries)) {
          if (!entry || !entry.translation) continue;
          const parts = String(entry.translation)
            .split(/[;,/]/)
            .map((part) => part.replace(/\([^)]*\)/g, "").trim())
            .filter(Boolean);
          for (const part of parts) {
            const key = NS.utils.normalizeTerm(part);
            if (!key) continue;
            if (!index.has(key)) {
              index.set(key, {
                words: [word],
                pos: entry.pos || "",
                examples: entry.examples || []
              });
            } else {
              const bucket = index.get(key);
              if (bucket.words.length < 3 && !bucket.words.includes(word)) bucket.words.push(word);
            }
          }
        }
      }
      this._reverseCache[dictLang] = index;
      return index;
    },
    async lookupOfflineReverse(term, lang, settings) {
      const nativeLang = (settings && settings.nativeLang) || "en";
      if (!nativeLang || nativeLang === lang) return null;
      // Reverse lookup works when a bundled dictionary translates nativeLang -> "en" and user looks up "en".
      let reverseLang = null;
      let targetLangOut = nativeLang;
      if (lang === "en") {
        reverseLang = nativeLang;
      } else if (lang === "es" && nativeLang === "en") {
        // dict.en.json maps en -> es; reverse lookup gives es -> en.
        reverseLang = "en";
        targetLangOut = "en";
      }
      if (!reverseLang) return null;
      const data = await this.load(reverseLang);
      const expectedTarget = lang === "en" ? "en" : "es";
      if (data && data.meta && data.meta.target && data.meta.target !== expectedTarget) return null;
      const index = await this.buildReverseIndex(reverseLang);
      for (const c of NS.dict.candidates(term, lang)) {
        const hit = index.get(c);
        if (hit && hit.words.length) {
          return {
            term: term,
            lang: lang,
            lemma: c,
            pos: hit.pos || "",
            translation: hit.words.join("; "),
            examples: hit.examples || [],
            source: "Offline Reverse",
            nativeLang: nativeLang,
            translationLanguage: targetLangOut,
            nativeTranslationUnavailable: false
          };
        }
      }
      return null;
    },
    async lookupOfflineChain(term, lang, settings, triedSources) {
      const core = await NS.dict.lookupOffline(term, lang, settings);
      if (triedSources) triedSources.push("Offline Core");
      if (core && core.translation) {
        return Object.assign({ term: term, lang: lang, source: "offline" }, core);
      }

      const extra = await NS.dict.lookupOfflineExtra(term, lang, settings);
      if (triedSources) triedSources.push("Offline Extended");
      if (extra && extra.translation) {
        return extra;
      }

      const reverse = await NS.dict.lookupOfflineReverse(term, lang, settings);
      if (triedSources) triedSources.push("Offline Reverse");
      if (reverse && reverse.translation) {
        return reverse;
      }
      return null;
    },
    async fetchCustom(endpoint, term, lang, settings) {
      const url = endpoint + (endpoint.indexOf("?") === -1 ? "?" : "&") + "term=" + encodeURIComponent(term) + "&lang=" + encodeURIComponent(lang);
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), (settings && settings.requestTimeoutMs) || 4000);
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(t);
        if (!res.ok) return null;
        const json = await res.json();
        return {
          lemma: json.lemma || term,
          pos: json.pos || "",
          translation: json.translation || json.definition || "",
          examples: json.examples || [],
          source: "custom"
        };
      } catch (e) {
        clearTimeout(t);
        return null;
      }
    },
    cleanWiktionaryHtml(html) {
      return String(html || "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<\/(?:li|p|div)>/gi, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#0*39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/\s+/g, " ")
        .trim();
    },
    async lookupWiktionary(term, lang, settings, visited) {
      const normalized = NS.utils.normalizeTerm(term);
      const cacheKey = lang + ":" + normalized;
      if (this._wiktionaryCache.has(cacheKey)) return this._wiktionaryCache.get(cacheKey);
      const seen = visited || new Set();
      if (!normalized || seen.has(normalized)) return null;
      seen.add(normalized);

      const queryTerms = [normalized];
      const capitalized = normalized.charAt(0).toUpperCase() + normalized.slice(1);
      if (capitalized && capitalized !== normalized) queryTerms.push(capitalized);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        let data = null;
        let resolvedUrl = "";
        let lastStatus = 404;
        for (const queryTerm of queryTerms) {
          const url = "https://en.wiktionary.org/api/rest_v1/page/definition/" + encodeURIComponent(queryTerm);
          const response = await fetch(url, {
            signal: controller.signal,
            headers: { Accept: "application/json" }
          });
          lastStatus = response.status;
          if (response.ok) {
            data = await response.json();
            resolvedUrl = url;
            break;
          }
          if (response.status !== 404) {
            return {
              lookupError: response.status === 429 ? "rate-limited" : "http-" + response.status
            };
          }
        }
        if (!data) {
          return this.cachePut(this._wiktionaryCache, cacheKey, {
            lookupError: lastStatus === 404 ? "not-found" : "http-" + lastStatus
          });
        }
        const languageName = NS.langName(lang).toLowerCase();
        const languageEntries = Object.values(data || {})
          .flatMap((items) => (Array.isArray(items) ? items : []))
          .filter((item) => String(item.language || "").toLowerCase() === languageName);
        const definitions = languageEntries.flatMap((item) =>
          (item.definitions || []).map((definition) => ({
            raw: String(definition.definition || ""),
            item,
            example: (definition.parsedExamples || [])[0]
          }))
        );
        if (!definitions.length) {
          return this.cachePut(this._wiktionaryCache, cacheKey, { lookupError: "not-found" });
        }

        const direct = definitions.filter((d) => !/(?:inflection|form) of\b/i.test(d.raw));
        if (!direct.length) {
          const form = definitions.find((d) => /(?:inflection|form) of\b/i.test(d.raw));
          const lemmaMatch = form && form.raw.match(/(?:inflection|form) of[\s\S]*?<a[^>]*title="([^"]+)"/i);
          const lemma = lemmaMatch && this.cleanWiktionaryHtml(lemmaMatch[1]);
          if (lemma && NS.utils.normalizeTerm(lemma) !== normalized) {
            const base = await this.lookupWiktionary(lemma, lang, settings, seen);
            if (base && base.translation) {
              const result = Object.assign({}, base, {
                term: term,
                lemma: base.lemma || lemma,
                source: "Wiktionary",
                sourceUrl: resolvedUrl
              });
              this.cachePut(this._wiktionaryCache, cacheKey, result);
              return result;
            }
          }
        }

        const usable = direct.length ? direct : definitions;
        const defList = Array.from(new Set(usable.map((d) => this.cleanWiktionaryHtml(d.raw)).filter(Boolean))).slice(0, 3);
        const first = usable[0];
        const parsedExample = first && first.example;
        const result = {
          term: term,
          lang: lang,
          lemma: normalized,
          pos: (first && first.item.partOfSpeech) || "",
          translation: defList.join("; "),
          definitions: defList,
          examples: parsedExample && parsedExample.example
            ? [{ src: this.cleanWiktionaryHtml(parsedExample.example), tr: this.cleanWiktionaryHtml(parsedExample.translation || "") }]
            : [],
          source: "Wiktionary",
          sourceUrl: resolvedUrl
        };
        this.cachePut(this._wiktionaryCache, cacheKey, result);
        return result;
      } catch (e) {
        return { lookupError: e && e.name === "AbortError" ? "timeout" : "network" };
      } finally {
        clearTimeout(timeout);
      }
    },
    async lookupFreeDictionary(term, settings) {
      const normalized = NS.utils.normalizeTerm(term);
      if (!normalized) return { lookupError: "not-found" };
      if (this._freeDictionaryCache.has(normalized)) return this._freeDictionaryCache.get(normalized);
      const url = "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(normalized);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          return response.status === 404
            ? this.cachePut(this._freeDictionaryCache, normalized, { lookupError: "not-found" })
            : { lookupError: response.status === 429 ? "rate-limited" : "http-" + response.status };
        }
        const data = await response.json();
        const entry = Array.isArray(data) ? data[0] : null;
        const meanings = entry && Array.isArray(entry.meanings) ? entry.meanings : [];
        const definitions = meanings.flatMap((meaning) =>
          (meaning.definitions || []).map((definition) => ({
            meaning: meaning,
            definition: definition
          }))
        );
        if (!definitions.length) {
          return this.cachePut(this._freeDictionaryCache, normalized, { lookupError: "not-found" });
        }
        const first = definitions[0];
        const defTexts = Array.from(new Set(
          definitions.map((item) => this.cleanWiktionaryHtml(item.definition.definition || "")).filter(Boolean)
        )).slice(0, 3);
        const result = {
          term: term,
          lang: "en",
          lemma: entry.word || normalized,
          pos: first.meaning.partOfSpeech || "",
          translation: defTexts.join("; "),
          definitions: defTexts,
          examples: first.definition.example ? [{ src: first.definition.example, tr: "" }] : [],
          source: "Free Dictionary API",
          sourceUrl: url
        };
        return this.cachePut(this._freeDictionaryCache, normalized, result);
      } catch (error) {
        return { lookupError: error && error.name === "AbortError" ? "timeout" : "network" };
      } finally {
        clearTimeout(timeout);
      }
    },
    async lookupFreeDictionaryV1(term, lang, settings) {
      const normalized = NS.utils.normalizeTerm(term);
      if (!normalized || !lang) return { lookupError: "not-found" };
      const cacheKey = lang + ":" + normalized;
      if (this._freeDictV1Cache.has(cacheKey)) return this._freeDictV1Cache.get(cacheKey);
      const url = "https://freedictionaryapi.com/api/v1/entries/" +
        encodeURIComponent(lang) + "/" + encodeURIComponent(normalized);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          return response.status === 404
            ? this.cachePut(this._freeDictV1Cache, cacheKey, { lookupError: "not-found" })
            : { lookupError: response.status === 429 ? "rate-limited" : "http-" + response.status };
        }
        const data = await response.json();
        const entries = data && Array.isArray(data.entries) ? data.entries : [];
        const senses = entries.flatMap((entry) =>
          (Array.isArray(entry.senses) ? entry.senses : []).map((sense) => ({ entry, sense }))
        );
        if (!senses.length) {
          return this.cachePut(this._freeDictV1Cache, cacheKey, { lookupError: "not-found" });
        }
        const definitions = Array.from(new Set(
          senses.map((item) => this.cleanWiktionaryHtml(item.sense.definition || "")).filter(Boolean)
        )).slice(0, 3);
        if (!definitions.length) {
          return this.cachePut(this._freeDictV1Cache, cacheKey, { lookupError: "not-found" });
        }
        const first = senses[0];
        const exampleText = first.sense.examples && first.sense.examples[0]
          ? this.cleanWiktionaryHtml(first.sense.examples[0])
          : "";
        const result = {
          term: term,
          lang: lang,
          lemma: (data && data.word) || (first.entry && first.entry.word) || normalized,
          pos: (first.sense && first.sense.partOfSpeech) || "",
          translation: definitions.join("; "),
          examples: exampleText ? [{ src: exampleText, tr: "" }] : [],
          source: "FreeDictionaryAPI",
          sourceUrl: url
        };
        return this.cachePut(this._freeDictV1Cache, cacheKey, result);
      } catch (error) {
        return { lookupError: error && error.name === "AbortError" ? "timeout" : "network" };
      } finally {
        clearTimeout(timeout);
      }
    },
    async lookupDatamuse(term, settings) {
      const normalized = NS.utils.normalizeTerm(term);
      if (!normalized) return { lookupError: "not-found" };
      if (this._datamuseCache.has(normalized)) return this._datamuseCache.get(normalized);
      const url = "https://api.datamuse.com/words?sp=" + encodeURIComponent(normalized) + "&md=d&max=5";
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          return { lookupError: response.status === 429 ? "rate-limited" : "http-" + response.status };
        }
        const data = await response.json();
        const items = Array.isArray(data) ? data : [];
        const match = items.find((item) =>
          item &&
          typeof item.word === "string" &&
          item.word.toLowerCase() === normalized &&
          Array.isArray(item.defs) &&
          item.defs.length
        );
        if (!match) {
          return this.cachePut(this._datamuseCache, normalized, { lookupError: "not-found" });
        }
        let firstPos = "";
        const defs = [];
        for (const rawDef of match.defs) {
          const parts = String(rawDef || "").split("\t");
          const pos = parts.length > 1 ? parts[0].replace(/\.$/, "").trim() : "";
          const defText = this.cleanWiktionaryHtml(parts.length > 1 ? parts.slice(1).join(" ") : parts[0]);
          if (pos && !firstPos) firstPos = pos;
          if (defText && !defs.includes(defText)) defs.push(defText);
          if (defs.length >= 3) break;
        }
        if (!defs.length) {
          return this.cachePut(this._datamuseCache, normalized, { lookupError: "not-found" });
        }
        const result = {
          term: term,
          lang: "en",
          lemma: match.defHeadword || match.word || normalized,
          pos: firstPos,
          translation: defs.join("; "),
          examples: [],
          source: "Datamuse",
          sourceUrl: "https://www.datamuse.com/"
        };
        return this.cachePut(this._datamuseCache, normalized, result);
      } catch (error) {
        return { lookupError: error && error.name === "AbortError" ? "timeout" : "network" };
      } finally {
        clearTimeout(timeout);
      }
    },
    async lookupJisho(term, settings) {
      const normalized = NS.utils.normalizeTerm(term);
      if (!normalized) return { lookupError: "not-found" };
      if (this._jishoCache.has(normalized)) return this._jishoCache.get(normalized);
      const url = "https://jisho.org/api/v1/search/words?keyword=" + encodeURIComponent(normalized);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          return { lookupError: response.status === 429 ? "rate-limited" : "http-" + response.status };
        }
        const data = await response.json();
        const entry = data && Array.isArray(data.data) ? data.data[0] : null;
        const senses = entry && Array.isArray(entry.senses) ? entry.senses : [];
        const defs = Array.from(new Set(
          senses.flatMap((sense) => Array.isArray(sense.english_definitions) ? sense.english_definitions : [])
            .map((d) => this.cleanWiktionaryHtml(d))
            .filter(Boolean)
        )).slice(0, 4);
        if (!defs.length) {
          return this.cachePut(this._jishoCache, normalized, { lookupError: "not-found" });
        }
        const jp = entry.japanese && entry.japanese[0];
        const headword = (jp && (jp.word || jp.reading)) || entry.slug || normalized;
        const reading = jp && jp.word && jp.reading && jp.word !== jp.reading ? " (" + jp.reading + ")" : "";
        const pos = (senses[0] && Array.isArray(senses[0].parts_of_speech) && senses[0].parts_of_speech[0]) || "";
        const result = {
          term: term,
          lang: "ja",
          lemma: headword + reading,
          pos: pos,
          translation: defs.join("; "),
          examples: [],
          source: "Jisho",
          sourceUrl: "https://jisho.org/word/" + encodeURIComponent(entry.slug || headword)
        };
        return this.cachePut(this._jishoCache, normalized, result);
      } catch (error) {
        return { lookupError: error && error.name === "AbortError" ? "timeout" : "network" };
      } finally {
        clearTimeout(timeout);
      }
    },
    async hasPermission(origin) {
      if (typeof chrome === "undefined" || !chrome.permissions || !chrome.permissions.contains) return true;
      try {
        return await chrome.permissions.contains({ origins: [origin] });
      } catch (error) {
        return false;
      }
    },
    async hasAnyTranslator() {
      for (const provider of this.TRANSLATORS) {
        if (await this.hasPermission(provider.origin)) return true;
      }
      return false;
    },
    async anyTranslatorUp() {
      for (const provider of this.TRANSLATORS) {
        if (this.providerUp(provider.id) && await this.hasPermission(provider.origin)) return true;
      }
      return false;
    },
    cleanTranslatedText(text) {
      return String(text || "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#0*39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/[^\S\n]+/g, " ")
        .replace(/\n[ \t]+/g, "\n")
        .trim();
    },
    async translateMyMemory(text, sourceLanguage, targetLanguage, settings) {
      this._lastOutage = false;
      const sourceText = String(text || "").trim();
      if (!sourceText || !sourceLanguage || !targetLanguage || sourceLanguage === targetLanguage) return sourceText;
      const cacheKey = "mymemory:" + sourceLanguage + ":" + targetLanguage + ":" + sourceText;
      if (this._glossTranslationCache.has(cacheKey)) {
        return this._glossTranslationCache.get(cacheKey);
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const pairSource = sourceLanguage === "zh" ? "zh-CN" : sourceLanguage;
        const pairTarget = targetLanguage === "zh" ? "zh-CN" : targetLanguage;
        const params = "q=" + encodeURIComponent(sourceText.slice(0, 500)) +
          "&langpair=" + encodeURIComponent(pairSource + "|" + pairTarget);
        const response = await fetch("https://api.mymemory.translated.net/get?" + params, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          this._lastOutage = true;
          return null;
        }
        const data = await response.json();
        if (Number(data && data.responseStatus) === 429) {
          this._lastOutage = true;
          return null;
        }
        const rawTranslation = data && data.responseData && data.responseData.translatedText;
        if (/^MYMEMORY WARNING:/i.test(String(rawTranslation || "").trim())) {
          this._lastOutage = true;
          return null;
        }
        const translated = data && Number(data.responseStatus) === 200 &&
          rawTranslation;
        if (!translated) return null;
        const clean = this.cleanTranslatedText(translated);
        if (!clean) return null;
        this.cachePut(this._glossTranslationCache, cacheKey, clean);
        return clean;
      } catch (error) {
        this._lastOutage = true;
        return null;
      } finally {
        clearTimeout(timeout);
      }
    },
    async translateLingva(text, sourceLanguage, targetLanguage, settings) {
      this._lastOutage = false;
      const sourceText = String(text || "").trim();
      if (!sourceText || !sourceLanguage || !targetLanguage || sourceLanguage === targetLanguage) return sourceText;
      const cacheKey = "lingva:" + sourceLanguage + ":" + targetLanguage + ":" + sourceText;
      if (this._lingvaCache.has(cacheKey)) {
        return this._lingvaCache.get(cacheKey);
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const src = sourceLanguage === "zh" ? "zh-CN" : sourceLanguage;
        const dst = targetLanguage === "zh" ? "zh-CN" : targetLanguage;
        const url = "https://lingva.ml/api/v1/" +
          encodeURIComponent(src) + "/" +
          encodeURIComponent(dst) + "/" +
          encodeURIComponent(sourceText.slice(0, 1200));
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          this._lastOutage = true;
          return null;
        }
        const data = await response.json();
        const translated = data && data.translation;
        if (!translated) return null;
        const clean = this.cleanTranslatedText(translated);
        this.cachePut(this._lingvaCache, cacheKey, clean);
        return clean;
      } catch (error) {
        this._lastOutage = true;
        return null;
      } finally {
        clearTimeout(timeout);
      }
    },
    async translateGoogleGtx(text, sourceLanguage, targetLanguage, settings) {
      this._lastOutage = false;
      const sourceText = String(text || "").trim();
      if (!sourceText || !sourceLanguage || !targetLanguage || sourceLanguage === targetLanguage) return sourceText;
      const cacheKey = "gtx:" + sourceLanguage + ":" + targetLanguage + ":" + sourceText;
      if (this._googleGtxCache.has(cacheKey)) {
        return this._googleGtxCache.get(cacheKey);
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), (settings && settings.requestTimeoutMs) || 5000);
      try {
        const src = sourceLanguage === "zh" ? "zh-CN" : sourceLanguage;
        const dst = targetLanguage === "zh" ? "zh-CN" : targetLanguage;
        const url = "https://translate.googleapis.com/translate_a/single?client=gtx" +
          "&sl=" + encodeURIComponent(src) +
          "&tl=" + encodeURIComponent(dst) +
          "&dt=t&q=" + encodeURIComponent(sourceText.slice(0, 1500));
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: "application/json" }
        });
        if (!response.ok) {
          this._lastOutage = true;
          return null;
        }
        const data = await response.json();
        const segments = Array.isArray(data && data[0]) ? data[0] : [];
        const combined = segments.map((seg) => (seg && seg[0]) || "").join("");
        const clean = this.cleanTranslatedText(combined);
        if (!clean) return null;
        this.cachePut(this._googleGtxCache, cacheKey, clean);
        return clean;
      } catch (error) {
        this._lastOutage = true;
        return null;
      } finally {
        clearTimeout(timeout);
      }
    },
    async translateTextWithMeta(text, sourceLanguage, targetLanguage, settings, triedSources) {
      const sourceText = String(text || "").trim();
      if (!sourceText || !sourceLanguage || !targetLanguage || sourceLanguage === targetLanguage) {
        return { translation: sourceText, source: null };
      }
      for (const provider of this.TRANSLATORS) {
        if (!this.providerUp(provider.id) || !(await this.hasPermission(provider.origin))) continue;
        if (triedSources) triedSources.push(provider.name);
        const translation = await this[provider.fn](sourceText, sourceLanguage, targetLanguage, settings);
        this.noteProvider(provider.id, !!translation || !this._lastOutage);
        if (translation) return { translation: translation, source: provider.name };
      }
      return { translation: null, source: null };
    },
    async translateBatch(texts, sourceLanguage, targetLanguage, settings) {
      const list = Array.isArray(texts) ? texts.map((t) => String(t || "").replace(/\s+/g, " ").trim()) : [];
      if (!list.length) return { translations: [], source: null };
      if (!sourceLanguage || !targetLanguage || sourceLanguage === targetLanguage) {
        return { translations: list, source: null };
      }
      if (list.length > 1) {
        const joined = list.join("\n");
        if (joined.length <= 1200) {
          const batchRes = await this.translateTextWithMeta(joined, sourceLanguage, targetLanguage, settings);
          if (batchRes && batchRes.translation) {
            const parts = batchRes.translation.split(/\r?\n/).map((line) => line.trim());
            if (parts.length === list.length && parts.every(Boolean)) {
              return { translations: parts, source: batchRes.source };
            }
          }
        }
      }
      const out = [];
      let usedSource = null;
      for (const line of list) {
        if (!line) {
          out.push("");
          continue;
        }
        const single = await this.translateTextWithMeta(line, sourceLanguage, targetLanguage, settings);
        out.push(single && single.translation ? single.translation : "");
        if (single && single.source && !usedSource) usedSource = single.source;
        if ((!single || !single.source) && !(await this.anyTranslatorUp())) {
          while (out.length < list.length) out.push("");
          break;
        }
      }
      return { translations: out, source: usedSource };
    },
    async translateText(text, sourceLanguage, targetLanguage, settings) {
      const result = await this.translateTextWithMeta(text, sourceLanguage, targetLanguage, settings);
      return result ? result.translation : null;
    },
    async translateGloss(text, target, settings) {
      const sourceText = String(text || "").trim();
      if (!sourceText || !target || target === "en") return { translation: sourceText, source: null };
      return this.translateTextWithMeta(sourceText, "en", target, settings);
    },
    // Translate a list of strings, de-duplicated, returning a text -> translation
    // map. Uses the provider chain first, then Google Translate for anything left
    // (Lingva/MyMemory are frequently unavailable).
    async translateList(texts, sourceLanguage, targetLanguage, settings) {
      const list = Array.isArray(texts) ? texts.map((t) => String(t || "").trim()) : [];
      const unique = [...new Set(list.filter(Boolean))];
      const map = new Map();
      if (!unique.length) return map;
      const batch = await this.translateBatch(unique, sourceLanguage, targetLanguage, settings);
      const parts = batch && Array.isArray(batch.translations) ? batch.translations : [];
      unique.forEach((t, i) => {
        const tr = (parts[i] || "").trim();
        if (tr && NS.utils.normalizeTerm(tr) !== NS.utils.normalizeTerm(t)) map.set(t, tr);
      });
      if (this.providerUp("gtx") && await this.hasPermission("https://translate.googleapis.com/*")) {
        for (const t of unique) {
          if (map.has(t)) continue;
          try {
            const tr = await this.translateGoogleGtx(t, sourceLanguage, targetLanguage, settings);
            if (tr && NS.utils.normalizeTerm(tr) !== NS.utils.normalizeTerm(t)) map.set(t, tr);
          } catch (e) {
            // Keep the original text for this entry.
          }
        }
      }
      return map;
    },
    async localizeGloss(result, settings) {
      result = Object.assign({}, result, {
        examples: Array.isArray(result.examples)
          ? result.examples.map((example) =>
              example && typeof example === "object" ? Object.assign({}, example) : example
            )
          : []
      });
      const target = (settings && settings.nativeLang) || "en";
      const sourceLanguage = result.translationLanguage || "en";
      const exampleSourceLang = result.lang || sourceLanguage;
      result.nativeLang = target;
      result.translationLanguage = sourceLanguage;
      if (settings && settings.dictionaryProvider === "offline") {
        result.nativeTranslationUnavailable = !!result.translation && sourceLanguage !== target;
        return result;
      }

      const translateExamples = async () => {
        if (!exampleSourceLang || exampleSourceLang === target) return;
        const exampleTexts = result.examples
          .map((example) => (example && typeof example === "object" ? String(example.src || "").trim() : ""))
          .filter(Boolean);
        if (!exampleTexts.length) return;
        const exampleTranslations = await this.translateList(exampleTexts, exampleSourceLang, target, settings);
        result.examples.forEach((example) => {
          if (!example || typeof example !== "object") return;
          const src = String(example.src || "").trim();
          if (!src) return;
          const tr = exampleTranslations.get(src);
          if (tr) {
            example.tr = tr;
            example.trLanguage = target;
            example.trAuto = true;
          }
        });
      };

      if (!result.translation || sourceLanguage === target) {
        result.nativeTranslationUnavailable = !!result.translation && sourceLanguage !== target;
        await translateExamples();
        return result;
      }

      const translated = await this.translateTextWithMeta(result.translation, sourceLanguage, target, settings);
      if (!translated || !translated.translation) {
        result.nativeTranslationUnavailable = true;
        return result;
      }
      result.translation = translated.translation;
      result.translationLanguage = target;
      result.translationSource = translated.source || "MyMemory";
      result.nativeTranslationUnavailable = false;

      // Examples: every example sentence is translated from the word's own language
      // (not the gloss language) into the native language.
      await translateExamples();

      // Definitions / explanations: translated into the native language so the
      // Grammar section is read in the user's own language too.
      if (Array.isArray(result.definitions) && result.definitions.length) {
        const defs = result.definitions.map((d) => String(d || "").trim());
        const defTranslations = await this.translateList(defs, "en", target, settings);
        const definitionsNative = defs.map((d) => (d ? defTranslations.get(d) || "" : ""));
        if (definitionsNative.some(Boolean)) result.definitionsNative = definitionsNative;
      }

      // Part-of-speech chip (e.g. "Noun" -> "Nom").
      const posText = String(result.pos || "").trim();
      if (posText) {
        const posTranslation = await this.translateTextWithMeta(posText, "en", target, settings);
        if (
          posTranslation &&
          posTranslation.translation &&
          NS.utils.normalizeTerm(posTranslation.translation) !== NS.utils.normalizeTerm(posText)
        ) {
          result.posNative = posTranslation.translation;
        }
      }

      return result;
    },
    // Adapt a result from the shared dictionary core (the website engine) into the
    // shape the extension UI renders. The core already localizes definitions,
    // example translations and grammar strings, so no extra translation is needed.
    adaptCoreResult(data, term, lang, nativeLang, triedSources) {
      const groups = Array.isArray(data.groups) ? data.groups : [];
      const translations = (Array.isArray(data.translations) ? data.translations : [])
        .map((t) => ({ text: typeof t === "string" ? t : (t && t.text) || "", pos: (t && t.pos) || "" }))
        .filter((t) => t.text);
      const gloss = (Array.isArray(data.gloss) ? data.gloss : []).filter(Boolean);

      const definitions = [];
      for (const g of groups) {
        for (const d of (g.definitions || [])) {
          const text = d.textNative || d.text;
          if (!text) continue;
          definitions.push({
            pos: g.pos || "",
            text: text,
            textNative: d.textNative || null,
            nativeAuto: !!d.nativeAuto,
            examples: (d.examples || [])
              .map((ex) => ({
                src: ex.text || ex.src || "",
                tr: ex.translation || ex.tr || "",
                translationAuto: !!ex.translationAuto
              }))
              .filter((ex) => ex.src)
          });
        }
      }

      const examples = (Array.isArray(data.examples) ? data.examples : [])
        .map((ex) => ({
          src: ex.text || ex.src || "",
          tr: ex.translation || ex.tr || "",
          translationAuto: !!ex.translationAuto,
          source: ex.source || "",
          url: ex.url || null
        }))
        .filter((ex) => ex.src);

      const sources = Array.isArray(data.sources) ? data.sources : [];
      const okSource = sources.find((s) => s && s.status === "ok");

      return {
        term: term,
        lang: lang,
        lemma: data.lemma || data.word || NS.utils.normalizeTerm(term),
        formOf: data.formOf || null,
        rank: data.rank || null,
        ipa: data.ipa || "",
        audioUrl: data.audioUrl || "",
        pos: (groups[0] && groups[0].pos) || "",
        translation: translations.length ? translations.map((t) => t.text).join("; ") : gloss.join(", "),
        translations: translations,
        gloss: gloss,
        groups: groups,
        definitions: definitions,
        forms: Array.isArray(data.forms) ? data.forms : [],
        grammarTags: Array.isArray(data.grammarTags) ? data.grammarTags : [],
        usageNotes: Array.isArray(data.usageNotes) ? data.usageNotes : [],
        grammarNative: data.grammarNative || null,
        synonyms: Array.isArray(data.synonyms) ? data.synonyms : [],
        antonyms: Array.isArray(data.antonyms) ? data.antonyms : [],
        related: Array.isArray(data.related) ? data.related : [],
        examples: examples,
        externalLinks: Array.isArray(data.externalLinks) ? data.externalLinks : [],
        sources: sources,
        source: okSource ? okSource.name : (sources[0] ? sources[0].name : "dictionary-core"),
        sourceUrl: (okSource && okSource.url) || null,
        triedSources: triedSources,
        nativeLang: nativeLang,
        translationLanguage: nativeLang,
        translationSource: "dictionary-core",
        nativeTranslationUnavailable: false
      };
    },
    // True when the shared core found anything worth showing.
    coreHasContent(data) {
      if (!data) return false;
      const hasTranslations = Array.isArray(data.translations) && data.translations.length > 0;
      const hasGloss = Array.isArray(data.gloss) && data.gloss.some(Boolean);
      const hasGroups = Array.isArray(data.groups) && data.groups.some(
        (g) => g && ((g.definitions && g.definitions.length) || (g.translations && g.translations.length))
      );
      const hasExamples = Array.isArray(data.examples) && data.examples.length > 0;
      const hasGrammar = !!(data.ipa || (data.forms && data.forms.length) ||
        (data.usageNotes && data.usageNotes.length) || (data.grammarTags && data.grammarTags.length));
      return hasTranslations || hasGloss || hasGroups || hasExamples || hasGrammar;
    },
    async lookupHover(term, lang, settings) {
      settings = settings || {};
      const nativeLanguage = settings.nativeLang || "en";
      const cleanTerm = String(term || "").replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
      const empty = { term: cleanTerm, lang, variants: [], nativeLang: nativeLanguage, source: "none" };
      if (!cleanTerm) return empty;

      if (settings.dictionaryProvider === "offline") {
        const offlineHit = await NS.dict.lookupOfflineChain(cleanTerm, lang, settings, []);
        if (offlineHit && offlineHit.translation && (offlineHit.translationLanguage || "en") === nativeLanguage) {
          const variants = String(offlineHit.translation)
            .split(/[;,]/)
            .map((p) => p.replace(/\([^)]*\)/g, "").trim())
            .filter(Boolean)
            .slice(0, 3);
          return { term: cleanTerm, lang, variants, nativeLang: nativeLanguage, source: offlineHit.source || "offline" };
        }
        return empty;
      }

      // Primary path: fast shared dictionary-core hover() (single Google request
      // with Wiktionary curated fallback; never blocks on core.full()).
      const core = NS.dictCore ? await NS.dictCore.get(settings) : null;
      if (core && typeof core.hover === "function") {
        try {
          const data = await core.hover(cleanTerm, lang, nativeLanguage);
          const variants = (data && Array.isArray(data.translations) ? data.translations : [])
            .map((t) => String((t && t.text) || "").replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim())
            .filter(Boolean)
            .slice(0, 3);
          if (variants.length) {
            return { term: cleanTerm, lang, variants, nativeLang: nativeLanguage, source: data.source || "dictionary-core" };
          }
        } catch (e) {
          /* fall through to direct translator */
        }
      }

      // Direct translation fallback if core.hover() couldn't produce a result.
      if (nativeLanguage !== lang && (await NS.dict.hasPermission("https://translate.googleapis.com/*"))) {
        const tr = await NS.dict.translateGoogleGtx(cleanTerm, lang, nativeLanguage, settings);
        const cleaned = String(tr || "").replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
        if (cleaned && NS.utils.normalizeTerm(cleaned) !== NS.utils.normalizeTerm(cleanTerm)) {
          return { term: cleanTerm, lang, variants: [cleaned], nativeLang: nativeLanguage, source: "Google Translate" };
        }
      }

      // Offline fallback when online lookup fails (only if target language matches).
      const offlineHit = await NS.dict.lookupOfflineChain(cleanTerm, lang, settings, []);
      if (offlineHit && offlineHit.translation && (offlineHit.translationLanguage || "en") === nativeLanguage) {
        const variants = String(offlineHit.translation)
          .split(/[;,]/)
          .map((p) => p.replace(/\([^)]*\)/g, "").trim())
          .filter(Boolean)
          .slice(0, 3);
        if (variants.length) {
          return { term: cleanTerm, lang, variants, nativeLang: nativeLanguage, source: offlineHit.source || "offline" };
        }
      }

      return empty;
    },
    async lookup(term, lang, settings, { offlineOnly = false } = {}) {
      settings = settings || {};
      const triedSources = [];
      const emptyResult = {
        term: term,
        lang: lang,
        lemma: NS.utils.normalizeTerm(term),
        pos: "",
        translation: "",
        examples: [],
        source: "none",
        triedSources: triedSources
      };

      if (offlineOnly || settings.dictionaryProvider === "offline") {
        const offlineHit = await NS.dict.lookupOfflineChain(term, lang, settings, triedSources);
        const res = offlineHit ? Object.assign(offlineHit, { triedSources }) : emptyResult;
        return NS.dict.localizeGloss(res, Object.assign({}, settings, { dictionaryProvider: "offline" }));
      }

      let lastError = "";
      let sawPermissionMissing = false;

      if (settings.dictionaryProvider === "custom" && settings.dictionaryEndpoint) {
        triedSources.push("Custom endpoint");
        const custom = await NS.dict.fetchCustom(settings.dictionaryEndpoint, term, lang, settings);
        if (custom && custom.translation) {
          return NS.dict.localizeGloss(
            Object.assign({ term: term, lang: lang, triedSources }, custom, { source: "custom" }),
            settings
          );
        }
        lastError = "custom-unavailable";
      }

      // Primary path: the shared dictionary core — the exact engine the website
      // uses, so the extension shows the same translations, definitions, examples
      // and grammar data.
      const core = NS.dictCore ? await NS.dictCore.get(settings) : null;
      if (core) {
        try {
          const data = await core.full(term, lang, settings.nativeLang || "en", { contextLine: "" });
          if (NS.dict.coreHasContent(data)) {
            return NS.dict.adaptCoreResult(data, term, lang, settings.nativeLang || "en", triedSources);
          }
        } catch (e) {
          lastError = lastError || "error";
        }
      }

      const onlineSources = [
        {
          name: "Wiktionary",
          origin: "https://en.wiktionary.org/*",
          enabled: true,
          run: () => NS.dict.lookupWiktionary(term, lang, settings)
        },
        {
          name: "Free Dictionary API",
          origin: "https://api.dictionaryapi.dev/*",
          enabled: lang === "en",
          run: () => NS.dict.lookupFreeDictionary(term, settings)
        },
        {
          name: "FreeDictionaryAPI",
          origin: "https://freedictionaryapi.com/*",
          enabled: true,
          run: () => NS.dict.lookupFreeDictionaryV1(term, lang, settings)
        },
        {
          name: "Datamuse",
          origin: "https://api.datamuse.com/*",
          enabled: lang === "en",
          run: () => NS.dict.lookupDatamuse(term, settings)
        },
        {
          name: "Jisho",
          origin: "https://jisho.org/*",
          enabled: lang === "ja",
          run: () => NS.dict.lookupJisho(term, settings)
        }
      ];

      for (const provider of onlineSources) {
        if (!provider.enabled) continue;
        if (!(await NS.dict.hasPermission(provider.origin))) {
          sawPermissionMissing = true;
          continue;
        }
        triedSources.push(provider.name);
        const entry = await provider.run();
        if (entry && entry.translation) {
          entry.triedSources = triedSources;
          return NS.dict.localizeGloss(entry, settings);
        }
        if (entry && entry.lookupError && entry.lookupError !== "not-found") {
          lastError = entry.lookupError;
        } else if (entry && entry.lookupError === "not-found" && !lastError) {
          lastError = "not-found";
        }
      }

      const offlineHit = await NS.dict.lookupOfflineChain(term, lang, settings, triedSources);
      if (offlineHit && offlineHit.translation) {
        offlineHit.triedSources = triedSources;
        return NS.dict.localizeGloss(offlineHit, settings);
      }

      const nativeLanguage = settings.nativeLang || "en";
      if (nativeLanguage !== lang) {
        const translationFallbacks = [
          {
            name: "Google Translate",
            origin: "https://translate.googleapis.com/*",
            sourceUrl: "https://translate.google.com/",
            run: () => NS.dict.translateGoogleGtx(term, lang, nativeLanguage, settings)
          },
          {
            name: "Lingva",
            origin: "https://lingva.ml/*",
            sourceUrl: "https://lingva.ml/",
            run: () => NS.dict.translateLingva(term, lang, nativeLanguage, settings)
          },
          {
            name: "MyMemory",
            origin: "https://api.mymemory.translated.net/*",
            sourceUrl: "https://www.mymemory.translated.net/",
            run: () => NS.dict.translateMyMemory(term, lang, nativeLanguage, settings)
          }
        ];
        for (const translator of translationFallbacks) {
          if (!(await NS.dict.hasPermission(translator.origin))) {
            sawPermissionMissing = true;
            continue;
          }
          triedSources.push(translator.name);
          const translated = await translator.run();
          if (translated) {
            // Reject translations that simply echo the source word (untranslated),
            // unless source and target are the same language. Try the next translator.
            const normalizedTranslated = NS.utils.normalizeTerm(translated);
            const normalizedTerm = NS.utils.normalizeTerm(term);
            if (normalizedTranslated === normalizedTerm && lang !== nativeLanguage) {
              continue;
            }
            return {
              term: term,
              lang: lang,
              lemma: normalizedTerm,
              pos: "",
              translation: translated,
              examples: [],
              source: translator.name,
              sourceUrl: translator.sourceUrl,
              triedSources: triedSources,
              nativeLang: nativeLanguage,
              translationLanguage: nativeLanguage,
              translationSource: translator.name,
              nativeTranslationUnavailable: false
            };
          }
        }
      }

      if (!lastError && sawPermissionMissing) lastError = "permission";
      emptyResult.lookupError = lastError || "not-found";
      return NS.dict.localizeGloss(emptyResult, settings);
    }
  };

  /* ------------------------------------------------------------------ *
   * Shared dictionary core bridge
   * The website and the extension both use shared/dictionary-core.js. The core is
   * dependency-injected, so here we wire it to the extension's fetch, an in-memory
   * TTL/LRU cache and the Google-Translate-based translator.
   * ------------------------------------------------------------------ */
  NS.dictCore = {
    instance: null,
    key: null,
    store: new Map(),
    async get(settings) {
      const Core = globalThis.TLRDictCore;
      if (!Core) return null;
      settings = settings || {};
      const key = JSON.stringify({
        provider: settings.dictionaryProvider,
        endpoint: settings.dictionaryEndpoint,
        timeout: settings.requestTimeoutMs
      });
      if (this.instance && this.key === key) return this.instance;

      const store = this.store;
      const cache = {
        get: async (k) => {
          const hit = store.get(k);
          if (!hit) return null;
          if (hit.expires && Date.now() >= hit.expires) {
            store.delete(k);
            return null;
          }
          return hit;
        },
        set: async (k, v) => {
          store.set(k, v);
          if (store.size > 900) store.delete(store.keys().next().value);
        }
      };

      const timeoutMs = settings.requestTimeoutMs || 5000;
      const fetchJson = async (url) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        } finally {
          clearTimeout(timer);
        }
      };
      const fetchText = async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.text();
      };

      this.instance = Core.create({
        fetchJson,
        fetchText,
        cache,
        hasOrigin: async () => true,
        translateBatch: async (texts, sourceLang, targetLang) => {
          const list = Array.isArray(texts) ? texts : [];
          try {
            const map = await NS.dict.translateList(list, sourceLang, targetLang, settings);
            const translations = list.map((t) => map.get(String(t || "").trim()) || "");
            return { ok: true, translations, source: "Google Translate" };
          } catch (e) {
            return { ok: false, translations: list.map(() => ""), source: null };
          }
        },
        settings
      });
      this.key = key;
      return this.instance;
    }
  };

  /* ------------------------------------------------------------------ *
   * Speech synthesis (browser TTS, fully local)
   * ------------------------------------------------------------------ */
  NS.speech = {
    available() {
      return typeof window !== "undefined" && "speechSynthesis" in window;
    },
    speak(text, lang, opts) {
      if (!NS.speech.available() || !text) return false;
      try {
        const u = new SpeechSynthesisUtterance(String(text));
        u.lang = NS.langToBcp47(lang);
        if (opts && opts.rate) u.rate = opts.rate;
        if (opts && opts.pitch) u.pitch = opts.pitch;
        const voices = window.speechSynthesis.getVoices();
        const match = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith((lang || "").toLowerCase()));
        if (match) u.voice = match;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
        return true;
      } catch (e) {
        return false;
      }
    }
  };
})();
