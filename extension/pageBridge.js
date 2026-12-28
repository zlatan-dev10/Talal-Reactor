/*
 * Talal Reactor - page bridge script.
 *
 * Injected into the PAGE's main world (not the isolated content-script world) so it can
 * intercept YouTube caption requests early and bridge caption data to the isolated
 * content script through window.postMessage.
 *
 * Network requests are limited to the active YouTube video's own caption-track URLs, so the
 * extension can load complete transcripts instead of scraping only visible captions.
 */
(function () {
  "use strict";
  // Message bridge ------------------------------------------------
  var TAG = "__tlr";
  var isYouTube = /(^|\.)youtube\.com$/i.test(window.location.hostname);
  var isAnimeNexus = /(^|\.)anime\.nexus$/i.test(window.location.hostname);
  var captionRequestCache = new Map();
  var captionResponseCache = new Map();
  var captionRateLimitCache = new Map();
  var capturedAnimeSubs = [];
  var capturedAnimeSubKeys = new Set();
  var fetchedAnimeSubUrls = new Set();

  function urlLooksLikeAnimeSub(rawUrl) {
    try {
      var u = new URL(rawUrl, window.location.href);
      if (/\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(u.pathname + u.search)) return true;
      if (/(?:subtitle|subtitles|caption|captions|timedtext|sub\.php)/i.test(u.pathname + u.search) &&
          !/\.(?:mp4|m4s|ts|m3u8|webm|mp3|aac|png|jpg|jpeg|webp|gif|svg|woff2?|css|js|ico)(?:$|[?#])/i.test(u.pathname)) {
        return true;
      }
      return false;
    } catch (e) {
      return /\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(String(rawUrl || ""));
    }
  }

  function contentTypeLooksLikeAnimeSub(ct) {
    var s = String(ct || "").toLowerCase();
    return s.indexOf("text/vtt") !== -1 ||
      s.indexOf("application/x-subrip") !== -1 ||
      s.indexOf("text/srt") !== -1 ||
      s.indexOf("text/x-ssa") !== -1 ||
      s.indexOf("text/x-ass") !== -1 ||
      s.indexOf("text/plain") !== -1;
  }

  function detectAnimeSubFormat(body, rawUrl) {
    var text = String(body || "").replace(/^\uFEFF/, "");
    if (!text || text.length > 5 * 1024 * 1024) return "";
    if (/^\[Script Info\]/im.test(text) || /^Dialogue:\s*\d+,/im.test(text)) return "ass";
    if (/^\s*WEBVTT\b/i.test(text) && /-->/.test(text)) return "vtt";
    if (/(?:\d{2}:)?\d{2}:\d{2}[,.]\d{3}\s*-->\s*(?:\d{2}:)?\d{2}:\d{2}[,.]\d{3}/.test(text)) {
      return /\.vtt(?:$|[?#])/i.test(String(rawUrl || "")) ? "vtt" : "srt";
    }
    return "";
  }

  function inferAnimeSubLang(rawUrl) {
    var s = String(rawUrl || "");
    var match = s.match(/[._\-/]([a-z]{2,3})(?:-[A-Z]{2})?\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i) ||
      s.match(/(?:lang|language|sub|subtitle)=([a-z]{2,12})/i);
    if (match && match[1]) return match[1].toLowerCase();
    if (/german|deutsch/i.test(s)) return "de";
    if (/english/i.test(s)) return "en";
    if (/japanese/i.test(s)) return "ja";
    if (/spanish|espanol/i.test(s)) return "es";
    if (/french/i.test(s)) return "fr";
    return "";
  }

  function recordAnimeSub(rawUrl, body, contentType, extraLang, extraLabel) {
    var format = detectAnimeSubFormat(body, rawUrl);
    if (!format) return;
    if (!urlLooksLikeAnimeSub(rawUrl) && !contentTypeLooksLikeAnimeSub(contentType) &&
        format !== "vtt" && format !== "srt" && format !== "ass") {
      return;
    }
    var trimmed = String(body || "").replace(/^\uFEFF/, "").trim();
    var dedupKey = format + "|" + trimmed.length + "|" + trimmed.slice(0, 120) + "|" + trimmed.slice(-80);
    if (capturedAnimeSubKeys.has(dedupKey)) return;
    capturedAnimeSubKeys.add(dedupKey);
    var entry = {
      url: String(rawUrl || ""),
      format: format,
      text: trimmed,
      lang: String(extraLang || inferAnimeSubLang(rawUrl) || ""),
      label: String(extraLabel || ""),
      pageUrl: window.location.href,
      capturedAt: Date.now()
    };
    capturedAnimeSubs.push(entry);
    while (capturedAnimeSubs.length > 30) {
      capturedAnimeSubs.shift();
    }
    try {
      window.postMessage(
        { __tlr: true, from: "tlr-page", type: "animeSubCaptured", result: entry },
        window.location.origin
      );
    } catch (e) { /* ignore postMessage failures */ }
  }

  function fetchAndRecordAnimeSubUrl(rawUrl, extraLang, extraLabel) {
    try {
      var resolved = new URL(String(rawUrl || ""), window.location.href).href;
      if (!/^https?:|^blob:/i.test(resolved) || fetchedAnimeSubUrls.has(resolved)) return;
      fetchedAnimeSubUrls.add(resolved);
      var origFetch = window.__TLR_ORIG_FETCH__ || window.fetch;
      if (typeof origFetch !== "function") return;
      origFetch.call(window, resolved).then(function (res) {
        if (!res || !res.ok) return;
        var ct = res.headers ? res.headers.get("content-type") : "";
        return res.text().then(function (txt) {
          recordAnimeSub(resolved, txt, ct, extraLang, extraLabel);
        });
      }).catch(function () {});
    } catch (e) { /* ignore invalid URL */ }
  }

  function scanJsonForAnimeSubs(text) {
    if (!text || text.length > 1024 * 1024) return;
    if (!/\.(?:vtt|srt|ass|ssa)\b/i.test(text) && !/"(?:subtitles|captions|tracks)"/i.test(text)) return;
    try {
      var data = JSON.parse(text);
      var seen = new Set();
      var visit = function (node, depth) {
        if (!node || typeof node !== "object" || depth > 7 || seen.has(node)) return;
        seen.add(node);
        if (Array.isArray(node)) {
          for (var i = 0; i < Math.min(node.length, 40); i++) visit(node[i], depth + 1);
          return;
        }
        var urlCand = node.url || node.src || node.file || node.subUrl || node.subtitleUrl || node.path;
        if (typeof urlCand === "string" && /\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(urlCand)) {
          fetchAndRecordAnimeSubUrl(urlCand, node.lang || node.language || node.srclang || "", node.label || node.name || node.title || "");
        }
        var keys = Object.keys(node);
        for (var k = 0; k < Math.min(keys.length, 40); k++) {
          var val = node[keys[k]];
          if (typeof val === "string" && /^https?:\/\/[^\s"'<>]+\.(?:vtt|srt|ass|ssa)(?:[?#][^\s"'<>]*)?$/i.test(val)) {
            fetchAndRecordAnimeSubUrl(val, "", "");
          } else if (val && typeof val === "object") {
            visit(val, depth + 1);
          }
        }
      };
      visit(data, 0);
    } catch (e) { /* not JSON */ }
  }

  function scanAnimeSubData(data, depth) {
    if (!data || depth > 4) return;
    if (typeof data === "string") {
      if (detectAnimeSubFormat(data, "")) recordAnimeSub("worker://inline", data, "text/plain");
      else if (/^https?:\/\/[^\s"']+\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(data.trim())) {
        fetchAndRecordAnimeSubUrl(data.trim(), "", "");
      }
      return;
    }
    if (typeof data !== "object") return;
    if (typeof data.subUrl === "string") fetchAndRecordAnimeSubUrl(data.subUrl, data.lang || "", data.label || "");
    if (typeof data.url === "string" && /\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(data.url)) {
      fetchAndRecordAnimeSubUrl(data.url, data.lang || "", data.label || "");
    }
    if (typeof data.subContent === "string" && detectAnimeSubFormat(data.subContent, "")) {
      recordAnimeSub("worker://jassub", data.subContent, "text/plain");
    }
    if (typeof data.content === "string" && detectAnimeSubFormat(data.content, "")) {
      recordAnimeSub("worker://content", data.content, "text/plain");
    }
    var keys = Object.keys(data);
    for (var i = 0; i < Math.min(keys.length, 15); i++) {
      var val = data[keys[i]];
      if (val && (typeof val === "string" || typeof val === "object") && !(val instanceof ArrayBuffer) && !ArrayBuffer.isView(val)) {
        scanAnimeSubData(val, depth + 1);
      }
    }
  }

  function scanPerformanceAnimeSubs() {
    try {
      if (!window.performance || typeof window.performance.getEntriesByType !== "function") return;
      var entries = window.performance.getEntriesByType("resource") || [];
      for (var i = 0; i < entries.length; i++) {
        var name = entries[i] && entries[i].name;
        if (name && /\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(name)) {
          fetchAndRecordAnimeSubUrl(name, "", "");
        }
      }
    } catch (e) { /* ignore */ }
  }

  function getCurrentVideoId() {
    var url = new URL(window.location.href);
    var queryId = url.searchParams.get("v");
    if (queryId) return queryId;
    var match = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/);
    return match ? match[1] : "";
  }

  function captionCacheKey(videoId, language, translation) {
    return [
      videoId,
      String(language || "").split("-")[0].toLowerCase(),
      String(translation || "").toLowerCase()
    ].join("|");
  }

  function captureCaptionRequest(rawUrl) {
    try {
      var source = rawUrl && rawUrl.url ? rawUrl.url : rawUrl && rawUrl.href ? rawUrl.href : rawUrl;
      var url = new URL(source, window.location.href);
      if (!/(^|\.)youtube\.com$/i.test(url.hostname) || !/\/api\/timedtext$/.test(url.pathname)) return;
      var videoId = url.searchParams.get("v") || getCurrentVideoId();
      var language = url.searchParams.get("lang");
      if (!videoId || !language) return;
      var translation = url.searchParams.get("tlang") || "";
      var key = captionCacheKey(videoId, language, translation);
      captionRequestCache.set(key, {
        url: url.href,
        capturedAt: Date.now()
      });
      while (captionRequestCache.size > 40) {
        captionRequestCache.delete(captionRequestCache.keys().next().value);
      }
      return key;
    } catch (e) {
      /* Ignore non-URL fetch/XHR inputs. */
    }
  }

  function cacheCaptionResponse(key, status, body) {
    if (!key) return;
    if (status === 429) {
      captionRateLimitCache.set(key, Date.now() + 60000);
    }
    captionResponseCache.set(key, {
      status: status,
      body: body,
      capturedAt: Date.now()
    });
    while (captionResponseCache.size > 40) {
      captionResponseCache.delete(captionResponseCache.keys().next().value);
    }
    if (isYouTube && status >= 200 && status < 300 && typeof body === "string" && body.trim().length >= 20) {
      var now = Date.now();
      if (cacheCaptionResponse._lastKey === key && now - (cacheCaptionResponse._lastAt || 0) < 1000) return;
      cacheCaptionResponse._lastKey = key;
      cacheCaptionResponse._lastAt = now;
      var parts = String(key).split("|");
      try {
        window.postMessage(
          {
            __tlr: true,
            from: "tlr-page",
            type: "youtubeCaptionCaptured",
            videoId: parts[0] || "",
            language: parts[1] || "",
            translation: parts[2] || ""
          },
          window.location.origin
        );
      } catch (e) { /* ignore postMessage failures */ }
    }
  }

  function isRateLimited(track, translatedLanguage) {
    if (!track || !track.languageCode) return false;
    var videoId = getCurrentVideoId();
    if (!videoId) return false;
    var key = captionCacheKey(videoId, track.languageCode, translatedLanguage);
    var until = captionRateLimitCache.get(key) || 0;
    if (until > Date.now()) return true;
    if (until) captionRateLimitCache.delete(key);
    return false;
  }

  function installCaptionRequestCapture() {
    if (window.__TLR_CAPTION_REQUEST_CAPTURE__) return;
    window.__TLR_CAPTION_REQUEST_CAPTURE__ = true;
    try {
      var originalFetch = window.fetch;
      if (typeof originalFetch === "function") {
        window.__TLR_ORIG_FETCH__ = originalFetch;
        window.fetch = function (input) {
          var rawUrl = input && input.url ? input.url : input;
          var key = isYouTube ? captureCaptionRequest(input) : "";
          var maybeAnimeSub = isAnimeNexus && urlLooksLikeAnimeSub(rawUrl);
          return originalFetch.apply(this, arguments).then(function (response) {
            if (key && response && typeof response.clone === "function") {
              response.clone().text().then(function (body) {
                cacheCaptionResponse(key, response.status, body);
              }).catch(function () {});
            } else if (isAnimeNexus && response && response.ok && typeof response.clone === "function") {
              var ct = response.headers ? response.headers.get("content-type") : "";
              if (maybeAnimeSub || contentTypeLooksLikeAnimeSub(ct)) {
                response.clone().text().then(function (body) {
                  recordAnimeSub(response.url || rawUrl, body, ct);
                }).catch(function () {});
              } else if (ct && ct.toLowerCase().indexOf("json") !== -1) {
                response.clone().text().then(function (body) {
                  scanJsonForAnimeSubs(body);
                }).catch(function () {});
              }
            }
            return response;
          });
        };
      }
    } catch (e) { /* Fetch may be locked by the page. */ }
    try {
      var XHR = window.XMLHttpRequest;
      if (XHR && XHR.prototype && typeof XHR.prototype.open === "function") {
        var originalOpen = XHR.prototype.open;
        XHR.prototype.open = function (method, url) {
          var key = isYouTube ? captureCaptionRequest(url) : "";
          var rawUrl = String(url || "");
          var maybeAnimeSub = isAnimeNexus && urlLooksLikeAnimeSub(rawUrl);
          var result = originalOpen.apply(this, arguments);
          if (key || isAnimeNexus) {
            var xhr = this;
            xhr.addEventListener("load", function () {
              try {
                if (key) {
                  cacheCaptionResponse(key, xhr.status, xhr.responseText);
                } else if (isAnimeNexus && xhr.status >= 200 && xhr.status < 300) {
                  var ct = typeof xhr.getResponseHeader === "function" ? xhr.getResponseHeader("content-type") : "";
                  if (maybeAnimeSub || contentTypeLooksLikeAnimeSub(ct)) {
                    recordAnimeSub(xhr.responseURL || rawUrl, xhr.responseText, ct);
                  } else if (ct && ct.toLowerCase().indexOf("json") !== -1) {
                    scanJsonForAnimeSubs(xhr.responseText);
                  }
                }
              } catch (e) {
                /* Some XHR response types do not expose responseText. */
              }
            });
          }
          return result;
        };
      }
    } catch (e) { /* XHR may be locked by the page. */ }
    if (isAnimeNexus) {
      try {
        if (window.Worker && window.Worker.prototype && typeof window.Worker.prototype.postMessage === "function") {
          var origPostMessage = window.Worker.prototype.postMessage;
          window.Worker.prototype.postMessage = function (message) {
            try { scanAnimeSubData(message, 0); } catch (e) { /* ignore */ }
            return origPostMessage.apply(this, arguments);
          };
        }
      } catch (e) { /* Worker may be locked */ }
      try {
        if (window.URL && typeof window.URL.createObjectURL === "function") {
          var origCreateObjectURL = window.URL.createObjectURL;
          window.URL.createObjectURL = function (obj) {
            var blobUrl = origCreateObjectURL.apply(this, arguments);
            try {
              if (obj && typeof obj.text === "function" && obj.size > 20 && obj.size < 5 * 1024 * 1024) {
                var bType = String(obj.type || "").toLowerCase();
                if (!bType || bType.indexOf("text") !== -1 || bType.indexOf("vtt") !== -1 || bType.indexOf("sub") !== -1 || bType.indexOf("ass") !== -1 || bType.indexOf("octet-stream") !== -1) {
                  obj.text().then(function (txt) {
                    recordAnimeSub(blobUrl, txt, bType || "text/plain");
                  }).catch(function () {});
                }
              }
            } catch (e) { /* ignore */ }
            return blobUrl;
          };
        }
      } catch (e) { /* URL.createObjectURL may be locked */ }
    }
  }

  if (isYouTube || isAnimeNexus) {
    installCaptionRequestCapture();
  }

  function capturedCaptionUrl(track, translatedLanguage) {
    if (!track || !track.languageCode) return "";
    var videoId = getCurrentVideoId();
    if (!videoId) return "";
    var key = captionCacheKey(videoId, track.languageCode, translatedLanguage);
    var entry = captionRequestCache.get(key);
    return entry && Date.now() - entry.capturedAt < 10 * 60 * 1000 ? entry.url : "";
  }

  function waitForCaptionRequest(track, translatedLanguage, timeoutMs) {
    var started = Date.now();
    return new Promise(function (resolve) {
      function check() {
        var url = capturedCaptionUrl(track, translatedLanguage);
        if (url || Date.now() - started >= timeoutMs) {
          resolve(url);
          return;
        }
        setTimeout(check, 50);
      }
      check();
    });
  }

  function capturedCaptionResponse(track, translatedLanguage) {
    if (!track || !track.languageCode) return null;
    var videoId = getCurrentVideoId();
    if (!videoId) return null;
    var key = captionCacheKey(videoId, track.languageCode, translatedLanguage);
    var entry = captionResponseCache.get(key);
    return entry && Date.now() - entry.capturedAt < 30 * 1000 ? entry : null;
  }

  function reply(id, result, error) {
    window.postMessage({ __tlr: true, from: "tlr-page", id: id, ok: !error, result: result, error: error || null }, window.location.origin);
  }

  function getPlayerResponse() {
    var currentVideoId = getCurrentVideoId();
    var matchesCurrent = function (response) {
      if (!response || typeof response !== "object") return false;
      if (!currentVideoId) return true;
      var id = response.videoDetails && response.videoDetails.videoId;
      return !id || id === currentVideoId;
    };
    var player = document.getElementById("movie_player");
    try {
      if (player && typeof player.getPlayerResponse === "function") {
        var response = player.getPlayerResponse();
        if (matchesCurrent(response)) return response;
      }
    } catch (e) { /* use the page's initial response below */ }
    if (matchesCurrent(window.ytInitialPlayerResponse)) return window.ytInitialPlayerResponse;
    try {
      var playerResponse = window.ytplayer && window.ytplayer.config &&
        window.ytplayer.config.args && window.ytplayer.config.args.player_response;
      if (playerResponse) {
        var parsed = JSON.parse(playerResponse);
        if (matchesCurrent(parsed)) return parsed;
      }
    } catch (e) { /* no usable player response */ }
    return null;
  }

  function getCaptionTracks(existingResponse) {
    var response = existingResponse !== undefined ? existingResponse : getPlayerResponse();
    var renderer = response && response.captions &&
      response.captions.playerCaptionsTracklistRenderer;
    return renderer && Array.isArray(renderer.captionTracks) ? renderer.captionTracks : [];
  }

  function languageMatches(track, language) {
    if (!language) return false;
    var trackLanguage = String(track.languageCode || "").split("-")[0].toLowerCase();
    var requestedLanguage = String(language).split("-")[0].toLowerCase();
    return trackLanguage === requestedLanguage;
  }

  function resolveTranslationLanguage(language) {
    var response = getPlayerResponse();
    var renderer = response && response.captions &&
      response.captions.playerCaptionsTracklistRenderer;
    var options = renderer && Array.isArray(renderer.translationLanguages)
      ? renderer.translationLanguages
      : [];
    var match = options.find(function (option) {
      return languageMatches(option, language);
    });
    return match && match.languageCode ? match.languageCode : language;
  }

  function parseCaptionEvents(data) {
    var events = data && Array.isArray(data.events) ? data.events : [];
    var cues = [];
    events.forEach(function (event) {
      if (!Array.isArray(event.segs)) return;
      var text = event.segs.map(function (segment) {
        return segment && segment.utf8 ? segment.utf8 : "";
      }).join("").replace(/\s+/g, " ").trim();
      var start = Number(event.tStartMs) / 1000;
      if (!text || !isFinite(start)) return;
      var duration = Number(event.dDurationMs) / 1000;
      cues.push({
        start: start,
        end: duration > 0 ? start + duration : start + 4,
        text: text
      });
    });
    return cues;
  }

  function decodeCaptionText(text) {
    var doc = new DOMParser().parseFromString("<body>" + String(text || "") + "</body>", "text/html");
    return (doc.body.textContent || "").replace(/\s+/g, " ").trim();
  }

  function parseSrv3(text) {
    var doc = new DOMParser().parseFromString(String(text || ""), "text/xml");
    var cues = [];
    var legacyNodes = doc.getElementsByTagName("text");
    for (var i = 0; i < legacyNodes.length; i++) {
      var node = legacyNodes[i];
      var start = Number(node.getAttribute("start"));
      var duration = Number(node.getAttribute("dur"));
      var value = (node.textContent || "").replace(/\s+/g, " ").trim();
      if (!value || !isFinite(start)) continue;
      cues.push({ start: start, end: duration > 0 ? start + duration : start + 4, text: value });
    }
    if (cues.length) return cues;

    var paragraphNodes = doc.getElementsByTagName("p");
    for (var p = 0; p < paragraphNodes.length; p++) {
      var paragraph = paragraphNodes[p];
      var startMs = Number(paragraph.getAttribute("t"));
      var durationMs = Number(paragraph.getAttribute("d"));
      var paragraphText = (paragraph.textContent || "").replace(/\s+/g, " ").trim();
      if (!paragraphText || !isFinite(startMs)) continue;
      var startTime = startMs / 1000;
      var durationTime = durationMs / 1000;
      cues.push({
        start: startTime,
        end: durationTime > 0 ? startTime + durationTime : startTime + 4,
        text: paragraphText
      });
    }
    return cues;
  }

  function parseVtt(text) {
    var lines = String(text || "").replace(/\r/g, "").split("\n");
    var cues = [];
    function seconds(value) {
      var parts = value.replace(",", ".").split(":").map(Number);
      return parts.reduce(function (total, part) { return total * 60 + part; }, 0);
    }
    for (var i = 0; i < lines.length; i++) {
      var match = lines[i].match(/((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/);
      if (!match) continue;
      var start = seconds(match[1]);
      var end = seconds(match[2]);
      var content = [];
      for (i++; i < lines.length && lines[i].trim(); i++) content.push(lines[i]);
      var value = decodeCaptionText(content.join(" "));
      if (value && isFinite(start) && end > start) cues.push({ start: start, end: end, text: value });
    }
    return cues;
  }

  function parseCaptionPayload(body) {
    try {
      var cues = parseCaptionEvents(JSON.parse(body));
      if (cues.length) return cues;
    } catch (e) { /* response may be XML or VTT */ }
    var srv3Cues = parseSrv3(body);
    return srv3Cues.length ? srv3Cues : parseVtt(body);
  }

  function fetchCaptionTrack(track, translatedLanguage, diagnostics) {
    if (!track || !track.baseUrl) {
      if (diagnostics) diagnostics.push("caption track URL missing");
      return Promise.resolve([]);
    }
    if (isRateLimited(track, translatedLanguage)) {
      if (diagnostics) diagnostics.push("YouTube captions returned HTTP 429");
      return Promise.resolve([]);
    }
    var cachedResponse = capturedCaptionResponse(track, translatedLanguage);
    if (cachedResponse) {
      if (cachedResponse.status === 429) {
        if (diagnostics) diagnostics.push("YouTube captions returned HTTP 429");
        return Promise.resolve([]);
      }
      if (cachedResponse.status < 200 || cachedResponse.status >= 300) {
        if (diagnostics) diagnostics.push("YouTube captions returned HTTP " + cachedResponse.status);
        return Promise.resolve([]);
      }
      var cachedCues = parseCaptionPayload(cachedResponse.body || "");
      if (cachedCues.length) return Promise.resolve(cachedCues);
      if (diagnostics) diagnostics.push("YouTube player caption response contained no cues");
    }
    var captured = capturedCaptionUrl(track, translatedLanguage);
    var base = new URL(captured || capturedCaptionUrl(track) || track.baseUrl, window.location.href);
    if (base.protocol !== "https:" || !/(^|\.)youtube\.com$/i.test(base.hostname)) {
      return Promise.reject(new Error("YouTube provided an unsupported caption URL"));
    }
    if (!captured) {
      base.searchParams.delete("tlang");
      if (translatedLanguage) base.searchParams.set("tlang", String(translatedLanguage));
    }
    var videoId = getCurrentVideoId();
    var limitKey = videoId ? captionCacheKey(videoId, track.languageCode, translatedLanguage) : "";
    var formats = ["json3", "srv3", "vtt"];
    var rawFetch = window.__TLR_ORIG_FETCH__ || fetch;
    function requestFormat(index) {
      if (index >= formats.length) return Promise.resolve([]);
      var url = new URL(base.href);
      var format = formats[index];
      url.searchParams.set("fmt", format);
      return rawFetch.call(window, url.href, { credentials: "include" }).then(function (response) {
        if (response.status === 429 && limitKey) {
          cacheCaptionResponse(limitKey, 429, "");
        }
        if (!response.ok) throw new Error("YouTube captions returned HTTP " + response.status);
        return response.text();
      }).then(function (body) {
        var cues = [];
        if (format === "json3") {
          try { cues = parseCaptionEvents(JSON.parse(body)); } catch (e) { cues = []; }
        } else if (format === "srv3") {
          cues = parseSrv3(body);
        } else {
          cues = parseVtt(body);
        }
        if (cues.length) return cues;
        if (diagnostics) diagnostics.push(format + " response contained no cues");
        return requestFormat(index + 1);
      }).catch(function (error) {
        var message = String(error && error.message ? error.message : error);
        if (diagnostics) {
          diagnostics.push(format + ": " + message);
        }
        if (/HTTP 429\b/.test(message)) return [];
        return requestFormat(index + 1);
      });
    }
    return requestFormat(0);
  }

  function ensureCaptionsModule() {
    var player = document.getElementById("movie_player");
    try {
      if (player && typeof player.loadModule === "function") {
        try { player.loadModule("captions"); } catch (e) { /* module may already be loaded */ }
      }
    } catch (e) { /* noop */ }
    return player;
  }

  function getCaptions(targetLanguage, nativeLanguage) {
    ensureCaptionsModule();
    var response = getPlayerResponse();
    var tracks = getCaptionTracks(response);
    if (!tracks.length) {
      return Promise.resolve({
        target: [],
        native: [],
        hasTracks: response ? false : null,
        playerReady: !!response
      });
    }
    var exactTarget = tracks.find(function (track) {
      return languageMatches(track, targetLanguage);
    });
    var targetTrack = exactTarget || tracks[0];
    var targetTranslation = exactTarget ? "" : resolveTranslationLanguage(targetLanguage);
    var nativeTranslation = resolveTranslationLanguage(nativeLanguage);
    var alreadyCaptured = !!capturedCaptionResponse(targetTrack, targetTranslation);
    if (targetTranslation) selectCaptionTrack(targetTrack, targetTranslation);
    var waitPromise = alreadyCaptured
      ? Promise.resolve("")
      : waitForCaptionRequest(targetTrack, targetTranslation, 1500);
    return waitPromise.then(function () {
      return getCaptionsForTracks(
        tracks,
        targetLanguage,
        nativeLanguage,
        targetTrack,
        targetTranslation,
        nativeTranslation
      );
    });
  }

  function selectCaptionTrack(track, translationLanguage) {
    var player = document.getElementById("movie_player");
    if (!player || !track || typeof player.setOption !== "function") return false;
    try {
      player.setOption("captions", "track", {
        languageCode: track.languageCode,
        vssId: track.vssId,
        kind: track.kind,
        translationLanguage: translationLanguage || undefined
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  function passiveTranslatedCaptionTrack(track, language, diagnostics) {
    if (isRateLimited(track, language)) {
      diagnostics.push("YouTube captions returned HTTP 429");
      return Promise.resolve([]);
    }
    var cached = capturedCaptionResponse(track, language);
    if (cached && cached.status >= 200 && cached.status < 300) {
      var cues = parseCaptionPayload(cached.body || "");
      if (cues.length) return Promise.resolve(cues);
    }
    diagnostics.push("no-native-track");
    return Promise.resolve([]);
  }

  function getCaptionsForTracks(tracks, targetLanguage, nativeLanguage, targetTrack, targetTranslation, nativeTranslation) {
    var nativeTrack = tracks.find(function (track) {
      return track !== targetTrack && languageMatches(track, nativeLanguage);
    });
    var translatedTarget = !!targetTranslation;
    // True when the "native" cues are YouTube's own machine translation (tlang) of the
    // target track rather than a human subtitle track in the native language.
    var nativeFromTranslation = !nativeTrack && nativeLanguage !== targetLanguage;
    var nativeDiagnostics = [];
    var targetPromise = fetchCaptionTrack(targetTrack, translatedTarget ? targetTranslation : null)
      .catch(function () { return []; })
      .then(function (cues) {
        if (cues.length || !translatedTarget) return cues;
        return fetchCaptionTrack(targetTrack).catch(function () { return []; });
      });
    var nativePromise;
    if (nativeTrack) {
      nativePromise = fetchCaptionTrack(nativeTrack).catch(function () { return []; }).then(function (cues) {
        if (cues.length || nativeLanguage === targetLanguage) return cues;
        nativeFromTranslation = true;
        return passiveTranslatedCaptionTrack(targetTrack, nativeTranslation, nativeDiagnostics);
      });
    } else if (nativeLanguage === targetLanguage) {
      nativePromise = Promise.resolve([]);
    } else {
      nativePromise = passiveTranslatedCaptionTrack(targetTrack, nativeTranslation, nativeDiagnostics);
    }
    return Promise.all([targetPromise, nativePromise]).then(function (result) {
      selectCaptionTrack(targetTrack, targetTranslation);
      return {
        target: result[0],
        native: result[1],
        hasTracks: true,
        targetTranslated: translatedTarget,
        nativeTranslated: nativeFromTranslation && result[1].length > 0,
        nativeError: result[1].length
          ? ""
          : nativeDiagnostics.indexOf("no-native-track") !== -1
            ? "no-native-track"
            : nativeDiagnostics.some(function (message) { return /HTTP 429\b/.test(message); })
              ? "YouTube rate-limited captions (HTTP 429)"
              : nativeDiagnostics.slice(-3).join("; ").slice(0, 180)
      };
    });
  }

  // List every caption track the player currently knows about (used to tell apart
  // "this video has no captions" from "captions exist but are switched off").
  function getCaptionTracklist() {
    var player = document.getElementById("movie_player");
    try {
      if (player && typeof player.getOption === "function") {
        var list = player.getOption("captions", "tracklist");
        if (Array.isArray(list) && list.length) return list;
      }
    } catch (e) { /* fall back to the player response below */ }
    return getCaptionTracks();
  }

  // Switch YouTube's own captions on so the extension can read them and mirror them in a
  // single overlay (YouTube's own rendering is hidden by CSS, so the user sees one set only).
  function enableCaptions(targetLanguage) {
    var player = ensureCaptionsModule();
    var response = getPlayerResponse();
    var tracks = getCaptionTracklist();
    var targetTrack = tracks.find(function (track) {
      return languageMatches(track, targetLanguage);
    }) || tracks[0];
    try {
      if (targetTrack) {
        selectCaptionTrack(
          targetTrack,
          languageMatches(targetTrack, targetLanguage) ? "" : resolveTranslationLanguage(targetLanguage)
        );
      }
    } catch (e) { /* use the current YouTube caption selection */ }
    var button = document.querySelector(".ytp-subtitles-button");
    if (button && button.getAttribute("aria-pressed") !== "true") {
      try { button.click(); } catch (e) { /* noop */ }
    }
    return {
      enabled: !!button,
      pressed: !!button && button.getAttribute("aria-pressed") === "true",
      hasPlayer: !!player,
      hasResponse: !!response,
      tracks: tracks.map(function (track) {
        return {
          languageCode: track.languageCode,
          name: track.name && (track.name.simpleText || track.displayName)
        };
      })
    };
  }

  function disableCaptions() {
    var button = document.querySelector(".ytp-subtitles-button");
    if (button && button.getAttribute("aria-pressed") === "true") {
      try { button.click(); } catch (e) { /* noop */ }
    }
    return {
      hasButton: !!button,
      pressed: !!button && button.getAttribute("aria-pressed") === "true"
    };
  }

  window.addEventListener(
    "message",
    function (event) {
      if (event.source !== window) return;
      var data = event.data;
      if (!data || data[TAG] !== true || data.from !== "tlr-content") return;
      var type = data.type;
      try {
        switch (type) {
          case "getCaptions":
            getCaptions(data.targetLanguage, data.nativeLanguage).then(
              function (captions) { reply(data.id, captions); },
              function (error) { reply(data.id, null, String(error && error.message ? error.message : error)); }
            );
            break;
          case "enableCaptions":
            reply(data.id, enableCaptions(data.targetLanguage));
            break;
          case "disableCaptions":
            reply(data.id, disableCaptions());
            break;
          case "getAnimeSubs":
            scanPerformanceAnimeSubs();
            reply(data.id, capturedAnimeSubs.slice());
            break;
          case "fetchTextInPage":
            fetch(String(data.url || ""), { credentials: "include" })
              .then(function (res) {
                if (!res.ok) throw new Error("HTTP " + res.status);
                var ct = res.headers ? res.headers.get("content-type") : "";
                return res.text().then(function (text) {
                  return { text: text, contentType: ct, url: res.url || String(data.url || "") };
                });
              })
              .then(
                function (payload) { reply(data.id, payload); },
                function (err) { reply(data.id, null, String(err && err.message ? err.message : err)); }
              );
            break;
          default:
            reply(data.id, null, "unknown-type");
        }
      } catch (e) {
        reply(data.id, null, String(e && e.message ? e.message : e));
      }
    },
    false
  );

})();
