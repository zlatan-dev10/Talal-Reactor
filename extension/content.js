/*
 * Talal Reactor - content script.
 *
 * Detects HTML5 <video> elements, reads their subtitle/caption tracks (plus page-provided
 * tracks), and renders a fully interactive dual-subtitle overlay with a pop-up dictionary
 * and study playback controls. Everything runs locally.
 */
(function () {
  "use strict";
  if (window.__TLR_CONTENT_LOADED__) return;
  window.__TLR_CONTENT_LOADED__ = true;

  const TLR = globalThis.TLR;
  if (!TLR) return;

  const S = {
    state: null,
    settings: null,
    video: null,
    videoAbort: null,
    videoIndex: 0,
    targetCues: [],
    nativeCues: [],
    activeIndex: -1,
    pausedCueIndex: -1,
    bridgeReady: false,
    captionRequest: null,
    captionLoadError: "",
    nativeTranslationError: "",
    nativeRateLimitRetryPending: false,
    nativeRateLimitRetryAttempted: false,
    youtubeCaptionsEnabled: true,
    youtubeCaptionsUserDisabled: false,
    captionEnableTimer: null,
    captionEnablePromise: null,
    captionEnableAttempts: 0,
    captionDisableTimer: null,
    captionDisableAttempts: 0,
    loopCue: -1,
    captionState: "loading",
    captionFullTrack: false,
    nativeTranslationState: "loading",
    fallbackNativeMap: new Map(),
    fallbackTranslating: new Set(),
    fallbackTranslationStatus: "",
    fallbackTranslationSource: "",
    fallbackCooldownUntil: 0,
    fallbackQueueRunId: 0,
    fallbackQueueRunning: false,
    youtubeHasTracks: null,
    captionRetryTimer: null,
    hoverPauseWasPlaying: false,
    hoverResumeTimer: null,
    revealed: false,
    cardRequest: null,
    refreshCardButtons: null,
    lastDictLookup: null,
    hoverCardTimer: null,
    cardCloseTimer: null,
    subtitlePosition: { x: 0.5, y: 0.62 },
    subtitleDrag: null,
    justDraggedSubtitle: false,
    _lineSig: "",
    liveYt: null,
    extensionEnabled: true,
    panelOpen: false,
    panelCollapsed: false,
    panelTab: "subtitles",
    dictTab: "explaining",
    siteMode: "",
    tabContext: null,
    subtitleOffset: 0,
    animeCapturedTracks: [],
    animeFetchedTrackUrls: new Set(),
    animeSavedStatus: { saved: false, title: "", season: 1, episode: 1, trackCount: 0 },
    animeSubItem: null,
    animeSubMatchType: "",
    animeSubTargetIndex: -1,
    animeReferenceCues: [],
    animeReferenceVideo: null,
    animeSavedCount: 0,
    animeSaveTimer: null,
    animeLastSavedSig: "",
    autoFetchStatus: "",
    autoFetchSource: "",
    autoFetchNexusTabId: null,
    autoFetchTriedKeys: new Set()
  };
  const pendingPageRequests = new Map();
  let vocabIndex = { saved: new Set(), study: new Set() };
  let listSig = "";
  const rightClickTracker = new Map(); // wordKey → { timer }
  const RIGHT_CLICK_WINDOW = 350; // ms for double right-click
  const write = (op, ...args) => chrome.runtime.sendMessage({ type: "tlr:write", op, args })
    .then((response) => {
      if (!response || !response.ok) throw new Error((response && response.error) || "write failed");
      return response;
    });
  const dictLookup = (term, lang, offlineOnly) => chrome.runtime.sendMessage({
    type: "tlr:lookup",
    term,
    lang,
    offlineOnly: !!offlineOnly
  }).then((response) => {
    if (!response || !response.ok) throw new Error((response && response.error) || "lookup failed");
    return response.result;
  });
  const dictLookupHover = (term, lang) => chrome.runtime.sendMessage({
    type: "tlr:lookupHover",
    term,
    lang
  }).then((response) => {
    if (!response || !response.ok) throw new Error((response && response.error) || "hover lookup failed");
    return response.result;
  });
  let pageRequestSequence = 0;
  let videoResizeObserver = null;
  let rafId = 0;
  let layoutQueued = false;
  let unsubscribeStorage = null;
  let playerOwnSubsNotified = false;

  /* ------------------------------------------------------------------ *
   * Tiny DOM helpers (no innerHTML for untrusted content)
   * ------------------------------------------------------------------ */
  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach((k) => {
        if (k === "class") node.className = props[k];
        else if (k === "text") node.textContent = props[k];
        else if (k === "style") Object.assign(node.style, props[k]);
        else if (k.startsWith("on") && typeof props[k] === "function") node.addEventListener(k.slice(2), props[k]);
        else if (k === "dataset") Object.assign(node.dataset, props[k]);
        else if (k === "html") node.replaceChildren(document.createTextNode(props[k])); // keep injected text out of the HTML parser
        else node.setAttribute(k, props[k]);
      });
    }
    (children || []).forEach((c) => c && node.appendChild(c));
    return node;
  }
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

  const ICONS = {
    prev: "⏮",
    replay: "↺",
    next: "⏭",
    play: "▶",
    pause: "⏸",
    speed: "⏱",
    cc: "CC",
    close: "✕",
    save: "＋",
    saved: "✓",
    speak: "🔊",
    eye: "👁",
    highlight: "🖍",
    panel: "☰",
    star: "★",
    starOn: "★",
    study: "📖",
    word: "w",
    phrase: "p",
    jump: "↗"
  };

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */
  const isYouTubeHost = /(^|\.)youtube\.com$/i.test(location.hostname);
  const isAnimeNexusHost = /(^|\.)anime\.nexus$/i.test(location.hostname);
  const isAniworldHost = /(^|\.)aniworld\.to$/i.test(location.hostname);
  const isTopFrame = (() => {
    try { return window === window.top; } catch (e) { return false; }
  })();
  const isAnimeSite = () => S.siteMode && S.siteMode !== "youtube";

  async function boot() {
    S.bridgeReady = true;
    if (isYouTubeHost) {
      if (!isTopFrame) return;
      S.siteMode = "youtube";
    } else if (isAnimeNexusHost) {
      S.siteMode = isTopFrame ? "anime.nexus" : "anime.nexus-frame";
    } else if (isAniworldHost) {
      S.siteMode = isTopFrame ? "aniworld-top" : "aniworld-frame";
    } else {
      if (isTopFrame) return;
      try {
        const res = await chrome.runtime.sendMessage({ type: "tlr:getTabContext" });
        if (!res || !res.ok || !res.context || (res.context.site !== "aniworld" && res.context.site !== "anime.nexus")) {
          return;
        }
        S.tabContext = res.context;
        S.siteMode = res.context.site === "anime.nexus" ? "anime.nexus-frame" : "aniworld-frame";
      } catch (e) {
        return;
      }
    }

    S.state = await TLR.storage.ensure();
    rebuildVocabIndex();
    S.settings = TLR.settings(S.state);
    S.subtitlePosition = normalizeSubtitlePosition(S.settings.subtitlePosition);
    S.extensionEnabled = S.settings.extensionEnabled !== false && siteEnabled();
    S.youtubeCaptionsUserDisabled = isYouTubeHost && !!S.settings.youtubeCaptionsDisabled;
    S.youtubeCaptionsEnabled = !S.youtubeCaptionsUserDisabled;
    S.panelOpen = S.extensionEnabled && S.youtubeCaptionsEnabled && isVideoPage() && isYouTubeHost;
    if (!siteEnabled() && !isAnimeNexusHost) return;
    window.addEventListener("message", onPageMessage, false);

    if (isAnimeNexusHost) {
      if (isTopFrame) publishAnimeSiteContext("anime.nexus");
      pullAnimeNexusBridgeSubs();
    } else if (S.siteMode === "aniworld-top") {
      publishAnimeSiteContext("aniworld");
      triggerAutoFetchIfUnmatched();
    }

    buildUI();
    scanForVideos();
    observeDom();
    watchNavigation();
    const handleStorageChange = (newState, previousState) => {
      const settingsChanged = !previousState ||
        JSON.stringify(previousState.settings) !== JSON.stringify(newState.settings);
      const vocabChanged = !previousState ||
        JSON.stringify(previousState.savedItems || []) !== JSON.stringify(newState.savedItems || []) ||
        JSON.stringify(previousState.studyItems || []) !== JSON.stringify(newState.studyItems || []);
      S.state = newState;
      if (!settingsChanged && !vocabChanged) return;
      if (vocabChanged) rebuildVocabIndex();
      const previousSettings = S.settings;
      const previousEnabled = S.extensionEnabled;
      S.settings = TLR.settings(newState);
      if (settingsChanged) {
        S.extensionEnabled = S.settings.extensionEnabled !== false && siteEnabled();
        if (isYouTubeHost && previousSettings && Boolean(previousSettings.youtubeCaptionsDisabled) !== Boolean(S.settings.youtubeCaptionsDisabled)) {
          const userDisabled = !!S.settings.youtubeCaptionsDisabled;
          S.youtubeCaptionsUserDisabled = userDisabled;
          S.youtubeCaptionsEnabled = !userDisabled;
          if (userDisabled) {
            clearTimeout(S.captionEnableTimer);
            S.captionEnableTimer = null;
            S.captionEnableAttempts = 0;
            S.liveYt = null;
            S.panelOpen = false;
            closeCard();
            clearYoutubePanelReservation();
          } else {
            clearTimeout(S.captionDisableTimer);
            S.captionDisableTimer = null;
            S.captionDisableAttempts = 0;
            if (S.extensionEnabled && isVideoPage()) {
              S.panelOpen = !!S.video;
              ensureYoutubeCaptions();
              if (S.video) gatherCues(S.video);
            }
          }
        }
        if (previousEnabled !== S.extensionEnabled) {
          S.panelOpen = S.extensionEnabled && S.youtubeCaptionsEnabled && isVideoPage() && !!S.video && isYouTubeHost;
          if (S.extensionEnabled) {
            resetCaptionState();
            if (isVideoPage()) {
              if (isYouTubeHost && S.youtubeCaptionsUserDisabled) {
                ensureYoutubeCaptionsDisabled();
              } else {
                ensureYoutubeCaptions();
                if (S.video) gatherCues(S.video);
              }
            }
          } else {
            resetCaptionState();
            S.liveYt = null;
            if (UI.drawer) UI.drawer.hidden = true;
          }
        }
        if (
          S.video &&
          previousSettings &&
          (previousSettings.targetLang !== S.settings.targetLang || previousSettings.nativeLang !== S.settings.nativeLang)
        ) {
          resetCaptionState({ clearCues: true });
          gatherCues(S.video);
        }
        if (
          previousSettings &&
          (
            previousSettings.targetLang !== S.settings.targetLang ||
            previousSettings.nativeLang !== S.settings.nativeLang ||
            previousSettings.dictionaryProvider !== S.settings.dictionaryProvider ||
            previousSettings.dictionaryEndpoint !== S.settings.dictionaryEndpoint
          )
        ) {
          refreshDictionaryLanguage();
        }
        startLoop();
        renderAll();
      } else if (vocabChanged) {
        listSig = "";
        S._lineSig = "";
        if (S.refreshCardButtons) S.refreshCardButtons();
        renderSubtitles();
        renderSavedList();
        renderPanel();
      }
    };
    unsubscribeStorage = TLR.storage.subscribe(handleStorageChange);
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        const key = TLR.ANIME_SUBS_KEY || "tlr_anime_subs";
        if (area === "session" && changes[key] && (S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top")) {
          loadSyncedAnimeSubCues(S.video, true);
        }
      });
    }
    window.addEventListener("pagehide", () => {
      if (unsubscribeStorage) {
        unsubscribeStorage();
        unsubscribeStorage = null;
      }
    });
    window.addEventListener("pageshow", () => {
      if (!unsubscribeStorage) unsubscribeStorage = TLR.storage.subscribe(handleStorageChange);
    });
    document.addEventListener("fullscreenchange", queueReposition);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopLoop();
      else if (S.video && !S.video.paused) startLoop();
    });
    window.addEventListener("resize", queueReposition);
    window.addEventListener("scroll", queueReposition, { passive: true });
    document.addEventListener("click", onDocumentClick, true);
    document.addEventListener("click", onYoutubeCaptionsClick, true);
    document.addEventListener("keydown", onYoutubeCaptionKeydown, true);
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message && message.type === "tlr:tabContextUpdated") {
        S.tabContext = message.context || S.tabContext;
        if (S.siteMode === "aniworld-frame" && S.video) {
          gatherCues(S.video);
        }
        return;
      }
      if (message && message.type === "tlr:applyAnimeSub") {
        if (S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top") {
          loadSyncedAnimeSubCues(S.video, true);
        }
        return;
      }
      if (message && message.type === "tlr:autoFetchStatus") {
        if (S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top") {
          S.autoFetchStatus = String(message.status || "");
          S.autoFetchSource = String(message.source || "");
          S.autoFetchNexusTabId = message.nexusTabId || null;
          if (S.autoFetchStatus === "saved") {
            loadSyncedAnimeSubCues(S.video, true);
          } else {
            renderHint();
          }
        }
        return;
      }
      if (message && message.type === "tlr:animeSubOffsetUpdated") {
        S.subtitleOffset = Math.round((Number(message.offset) || 0) * 10) / 10;
        S.activeIndex = -1;
        listSig = "";
        S._lineSig = "";
        syncActiveCue();
        renderAll();
        updateOffsetControlsUI();
        return;
      }
      if (message && message.type === "tlr:saveCurrentAnimeSub") {
        if (isAnimeNexusHost || S.siteMode === "anime.nexus-frame") {
          if (S.animeCapturedTracks.length > 0 || isTopFrame) {
            saveCurrentAnimeSubs(true).then((res) => {
              sendResponse(res || { ok: false });
            }).catch((err) => {
              sendResponse({ ok: false, error: String((err && err.message) || err) });
            });
            return true;
          }
        }
        return;
      }
      if (message && message.type === "tlr:retryTranslation") {
        S.fallbackTranslationStatus = "";
        clearTimeout(S.fallbackRetryTimer);
        S.fallbackRetryTimer = null;
        S.fallbackRetryCount = 0;
        S.fallbackCooldownUntil = 0;
        startFallbackTranslation(Math.max(0, S.activeIndex), true);
        return;
      }
      if (!message || message.type !== "tlr:saved") return;
      const term = String(message.term || "").trim();
      flash(term ? ICONS.saved + " Saved: " + term : ICONS.saved + " Saved");
      TLR.storage.ensure().then((state) => {
        S.state = state;
        rebuildVocabIndex();
        S.settings = TLR.settings(state);
        listSig = "";
        S._lineSig = "";
        renderSavedList();
        renderAll();
      }).catch((error) => {
        console.error("Talal Reactor: failed to refresh after a background save", error);
      });
    });
    startLoop();
  }

  function siteEnabled() {
    if (isYouTubeHost) return (S.settings.enabledSites || {}).youtube !== false;
    return true;
  }

  function isVideoPage() {
    if (!isYouTubeHost) return true;
    if (location.pathname === "/watch") return !!new URLSearchParams(location.search).get("v");
    return /^\/(shorts|live|embed)\/[^/]+/.test(location.pathname);
  }

  function getYouTubeVideoId() {
    if (!isYouTubeHost) return "";
    const queryId = new URLSearchParams(location.search).get("v");
    if (queryId) return queryId;
    const match = location.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/);
    return match ? match[1] : "";
  }

  let ytCaptionCapturedTimer = null;
  let ytCaptionCapturedLastAt = 0;

  function onPageMessage(event) {
    if (event.source !== window || event.origin !== location.origin) return;
    const d = event.data;
    if (!d || d.__tlr !== true) return;
    if (d.from !== "tlr-page") return;
    if (d.type === "animeSubCaptured" && d.result) {
      addAnimeCapturedTrack(d.result);
      return;
    }
    if (d.type === "youtubeCaptionCaptured") {
      if (!isYouTubeHost || !S.video || !S.extensionEnabled || S.youtubeCaptionsUserDisabled) return;
      const currentId = getYouTubeVideoId();
      if (d.videoId && currentId && d.videoId !== currentId) return;
      const nativeBase = String(S.settings.nativeLang || "").split("-")[0].toLowerCase();
      const targetBase = String(S.settings.targetLang || "").split("-")[0].toLowerCase();
      const needsNative =
        nativeBase !== targetBase &&
        !S.nativeCues.length &&
        (String(d.language || "").toLowerCase() === nativeBase ||
          String(d.translation || "").toLowerCase() === nativeBase);
      if (S.captionFullTrack && !needsNative) return;
      const now = Date.now();
      if (now - ytCaptionCapturedLastAt < 1000 || ytCaptionCapturedTimer) return;
      ytCaptionCapturedTimer = setTimeout(() => {
        ytCaptionCapturedTimer = null;
        if (!S.video || !S.extensionEnabled || S.youtubeCaptionsUserDisabled) return;
        const stillNeedsNative =
          nativeBase !== targetBase &&
          !S.nativeCues.length &&
          (String(d.language || "").toLowerCase() === nativeBase ||
            String(d.translation || "").toLowerCase() === nativeBase);
        if (S.captionFullTrack && !stillNeedsNative) return;
        ytCaptionCapturedLastAt = Date.now();
        if (S.captionRequest && S.captionRequest.empty) {
          S.captionRequest = null;
        }
        gatherCues(S.video);
      }, 120);
      return;
    }
    const request = pendingPageRequests.get(d.id);
    if (request) {
      clearTimeout(request.timeout);
      pendingPageRequests.delete(d.id);
      if (d.ok) request.resolve(d.result);
      else request.reject(new Error(d.error || "Page bridge request failed"));
    }
  }

  function requestPageBridge(type, payload) {
    return new Promise((resolve, reject) => {
      const id = "tlr-" + (++pageRequestSequence);
      const message = Object.assign({}, payload, {
        __tlr: true,
        from: "tlr-content",
        type,
        id
      });
      const request = { resolve, reject, timeout: null, sent: false };
      request.timeout = setTimeout(() => {
        pendingPageRequests.delete(id);
        reject(new Error("Timed out waiting for YouTube caption data"));
      }, 8000);
      pendingPageRequests.set(id, request);

      const send = () => {
        if (!pendingPageRequests.has(id)) return;
        if (request.sent) return;
        if (S.bridgeReady) {
          request.sent = true;
          window.postMessage(message, location.origin);
        } else {
          setTimeout(send, 50);
        }
      };
      send();
    });
  }

  /* ------------------------------------------------------------------ *
   * UI construction
   * ------------------------------------------------------------------ */
  let UI = {};
  function buildUI() {
    if (UI.root) return;

    const subsWrap = el("div", { class: "tlr-subs-wrap", id: "tlr-subs" });
    const target = el("div", { class: "tlr-line tlr-target", id: "tlr-target-line" });
    const native = el("div", { class: "tlr-line tlr-native", id: "tlr-native-line" });
    const hint = el("div", { class: "tlr-hint", id: "tlr-hint" });
    subsWrap.append(target, native, hint);

    const card = el("div", { class: "tlr-card", id: "tlr-card", hidden: true });
    // Moving the pointer onto the card keeps a hover-opened card alive; leaving it
    // closes the card (unless it was opened by a click).
    card.addEventListener("pointerenter", () => {
      cancelCardClose();
      clearTimeout(S.hoverResumeTimer);
    });
    card.addEventListener("pointerleave", () => scheduleCardClose());

    const controls = buildControls();

    const drawer = buildSettingsDrawer();

    const panel = buildPanel();

    const root = el("div", { class: "tlr-root", id: "tlr-root" }, [subsWrap, card, panel, drawer]);
    document.body.appendChild(root);

    UI = { root, subsWrap, target, native, hint, card, controls, panel, drawer };
    UI.toggle = $(".tlr-player-logo", controls);
    UI.toggleLabel = $(".tlr-toggle-label", controls);
    UI.playerSettings = $(".tlr-player-settings", controls);
    UI.saveSubBtn = $(".tlr-save-sub-btn", controls);
    UI.panelToggleBtn = $(".tlr-pill-panel-btn", controls);
    UI.pillOffsetWrap = $(".tlr-pill-offset", controls);
    UI.pillOffsetVal = $(".tlr-pill-offset-val", controls);
    UI.targetLangSelect = $("#tlr-target-language", drawer);
    UI.nativeLangSelect = $("#tlr-native-language", drawer);
    UI.dictProviderSelect = $("#tlr-dictionary-provider", drawer);
    UI.panelCollapse = $('[data-name="panelCollapse"]', panel);
    wireWordEvents(UI.target);
    setupSubtitleDragging();
    applySubtitleAppearance();

    // keep overlay inside the fullscreen element when fullscreen is active
    if (document.fullscreenElement) document.fullscreenElement.appendChild(root);
    ensurePlayerControls();
    togglePanel(S.panelOpen);
    syncCaptionVisibility();
    updateOffsetControlsUI();
  }

  function buildControls() {
    const logo = el("img", {
      class: "tlr-logo-img",
      src: chrome.runtime.getURL("icons/icon48.png"),
      alt: "",
      width: "26",
      height: "26"
    });
    const toggle = el("button", {
      class: "tlr-player-logo ytp-button",
      type: "button",
      role: "switch",
      title: "Talal Reactor subtitles are ON — click to turn off",
      "aria-label": "Talal Reactor subtitles on"
    }, [logo]);
    toggle.setAttribute("aria-checked", "true");
    toggle.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleExtension();
    });
    const label = el("span", { class: "tlr-toggle-label", text: "ON" });
    const pillChildren = [toggle, label];

    if (isAnimeSite()) {
      if (isAnimeNexusHost || S.siteMode === "anime.nexus-frame") {
        const saveSubBtn = el("button", {
          class: "tlr-pill-action-btn tlr-save-sub-btn",
          type: "button",
          title: "Save anime.nexus subtitles for aniworld.to sync",
          text: "Save Sub"
        });
        saveSubBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          saveCurrentAnimeSubs(true);
        });
        pillChildren.push(saveSubBtn);
      }

      const minusBtn = el("button", {
        class: "tlr-pill-offset-btn",
        type: "button",
        title: "Shift subtitles 0.5s earlier (Shift-click: -2s)",
        text: "−0.5s"
      });
      minusBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        adjustSubtitleOffset(ev.shiftKey ? -2 : -0.5);
      });
      const offsetVal = el("button", {
        class: "tlr-pill-offset-val",
        type: "button",
        title: "Current subtitle timing offset (click to reset to 0.0s)",
        text: "0.0s"
      });
      offsetVal.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        adjustSubtitleOffset(0, true);
      });
      const plusBtn = el("button", {
        class: "tlr-pill-offset-btn",
        type: "button",
        title: "Shift subtitles 0.5s later (Shift-click: +2s)",
        text: "+0.5s"
      });
      plusBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        adjustSubtitleOffset(ev.shiftKey ? 2 : 0.5);
      });
      const offsetWrap = el("span", { class: "tlr-pill-offset", hidden: true }, [minusBtn, offsetVal, plusBtn]);
      pillChildren.push(offsetWrap);
    }

    // Shared by YouTube and anime: toggle the full transcript & dictionary panel.
    // The timing-shift buttons above stay anime-only.
    const panelBtn = el("button", {
      class: "tlr-pill-action-btn tlr-pill-panel-btn",
      type: "button",
      title: "Toggle transcript & dictionary panel",
      text: ICONS.panel
    });
    panelBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      togglePanel();
    });
    pillChildren.push(panelBtn);

    const settings = el("button", {
      class: "tlr-player-settings ytp-button",
      type: "button",
      title: "Talal Reactor settings",
      "aria-label": "Talal Reactor settings"
    }, [createSettingsIcon()]);
    settings.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleDrawer();
    });
    pillChildren.push(settings);
    const pill = el("span", { class: "tlr-player-pill" }, pillChildren);
    return el("span", { class: "tlr-player-tools" + (isAnimeSite() ? " tlr-floating-controls" : "") }, [pill]);
  }

  function ensurePlayerControls() {
    if (!UI.controls) return;
    if (isYouTubeHost) {
      if (!isVideoPage()) {
        UI.controls.remove();
        return;
      }
      const host = $(".ytp-left-controls");
      if (host && UI.controls.parentNode !== host) host.appendChild(UI.controls);
      return;
    }
    if (!S.video || !UI.root) {
      UI.controls.remove();
      return;
    }
    if (UI.controls.parentNode !== UI.root) UI.root.appendChild(UI.controls);
  }

  function createSettingsIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "tlr-settings-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const gear = document.createElementNS(ns, "path");
    gear.setAttribute("d", "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M19.4 13a7.7 7.7 0 0 0 0-2l2-1.5-2-3.5-2.3.8a7.7 7.7 0 0 0-1.7-1L15 3h-4l-.4 2.8a7.7 7.7 0 0 0-1.7 1l-2.3-.8-2 3.5 2 1.5a7.7 7.7 0 0 0 0 2l-2 1.5 2 3.5 2.3-.8a7.7 7.7 0 0 0 1.7 1L11 21h4l.4-2.8a7.7 7.7 0 0 0 1.7-1l2.3.8 2-3.5z");
    gear.setAttribute("fill", "none");
    gear.setAttribute("stroke", "currentColor");
    gear.setAttribute("stroke-width", "1.5");
    gear.setAttribute("stroke-linecap", "round");
    gear.setAttribute("stroke-linejoin", "round");
    svg.appendChild(gear);
    return svg;
  }

  async function toggleExtension() {
    S.extensionEnabled = !S.extensionEnabled;
    if (S.extensionEnabled) {
      S.youtubeCaptionsEnabled = !S.youtubeCaptionsUserDisabled;
      S.captionEnableAttempts = 0;
      S.captionDisableAttempts = 0;
    }
    resetCaptionState();
    if (S.extensionEnabled) startLoop();
    else stopLoop();
    S.panelOpen = S.extensionEnabled && S.youtubeCaptionsEnabled && isVideoPage() && !!S.video && isYouTubeHost;
    await updateSetting("extensionEnabled", S.extensionEnabled, true);
    syncCaptionVisibility();
    showToast(S.extensionEnabled ? "Talal Reactor subtitles: ON" : "Talal Reactor subtitles: OFF");
    if (S.extensionEnabled) {
      setPanelTab("subtitles");
      if (isYouTubeHost && S.youtubeCaptionsUserDisabled) {
        ensureYoutubeCaptionsDisabled();
      } else {
        ensureYoutubeCaptions();
        if (S.video) gatherCues(S.video);
      }
    } else {
      // Stop the live caption scrape and hand captions back to YouTube.
      S.liveYt = null;
      if (UI.drawer) UI.drawer.hidden = true;
    }
    renderAll();
    repositionRoot();
  }

  // Hide YouTube's own caption paint only once Talal Reactor actually has a line to show,
  // so the viewer is never left with no subtitles at all while a track is still loading.
  function syncCaptionVisibility() {
    if (!document.documentElement) return;
    const hideNative = S.extensionEnabled && S.youtubeCaptionsEnabled && S.targetCues.length > 0;
    document.documentElement.classList.toggle("tlr-hide-youtube-captions", isYouTubeHost && hideNative);
    if (isAnimeSite() && S.video && S.video.textTracks && S.extensionEnabled && S.targetCues.length > 0) {
      for (let i = 0; i < S.video.textTracks.length; i++) {
        const t = S.video.textTracks[i];
        if (t && (t.kind === "subtitles" || t.kind === "captions" || !t.kind) && t.mode === "showing") {
          try { t.mode = "hidden"; } catch (e) { /* ignore */ }
        }
      }
    }
  }

  function applyYoutubeCaptionUserPreference(enabled) {
    const wantDisabled = !enabled;
    const changed = S.youtubeCaptionsEnabled !== enabled || S.youtubeCaptionsUserDisabled !== wantDisabled;
    S.youtubeCaptionsEnabled = enabled;
    S.youtubeCaptionsUserDisabled = wantDisabled;
    if (Boolean(S.settings.youtubeCaptionsDisabled) !== wantDisabled) {
      updateSetting("youtubeCaptionsDisabled", wantDisabled, true);
    }
    if (!enabled) {
      clearTimeout(S.captionEnableTimer);
      S.captionEnableTimer = null;
      S.captionEnableAttempts = 0;
      S.liveYt = null;
      S.panelOpen = false;
      closeCard();
      clearYoutubePanelReservation();
    } else {
      clearTimeout(S.captionDisableTimer);
      S.captionDisableTimer = null;
      S.captionDisableAttempts = 0;
      S.captionEnableAttempts = 0;
      if (S.extensionEnabled && isVideoPage() && S.video && isYouTubeHost) {
        S.panelOpen = true;
        startYouTubeScrape();
        if (!S.targetCues.length || !S.captionFullTrack) gatherCues(S.video);
      }
    }
    if (changed) {
      renderAll();
      lastLayoutSig = "";
      repositionRoot();
    }
  }

  function onYoutubeCaptionsClick(event) {
    if (!isYouTubeHost || !event.isTrusted) return;
    const button = event.target.closest && event.target.closest(".ytp-subtitles-button");
    const menuItem = !button && event.target.closest && event.target.closest(".ytp-settings-menu .ytp-menuitem");
    if (!button && !menuItem) return;
    const trackedButton = button || document.querySelector(".ytp-subtitles-button");
    if (!trackedButton) return;
    const prevPressed = trackedButton.getAttribute("aria-pressed") === "true";
    setTimeout(() => {
      if (!trackedButton.isConnected) return;
      const enabled = trackedButton.getAttribute("aria-pressed") === "true";
      if (menuItem && enabled === prevPressed) return;
      applyYoutubeCaptionUserPreference(enabled);
    }, button ? 0 : 80);
  }

  function onYoutubeCaptionKeydown(event) {
    if (!isYouTubeHost || !event.isTrusted) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!event.key || event.key.toLowerCase() !== "c") return;
    const target = event.target;
    if (
      target &&
      (target.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName || "") ||
        (target.closest && target.closest("[contenteditable='true'], ytd-searchbox")))
    ) return;
    const button = document.querySelector(".ytp-subtitles-button");
    if (!button) return;
    const prevPressed = button.getAttribute("aria-pressed") === "true";
    setTimeout(() => {
      if (!button.isConnected) return;
      const enabled = button.getAttribute("aria-pressed") === "true";
      if (enabled !== prevPressed) applyYoutubeCaptionUserPreference(enabled);
    }, 50);
  }

  function btn(name, title, label, onClick) {
    const b = el("button", { class: "tlr-btn", type: "button", title: title, dataset: { name }, text: label });
    b.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onClick();
    });
    return b;
  }
  function sep() {
    return el("span", { class: "tlr-sep" });
  }

  /* Reflect the subtitle background opacity setting onto the overlay via a CSS var. */
  function applySubtitleAppearance() {
    if (!UI.root) return;
    const pct = typeof S.settings.subtitleBgOpacity === "number" ? S.settings.subtitleBgOpacity : 50;
    const alpha = Math.max(0, Math.min(100, pct)) / 100;
    UI.root.style.setProperty("--tlr-sub-bg-alpha", String(alpha));
  }

  function buildSettingsDrawer() {
    const drawer = el("div", { class: "tlr-drawer", id: "tlr-drawer", hidden: true });
    const closeBtn = btn("close", "Close", ICONS.close, () => toggleDrawer(false));
    const head = el("div", { class: "tlr-drawer-head" }, [el("strong", { text: "Talal Reactor settings" }), closeBtn]);

    const targetSel = langSelect(S.settings.targetLang, (v) => updateSetting("targetLang", v));
    const nativeSel = langSelect(S.settings.nativeLang, (v) => updateSetting("nativeLang", v));
    targetSel.id = "tlr-target-language";
    nativeSel.id = "tlr-native-language";

    const grid = el("div", { class: "tlr-grid" }, [
      field("Target language", targetSel),
      field("Native language", nativeSel),
      field("Blur native line", checkbox(S.settings.blurNative, (v) => updateSetting("blurNative", v))),
      field("Blur target line", checkbox(S.settings.blurTarget, (v) => updateSetting("blurTarget", v))),
      field("Highlight saved words", checkbox(S.settings.highlightSavedWords, (v) => updateSetting("highlightSavedWords", v)))
    ]);

    const typographyGrid = el("div", { class: "tlr-grid" }, [
      field("Target font size", range(16, 40, S.settings.targetFontSize, (v) => updateSetting("targetFontSize", +v))),
      field("Native font size", range(12, 32, S.settings.nativeFontSize, (v) => updateSetting("nativeFontSize", +v))),
      field("Subtitle background", range(0, 100, S.settings.subtitleBgOpacity, (v) => updateSetting("subtitleBgOpacity", +v)))
    ]);

    const dictProviderSel = selectFrom(
      [
        ["wiktionary", "Auto (multi-source online + offline)"],
        ["offline", "Offline (multi-source local)"],
        ["custom", "Custom endpoint (with fallback)"]
      ],
      S.settings.dictionaryProvider,
      (v) => updateSetting("dictionaryProvider", v)
    );
    dictProviderSel.id = "tlr-dictionary-provider";
    const dictionaryGrid = el("div", { class: "tlr-grid" }, [
      field("Dictionary provider", dictProviderSel)
    ]);

    const note = el("p", {
      class: "tlr-note",
      text: "Auto lookup checks Wiktionary, Free Dictionary API, FreeDictionaryAPI, Datamuse (English), Jisho (Japanese), multiple bundled offline dictionaries, and MyMemory / Lingva translation—switching automatically if a word is not found. Choose Offline to keep lookups local."
    });

    drawer.append(head, grid, el("h4", { text: "Typography" }), typographyGrid, el("h4", { text: "Dictionary" }), dictionaryGrid, note);
    return drawer;
  }

  function field(label, control) {
    return el("label", { class: "tlr-field" }, [el("span", { text: label }), control]);
  }
  function range(min, max, val, onInput) {
    const r = el("input", { type: "range", min: String(min), max: String(max), value: String(val) });
    const out = el("span", { class: "tlr-range-val", text: String(val) });
    r.addEventListener("input", () => {
      out.textContent = r.value;
      onInput(r.value);
    });
    return el("span", { class: "tlr-range-wrap" }, [r, out]);
  }
  function checkbox(val, onChange) {
    const c = el("input", { type: "checkbox" });
    c.checked = !!val;
    c.addEventListener("change", () => onChange(c.checked));
    return c;
  }
  function selectFrom(pairs, val, onChange) {
    const s = el("select");
    pairs.forEach(([v, label]) => s.appendChild(el("option", { value: v, text: label })));
    s.value = val;
    s.addEventListener("change", () => onChange(s.value));
    return s;
  }
  function langSelect(val, onChange) {
    return selectFrom(
      TLR.LANGS.map((l) => [l.code, l.name + " (" + l.code + ")"]),
      val,
      onChange
    );
  }

  /* ------------------------------------------------------------------ *
   * Side panel (Subtitles / Saved / Dictionary tabs)
   * ------------------------------------------------------------------ */
  function buildPanel() {
    const tabDefs = [
      ["subtitles", "Subtitles"],
      ["saved", "Saved"],
      ["dictionary", "Dictionary"]
    ];
    const tabs = el("div", { class: "tlr-tabs" });
    tabDefs.forEach(([id, label]) => {
      const t = el("button", {
        class: "tlr-tab" + (id === S.panelTab ? " tlr-tab-on" : ""),
        type: "button",
        dataset: { tab: id },
        text: label
      });
      t.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setPanelTab(id);
      });
      tabs.appendChild(t);
    });
    const collapseBtn = btn("panelCollapse", "Collapse transcript panel", "", () => {
      setPanelCollapsed(!S.panelCollapsed);
    });
    collapseBtn.classList.add("tlr-panel-collapse");
    collapseBtn.innerHTML =
      '<svg class="tlr-collapse-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">' +
        '<path d="M6 14.5 12 8.5l6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>';
    collapseBtn.setAttribute("aria-expanded", "true");
    const head = el("div", { class: "tlr-panel-head" }, [tabs, collapseBtn]);

    const subBody = el("div", { class: "tlr-panel-body", dataset: { body: "subtitles" }, hidden: S.panelTab !== "subtitles" });
    subBody.addEventListener("click", (event) => {
      const row = event.target.closest(".tlr-sub-row");
      if (!row) return;
      event.preventDefault();
      event.stopPropagation();
      const index = Number(row.dataset.i);
      const cue = S.targetCues[index];
      if (event.target.closest(".tlr-sub-star")) savePhraseAt(index);
      else if (cue) {
        seekTo(cueToVideoTime(cue.start));
        if (S.video) safePlay(S.video);
      }
    });
    const savedBody = el("div", { class: "tlr-panel-body", dataset: { body: "saved" }, hidden: S.panelTab !== "saved" });
    const dictBody = el("div", { class: "tlr-panel-body", dataset: { body: "dictionary" }, hidden: S.panelTab !== "dictionary" });

    const dictResult = el("div", { class: "tlr-dict-result" });
    dictBody.append(
      el("p", { class: "tlr-dict-hint", text: "Select a word in the subtitles to see its definition." }),
      dictResult
    );

    const panel = el("div", { class: "tlr-panel", id: "tlr-panel", hidden: true }, [head, subBody, savedBody, dictBody]);
    return panel;
  }

  function syncPanelTabUI() {
    if (!UI.panel) return;
    const active = S.panelTab || "subtitles";
    $$(".tlr-tab", UI.panel).forEach((t) => t.classList.toggle("tlr-tab-on", t.dataset.tab === active));
    $$(".tlr-panel-body", UI.panel).forEach((b) => {
      b.hidden = b.dataset.body !== active;
    });
  }

  function setPanelTab(id) {
    S.panelTab = id;
    if (!UI.panel) return;
    syncPanelTabUI();
    renderPanel();
  }

  function togglePanel(force) {
    if (!UI.panel) return;
    if (!S.youtubeCaptionsEnabled) {
      UI.panel.hidden = true;
      return;
    }
    if (!isVideoPage() || !S.video) {
      S.panelOpen = false;
      UI.panel.hidden = true;
      clearYoutubePanelReservation();
      return;
    }
    const wasOpen = S.panelOpen;
    S.panelOpen = force === undefined ? !S.panelOpen : !!force;
    if (S.panelOpen && !wasOpen) S.panelCollapsed = false;
    UI.panel.hidden = !S.extensionEnabled || !S.panelOpen;
    if (S.panelOpen) setPanelTab(S.panelTab);
    renderControlStates();
    lastLayoutSig = "";
    repositionRoot();
    positionSettingsDrawer();
  }

  function setPanelCollapsed(collapsed) {
    S.panelCollapsed = !!collapsed;
    renderControlStates();
    lastLayoutSig = "";
    repositionRoot();
  }

  function renderPanel() {
    if (!UI.panel || !S.panelOpen) return;
    if (S.panelTab === "subtitles") renderSubtitleList();
    else if (S.panelTab === "saved") renderSavedList();
  }

  function rebuildVocabIndex() {
    const key = (item) => TLR.vocab.keyFor(item.term, item.lang);
    vocabIndex = {
      saved: new Set((S.state.savedItems || []).map(key)),
      study: new Set((S.state.studyItems || []).map(key))
    };
  }

  const isSavedFast = (term, lang) => vocabIndex.saved.has(TLR.vocab.keyFor(term, lang));
  const isStudyFast = (term, lang) => vocabIndex.study.has(TLR.vocab.keyFor(term, lang));

  function renderSubtitleList() {
    const body = $('[data-body="subtitles"]', UI.panel);
    if (!body) return;
    const signature = [
      S.targetCues.length,
      S.targetCues.length ? S.targetCues[S.targetCues.length - 1].text : "",
      S.targetCues.length >= 2 ? S.targetCues[S.targetCues.length - 2].text : "",
      S.nativeCues.length, S.settings.targetLang, S.settings.nativeLang,
      S.nativeTranslationState, S.fallbackTranslationStatus, S.fallbackTranslationSource,
      S.fallbackNativeMap.size, S.captionFullTrack, S.captionLoadError,
      (S.state.savedItems || []).length, (S.state.studyItems || []).length,
      S.settings.highlightSavedWords ? 1 : 0,
      S.siteMode, S.subtitleOffset, S.animeSubItem ? S.animeSubItem.id : "", S.animeSubMatchType,
      S.animeSubTargetIndex
    ].join("|");
    if (signature === listSig && body.querySelector(".tlr-sub-row")) {
      updatePanelActive();
      return;
    }
    listSig = signature;
    const prevScroll = body.scrollTop;
    body.replaceChildren();
    if (isAnimeSite()) {
      body.appendChild(buildAnimePanelBar());
    }
    if (S.captionLoadError) {
      body.appendChild(el("div", {
        class: "tlr-panel-empty",
        text: "Could not load the full caption track: " + S.captionLoadError + ". Showing captions as they appear."
      }));
    }
    if (!S.targetCues.length) {
      const emptyMsg = S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top"
        ? "No saved subtitle matched this episode yet. Visit this episode on anime.nexus first, or open the extension popup to pick one manually."
        : "Loading captions… subtitle lines appear here as they become available.";
      body.appendChild(el("div", { class: "tlr-panel-empty", text: emptyMsg }));
      return;
    }
    const metaText = S.captionFullTrack
      ? "Full transcript · " + S.targetCues.length + " lines" +
        (S.settings.nativeLang !== S.settings.targetLang
          ? " · " + TLR.langName(S.settings.nativeLang) + " translation"
          : "")
      : "Transcript loading · " + S.targetCues.length + " lines available";
    body.appendChild(el("div", { class: "tlr-transcript-meta" }, [
      el("span", { class: "tlr-transcript-meta-text", text: metaText }),
      buildAutoScrollToggle()
    ]));
    if (S.nativeTranslationState === "unavailable") {
      const banner = el("div", { class: "tlr-panel-empty" });
      if (
        S.nativeTranslationError === "no-native-track" &&
        S.fallbackTranslationStatus !== "permission" &&
        S.fallbackTranslationStatus !== "offline"
      ) {
        banner.textContent = "Translating via " + (S.fallbackTranslationSource || "fallback translator") + ".";
      } else if (S.fallbackTranslationStatus === "active" || S.fallbackTranslationStatus === "translating") {
        banner.textContent = S.nativeTranslationError === "no-native-track"
          ? "Translating via " + (S.fallbackTranslationSource || "fallback translator") + "."
          : (/\bHTTP 429\b/.test(S.nativeTranslationError)
              ? "YouTube rate-limited auto-translation (HTTP 429). "
              : "YouTube auto-translation unavailable. ") +
            "Translating via " + (S.fallbackTranslationSource || "fallback translator") + ".";
      } else if (S.fallbackTranslationStatus === "permission") {
        banner.appendChild(document.createTextNode(
          S.nativeTranslationError === "no-native-track"
            ? "Translation needs online access. "
            : (/\bHTTP 429\b/.test(S.nativeTranslationError)
              ? "YouTube rate-limited auto-translation (HTTP 429). "
              : "YouTube auto-translation unavailable. ") +
          "Grant online access in Options to translate captions automatically. "
        ));
        const optBtn = el("button", { class: "tlr-inline-btn", type: "button", text: "Open Options" });
        optBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          chrome.runtime.sendMessage({ type: "tlr:openOptions" });
        });
        banner.appendChild(optBtn);
      } else if (S.fallbackTranslationStatus === "offline") {
        banner.textContent = S.nativeTranslationError === "no-native-track"
          ? "Automatic caption translation is unavailable in Offline mode."
          : (/\bHTTP 429\b/.test(S.nativeTranslationError)
          ? "YouTube rate-limited auto-translation (HTTP 429); "
          : "YouTube auto-translation unavailable; ") + "offline dictionary mode is active.";
      } else if (/HTTP 429\b/.test(S.nativeTranslationError) && S.nativeRateLimitRetryPending) {
        banner.textContent = "YouTube temporarily rate-limited auto-translation (HTTP 429). Retrying YouTube soon and starting fallback translation…";
      } else {
        banner.appendChild(document.createTextNode(
          S.nativeTranslationError === "no-native-track"
            ? "No native caption track was captured; fallback translation is unavailable. "
            : (/\bHTTP 429\b/.test(S.nativeTranslationError)
            ? "YouTube rate-limited auto-translation (HTTP 429), and fallback translation could not reach a translator. "
            : S.nativeTranslationError
              ? "YouTube auto-translation unavailable: " + S.nativeTranslationError + " "
              : "YouTube auto-translation unavailable. ")
        ));
        const retryBtn = el("button", { class: "tlr-inline-btn", type: "button", text: "Retry translation" });
        retryBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          S.fallbackTranslationStatus = "";
          S.fallbackCooldownUntil = 0;
          startFallbackTranslation(Math.max(0, S.activeIndex), true);
        });
        banner.appendChild(retryBtn);
      }
      body.appendChild(banner);
    }
    const lang = S.settings.targetLang;
    const rows = document.createDocumentFragment();
    S.targetCues.forEach((cue, i) => {
      const saved = isSavedFast(cue.text, lang);
      const star = el("button", { class: "tlr-sub-star" + (saved ? " tlr-on" : ""), type: "button", title: "Save / remove phrase", text: ICONS.star });
      const time = el("span", { class: "tlr-sub-time", text: TLR.utils.formatClock(cueToVideoTime(cue.start)) });
      const lines = el("span", { class: "tlr-sub-lines" });
      const textSpan = el("span", {
        class: "tlr-sub-text",
        lang: TLR.langToBcp47(lang),
        dir: lang === "ar" ? "rtl" : "auto"
      });
      appendPanelWords(textSpan, cue.text, lang);
      lines.appendChild(textSpan);
      const nativeCue = nativeForCue(cue, i);
      if (nativeCue) {
        const nativeLang = S.settings.nativeLang;
        lines.appendChild(el("span", {
          class: "tlr-sub-translation",
          text: nativeCue.text,
          lang: TLR.langToBcp47(nativeLang),
          dir: nativeLang === "ar" ? "rtl" : "auto"
        }));
      } else if (S.nativeTranslationState !== "unavailable" || S.fallbackTranslationStatus === "translating" || S.fallbackTranslationStatus === "active") {
        const nativeLang = S.settings.nativeLang;
        lines.appendChild(el("span", {
          class: "tlr-sub-translation",
          text: S.fallbackTranslationStatus === "translating" || S.fallbackTranslationStatus === "active"
            ? "Translating…"
            : "Translating to " + TLR.langName(nativeLang) + "…",
          lang: TLR.langToBcp47(nativeLang),
          dir: nativeLang === "ar" ? "rtl" : "auto"
        }));
      }
      const row = el("div", { class: "tlr-sub-row" + (i === S.activeIndex ? " tlr-sub-row-active" : ""), dataset: { i: String(i) } }, [star, time, lines]);
      rows.appendChild(row);
    });
    body.appendChild(rows);
    if (S.settings.autoScrollSubtitles !== false) {
      const active = $(".tlr-sub-row-active", body);
      if (active) scrollRowIntoView(body, active, true);
    } else {
      // Auto-scroll is off: keep the reader where they were instead of jumping around.
      body.scrollTop = prevScroll;
    }
  }

  function updatePanelActive() {
    if (!S.panelOpen || S.panelTab !== "subtitles" || !UI.panel) return;
    const body = $('[data-body="subtitles"]', UI.panel);
    if (!body) return;
    const prev = $(".tlr-sub-row-active", body);
    if (prev) prev.classList.remove("tlr-sub-row-active");
    const row = $('.tlr-sub-row[data-i="' + S.activeIndex + '"]', body);
    if (row) {
      row.classList.add("tlr-sub-row-active");
      // Centre the live line so the upcoming sentences stay visible below it.
      if (S.settings.autoScrollSubtitles !== false) scrollRowIntoView(body, row, true);
    }
  }

  // Toggle that lets the reader stop the transcript from chasing the current line.
  function buildAutoScrollToggle() {
    const on = S.settings.autoScrollSubtitles !== false;
    const label = () => "Auto-scroll: " + (S.settings.autoScrollSubtitles !== false ? "On" : "Off");
    const btn = el("button", {
      class: "tlr-autoscroll-toggle" + (on ? " tlr-on" : ""),
      type: "button",
      title: on ? "Transcript follows the current line" : "Transcript is fixed while you read",
      text: label()
    });
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const next = S.settings.autoScrollSubtitles === false;
      updateSetting("autoScrollSubtitles", next, true);
      const nowOn = S.settings.autoScrollSubtitles !== false;
      btn.classList.toggle("tlr-on", nowOn);
      btn.title = nowOn ? "Transcript follows the current line" : "Transcript is fixed while you read";
      btn.textContent = label();
      if (nowOn) {
        const body = $('[data-body="subtitles"]', UI.panel);
        const row = body && $(".tlr-sub-row-active", body);
        if (body && row) scrollRowIntoView(body, row, true);
      }
    });
    return btn;
  }

  function scrollRowIntoView(body, row, center) {
    const bodyRect = body.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (center) {
      body.scrollTop += (rowRect.top - bodyRect.top) - (bodyRect.height - rowRect.height) / 2;
    } else if (rowRect.top < bodyRect.top) {
      body.scrollTop -= bodyRect.top - rowRect.top;
    } else if (rowRect.bottom > bodyRect.bottom) {
      body.scrollTop += rowRect.bottom - bodyRect.bottom;
    }
  }

  function renderSavedList() {
    const body = $('[data-body="saved"]', UI.panel);
    if (!body) return;
    body.replaceChildren();
    const items = S.state.savedItems || [];
    if (!items.length) {
      body.appendChild(
        el("div", { class: "tlr-panel-empty", text: "Nothing saved yet. Right-click a word to mark it, press Save on a word, or press R to save the current line." })
      );
      return;
    }
    body.appendChild(el("div", { class: "tlr-panel-empty", text: "Click = hear audio · right-click = jump to the moment" }));
    items.forEach((it) => {
      const isPhrase = /\s/.test(it.term || "");
      const badge = el("span", { class: "tlr-badge" + (isPhrase ? " tlr-badge-p" : ""), text: isPhrase ? ICONS.phrase : ICONS.word });
      const term = el("span", { class: "tlr-saved-term", text: it.term });
      const tr = el("span", { class: "tlr-saved-tr", text: it.translation || "" });
      const row = el("div", { class: "tlr-saved-row", title: "Click to hear · right-click to jump" }, [badge, el("span", { class: "tlr-saved-main" }, [term, tr])]);
      row.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        TLR.speech.speak(it.term, it.lang);
      });
      row.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        jumpToItem(it);
      });
      body.appendChild(row);
    });
  }

  async function savePhraseAt(i) {
    const cue = S.targetCues[i];
    if (!cue) return;
    const lang = S.settings.targetLang;
    if (isSavedFast(cue.text, lang)) {
      await write("remove", cue.text, lang);
      flash(ICONS.star + " Phrase removed");
    } else {
      const nat = nativeForCue(cue, i);
      await write("add", cue.text, lang, buildSavePayload({
        term: cue.text,
        lemma: cue.text,
        context: cue.text,
        contextTranslation: nat ? nat.text : "",
        translation: nat ? nat.text : "",
        startTime: cueToVideoTime(cue.start)
      }));
      flash(ICONS.saved + " Phrase saved");
    }
    renderSubtitles();
    renderSubtitleList();
  }

  function jumpToItem(it) {
    const hasTime = typeof it.startTime === "number";
    const tabUrl = S.tabContext && S.tabContext.pageUrl;
    const sameVideo = it.sourceUrl && (it.sourceUrl === location.href || (tabUrl && it.sourceUrl === tabUrl));
    if (sameVideo && hasTime && S.video) {
      seekTo(it.startTime);
      safePlay(S.video);
      flash(ICONS.jump + " Jumped to that line");
    } else if (it.sourceUrl) {
      const url = safeVideoUrl(it.sourceUrl);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } else if (hasTime && S.video) {
      seekTo(it.startTime);
      safePlay(S.video);
    }
  }

  function safeVideoUrl(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === "https:" &&
        /(^|\.)(?:youtube\.com|anime\.nexus|aniworld\.to)$/i.test(url.hostname)
        ? url.href
        : null;
    } catch (error) {
      return null;
    }
  }

  async function runDictLookup(term, container) {
    if (!term || !container) return;
    const request = {
      term: term,
      container: container,
      targetLang: S.settings.targetLang,
      nativeLang: S.settings.nativeLang
    };
    S.lastDictLookup = request;
    container.replaceChildren();
    container.appendChild(el("div", { class: "tlr-card-loading", text: "Looking up “" + term + "”…" }));
    const lang = request.targetLang;
    const res = await dictLookup(term, lang, false);
    if (
      S.lastDictLookup !== request ||
      S.settings.targetLang !== request.targetLang ||
      S.settings.nativeLang !== request.nativeLang
    ) return;
    renderDictionaryResult(container, res, {
      term,
      lang,
      contextText: currentTargetCue() ? currentTargetCue().text : "",
      withStudy: false
    });
  }

  // Same placeholder filter the website drawer uses, so "0000" and leaked CSS
  // values never reach the card.
  function dictIsPlaceholder(text) {
    if (text === null || text === undefined) return true;
    const t = String(text).trim();
    if (!t) return true;
    if (t === "—") return true;
    if (/\{[^{}]*\}/.test(t)) return true;
    if (/\.[\w-]+\s*\{/.test(t)) return true;
    const hasMeaning = /[1-9A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF]/.test(t);
    return !hasMeaning;
  }

  // Render example text with the looked-up word highlighted (website parity).
  function highlightWordNode(text, word, lang) {
    const span = el("span", { dir: lang === "ar" ? "rtl" : "auto" });
    span.lang = TLR.langToBcp47(lang);
    const source = String(text == null ? "" : text);
    if (!word) {
      span.textContent = source;
      return span;
    }
    const escaped = String(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp("(\\b" + escaped + "\\b)", "gi");
    let lastIndex = 0;
    let match;
    while ((match = regex.exec(source)) !== null) {
      if (match.index > lastIndex) span.appendChild(document.createTextNode(source.slice(lastIndex, match.index)));
      span.appendChild(el("mark", { class: "tlr-highlight", text: match[1] }));
      lastIndex = match.index + match[1].length;
    }
    if (lastIndex < source.length) span.appendChild(document.createTextNode(source.slice(lastIndex)));
    return span;
  }

  // One example row (source sentence + optional native translation + link).
  function buildExampleNode(example, res, lang, term) {
    const ex = typeof example === "string" ? { src: example } : (example || {});
    const item = el("div", { class: "tlr-ex-item" });
    item.appendChild(el("div", { class: "tlr-ex-src" }, [
      highlightWordNode(ex.src || ex.text || "", term, lang)
    ]));
    const tr = ex.tr || ex.translation || "";
    if (tr && !dictIsPlaceholder(tr)) {
      const trNode = el("div", { class: "tlr-ex-tr" });
      trNode.appendChild(document.createTextNode(tr));
      if (ex.translationAuto) trNode.appendChild(el("span", { class: "tlr-card-auto-tag", text: " auto-translated" }));
      item.appendChild(trNode);
    }
    if (ex.url) {
      const link = el("a", { class: "tlr-ex-link", text: "↗" });
      link.href = ex.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      item.appendChild(link);
    }
    return item;
  }

  // External grammar references (same links as the website grammar tab).
  function grammarLinksFor(word, lang, nativeLang) {
    if (!word) return [];
    const enc = encodeURIComponent(word);
    const links = [];
    if (["es", "fr", "it", "pt", "de", "ru"].indexOf(lang) !== -1) {
      links.push({ name: "Conjugation — Reverso", url: "https://conjugator.reverso.net/conjugation-" + lang + "-verb-" + enc + ".html" });
    }
    links.push({ name: "Wiktionary", url: "https://en.wiktionary.org/wiki/" + enc + "#" + TLR.langName(lang) });
    links.push({ name: "Context — Reverso", url: "https://context.reverso.net/translation/" + lang + "-" + nativeLang + "/" + enc });
    return links;
  }

  function renderDictionaryResult(container, res, { term, lang, contextText, withStudy }) {
    container.replaceChildren();
    const grammarDict = (res.grammarNative && res.grammarNative.dict) || null;
    const trGrammar = (s) => (grammarDict && s && grammarDict[s] ? grammarDict[s] : s);
    const headChildren = [el("span", { class: "tlr-card-term", text: res.lemma || term })];
    if (res.formOf && res.formOf.lemma) {
      headChildren.push(el("span", { class: "tlr-card-form", text: "form of " + res.formOf.lemma }));
    }
    if (res.pos) headChildren.push(el("span", { class: "tlr-card-pos", text: trGrammar(res.pos) }));
    if (res.ipa) headChildren.push(el("span", { class: "tlr-card-ipa", text: res.ipa }));
    const head = el("div", { class: "tlr-card-head" }, headChildren);
    const chipSection = (title, items) => {
      const clean = (items || []).filter((s) => s && !dictIsPlaceholder(s));
      if (!clean.length) return null;
      const section = el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: title })
      ]);
      const wrap = el("div", { class: "tlr-card-chips" });
      clean.forEach((s) => wrap.appendChild(el("span", { class: "tlr-card-chip", text: s })));
      section.appendChild(wrap);
      return section;
    };

    /* --- Explaining tab: native translations + definitions + related words --- */
    const explainingPanel = el("div", { class: "tlr-card-panel" });
    const translations = (Array.isArray(res.translations) ? res.translations : [])
      .filter((t) => t && t.text && !dictIsPlaceholder(t.text));
    if (translations.length) {
      const list = el("div", { class: "tlr-card-trans-list" });
      translations.forEach((t) => list.appendChild(el("div", { class: "tlr-card-trans-item", dir: "auto", text: t.text })));
      explainingPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Translations (" + TLR.langName(res.nativeLang || S.settings.nativeLang) + ")" }),
        list
      ]));
    } else {
      const gloss = el("div", { class: "tlr-card-trans", text: res.translation || dictionaryLookupMessage(res) });
      setGlossLanguage(gloss, res);
      explainingPanel.appendChild(gloss);
    }

    const defObjects = (Array.isArray(res.definitions) ? res.definitions : [])
      .map((d) => (typeof d === "string" ? { pos: res.pos || "", text: d, textNative: null, nativeAuto: false, examples: [] } : d))
      .filter((d) => d && (d.textNative || d.text) && !dictIsPlaceholder(d.textNative || d.text));
    if (defObjects.length) {
      const section = el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Definitions" })
      ]);
      defObjects.forEach((def) => {
        const wrap = el("div", { class: "tlr-card-def-wrap" });
        if (def.pos) wrap.appendChild(el("div", { class: "tlr-card-def-pos", text: trGrammar(def.pos) }));
        const isNative = !!def.textNative;
        const defNode = el("div", { class: isNative ? "tlr-card-def-native" : "tlr-card-def", dir: "auto", text: def.textNative || def.text });
        if (isNative) defNode.lang = TLR.langToBcp47(res.nativeLang || S.settings.nativeLang);
        wrap.appendChild(defNode);
        if (isNative && def.nativeAuto) wrap.appendChild(el("span", { class: "tlr-card-auto-tag", text: "auto-translated" }));
        if (def.examples && def.examples.length) {
          const exWrap = el("div", { class: "tlr-card-def-examples" });
          def.examples.forEach((ex) => exWrap.appendChild(buildExampleNode(ex, res, lang, term, true)));
          wrap.appendChild(exWrap);
        }
        section.appendChild(wrap);
      });
      explainingPanel.appendChild(section);
    }
    [
      chipSection("Synonyms", res.synonyms),
      chipSection("Antonyms", res.antonyms),
      chipSection("Related", res.related)
    ].forEach((s) => s && explainingPanel.appendChild(s));

    if (Array.isArray(res.sources) && res.sources.length) {
      const wrap = el("div", { class: "tlr-card-chips" });
      res.sources.forEach((src) => {
        const cls = src.status === "ok" ? "tlr-ok" : src.status === "missing" ? "tlr-missing" : "tlr-error";
        wrap.appendChild(el("span", { class: "tlr-card-chip tlr-card-chip-src " + cls, text: src.name + ": " + src.status }));
      });
      explainingPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Sources" }),
        wrap
      ]));
    }

    /* --- Examples tab: grouped by source --- */
    const examplesPanel = el("div", { class: "tlr-card-panel" });
    const allExamples = (Array.isArray(res.examples) ? res.examples : []).filter((ex) => {
      const src = typeof ex === "string" ? ex : ex && (ex.src || ex.text);
      return src && !dictIsPlaceholder(src);
    });
    const sourceLabels = {
      current: "Current Content",
      saved: "Saved Vocabulary",
      tatoeba: "Tatoeba",
      google: "Google Translate",
      wiktionary: "Dictionary Examples"
    };
    if (allExamples.length) {
      const order = [];
      const bySource = {};
      allExamples.forEach((ex) => {
        const key = (typeof ex === "object" && ex.source) || "wiktionary";
        if (!bySource[key]) {
          bySource[key] = [];
          order.push(key);
        }
        bySource[key].push(ex);
      });
      order.forEach((key) => {
        const section = el("div", { class: "tlr-card-section" }, [
          el("h4", { class: "tlr-card-section-title", text: sourceLabels[key] || "Dictionary Examples" })
        ]);
        bySource[key].forEach((ex) => section.appendChild(buildExampleNode(ex, res, lang, term, false)));
        examplesPanel.appendChild(section);
      });
    } else if (contextText) {
      examplesPanel.appendChild(buildExampleNode({ src: contextText, tr: "" }, res, lang, term, false));
    } else {
      examplesPanel.appendChild(el("p", { class: "tlr-card-empty", text: "No examples available for this word." }));
    }

    /* --- Grammar tab: part of speech, inflections, usage, pronunciation --- */
    const grammarPanel = el("div", { class: "tlr-card-panel" });
    const posList = [];
    (Array.isArray(res.groups) ? res.groups : []).forEach((g) => {
      if (g && g.pos && posList.indexOf(g.pos) === -1) posList.push(g.pos);
    });
    if (!posList.length && res.pos) posList.push(res.pos);
    const grammarTags = (res.grammarTags || []).filter(Boolean);
    const usageNotes = (res.usageNotes || []).filter(Boolean);
    const forms = (res.forms || []).filter((f) => f && f.word);
    const lemma = res.lemma || "";
    const baseForm = lemma && TLR.utils.normalizeTerm(lemma) !== TLR.utils.normalizeTerm(term) ? lemma : "";
    const hasGrammar = posList.length || grammarTags.length || usageNotes.length || forms.length ||
      res.ipa || res.formOf || baseForm;
    if (!hasGrammar) {
      grammarPanel.appendChild(el("p", { class: "tlr-card-empty", text: "No grammar data available for this word." }));
    }
    const posSection = chipSection("Part of Speech", posList.map(trGrammar));
    if (posSection) grammarPanel.appendChild(posSection);
    const tagSection = chipSection("Grammatical Info", grammarTags.map(trGrammar));
    if (tagSection) grammarPanel.appendChild(tagSection);
    if (usageNotes.length) {
      const section = el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Usage" })
      ]);
      usageNotes.forEach((n) => section.appendChild(el("div", { class: "tlr-card-trans-item", dir: "auto", text: trGrammar(n) })));
      grammarPanel.appendChild(section);
    }
    if (forms.length) {
      const list = el("div", { class: "tlr-card-trans-list" });
      forms.forEach((f) => {
        const item = el("div", { class: "tlr-card-trans-item", dir: "auto" });
        item.appendChild(el("span", { class: "tlr-card-form-word", text: f.word }));
        if (f.tags && f.tags.length) {
          item.appendChild(el("span", { class: "tlr-card-muted", text: "  " + f.tags.map(trGrammar).join(", ") }));
        }
        list.appendChild(item);
      });
      grammarPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Inflections" }),
        list
      ]));
    }
    if (res.ipa) {
      grammarPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Pronunciation" }),
        el("div", { class: "tlr-card-trans-item", dir: "ltr", text: res.ipa })
      ]));
    }
    if (res.formOf && res.formOf.lemma) {
      grammarPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Word Form" }),
        el("div", {
          class: "tlr-card-trans-item",
          dir: "auto",
          text: "“" + term + "” is an inflected form of " + res.formOf.lemma +
            (res.formOf.description ? " — " + trGrammar(res.formOf.description) : "") + "."
        })
      ]));
    } else if (baseForm) {
      grammarPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Word Form" }),
        el("div", { class: "tlr-card-trans-item", dir: "auto", text: "Base form: " + baseForm })
      ]));
    }
    const links = grammarLinksFor(term, lang, res.nativeLang || S.settings.nativeLang);
    if (links.length) {
      const wrap = el("div", { class: "tlr-card-chips" });
      links.forEach((l) => {
        const a = el("a", { class: "tlr-card-chip tlr-card-link", text: l.name });
        a.href = l.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        wrap.appendChild(a);
      });
      grammarPanel.appendChild(el("div", { class: "tlr-card-section" }, [
        el("h4", { class: "tlr-card-section-title", text: "Grammar Reference" }),
        wrap
      ]));
    }

    const actions = el("div", { class: "tlr-card-actions" });
    const speak = el("button", {
      class: "tlr-card-btn",
      type: "button",
      title: "Pronounce",
      text: ICONS.speak + " Listen"
    });
    speak.addEventListener("click", () => TLR.speech.speak(res.lemma || term, lang));
    const save = el("button", { class: "tlr-card-btn tlr-primary", type: "button" });
    const study = withStudy ? el("button", {
      class: "tlr-card-btn tlr-study-btn",
      type: "button",
      title: "Save as a study word and highlight it in orange on the subtitles"
    }) : null;
    const syncButtons = () => {
      const saved = isSavedFast(term, lang);
      const studying = isStudyFast(term, lang);
      save.textContent = saved ? ICONS.saved + " Saved" : ICONS.save + " Save word";
      save.classList.toggle("tlr-saved-btn", saved);
      if (study) {
        study.textContent = studying ? ICONS.study + " Studying" : ICONS.study + " Study word";
        study.classList.toggle("tlr-on", studying);
      }
    };
    if (container === UI.card) S.refreshCardButtons = syncButtons;
    syncButtons();
    const currentCue = currentTargetCue();
    const vocabPayload = () => buildSavePayload({
      translation: res.translation || "",
      pos: res.pos || "",
      lemma: res.lemma || TLR.utils.normalizeTerm(term),
      context: contextText || "",
      startTime: currentCue ? currentCue.start : undefined
    });

    save.addEventListener("click", async () => {
      const saved = isSavedFast(term, lang);
      if (saved) {
        await write("remove", term, lang);
        save.textContent = ICONS.save + " Save word";
        save.classList.remove("tlr-saved-btn");
      } else {
        if (isStudyFast(term, lang)) {
          await write("removeStudy", term, lang);
          if (study) {
            study.textContent = ICONS.study + " Study word";
            study.classList.remove("tlr-on");
          }
        }
        await write("add", term, lang, vocabPayload());
        save.textContent = ICONS.saved + " Saved";
        save.classList.add("tlr-saved-btn");
      }
      renderSubtitles();
      renderSavedList();
      renderSubtitleList();
    });

    if (study) {
      study.addEventListener("click", async () => {
        const studying = isStudyFast(term, lang);
        if (studying) {
          await write("removeStudy", term, lang);
          study.textContent = ICONS.study + " Study word";
          study.classList.remove("tlr-on");
          flash(ICONS.study + " “" + (res.lemma || term) + "” removed from study words");
        } else {
          if (isSavedFast(term, lang)) {
            await write("remove", term, lang);
            save.textContent = ICONS.save + " Save word";
            save.classList.remove("tlr-saved-btn");
          }
          await write("addStudy", term, lang, vocabPayload());
          study.textContent = ICONS.study + " Studying";
          study.classList.add("tlr-on");
          flash(ICONS.study + " “" + (res.lemma || term) + "” marked as a study word (orange)");
        }
        renderSubtitles();
        renderSavedList();
      });
    }

    actions.append(speak, save);
    if (study) actions.appendChild(study);

    // Tabs: Explaining / Examples / Grammar (same three tabs as the website drawer).
    const cardTabs = [
      { id: "explaining", label: "Explaining", icon: "📖", body: explainingPanel },
      { id: "examples", label: "Examples", icon: "💬", body: examplesPanel },
      { id: "grammar", label: "Grammar", icon: "📝", body: grammarPanel }
    ];
    const tabBar = el("div", { class: "tlr-card-tabs", role: "tablist" });
    const tabBody = el("div", { class: "tlr-card-tabbody" });
    const applyTab = (id) => {
      S.dictTab = id;
      Array.from(tabBar.children).forEach((btn) => {
        btn.classList.toggle("tlr-tab-on", btn.dataset.tab === id);
      });
      cardTabs.forEach((tab) => {
        tab.body.hidden = tab.id !== id;
      });
    };
    cardTabs.forEach((tab) => {
      const btn = el("button", { class: "tlr-card-tab", type: "button", role: "tab", dataset: { tab: tab.id } });
      btn.appendChild(el("span", { class: "tlr-card-tab-icon", text: tab.icon }));
      btn.appendChild(el("span", { class: "tlr-card-tab-label", text: tab.label }));
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        applyTab(tab.id);
      });
      tabBar.appendChild(btn);
      tabBody.appendChild(tab.body);
    });
    applyTab(S.dictTab || "explaining");

    container.append(head, tabBar, tabBody, actions);
    const glossNote = glossLanguageNote(res);
    if (glossNote) container.appendChild(glossNote);
    container.appendChild(dictionarySource(res));
  }

  // Re-render any visible dictionary content (panel result + floating word card)
  // so its gloss follows the native language chosen in settings.
  function refreshDictionaryLanguage() {
    if (S.extensionEnabled && S.panelOpen && S.panelTab === "dictionary" && UI.panel && S.lastDictLookup) {
      const container = $(".tlr-dict-result", UI.panel) || S.lastDictLookup.container;
      if (container && container.isConnected) runDictLookup(S.lastDictLookup.term, container);
    }
    const req = S.cardRequest;
    if (req && UI.card && !UI.card.hidden) {
      openCard(req.term, req.lang, req.contextText, req.anchorEl, req.persistent);
    }
  }

  function safeSourceUrl(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === "https:" ? url.href : null;
    } catch (error) {
      return null;
    }
  }

  function dictionarySource(result) {
    const translated = result && result.translationSource
      ? " · translated to " + TLR.langName(result.nativeLang) + " by " + result.translationSource
      : result && result.nativeTranslationUnavailable && result.nativeLang !== "en"
        ? " · English gloss"
        : "";
    const tried = result && Array.isArray(result.triedSources) ? result.triedSources : [];
    const fallbackNote = tried.length > 1 && result && result.source && result.source !== "none"
      ? " (fallback)"
      : "";
    const title = tried.length ? "Sources checked: " + tried.join(" -> ") : "";
    const validSourceUrl = result && result.sourceUrl ? safeSourceUrl(result.sourceUrl) : null;
    if (validSourceUrl && result && result.source && result.source !== "none") {
      const link = el("a", {
        class: "tlr-card-src",
        text: "source: " + result.source + fallbackNote + translated
      });
      if (title) link.title = title;
      link.href = validSourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    }
    const source = result && result.lookupError && (!result.source || result.source === "none")
      ? result.lookupError === "not-found"
        ? "No entry in available sources"
        : "Online dictionary source unavailable"
      : result && result.source && result.source !== "none"
        ? "source: " + result.source + fallbackNote
        : "No dictionary entry source found";
    const node = el("div", { class: "tlr-card-src", text: source + translated });
    if (title) node.title = title;
    return node;
  }

  function dictionaryLookupMessage(result) {
    const messages = {
      permission: "Dictionary source permission is missing. Open Options and re-enable online sources.",
      "not-found": "No entry was found in the available dictionary sources.",
      "rate-limited": "Online dictionary sources are rate-limiting requests. Try again later.",
      timeout: "Online dictionary lookup timed out. Check your connection and try again.",
      network: "Online dictionary sources could not be reached. Check your connection and permissions.",
      "custom-unavailable": "The custom dictionary did not return a result."
    };
    const code = result && result.lookupError;
    if (messages[code]) return messages[code];
    if (code && /^http-\d+$/.test(code)) {
      return "Dictionary source request failed (HTTP " + code.slice(5) + ").";
    }
    return "(no dictionary entry found online or offline)";
  }

  function setGlossLanguage(node, result) {
    const lang = (result && result.translationLanguage) || S.settings.nativeLang || "en";
    node.lang = TLR.langToBcp47(lang);
    node.dir = lang === "ar" ? "rtl" : "auto";
  }

  function glossLanguageNote(result) {
    if (!result || !result.nativeTranslationUnavailable || result.nativeLang === "en") return null;
    return el("div", {
      class: "tlr-gloss-note",
      text: "English gloss shown; translation to " + TLR.langName(result.nativeLang) + " is unavailable."
    });
  }

  /* ------------------------------------------------------------------ *
   * Video detection
   * ------------------------------------------------------------------ */
  function findAllVideos() {
    const found = [];
    const seen = new Set();
    const visit = (root) => {
      if (!root || !root.querySelectorAll) return;
      root.querySelectorAll("video").forEach((v) => {
        if (!seen.has(v)) {
          seen.add(v);
          found.push(v);
        }
      });
      root.querySelectorAll("*").forEach((node) => {
        if (node && node.shadowRoot) visit(node.shadowRoot);
      });
    };
    visit(document);
    return found;
  }

  function scanForVideos() {
    if (!isVideoPage()) {
      clearYoutubePanelReservation();
      stopVideoObservation();
      stopLoop();
      S.video = null;
      S.panelOpen = false;
      renderAll();
      return;
    }
    const vids = findAllVideos();
    if (!vids.length) {
      clearYoutubePanelReservation();
      stopVideoObservation();
      stopLoop();
      S.video = null;
      S.panelOpen = false;
      renderAll();
      return;
    }
    let best = vids[0];
    let bestArea = 0;
    vids.forEach((v, i) => {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
        S.videoIndex = i;
      }
    });
    attachVideo(best);
  }

  function observeDom() {
    let lastCheckedHref = location.href;
    const run = TLR.utils.throttle(() => {
      if (!isYouTubeHost && location.href !== lastCheckedHref) {
        lastCheckedHref = location.href;
        onNavigate();
      }
      ensurePlayerControls();
      if (!S.video || !S.video.isConnected) scanForVideos();
      else if (isYouTubeHost && !S.youtubeCaptionsEnabled && !S.youtubeCaptionsUserDisabled) ensureYoutubeCaptions();
      if (isYouTubeHost && S.panelOpen && S.extensionEnabled && S.youtubeCaptionsEnabled &&
          UI.panel && !UI.panel.hidden && !document.fullscreenElement && window.innerWidth > 640 &&
          !UI.panel.classList.contains("tlr-panel-docked")) {
        queueReposition();
      }
      if (isAnimeNexusHost) {
        if (isTopFrame) publishAnimeSiteContext("anime.nexus");
        if (S.video) scanAnimeNexusVideoTracks(S.video);
      } else if (S.siteMode === "aniworld-top") {
        publishAnimeSiteContext("aniworld");
      }
    }, 500);
    const mo = new MutationObserver(run);
    const attach = () => {
      mo.disconnect();
      const target = document.querySelector("#movie_player") || document.querySelector("ytd-app") || document.body;
      if (target) mo.observe(target, { childList: true, subtree: true });
    };
    attach();
    document.addEventListener("yt-navigate-finish", attach);
    if (!isYouTubeHost) {
      setInterval(() => {
        if (location.href !== lastCheckedHref) {
          lastCheckedHref = location.href;
          onNavigate();
        }
      }, 900);
    }
  }

  // YouTube and anime.nexus are single-page apps: reset subtitle state whenever the URL changes.
  function watchNavigation() {
    let lastHref = location.href;
    const go = () => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        onNavigate();
      }
    };
    document.addEventListener("yt-navigate-finish", go);
    window.addEventListener("popstate", go);
    window.addEventListener("hashchange", go);
  }

  function onNavigate() {
    clearYoutubePanelReservation();
    lastLayoutSig = "";
    resetCaptionState({ clearCues: true });
    S.revealed = false;
    S.liveYt = null;
    S.captionState = "loading";
    S.youtubeHasTracks = null;
    S.youtubeCaptionsUserDisabled = isYouTubeHost && !!S.settings.youtubeCaptionsDisabled;
    S.youtubeCaptionsEnabled = !S.youtubeCaptionsUserDisabled;
    S.animeCapturedTracks = [];
    S.animeFetchedTrackUrls.clear();
    S.animeSavedStatus = { saved: false, title: "", season: 1, episode: 1, trackCount: 0 };
    S.animeSubItem = null;
    S.animeSubMatchType = "";
    S.animeSubTargetIndex = -1;
    S.animeLastSavedSig = "";
    clearTimeout(S.animeSaveTimer);
    clearTimeout(S.hoverResumeTimer);
    S.hoverPauseWasPlaying = false;
    closeCard();
    if (isAnimeNexusHost) {
      if (isTopFrame) publishAnimeSiteContext("anime.nexus");
      pullAnimeNexusBridgeSubs();
    } else if (S.siteMode === "aniworld-top") {
      publishAnimeSiteContext("aniworld");
      triggerAutoFetchIfUnmatched();
    }
    if (isVideoPage()) {
      S.panelOpen = S.extensionEnabled && S.youtubeCaptionsEnabled && isYouTubeHost;
      scanForVideos();
    } else {
      S.panelOpen = false;
      renderAll();
    }
  }

  async function attachVideo(video) {
    if (!video) return;
    if (S.video === video) {
      if (isYouTubeHost && S.youtubeCaptionsUserDisabled) {
        ensureYoutubeCaptionsDisabled();
        renderAll();
        return;
      }
      ensureYoutubeCaptions();
      await gatherCues(video);
      return;
    }
    clearTimeout(S.hoverResumeTimer);
    S.hoverPauseWasPlaying = false;
    stopVideoObservation();
    S.videoAbort = new AbortController();
    resetCaptionState({ clearCues: true });
    S.video = video;
    S.panelOpen = S.extensionEnabled && S.youtubeCaptionsEnabled && isYouTubeHost;
    S.activeIndex = -1;
    S.pausedCueIndex = -1;
    ensurePlayerControls();
    const rate = S.settings.playbackRate;
    if (rate && rate !== 1) {
      try {
        video.playbackRate = rate;
      } catch (e) {
        /* ignore */
      }
    }
    const listenerOptions = { signal: S.videoAbort.signal };
    video.addEventListener("timeupdate", () => {
      syncActiveCue();
      onTimeUpdate();
    }, listenerOptions);
    video.addEventListener("play", () => {
      startLoop();
      renderControlStates();
    }, listenerOptions);
    video.addEventListener("pause", () => {
      stopLoop();
      syncActiveCue();
      renderControlStates();
    }, listenerOptions);
    video.addEventListener("seeked", syncActiveCue, listenerOptions);
    video.addEventListener("loadedmetadata", () => {
      if (isYouTubeHost && S.youtubeCaptionsUserDisabled) {
        ensureYoutubeCaptionsDisabled();
        return;
      }
      ensureYoutubeCaptions();
      gatherCues(video);
    }, listenerOptions);
    if (video.textTracks && typeof video.textTracks.addEventListener === "function") {
      video.textTracks.addEventListener("addtrack", () => {
        if (isAnimeNexusHost || S.siteMode === "anime.nexus-frame") {
          scanAnimeNexusVideoTracks(video);
        } else if (S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top") {
          // A player subtitle track can be attached after the video metadata loads; adopt it
          // as soon as it appears so the shown lines follow the audio.
          if (applyPlayerOwnSubtitles(video) && !playerOwnSubsNotified) {
            playerOwnSubsNotified = true;
            showToast(ICONS.saved + " Using the player's own subtitle track");
          }
        }
      }, listenerOptions);
    }
    video.addEventListener("ratechange", () => {
      const sel = UI.controls && $(".tlr-speed", UI.controls);
      if (sel) sel.value = String(video.playbackRate);
    }, listenerOptions);
    if (typeof ResizeObserver !== "undefined") {
      videoResizeObserver = new ResizeObserver(queueReposition);
      videoResizeObserver.observe(video);
    }
    if (isYouTubeHost && S.youtubeCaptionsUserDisabled) {
      ensureYoutubeCaptionsDisabled();
      renderAll();
      return;
    }
    ensureYoutubeCaptions();
    startYouTubeScrape();
    await gatherCues(video);
  }

  function stopVideoObservation() {
    if (S.videoAbort) {
      S.videoAbort.abort();
      S.videoAbort = null;
    }
    if (videoResizeObserver) {
      videoResizeObserver.disconnect();
      videoResizeObserver = null;
    }
  }

  // Turn YouTube's own captions on (hidden visually by CSS) so the extension can mirror
  // them in a single overlay. Also records whether the video has any caption tracks at all.
  async function ensureYoutubeCaptions() {
    if (!/youtube\.com$/.test(location.hostname)) return;
    if (S.settings.extensionEnabled === false || !S.extensionEnabled) return;
    if (S.youtubeCaptionsUserDisabled) return;
    if (S.captionEnablePromise) return S.captionEnablePromise;
    clearTimeout(S.captionEnableTimer);
    S.captionEnableTimer = null;
    S.captionEnablePromise = requestPageBridge("enableCaptions", {
      targetLanguage: S.settings.targetLang
    }).then((info) => {
      if (S.youtubeCaptionsUserDisabled) return;
      const button = document.querySelector(".ytp-subtitles-button");
      const enabled = (info && info.pressed === true) || (!!button && button.getAttribute("aria-pressed") === "true");
      if (info && Array.isArray(info.tracks)) {
        if (info.tracks.length > 0) {
          S.youtubeHasTracks = true;
        } else if (info.hasResponse === true && S.youtubeHasTracks !== true) {
          S.youtubeHasTracks = false;
        }
      }
      if (enabled) {
        S.youtubeCaptionsEnabled = true;
        S.captionEnableAttempts = 0;
        syncCaptionVisibility();
        renderAll();
        if (S.video && S.extensionEnabled && !S.captionFullTrack) {
          startYouTubeScrape();
          if (!S.captionRetryTimer && (!S.captionRequest || S.captionRequest.empty)) {
            gatherCues(S.video);
          }
        }
        return;
      }
      queueCaptionEnableRetry();
    }).catch(() => {
      queueCaptionEnableRetry();
    }).finally(() => {
      S.captionEnablePromise = null;
    });
    return S.captionEnablePromise;
  }

  function queueCaptionEnableRetry() {
    if (
      S.captionEnableTimer ||
      S.youtubeCaptionsUserDisabled ||
      !S.extensionEnabled ||
      !S.video ||
      S.captionEnableAttempts >= 40
    ) return;
    S.captionEnableAttempts++;
    S.captionEnableTimer = setTimeout(() => {
      S.captionEnableTimer = null;
      ensureYoutubeCaptions();
    }, 350);
  }

  async function ensureYoutubeCaptionsDisabled() {
    if (!isYouTubeHost || !S.extensionEnabled || !S.youtubeCaptionsUserDisabled) return;
    clearTimeout(S.captionDisableTimer);
    S.captionDisableTimer = null;
    try {
      const info = await requestPageBridge("disableCaptions", {});
      if (!S.youtubeCaptionsUserDisabled) return;
      if (info && info.hasButton && !info.pressed) {
        S.captionDisableAttempts = 0;
        return;
      }
    } catch (e) { /* retry briefly below */ }
    if (S.youtubeCaptionsUserDisabled && S.video && S.captionDisableAttempts < 12) {
      S.captionDisableAttempts++;
      S.captionDisableTimer = setTimeout(() => {
        S.captionDisableTimer = null;
        ensureYoutubeCaptionsDisabled();
      }, 350);
    }
  }

  async function loadYouTubeCaptionCues(video) {
    const pageUrl = location.href;
    const targetLanguage = S.settings.targetLang;
    const nativeLanguage = S.settings.nativeLang;
    let request = S.captionRequest;
    if (
      !request ||
      request.video !== video ||
      request.pageUrl !== pageUrl ||
      request.targetLanguage !== targetLanguage ||
      request.nativeLanguage !== nativeLanguage ||
      (request.empty && Date.now() >= request.retryAfter)
    ) {
      request = {
        video,
        pageUrl,
        targetLanguage,
        nativeLanguage,
        empty: false,
        retryAfter: 0,
        promise: null
      };
      request.promise = requestPageBridge("getCaptions", { targetLanguage, nativeLanguage }).then((captions) => {
        const hasTarget = captions && Array.isArray(captions.target) && captions.target.length;
        // YouTube's built-in auto-translation of the target track (tlang) is often
        // mistimed or misworded, so it is not trusted as the native line: treat it as
        // "no native track" and let Talal Reactor translate the exact shown line itself.
        // A genuine human subtitle track in the native language is still used as-is.
        const nativeTranslated = !!(captions && captions.nativeTranslated);
        const hasNative = captions && Array.isArray(captions.native) && captions.native.length && !nativeTranslated;
        S.nativeTranslationError = hasNative
          ? ""
          : nativeTranslated
            ? "no-native-track"
            : String(captions && captions.nativeError || "").slice(0, 180);
        request.empty = !hasTarget || (nativeLanguage !== targetLanguage && !hasNative && !nativeTranslated);
        request.retryAfter = Date.now() + (/\bHTTP 429\b/.test(S.nativeTranslationError) ? 60000 : 1500);
        return captions;
      });
      S.captionRequest = request;
    }
    try {
      return await request.promise;
    } catch (error) {
      if (S.captionRequest === request) S.captionRequest = null;
      throw error;
    }
  }

  function clearCaptionRetry() {
    clearTimeout(S.captionRetryTimer);
    S.captionRetryTimer = null;
    S.nativeRateLimitRetryPending = false;
  }

  function resetCaptionState({ clearCues = false } = {}) {
    clearCaptionRetry();
    clearTimeout(S.captionEnableTimer);
    S.captionEnableTimer = null;
    clearTimeout(S.captionDisableTimer);
    S.captionDisableTimer = null;
    S.captionDisableAttempts = 0;
    clearTimeout(ytCaptionCapturedTimer);
    ytCaptionCapturedTimer = null;
    ytCaptionCapturedLastAt = 0;
    S.captionEnableAttempts = 0;
    S.captionRequest = null;
    S.captionLoadError = "";
    S.captionFullTrack = false;
    S.nativeTranslationState = "loading";
    S.nativeTranslationError = "";
    S.nativeRateLimitRetryAttempted = false;
    clearTimeout(S.fallbackRetryTimer);
    S.fallbackRetryTimer = null;
    S.fallbackRetryCount = 0;
    S.fallbackCooldownUntil = 0;
    S.fallbackNativeMap.clear();
    S.fallbackTranslating.clear();
    S.fallbackTranslationStatus = "";
    S.fallbackTranslationSource = "";
    S.fallbackQueueRunId++;
    S.fallbackQueueRunning = false;
    S.animeReferenceCues = [];
    S.animeReferenceVideo = null;
    gatherCues._tries = 0;
    S.loopCue = -1;
    if (clearCues) {
      S.targetCues = [];
      S.nativeCues = [];
      S.activeIndex = -1;
      S.pausedCueIndex = -1;
    }
  }

  function queueCaptionRetry(video, delay, rateLimitRetry) {
    if (S.captionRetryTimer) return;
    if (rateLimitRetry) S.nativeRateLimitRetryPending = true;
    S.captionRetryTimer = setTimeout(() => {
      S.captionRetryTimer = null;
      if (rateLimitRetry) {
        S.nativeRateLimitRetryPending = false;
        S.nativeRateLimitRetryAttempted = true;
      }
      const needsNative = S.settings.nativeLang !== S.settings.targetLang && !S.nativeCues.length;
      if (S.video === video && S.extensionEnabled && (!S.captionFullTrack || needsNative)) {
        if (rateLimitRetry) {
          S.nativeTranslationState = "loading";
          S.nativeTranslationError = "";
          renderAll();
        }
        gatherCues(video);
      }
    }, delay);
  }

  /* ------------------------------------------------------------------ *
   * Anime cross-site subtitle extraction & sync (anime.nexus -> aniworld.to)
   * ------------------------------------------------------------------ */
  function readNextDataHints() {
    const hints = { altTitles: [], season: null, episode: null, h1: "" };
    try {
      const elNode = document.getElementById("__NEXT_DATA__");
      if (!elNode || !elNode.textContent) return hints;
      const json = JSON.parse(elNode.textContent);
      const seen = new Set();
      const visit = (obj, depth) => {
        if (!obj || typeof obj !== "object" || depth > 6 || seen.has(obj)) return;
        seen.add(obj);
        if (Array.isArray(obj)) {
          for (let i = 0; i < Math.min(obj.length, 20); i++) visit(obj[i], depth + 1);
          return;
        }
        ["english", "romaji", "native", "title", "animeTitle", "seriesTitle", "name"].forEach((k) => {
          const val = obj[k];
          if (typeof val === "string" && val.trim() && val.length < 160) {
            hints.altTitles.push(val.trim());
            if (!hints.h1 && (k === "animeTitle" || k === "seriesTitle" || k === "english")) hints.h1 = val.trim();
          } else if (val && typeof val === "object") {
            ["english", "romaji", "userPreferred", "native"].forEach((subKey) => {
              if (typeof val[subKey] === "string" && val[subKey].trim()) {
                hints.altTitles.push(val[subKey].trim());
                if (!hints.h1 && subKey === "english") hints.h1 = val[subKey].trim();
              }
            });
          }
        });
        if (hints.episode === null) {
          const epVal = obj.episodeNumber ?? obj.episode ?? obj.ep;
          if (typeof epVal === "number" && epVal > 0 && epVal < 5000) hints.episode = epVal;
        }
        if (hints.season === null) {
          const sVal = obj.seasonNumber ?? obj.season;
          if (typeof sVal === "number" && sVal >= 0 && sVal < 200) hints.season = sVal;
        }
        Object.keys(obj).slice(0, 30).forEach((k) => visit(obj[k], depth + 1));
      };
      visit(json && json.props && json.props.pageProps ? json.props.pageProps : json, 0);
    } catch (e) { /* ignore malformed __NEXT_DATA__ */ }
    return hints;
  }

  function extractCurrentAnimeMetadata(site) {
    const ogEl = $('meta[property="og:title"]');
    const ogTitle = ogEl ? ogEl.getAttribute("content") || "" : "";
    const altTitles = [];
    let seriesTitle = "";
    let h1Text = "";
    let season = null;
    let episode = null;

    if (site === "aniworld") {
      const h1Node = $(".series-title h1 span") || $(".series-title h1") || $(".hosterSiteTitle h1") || $("h1");
      h1Text = h1Node ? (h1Node.textContent || "").trim() : "";
      seriesTitle = h1Text;
      $$(".series-title small, [data-original-title], .episodeGermanTitle, .episodeEnglishTitle, .hosterSiteTitle h2, h2").forEach((n) => {
        const t = (n.getAttribute("data-original-title") || n.textContent || "").trim();
        if (t && t.length < 160) altTitles.push(t);
      });
    } else {
      const nextHints = readNextDataHints();
      const animeLink = $('a[href*="/anime/"], a[href*="/series/"]');
      const linkText = animeLink ? (animeLink.textContent || "").trim() : "";
      const h1Node = $("h1") || $('[class*="title" i] h1') || $('[class*="anime" i] h2');
      h1Text = (h1Node ? (h1Node.textContent || "").trim() : "") || nextHints.h1;
      seriesTitle = nextHints.h1 || (linkText && linkText.length < 160 ? linkText : "");
      if (linkText && linkText.length < 160) altTitles.push(linkText);
      altTitles.push(...nextHints.altTitles);
      $$('[data-english-title], [data-romaji-title], .alt-title, .synonyms, h2').forEach((n) => {
        const t = (n.getAttribute("data-english-title") || n.getAttribute("data-romaji-title") || n.textContent || "").trim();
        if (t && t.length < 160) altTitles.push(t);
      });
      if (nextHints.season !== null) season = nextHints.season;
      if (nextHints.episode !== null) episode = nextHints.episode;
      if (episode === null) {
        const epNode = $('[class*="episode" i].active, [aria-current="page"], .ep-active');
        const epText = epNode ? (epNode.textContent || "").trim() : "";
        const m = epText.match(/^(?:ep\.?|episode)?\s*(\d+)$/i);
        if (m) episode = parseInt(m[1], 10);
      }
    }

    return TLR.anime.parseEpisodeMetadata({
      url: location.href,
      title: document.title || "",
      ogTitle,
      seriesTitle,
      h1: h1Text,
      altTitles,
      season,
      episode
    });
  }

  let lastPublishedCtxSig = "";
  function publishAnimeSiteContext(site) {
    if (!isTopFrame) return;
    const meta = extractCurrentAnimeMetadata(site);
    const sig = JSON.stringify([site, location.href, meta.normalizedTitle, meta.season, meta.episode, meta.title]);
    if (sig === lastPublishedCtxSig) return;
    lastPublishedCtxSig = sig;
    S.tabContext = Object.assign({ site, pageUrl: location.href }, meta);
    chrome.runtime.sendMessage({
      type: "tlr:setTabContext",
      site,
      pageUrl: location.href,
      context: S.tabContext
    }).catch(() => {});
  }

  async function scanPerformanceAnimeResources() {
    try {
      if (!window.performance || typeof window.performance.getEntriesByType !== "function") return;
      const entries = window.performance.getEntriesByType("resource") || [];
      for (const entry of entries) {
        const src = entry && entry.name;
        if (!src || S.animeFetchedTrackUrls.has(src)) continue;
        if (!/\.(?:vtt|srt|ass|ssa)(?:$|[?#])/i.test(src)) continue;
        S.animeFetchedTrackUrls.add(src);
        try {
          let text = "";
          try {
            const res = await fetch(src);
            if (res.ok) text = await res.text();
          } catch (e) {
            if (isAnimeNexusHost) {
              const bridged = await requestPageBridge("fetchTextInPage", { url: src });
              text = bridged && bridged.text ? bridged.text : "";
            }
          }
          if (text) {
            const fmt = /\.(?:ass|ssa)(?:$|[?#])/i.test(src) ? "ass" : /\.srt(?:$|[?#])/i.test(src) ? "srt" : "vtt";
            addAnimeCapturedTrack({
              url: src,
              format: fmt,
              text,
              lang: TLR.anime.detectLangFromHint(src),
              label: ""
            });
          }
        } catch (e) { /* ignore individual resource fetch failure */ }
      }
    } catch (e) { /* ignore performance API errors */ }
  }

  async function pullAnimeNexusBridgeSubs() {
    if (isAnimeNexusHost) {
      try {
        const list = await requestPageBridge("getAnimeSubs", {});
        if (Array.isArray(list)) list.forEach(addAnimeCapturedTrack);
      } catch (e) { /* bridge may not have captured any subs yet */ }
    }
    await scanPerformanceAnimeResources();
  }

  function addAnimeCapturedTrack(track) {
    if (!track || !track.text) return;
    const raw = String(track.text).replace(/^\uFEFF/, "").trim();
    const cues = TLR.subs.parse(raw);
    if (!cues.length) return;
    const duplicate = S.animeCapturedTracks.find((t) => t.text === raw);
    if (duplicate) {
      if (!duplicate.lang && track.lang) duplicate.lang = TLR.anime.detectLangFromHint(track.lang) || track.lang;
      if (!duplicate.label && track.label) duplicate.label = track.label;
      return;
    }
    const lang = TLR.anime.detectLangFromHint(track.lang || track.label || track.url || "") || "";
    const fmt = track.format === "srt" ? "srt"
      : (track.format === "ass" || /^\[Script Info\]/im.test(raw) || /^Dialogue:\s*\d+,/im.test(raw)) ? "ass"
      : "vtt";
    S.animeCapturedTracks.push({
      url: String(track.url || ""),
      format: fmt,
      text: raw,
      lang,
      label: String(track.label || "").trim(),
      cueCount: cues.length
    });
    updateAnimeSaveButtonUI();
    scheduleAutoSaveAnimeSubs();
    if (S.video && S.extensionEnabled) {
      applyCapturedAnimeTracksToPlayer();
    }
  }

  async function scanAnimeNexusVideoTracks(video) {
    if (!video || (!isAnimeNexusHost && S.siteMode !== "anime.nexus-frame")) return;
    const trackEls = $$("track", video);
    for (const trackEl of trackEls) {
      const src = trackEl.src || trackEl.getAttribute("src") || "";
      if (!src || S.animeFetchedTrackUrls.has(src)) continue;
      // Skip non-subtitle tracks (e.g. storyboard/thumbnail tracks use kind="metadata").
      const kind = String(trackEl.kind || trackEl.getAttribute("kind") || "").toLowerCase();
      if (kind && kind !== "subtitles" && kind !== "captions") continue;
      S.animeFetchedTrackUrls.add(src);
      const langHint = trackEl.srclang || trackEl.getAttribute("srclang") || "";
      const label = trackEl.label || trackEl.getAttribute("label") || "";
      try {
        let text = "";
        try {
          const res = await fetch(src);
          if (res.ok) text = await res.text();
        } catch (e) {
          if (isAnimeNexusHost) {
            const bridged = await requestPageBridge("fetchTextInPage", { url: src });
            text = bridged && bridged.text ? bridged.text : "";
          }
        }
        if (text) {
          const cues = TLR.subs.parse(text);
          if (cues.length) {
            const fmt = /\.(?:ass|ssa)(?:$|[?#])/i.test(src) ? "ass" : /\.srt(?:$|[?#])/i.test(src) ? "srt" : "vtt";
            addAnimeCapturedTrack({
              url: src,
              format: fmt,
              text,
              lang: TLR.anime.detectLangFromHint(langHint || label || src) || langHint,
              label
            });
          }
        }
      } catch (e) { /* track may not be fetchable directly */ }
    }
    if (video.textTracks) {
      for (let i = 0; i < video.textTracks.length; i++) {
        const t = video.textTracks[i];
        if (!t || (t.kind !== "subtitles" && t.kind !== "captions" && t.kind)) continue;
        if (t.mode === "disabled") {
          try { t.mode = "hidden"; } catch (e) { /* ignore */ }
        }
        if (t.cues && t.cues.length) {
          const extracted = [];
          for (let j = 0; j < t.cues.length; j++) {
            const c = t.cues[j];
            extracted.push({ start: c.startTime, end: c.endTime, text: TLR.subs.cleanCueText(c.text) });
          }
          if (extracted.length) {
            const vtt = TLR.subs.cuesToVTT(extracted);
            addAnimeCapturedTrack({
              url: "texttrack://" + (t.language || "und") + "/" + (t.label || i),
              format: "vtt",
              text: vtt,
              lang: TLR.anime.detectLangFromHint(t.language || t.label || "") || t.language || "",
              label: t.label || ""
            });
          }
        }
      }
    }
  }

  function scheduleAutoSaveAnimeSubs() {
    if (!isAnimeNexusHost && S.siteMode !== "anime.nexus-frame") return;
    clearTimeout(S.animeSaveTimer);
    S.animeSaveTimer = setTimeout(() => {
      S.animeSaveTimer = null;
      saveCurrentAnimeSubs(false);
    }, 450);
  }

  async function saveCurrentAnimeSubs(manualTrigger) {
    if (isAnimeNexusHost && isTopFrame) publishAnimeSiteContext("anime.nexus");
    if (S.video) await scanAnimeNexusVideoTracks(S.video);
    await pullAnimeNexusBridgeSubs();
    if (!S.animeCapturedTracks.length) {
      if (manualTrigger) showToast("No .vtt/.srt subtitle track found yet on this page");
      return { ok: false, error: "no-tracks" };
    }
    let meta = S.tabContext;
    if (!meta && !isTopFrame) {
      try {
        const ctxRes = await chrome.runtime.sendMessage({ type: "tlr:getTabContext" });
        if (ctxRes && ctxRes.ok && ctxRes.context) meta = ctxRes.context;
      } catch (e) { /* ignore */ }
    }
    if (!meta || isTopFrame) {
      meta = extractCurrentAnimeMetadata("anime.nexus");
      S.tabContext = Object.assign({ site: "anime.nexus", pageUrl: location.href }, meta);
    }
    const sig = [
      meta.normalizedTitle, meta.season, meta.episode,
      S.animeCapturedTracks.map((t) => t.lang + ":" + t.cueCount + ":" + t.text.length).join(",")
    ].join("|");
    if (!manualTrigger && sig === S.animeLastSavedSig) {
      return { ok: true, cached: true };
    }
    const response = await chrome.runtime.sendMessage({
      type: "tlr:animeSubSave",
      entry: {
        title: meta.rawTitle || meta.title,
        displayTitle: meta.title,
        altTitles: meta.altTitles,
        season: meta.season,
        episode: meta.episode,
        sourceSite: "anime.nexus",
        sourceUrl: meta.pageUrl || location.href,
        tracks: S.animeCapturedTracks.map((t) => ({
          lang: t.lang,
          label: t.label,
          format: t.format,
          url: t.url,
          raw: t.text
        }))
      }
    });
    if (response && response.ok && response.item) {
      S.animeLastSavedSig = sig;
      S.animeSavedStatus = {
        saved: true,
        title: response.item.title,
        season: response.item.season,
        episode: response.item.episode,
        trackCount: response.item.tracks.length
      };
      updateAnimeSaveButtonUI();
      const sTag = "S" + String(response.item.season).padStart(2, "0") + "E" + String(response.item.episode).padStart(2, "0");
      showToast(ICONS.saved + " Saved subtitles: " + response.item.title + " " + sTag);
      return response;
    }
    if (manualTrigger) showToast("Could not save subtitles");
    return response || { ok: false };
  }

  function updateAnimeSaveButtonUI() {
    if (!UI.saveSubBtn) return;
    if (S.animeSavedStatus && S.animeSavedStatus.saved) {
      UI.saveSubBtn.textContent = ICONS.saved + " Saved";
      UI.saveSubBtn.classList.add("tlr-on");
      UI.saveSubBtn.title = "Saved " + S.animeSavedStatus.trackCount + " subtitle track(s) for aniworld.to sync — click to update";
    } else if (S.animeCapturedTracks.length) {
      UI.saveSubBtn.textContent = "Save Sub (" + S.animeCapturedTracks.length + ")";
      UI.saveSubBtn.classList.remove("tlr-on");
    } else {
      UI.saveSubBtn.textContent = "Save Sub";
      UI.saveSubBtn.classList.remove("tlr-on");
    }
  }

  function applyCapturedAnimeTracksToPlayer() {
    if (!S.animeCapturedTracks.length) return;
    const pseudoItem = {
      id: "live-anime-nexus",
      title: (S.tabContext && S.tabContext.title) || document.title,
      season: (S.tabContext && S.tabContext.season) || 1,
      episode: (S.tabContext && S.tabContext.episode) || 1,
      defaultTrackIndex: 0,
      tracks: S.animeCapturedTracks.map((t) => ({
        lang: t.lang,
        label: t.label,
        format: t.format,
        raw: t.text
      }))
    };
    applyMatchedAnimeSub(pseudoItem, "live", S.subtitleOffset);
  }

  function applyMatchedAnimeSub(item, matchType, offset) {
    if (!item || !Array.isArray(item.tracks) || !item.tracks.length) return false;
    // Ignore tracks whose content no longer parses to real cues (e.g. saved storyboard tracks),
    // so a stale/bad track never blocks a usable one or renders as a giant URL.
    const usableTracks = item.tracks.filter((t) => t && t.raw && TLR.subs.parse(t.raw).length);
    if (!usableTracks.length) return false;
    const usableItem = usableTracks.length === item.tracks.length ? item : Object.assign({}, item, { tracks: usableTracks });
    // A manual track pick only holds while the same subtitle item stays loaded; loading a
    // different episode/match resets the picker back to automatic language selection.
    const prevItemId = S.animeSubItem ? String(S.animeSubItem.id || "") : "";
    const incomingId = String(item.id || "");
    if (prevItemId !== incomingId) S.animeSubTargetIndex = -1;
    const overrideTrack = S.animeSubTargetIndex >= 0 ? usableItem.tracks[S.animeSubTargetIndex] : null;
    const { targetTrack } = TLR.anime.selectTrack(usableItem, S.settings.targetLang, S.settings.nativeLang, overrideTrack);
    if (!targetTrack || !targetTrack.raw) return false;
    const parsedTarget = TLR.subs.parse(targetTrack.raw);
    if (!parsedTarget.length) return false;

    const prevTargetSig = S.targetCues.length + "|" + (S.targetCues[0] ? S.targetCues[0].text : "");
    S.animeSubItem = usableItem;
    S.animeSubMatchType = matchType || "exact";
    S.subtitleOffset = Math.round((Number(offset) || 0) * 10) / 10;
    S.targetCues = dedupeCues(parsedTarget);
    // Do not trust a separate native-language subtitle file on Aniworld / anime sites:
    // host and downloaded Arabic tracks often come from a different release (Japanese
    // script, different timing, merged/split lines), which produces wrong lines (e.g.
    // "أكيد") and drops second sentences. Always translate the exact shown target line
    // directly via the translator (matching YouTube's policy for auto-translated tracks).
    S.nativeCues = [];
    S.captionFullTrack = true;
    S.captionState = "ok";
    S.captionLoadError = "";
    S.activeIndex = -1;
    listSig = "";
    S._lineSig = "";

    const nextTargetSig = S.targetCues.length + "|" + (S.targetCues[0] ? S.targetCues[0].text : "");
    if (prevTargetSig !== nextTargetSig) {
      S.fallbackQueueRunId++;
      S.fallbackQueueRunning = false;
      S.fallbackCooldownUntil = 0;
    }

    if (S.settings.nativeLang === S.settings.targetLang) {
      S.nativeTranslationState = "ready";
      S.nativeTranslationError = "";
    } else {
      S.nativeTranslationState = "unavailable";
      S.nativeTranslationError = "no-native-track";
    }
    syncCaptionVisibility();
    syncActiveCue();
    updateOffsetControlsUI();
    renderAll();
    startLoop();
    if (S.extensionEnabled && S.nativeTranslationState === "unavailable" && S.settings.nativeLang !== S.settings.targetLang) {
      // Wait for activeIndex sync and translate the currently visible cue first.
      startFallbackTranslation(Math.max(0, S.activeIndex));
    }
    return true;
  }

  function currentSeriesKey() {
    const ctx = S.tabContext || (S.animeSubItem ? { normalizedTitle: S.animeSubItem.normalizedTitle } : null);
    if (!ctx) return "";
    try {
      return TLR.anime.seriesKey(ctx);
    } catch (e) {
      return "";
    }
  }

  function persistSubtitleOffset(offset) {
    const offsetKey = (S.tabContext && S.tabContext.episodeKey) || (S.animeSubItem && S.animeSubItem.id) || "";
    const seriesKey = currentSeriesKey();
    if (!offsetKey && !seriesKey) return;
    chrome.runtime.sendMessage({
      type: "tlr:animeSubSetOffset",
      offsetKey,
      seriesKey,
      offset
    }).catch(() => {});
  }

  // Capture a subtitle track that the page/host player already keeps in sync with the
  // video. It only feeds auto-alignment and is never shown or saved.
  function captureAniworldReferenceCues(video) {
    if (S.animeReferenceCues.length) return;
    if (!video || S.animeReferenceVideo === video) return;
    S.animeReferenceVideo = video;
    const candidates = [];
    try {
      const list = video.textTracks;
      if (list) {
        for (let i = 0; i < list.length; i++) {
          const tt = list[i];
          const kind = String(tt.kind || "").toLowerCase();
          if (kind && kind !== "subtitles" && kind !== "captions") continue;
          const cueList = tt.cues;
          if (!cueList || !cueList.length) continue;
          const parsed = [];
          for (let j = 0; j < cueList.length; j++) {
            const c = cueList[j];
            const start = Number(c && c.startTime);
            const end = Number(c && c.endTime);
            if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
              parsed.push({ start, end, text: String(c.text || "") });
            }
          }
          if (parsed.length) candidates.push(parsed);
        }
      }
    } catch (e) {
      // Cross-origin text tracks cannot be read; auto-alignment just stays off.
    }
    if (candidates.length) {
      candidates.sort((a, b) => b.length - a.length);
      S.animeReferenceCues = candidates[0];
    }
  }

  // Build a subtitle item from the player's own <track> cues. These lines were authored
  // for this exact video, so when a host ships subtitles they match the audio (incl. a
  // dub) far better than any downloaded file, which is translated from the original.
  function buildVideoTextTrackItem(video, itemId) {
    if (!video || !video.textTracks) return null;
    const tracks = [];
    try {
      const list = video.textTracks;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        const kind = String(t.kind || "").toLowerCase();
        if (kind && kind !== "subtitles" && kind !== "captions") continue;
        if (t.mode === "disabled") {
          try { t.mode = "hidden"; } catch (e) { /* ignore */ }
        }
        const cueList = t.cues;
        if (!cueList || !cueList.length) continue;
        const parsed = [];
        for (let j = 0; j < cueList.length; j++) {
          const c = cueList[j];
          const start = Number(c && c.startTime);
          const end = Number(c && c.endTime);
          if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
            parsed.push({ start, end, text: TLR.subs.cleanCueText(c.text) });
          }
        }
        if (!parsed.length) continue;
        const langHint = t.language || t.label || "";
        tracks.push({
          lang: TLR.anime.detectLangFromHint(langHint) || String(t.language || ""),
          label: t.label || "",
          format: "vtt",
          cueCount: parsed.length,
          raw: TLR.subs.cuesToVTT(parsed)
        });
      }
    } catch (e) {
      // Cross-origin tracks cannot be read; fall back to the downloaded subtitle.
      return null;
    }
    if (!tracks.length) return null;
    const ctx = S.tabContext || {};
    return {
      id: itemId,
      title: ctx.title || (S.animeSubItem && S.animeSubItem.title) || document.title,
      season: ctx.season || 1,
      episode: ctx.episode || 1,
      tracks
    };
  }

  // Prefer the player's own subtitle track when it carries the learner's target language.
  // Sign/forced-only tracks (very few cues) are ignored so sparse text never replaces a
  // full transcript.
  function applyPlayerOwnSubtitles(video) {
    if (!video) return false;
    const item = buildVideoTextTrackItem(video, "player:" + S.siteMode);
    if (!item) return false;
    const reqTarget = String(S.settings.targetLang || "").split("-")[0].toLowerCase();
    const best = item.tracks
      .filter((t) => (TLR.anime.detectLangFromHint(t.lang || t.label || "") || String(t.lang || "").split("-")[0].toLowerCase()) === reqTarget)
      .sort((a, b) => b.cueCount - a.cueCount)[0];
    if (!best || best.cueCount < 10) return false;
    return applyMatchedAnimeSub(item, "player", 0);
  }

  function autoDetectSubtitleOffset(video, item, overrideTrack) {
    if (!video || !item || !Array.isArray(item.tracks) || !item.tracks.length) return null;
    captureAniworldReferenceCues(video);
    const reference = S.animeReferenceCues;
    if (!reference || reference.length < 6) return null;
    try {
      const { targetTrack } = TLR.anime.selectTrack(item, S.settings.targetLang, S.settings.nativeLang, overrideTrack || null);
      if (!targetTrack || !targetTrack.raw) return null;
      const target = TLR.subs.parse(targetTrack.raw);
      if (target.length < 6) return null;
      const estimate = TLR.subs.estimateOffset(reference, target, {
        minOffset: -45,
        maxOffset: 45,
        step: 0.5,
        minScore: 0.55
      });
      if (!estimate || Math.abs(estimate.offset) < 0.3) return null;
      return estimate.offset;
    } catch (e) {
      return null;
    }
  }

  // Human-readable name for one stored subtitle track, used by the in-panel picker.
  function animeTrackLabel(track, index) {
    const code = String((track && track.lang) || "").split("-")[0].toLowerCase();
    const lang = code ? TLR.langName(code) : "";
    const label = String((track && track.label) || "").trim();
    if (lang && label) return lang + " · " + label;
    if (label) return label;
    if (lang) return lang + " track";
    return "Track " + (index + 1);
  }

  // Switch the displayed subtitle file (the "target" line). A different release usually
  // needs its own alignment, so re-derive the offset from the host track when possible.
  function setAnimeSubTargetTrack(index) {
    if (!S.animeSubItem || !Array.isArray(S.animeSubItem.tracks)) return;
    const item = S.animeSubItem;
    const i = Math.floor(Number(index));
    S.animeSubTargetIndex = Number.isFinite(i) && i >= 0 && i < item.tracks.length ? i : -1;
    const overrideTrack = S.animeSubTargetIndex >= 0 ? item.tracks[S.animeSubTargetIndex] : null;
    let offset = S.subtitleOffset || 0;
    const detected = autoDetectSubtitleOffset(S.video, item, overrideTrack);
    if (detected !== null) {
      offset = detected;
      persistSubtitleOffset(offset);
    }
    if (applyMatchedAnimeSub(item, S.animeSubMatchType, offset)) {
      const name = overrideTrack ? animeTrackLabel(overrideTrack, S.animeSubTargetIndex) : "Auto (" + TLR.langName(S.settings.targetLang) + ")";
      showToast(ICONS.saved + " Subtitle track: " + name);
    }
  }

  async function loadSyncedAnimeSubCues(video, forceRefresh) {
    if (S.siteMode !== "aniworld-frame" && S.siteMode !== "aniworld-top") return false;
    try {
      if (!S.tabContext || forceRefresh) {
        const ctxRes = await chrome.runtime.sendMessage({ type: "tlr:getTabContext" });
        if (ctxRes && ctxRes.ok && ctxRes.context) S.tabContext = ctxRes.context;
      }
      if (!S.tabContext) return false;
      const res = await chrome.runtime.sendMessage({
        type: "tlr:animeSubMatch",
        query: S.tabContext
      });
      if (S.video && video && S.video !== video) return false;
      if (res && res.ok) {
        S.animeSavedCount = Number(res.savedCount || 0);
      }
      if (res && res.ok && res.match && res.match.item) {
        let offset = Number(res.match.offset) || 0;
        // With no stored offset yet, try to derive one from a subtitle track already
        // synced to the video so cross-release subtitles line up on the first load.
        let detected = null;
        if (!res.match.offsetSource || res.match.offsetSource === "none") {
          detected = autoDetectSubtitleOffset(video || S.video, res.match.item);
        }
        if (detected !== null) offset = detected;
        if (applyMatchedAnimeSub(res.match.item, res.match.matchType, offset)) {
          S.autoFetchStatus = "saved";
          if (detected !== null) {
            persistSubtitleOffset(offset);
            showToast(ICONS.saved + " Subtitle sync auto-aligned (" + TLR.anime.formatOffset(offset) + ")");
          }
          return true;
        }
      }
      const key = S.tabContext.episodeKey;
      if (!forceRefresh && key && !S.autoFetchTriedKeys.has(key)) {
        triggerAutoFetchIfUnmatched();
      }
      if (forceRefresh) {
        S.animeSubItem = null;
        S.animeSubMatchType = "";
        S.targetCues = [];
        S.nativeCues = [];
        S.captionFullTrack = false;
        S.captionState = "none";
        listSig = "";
        S._lineSig = "";
        updateOffsetControlsUI();
        renderAll();
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  async function triggerAutoFetchIfUnmatched(forceOpts = {}) {
    if (S.siteMode !== "aniworld-frame" && S.siteMode !== "aniworld-top") return;
    if (!S.tabContext) return;
    const key = S.tabContext.episodeKey || "";
    if (!forceOpts.force && key && S.autoFetchTriedKeys.has(key)) return;
    if (key) S.autoFetchTriedKeys.add(key);

    try {
      const existing = await chrome.runtime.sendMessage({ type: "tlr:animeSubMatch", query: S.tabContext });
      if (existing && existing.ok && existing.match && existing.match.item && !forceOpts.force) {
        if (S.video && applyMatchedAnimeSub(existing.match.item, existing.match.matchType, existing.match.offset)) return;
      }
      S.autoFetchStatus = "searching";
      renderHint();
      const res = await chrome.runtime.sendMessage({
        type: "tlr:autoFetchAnimeSub",
        query: S.tabContext,
        preferAnimeNexus: !!forceOpts.preferAnimeNexus,
        force: !!forceOpts.force
      });
      if (res && res.ok && res.item) {
        S.autoFetchStatus = "saved";
        S.autoFetchSource = res.source || "";
        if (S.video) {
          await loadSyncedAnimeSubCues(S.video, true);
          showToast(ICONS.saved + " Subtitles loaded (" + (res.source || "auto") + ")");
        }
      } else if (res && res.reason === "needs-interaction") {
        S.autoFetchStatus = "needs-interaction";
        S.autoFetchNexusTabId = res.nexusTabId || null;
        renderHint();
      } else {
        S.autoFetchStatus = "not-found";
        S.captionState = "none";
        renderHint();
      }
    } catch (e) {
      S.autoFetchStatus = "not-found";
      renderHint();
    }
  }

  function effectiveSubTime() {
    const raw = S.video ? S.video.currentTime : 0;
    return raw - (S.subtitleOffset || 0);
  }

  function cueToVideoTime(cueStart) {
    return Math.max(0, (Number(cueStart) || 0) + (S.subtitleOffset || 0));
  }

  async function adjustSubtitleOffset(deltaOrVal, isAbsolute) {
    const next = Math.round(((isAbsolute ? Number(deltaOrVal) : (S.subtitleOffset || 0) + Number(deltaOrVal)) || 0) * 10) / 10;
    S.subtitleOffset = next;
    S.activeIndex = -1;
    listSig = "";
    S._lineSig = "";
    syncActiveCue();
    renderAll();
    updateOffsetControlsUI();
    showToast("Subtitle sync: " + TLR.anime.formatOffset(next));
    persistSubtitleOffset(next);
  }

  function updateOffsetControlsUI() {
    const formatted = TLR.anime.formatOffset(S.subtitleOffset);
    if (UI.pillOffsetWrap) {
      UI.pillOffsetWrap.hidden = !S.targetCues.length && !S.animeSubItem;
    }
    if (UI.pillOffsetVal) {
      UI.pillOffsetVal.textContent = formatted;
      UI.pillOffsetVal.classList.toggle("tlr-offset-nonzero", Math.abs(S.subtitleOffset || 0) >= 0.05);
    }
    const panelVal = UI.panel && $(".tlr-panel-offset-val", UI.panel);
    if (panelVal) {
      panelVal.textContent = formatted;
      panelVal.classList.toggle("tlr-offset-nonzero", Math.abs(S.subtitleOffset || 0) >= 0.05);
    }
  }

  function buildAnimePanelBar() {
    const bar = el("div", { class: "tlr-anime-bar" });
    const infoText = S.animeSubItem
      ? S.animeSubItem.title + " · S" + String(S.animeSubItem.season).padStart(2, "0") + "E" + String(S.animeSubItem.episode).padStart(2, "0") +
        (S.animeSubMatchType ? " (" + S.animeSubMatchType + ")" : "")
      : (S.tabContext ? S.tabContext.title + " · S" + String(S.tabContext.season).padStart(2, "0") + "E" + String(S.tabContext.episode).padStart(2, "0") : "Anime Sync");
    bar.appendChild(el("div", { class: "tlr-anime-bar-title", text: infoText }));

    // Track picker: choose which fetched subtitle file fills the target line (e.g. a
    // German file that matches a German dub). Hidden when only one file is available.
    const tracks = S.animeSubItem && Array.isArray(S.animeSubItem.tracks) ? S.animeSubItem.tracks : [];
    if (tracks.length > 1) {
      const pickRow = el("div", { class: "tlr-offset-bar" }, [
        el("span", { class: "tlr-offset-label", text: "Subtitle:" })
      ]);
      const select = el("select", {
        class: "tlr-track-select",
        title: "Choose which subtitle file to display"
      });
      select.appendChild(el("option", { value: "-1", text: "Auto (" + TLR.langName(S.settings.targetLang) + ")" }));
      tracks.forEach((t, i) => {
        select.appendChild(el("option", { value: String(i), text: animeTrackLabel(t, i) }));
      });
      select.value = String(S.animeSubTargetIndex >= 0 && S.animeSubTargetIndex < tracks.length ? S.animeSubTargetIndex : -1);
      select.addEventListener("change", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setAnimeSubTargetTrack(Number(select.value));
      });
      select.addEventListener("click", (ev) => ev.stopPropagation());
      pickRow.appendChild(select);
      bar.appendChild(pickRow);
    }

    const row = el("div", { class: "tlr-offset-bar" }, [
      el("span", { class: "tlr-offset-label", text: "Sync:" })
    ]);
    [
      [-5, "−5s"],
      [-1, "−1s"],
      [-0.5, "−0.5s"]
    ].forEach(([delta, label]) => {
      const b = el("button", { class: "tlr-offset-btn", type: "button", text: label });
      b.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        adjustSubtitleOffset(delta);
      });
      row.appendChild(b);
    });
    const valBtn = el("button", {
      class: "tlr-offset-val tlr-panel-offset-val" + (Math.abs(S.subtitleOffset || 0) >= 0.05 ? " tlr-offset-nonzero" : ""),
      type: "button",
      title: "Click to reset timing offset to 0.0s",
      text: TLR.anime.formatOffset(S.subtitleOffset)
    });
    valBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      adjustSubtitleOffset(0, true);
    });
    row.appendChild(valBtn);
    [
      [0.5, "+0.5s"],
      [1, "+1s"],
      [5, "+5s"]
    ].forEach(([delta, label]) => {
      const b = el("button", { class: "tlr-offset-btn", type: "button", text: label });
      b.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        adjustSubtitleOffset(delta);
      });
      row.appendChild(b);
    });
    bar.appendChild(row);
    return bar;
  }

  /* ------------------------------------------------------------------ *
   * Cue gathering
   * ------------------------------------------------------------------ */
  async function gatherCues(video) {
    if (!Number.isFinite(gatherCues._tries)) gatherCues._tries = 0;
    if (isYouTubeHost && S.youtubeCaptionsUserDisabled) return;

    if (S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top") {
      // The host player's own subtitle track was authored for this exact video, so it follows
      // the audio (including a dub) far better than any downloaded file, which is translated
      // from the original Japanese. Prefer it whenever it carries the target language.
      if (applyPlayerOwnSubtitles(video)) return;
      if (S.animeSubItem && applyMatchedAnimeSub(S.animeSubItem, S.animeSubMatchType, S.subtitleOffset)) {
        return;
      }
      const matched = await loadSyncedAnimeSubCues(video, false);
      if (matched) return;
      if (gatherCues._tries < 4) {
        gatherCues._tries++;
        S.captionState = "loading";
        renderAll();
        queueCaptionRetry(video, 700);
        return;
      }
      gatherCues._tries = 0;
      S.captionState = "none";
      renderAll();
      return;
    }

    if (isAnimeNexusHost || S.siteMode === "anime.nexus-frame") {
      await pullAnimeNexusBridgeSubs();
      await scanAnimeNexusVideoTracks(video);
      if (S.animeCapturedTracks.length) {
        applyCapturedAnimeTracksToPlayer();
        return;
      }
    }
    const tracks = [];
    try {
      if (video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
          const t = video.textTracks[i];
          if (t.kind === "subtitles" || t.kind === "captions" || t.kind === "descriptions" || !t.kind) {
            tracks.push(t);
          }
        }
      }
    } catch (e) {
      /* ignore */
    }
    // Force-load cue data by switching the track to hidden (does not display native captions).
    tracks.forEach((t) => {
      if (t.mode === "disabled") {
        try {
          t.mode = "hidden";
        } catch (e) {
          /* ignore */
        }
      }
    });

    const readCues = (t) => {
      try {
        if (!t.cues) return [];
        const out = [];
        for (let i = 0; i < t.cues.length; i++) {
          out.push({ start: t.cues[i].startTime, end: t.cues[i].endTime, text: t.cues[i].text.replace(/<[^>]+>/g, "") });
        }
        return out;
      } catch (e) {
        return [];
      }
    };

    let target = [];
    let native = [];
    // pick tracks matching the configured languages, else the first available as target
    for (const t of tracks) {
      const cues = readCues(t);
      if (!cues.length) continue;
      const code = (t.language || "").slice(0, 2).toLowerCase();
      if (code && code === S.settings.targetLang && !target.length) target = cues;
      else if (code && code === S.settings.nativeLang && !native.length) native = cues;
    }
    if (!target.length) {
      for (const t of tracks) {
        const cues = readCues(t);
        if (cues.length) {
          target = cues;
          break;
        }
      }
    }

    let fullTrackLoaded = false;
    if (/youtube\.com$/.test(location.hostname)) {
      const pageUrl = location.href;
      try {
        const fullCaptions = await loadYouTubeCaptionCues(video);
        if (S.video !== video || location.href !== pageUrl) return;
        S.captionLoadError = "";
        if (fullCaptions && fullCaptions.hasTracks === false) {
          S.youtubeHasTracks = false;
        }
        if (fullCaptions && Array.isArray(fullCaptions.target) && fullCaptions.target.length) {
          target = fullCaptions.target;
          fullTrackLoaded = true;
          S.youtubeHasTracks = true;
          if (Array.isArray(fullCaptions.native) && fullCaptions.native.length && !fullCaptions.nativeTranslated) {
            native = fullCaptions.native;
          }
        }
      } catch (error) {
        if (S.video !== video || location.href !== pageUrl) return;
        const message = String(error && error.message ? error.message : error).slice(0, 160);
        if (S.captionLoadError !== message) {
          S.captionLoadError = message;
          renderAll();
        }
      }
    }

    const isYouTube = /youtube\.com$/.test(location.hostname);
    if (target.length && !fullTrackLoaded && S.liveYt && S.liveYt.cues.length) {
      target = target.concat(S.liveYt.cues);
    }
    if (target.length) {
      S.targetCues = mergeCaptionFragments(dedupeCues(target));
      if (native.length) S.nativeCues = dedupeCues(native);
      if (S.nativeCues.length || S.settings.nativeLang === S.settings.targetLang) {
        S.nativeTranslationState = "ready";
        S.nativeTranslationError = "";
      }
      S.captionState = "ok";
    }

    if (fullTrackLoaded) {
      S.captionFullTrack = true;
      S.targetCues = mergeCaptionFragments(dedupeCues(target));
      S.nativeCues = native.length ? dedupeCues(native) : [];
      S.captionState = "ok";
      S.liveYt = null;
      const nativeStillLoading = S.settings.nativeLang !== S.settings.targetLang && !S.nativeCues.length;
      if (nativeStillLoading && /no-native-track/.test(S.nativeTranslationError)) {
        S.nativeTranslationState = "unavailable";
        clearCaptionRetry();
        gatherCues._tries = 0;
        renderAll();
        if (S.extensionEnabled) startFallbackTranslation(Math.max(0, S.activeIndex));
        return;
      }
      const rateLimited = /\bHTTP 429\b/.test(S.nativeTranslationError);
      S.nativeTranslationState = !nativeStillLoading
        ? "ready"
        : !rateLimited && gatherCues._tries < 3
          ? "loading"
          : "unavailable";
      if (nativeStillLoading && rateLimited && !S.nativeRateLimitRetryAttempted && S.extensionEnabled) {
        queueCaptionRetry(video, 60000, true);
        renderAll();
        startFallbackTranslation(Math.max(0, S.activeIndex));
        return;
      }
      if (nativeStillLoading && !rateLimited && S.extensionEnabled && gatherCues._tries < 3) {
        gatherCues._tries++;
        renderAll();
        queueCaptionRetry(video, 2500);
        return;
      }
      clearCaptionRetry();
      gatherCues._tries = 0;
      if (!nativeStillLoading) S.nativeRateLimitRetryAttempted = false;
      renderAll();
      if (nativeStillLoading && S.extensionEnabled) {
        startFallbackTranslation(Math.max(0, S.activeIndex));
      }
      return;
    }

    if (isYouTube) {
      if (!S.targetCues.length) {
        S.captionState = S.youtubeHasTracks === false ? "none" : "loading";
        startYouTubeScrape();
      } else {
        startYouTubeScrape();
      }
      // Keep retrying the complete track even when textTracks/live captions have already
      // produced partial cues. That partial list must never be mistaken for the transcript.
      const maxRetries = S.youtubeHasTracks === false ? 2 : 10;
      if (gatherCues._tries < maxRetries && S.extensionEnabled) {
        gatherCues._tries++;
        renderAll();
        queueCaptionRetry(video, 1800);
        return;
      }
      if (S.targetCues.length && !S.captionFullTrack && !S.captionLoadError) {
        S.captionLoadError = "The complete transcript could not be loaded; showing available caption lines.";
      }
      renderAll();
      return;
    }

    if (!S.targetCues.length && gatherCues._tries < 5) {
      gatherCues._tries++;
      S.captionState = "loading";
      renderAll();
      queueCaptionRetry(video, 700);
      return;
    }
    gatherCues._tries = 0;
    S.captionState = S.targetCues.length ? "ok" : "loading";
    renderAll();
  }

  function dedupeCues(cues) {
    const sorted = cues.slice().sort((a, b) => a.start - b.start);
    const out = [];
    let last = "";
    for (const c of sorted) {
      const key = c.start + "|" + c.end + "|" + c.text;
      if (key === last) continue;
      last = key;
      out.push(c);
    }
    return out;
  }

  // YouTube can split one spoken sentence across caption lines, leaving a lone word that
  // belongs to the previous/next sentence. Rejoin such fragments before translation so the
  // line (and its translation) keeps the full sentence context. Only applied on YouTube.
  function mergeCaptionFragments(cues) {
    if (!Array.isArray(cues) || cues.length < 2) return cues;
    if (!isYouTubeHost) return cues;
    try {
      const collapsed = typeof TLR.subs.collapseRollingCues === "function"
        ? TLR.subs.collapseRollingCues(cues)
        : cues;
      return TLR.subs.mergeSentenceFragments(collapsed, { maxGap: 0.8, maxWords: 2 });
    } catch (e) {
      return cues;
    }
  }

  // Fallback for live captions: mirrors whatever YouTube is rendering right now, so the
  // overlay works even before (or instead of) a complete caption track being available.
  function startYouTubeScrape() {
    if (!/youtube\.com$/.test(location.hostname)) return;
    if (!S.extensionEnabled || S.youtubeCaptionsUserDisabled) return; // nothing to mirror while off
    if (S.captionFullTrack) return; // a complete track already took over
    if (S.liveYt) return;
    const live = { cues: S.targetCues.slice(), current: null };
    S.liveYt = live;
    // Read only the newest caption window. YouTube keeps the outgoing line in the DOM
    // for a moment while the next one appears, so joining every segment makes the
    // overlay lag one line behind the audio.
    const readLiveText = () => {
      const windows = $$(".ytp-caption-window-container .caption-window");
      let scope = null;
      for (let i = windows.length - 1; i >= 0; i--) {
        if (windows[i].textContent && windows[i].textContent.trim()) {
          scope = windows[i];
          break;
        }
      }
      const nodes = scope ? $$(".ytp-caption-segment", scope) : $$(".ytp-caption-segment");
      return nodes.map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim();
    };
    const grab = () => {
      if (S.liveYt !== live) return; // superseded (e.g. navigated to another video)
      if (S.captionFullTrack || !S.extensionEnabled || S.youtubeCaptionsUserDisabled) {
        S.liveYt = null;
        return;
      }
      const text = readLiveText();
      const time = S.video ? S.video.currentTime : 0;
      if (text) {
        const res = typeof TLR.subs.upsertRollingCue === "function"
          ? TLR.subs.upsertRollingCue(live.cues, text, time, { defaultDuration: 4 })
          : null;
        if (res) {
          live.current = res.activeCue;
          if (res.changed) {
            S.targetCues = live.cues.slice();
            S.captionState = "ok";
            renderAll();
          }
        } else if (!live.current || live.current.text !== text) {
          if (live.current) live.current.end = time;
          live.current = { start: time, end: time + 4, text: text };
          live.cues.push(live.current);
          live.cues = dedupeCues(live.cues);
          S.targetCues = mergeCaptionFragments(live.cues);
          S.captionState = "ok";
          renderAll();
        }
      } else if (live.current && time > live.current.end) {
        live.current.end = time;
      }
      setTimeout(grab, 150);
    };
    grab();
  }

  /* ------------------------------------------------------------------ *
   * Rendering
   * ------------------------------------------------------------------ */
  function startLoop() {
    if (document.hidden || !S.extensionEnabled) {
      stopLoop();
      return;
    }
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function frame() {
    rafId = 0;
    syncActiveCue();
    if (S.loopCue !== -1) loopCheck();
    if (isYouTubeHost && S.panelOpen && S.extensionEnabled && S.youtubeCaptionsEnabled &&
        UI.panel && !UI.panel.hidden && !document.fullscreenElement && window.innerWidth > 640 &&
        !UI.panel.classList.contains("tlr-panel-docked")) {
      queueReposition();
    }
    if (S.video && !S.video.paused && !document.hidden && S.extensionEnabled) {
      rafId = requestAnimationFrame(frame);
    }
  }

  function syncActiveCue() {
    if (!S.video || !S.targetCues.length) return;
    const index = TLR.subs.activeAt(S.targetCues, effectiveSubTime());
    if (index !== S.activeIndex) {
      S.activeIndex = index;
      S.revealed = false;
      renderSubtitles();
      updatePanelActive();
      if (
        S.extensionEnabled &&
        !S.nativeCues.length &&
        S.settings.nativeLang !== S.settings.targetLang &&
        S.nativeTranslationState !== "ready" &&
        S.fallbackTranslationStatus !== "permission" &&
        S.fallbackTranslationStatus !== "offline"
      ) {
        const cue = S.targetCues[index];
        if (cue && !S.fallbackNativeMap.has(fallbackCueKey(cue))) {
          startFallbackTranslation(index);
        }
      }
    }
  }

  const queueReposition = () => {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => {
      layoutQueued = false;
      repositionRoot();
    });
  };

  let toastTimer = null;
  function showToast(text) {
    let node = document.getElementById("tlr-toast");
    const parent = document.fullscreenElement || UI.root || document.body;
    if (!node) {
      node = el("div", { class: "tlr-toast", id: "tlr-toast" });
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
    }
    if (node.parentNode !== parent) parent.appendChild(node);
    node.textContent = String(text || "");
    void node.offsetWidth;
    node.classList.add("tlr-toast-in");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("tlr-toast-in"), 1600);
  }
  const flash = showToast;

  let lastLayoutSig = "";
  function normalizeSubtitlePosition(position) {
    const p = position && typeof position === "object" ? position : {};
    const x = Number(p.x);
    const y = Number(p.y);
    return {
      x: Number.isFinite(x) ? Math.max(0.02, Math.min(0.98, x)) : 0.5,
      y: Number.isFinite(y) ? Math.max(0.02, Math.min(0.98, y)) : 0.62
    };
  }

  function clampValue(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function subtitleRegions(videoRect) {
    const inset = 8;
    const bounds = {
      left: videoRect.left + inset,
      top: videoRect.top + inset,
      right: videoRect.right - inset,
      bottom: videoRect.bottom - inset
    };
    const panel = UI.panel;
    if (!panel || panel.hidden) return [bounds];

    const panelRect = panel.getBoundingClientRect();
    const left = Math.max(bounds.left, panelRect.left);
    const top = Math.max(bounds.top, panelRect.top);
    const right = Math.min(bounds.right, panelRect.right);
    const bottom = Math.min(bounds.bottom, panelRect.bottom);
    if (right <= left || bottom <= top) return [bounds];

    return [
      { left: bounds.left, top: bounds.top, right: bounds.right, bottom: top },
      { left: bounds.left, top: bottom, right: bounds.right, bottom: bounds.bottom },
      { left: bounds.left, top, right: left, bottom },
      { left: right, top, right: bounds.right, bottom }
    ].filter((region) => region.right > region.left && region.bottom > region.top);
  }

  function chooseSubtitleRegion(regions, box, preferredLeft, preferredTop) {
    let best = null;
    let bestScore = Infinity;
    regions.forEach((region) => {
      if (region.right - region.left < box.width || region.bottom - region.top < box.height) return;
      const left = clampValue(preferredLeft, region.left, region.right - box.width);
      const top = clampValue(preferredTop, region.top, region.bottom - box.height);
      const dx = left - preferredLeft;
      const dy = top - preferredTop;
      const score = dx * dx + dy * dy;
      if (score < bestScore) {
        bestScore = score;
        best = { left, top, region };
      }
    });
    return best;
  }

  function positionSubtitleOverlay(videoRect) {
    if (!UI.subsWrap || !videoRect) return;
    UI.subsWrap.style.width = "max-content";
    UI.subsWrap.style.maxWidth = Math.max(80, videoRect.width - 16) + "px";
    const pos = normalizeSubtitlePosition(S.subtitlePosition);
    const preferredLeft = videoRect.left + videoRect.width * pos.x;
    const preferredTop = videoRect.top + videoRect.height * pos.y;
    let box = UI.subsWrap.getBoundingClientRect();
    let regions = subtitleRegions(videoRect);
    let placement = chooseSubtitleRegion(regions, box, preferredLeft - box.width / 2, preferredTop);

    if (!placement) {
      const widest = regions.reduce((best, region) =>
        !best || region.right - region.left > best.right - best.left ? region : best, null);
      if (widest) {
        UI.subsWrap.style.maxWidth = Math.max(80, widest.right - widest.left) + "px";
        box = UI.subsWrap.getBoundingClientRect();
        regions = subtitleRegions(videoRect);
        placement = chooseSubtitleRegion(regions, box, preferredLeft - box.width / 2, preferredTop);
      }
    }

    if (!placement) {
      // If the panel leaves no usable area, never paint subtitles underneath it.
      UI.subsWrap.style.visibility = "hidden";
      return;
    }
    UI.subsWrap.style.visibility = "";
    UI.subsWrap.style.left = (placement.left + box.width / 2) + "px";
    UI.subsWrap.style.top = placement.top + "px";
  }

  function setupSubtitleDragging() {
    const wrap = UI.subsWrap;
    if (!wrap) return;
    wrap.addEventListener("pointerdown", (ev) => {
      if (!S.extensionEnabled || ev.button !== 0 || !S.video) return;
      const box = wrap.getBoundingClientRect();
      S.subtitleDrag = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        startCenterX: box.left + box.width / 2,
        startTop: box.top,
        captureTarget: ev.target,
        moved: false
      };
      try {
        ev.target.setPointerCapture(ev.pointerId);
      } catch (e) {
        /* pointer capture is optional */
      }
    });
    const moveDrag = (ev) => {
      const drag = S.subtitleDrag;
      if (!drag || ev.pointerId !== drag.pointerId || !S.video) return;
      const dx = ev.clientX - drag.startX;
      const dy = ev.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      ev.preventDefault();
      clearTimeout(S.hoverCardTimer);
      closeCard();

      const r = S.video.getBoundingClientRect();
      const centerX = drag.startCenterX + dx;
      const top = drag.startTop + dy;
      S.subtitlePosition = {
        x: r.width ? (centerX - r.left) / r.width : 0.5,
        y: r.height ? (top - r.top) / r.height : 0.62
      };
      positionSubtitleOverlay(r);
      const placed = wrap.getBoundingClientRect();
      S.subtitlePosition = {
        x: r.width ? (placed.left + placed.width / 2 - r.left) / r.width : 0.5,
        y: r.height ? (placed.top - r.top) / r.height : 0.62
      };
      wrap.classList.add("tlr-subs-dragging");
    };
    const finishDrag = (ev) => {
      const drag = S.subtitleDrag;
      if (!drag || ev.pointerId !== drag.pointerId) return;
      S.subtitleDrag = null;
      wrap.classList.remove("tlr-subs-dragging");
      try {
        if (drag.captureTarget.hasPointerCapture(ev.pointerId)) drag.captureTarget.releasePointerCapture(ev.pointerId);
      } catch (e) {
        /* capture may already have been released */
      }
      if (!drag.moved) return;
      S.justDraggedSubtitle = true;
      setTimeout(() => {
        S.justDraggedSubtitle = false;
      }, 0);
      S.subtitlePosition = normalizeSubtitlePosition(S.subtitlePosition);
      updateSetting("subtitlePosition", S.subtitlePosition, true);
    };
    document.addEventListener("pointermove", moveDrag, true);
    document.addEventListener("pointerup", finishDrag, true);
    document.addEventListener("pointercancel", finishDrag, true);
    wrap.addEventListener("click", (ev) => {
      if (!S.justDraggedSubtitle) return;
      ev.preventDefault();
      ev.stopPropagation();
      S.justDraggedSubtitle = false;
    }, true);
    // A plain click on the subtitle band (not on a lookup word) toggles play/pause.
    // The lines capture pointer events for word lookup and dragging, so without this
    // the overlay would swallow the player's own click-to-pause (e.g. on aniworld.to).
    wrap.addEventListener("click", (ev) => {
      if (S.justDraggedSubtitle || !S.extensionEnabled || !S.video) return;
      if (ev.target.closest && ev.target.closest(".tlr-word")) return;
      ev.preventDefault();
      ev.stopPropagation();
      togglePlay();
    });
  }

  let youtubePanelSpacer = null;
  let youtubePanelSpacerHost = null;
  let dockRetryTimer = null;
  let dockRetryCount = 0;
  let panelHostObserver = null;
  let panelHostResizeObserver = null;
  let observedPanelHost = null;

  function stopDockRetry() {
    if (dockRetryTimer) {
      clearTimeout(dockRetryTimer);
      dockRetryTimer = null;
    }
    dockRetryCount = 0;
  }

  function scheduleDockRetry() {
    if (dockRetryTimer || dockRetryCount >= 40) return;
    const delay = dockRetryCount < 6 ? 120 : dockRetryCount < 14 ? 250 : 500;
    dockRetryCount++;
    dockRetryTimer = setTimeout(() => {
      dockRetryTimer = null;
      if (!isYouTubeHost || !S.panelOpen || !S.extensionEnabled || !S.youtubeCaptionsEnabled) {
        stopDockRetry();
        return;
      }
      if (document.fullscreenElement || window.innerWidth <= 640) return;
      if (UI.panel && UI.panel.classList.contains("tlr-panel-docked") &&
          UI.panel.parentNode && UI.panel.parentNode.firstElementChild === UI.panel) {
        stopDockRetry();
        return;
      }
      repositionRoot();
    }, delay);
  }

  function disconnectPanelHostObservers() {
    if (panelHostObserver) {
      panelHostObserver.disconnect();
      panelHostObserver = null;
    }
    if (panelHostResizeObserver) {
      panelHostResizeObserver.disconnect();
      panelHostResizeObserver = null;
    }
    observedPanelHost = null;
  }

  function observePanelHost(host) {
    if (observedPanelHost === host) return;
    disconnectPanelHostObservers();
    if (!host) return;
    observedPanelHost = host;
    if (typeof MutationObserver !== "undefined") {
      panelHostObserver = new MutationObserver(() => {
        if (!UI.panel || !S.panelOpen || !S.extensionEnabled || !S.youtubeCaptionsEnabled) return;
        if (UI.panel.parentNode !== host || host.firstElementChild !== UI.panel) {
          queueReposition();
        }
      });
      panelHostObserver.observe(host, { childList: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      panelHostResizeObserver = new ResizeObserver(() => queueReposition());
      panelHostResizeObserver.observe(host);
    }
  }

  function findYoutubePanelHost() {
    if (!isYouTubeHost) return null;
    const watches = $$("ytd-watch-flexy, ytd-watch-grid");
    for (const watch of watches) {
      if (watch.hasAttribute("hidden")) continue;
      const style = window.getComputedStyle(watch);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const candidates = [$("#secondary-inner", watch), $("#secondary", watch)].filter(Boolean);
      for (const candidate of candidates) {
        const cStyle = window.getComputedStyle(candidate);
        if (cStyle.display === "none" || cStyle.visibility === "hidden") continue;
        const rect = candidate.getBoundingClientRect();
        if (rect.width >= 180) return candidate;
      }
    }
    return null;
  }

  function clearYoutubePanelReservation(opts) {
    if (!opts || !opts.keepRetry) stopDockRetry();
    disconnectPanelHostObservers();
    if (youtubePanelSpacer && youtubePanelSpacer.parentNode) youtubePanelSpacer.remove();
    youtubePanelSpacer = null;
    youtubePanelSpacerHost = null;
    document.querySelectorAll(".tlr-page-panel-spacer").forEach((node) => node.remove());
    if (UI.panel && UI.root && UI.panel.classList.contains("tlr-panel-docked")) {
      UI.panel.classList.remove("tlr-panel-docked");
      if (UI.panel.parentNode !== UI.root) {
        const before = UI.drawer && UI.drawer.parentNode === UI.root ? UI.drawer : null;
        UI.root.insertBefore(UI.panel, before);
      }
    }
  }

  function dockYoutubePanel(host, height) {
    if (!UI.panel || !host) return;
    stopDockRetry();
    if (youtubePanelSpacer && youtubePanelSpacer.parentNode) youtubePanelSpacer.remove();
    youtubePanelSpacer = null;
    youtubePanelSpacerHost = null;
    UI.panel.classList.add("tlr-panel-docked");
    UI.panel.style.left = "";
    UI.panel.style.right = "";
    UI.panel.style.top = "";
    UI.panel.style.width = "";
    UI.panel.style.height = S.panelCollapsed ? "" : Math.round(height) + "px";
    if (UI.panel.parentNode !== host || host.firstElementChild !== UI.panel) {
      host.insertBefore(UI.panel, host.firstChild);
    }
    observePanelHost(host);
  }

  function repositionRoot() {
    if (!UI.root || !S.video) return;
    const r = S.video.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) return;
    const fullscreen = document.fullscreenElement;
    if (UI.root) UI.root.classList.toggle("tlr-fs", !!fullscreen);
    const panelOn = S.extensionEnabled && S.youtubeCaptionsEnabled && S.panelOpen;
    const panelHost = panelOn && !fullscreen && window.innerWidth > 640 ? findYoutubePanelHost() : null;
    const hostRect = panelHost ? panelHost.getBoundingClientRect() : null;
    const usePageFlow = !!(panelHost && hostRect && hostRect.width >= 180);
    if (!panelOn || fullscreen || !usePageFlow) {
      const waitingForHost = isYouTubeHost && panelOn && !fullscreen && window.innerWidth > 640;
      clearYoutubePanelReservation({ keepRetry: waitingForHost });
      if (waitingForHost) scheduleDockRetry();
    }
    // Throttle: skip the style writes when nothing about the layout changed (this runs
    // every animation frame, so avoiding redundant work keeps scrolling smooth).
    const dockedOk = usePageFlow && UI.panel &&
      UI.panel.classList.contains("tlr-panel-docked") &&
      UI.panel.parentNode === panelHost &&
      panelHost.firstElementChild === UI.panel;
    const sig = [
      Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height),
      window.innerWidth, window.innerHeight, panelOn ? 1 : 0, S.panelCollapsed ? 1 : 0, fullscreen ? 1 : 0,
      usePageFlow ? [Math.round(hostRect.width), dockedOk ? 1 : 0].join(":") : "overlay"
    ].join(",");
    if (sig === lastLayoutSig && UI.root.parentNode === (fullscreen || document.body)) return;

    if (fullscreen && UI.root.parentNode !== fullscreen) fullscreen.appendChild(UI.root);
    if (!fullscreen && UI.root.parentNode !== document.body) document.body.appendChild(UI.root);

    if (panelOn && UI.panel) {
      if (usePageFlow) {
        // Dock directly in normal flow at the top of YouTube's #secondary-inner so
        // recommended videos and filter chips always sit cleanly below the panel.
        const dockedHeight = Math.max(240, Math.min(Math.round(r.height), window.innerHeight - 96));
        dockYoutubePanel(panelHost, dockedHeight);
        lastLayoutSig = [
          Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height),
          window.innerWidth, window.innerHeight, panelOn ? 1 : 0, S.panelCollapsed ? 1 : 0, fullscreen ? 1 : 0,
          [Math.round(hostRect.width), 1].join(":")
        ].join(",");
      } else {
        lastLayoutSig = sig;
        UI.panel.classList.remove("tlr-panel-docked");
        if (UI.panel.parentNode !== UI.root) {
          const before = UI.drawer && UI.drawer.parentNode === UI.root ? UI.drawer : null;
          UI.root.insertBefore(UI.panel, before);
        }
        const panelWidth = Math.min(380, Math.max(260, Math.round(window.innerWidth * 0.28)));
        let panelLeft, panelTop, actualWidth, panelHeight;
        if (window.innerWidth <= 640) {
          actualWidth = Math.max(0, window.innerWidth - 16);
          const availableHeight = Math.max(0, window.innerHeight - 16);
          panelHeight = Math.min(availableHeight, Math.max(120, Math.round(window.innerHeight * 0.52)));
          panelLeft = 8;
          panelTop = Math.max(8, window.innerHeight - panelHeight - 8);
        } else {
          const gap = 12;
          const roomRight = window.innerWidth - r.right - gap;
          if (roomRight >= 260) {
            panelLeft = r.right + gap;
            actualWidth = Math.min(panelWidth, roomRight);
          } else {
            actualWidth = Math.min(panelWidth, window.innerWidth - 24);
            panelLeft = Math.max(12, Math.min(window.innerWidth - actualWidth - 12, r.right - actualWidth - gap));
          }
          panelTop = Math.max(12, r.top);
          panelHeight = Math.max(180, Math.min(r.height, window.innerHeight - panelTop - 12));
        }
        UI.panel.style.left = panelLeft + "px";
        UI.panel.style.right = "auto";
        UI.panel.style.top = panelTop + "px";
        UI.panel.style.width = actualWidth + "px";
        UI.panel.style.height = panelHeight + "px";
      }
    } else {
      lastLayoutSig = sig;
      clearYoutubePanelReservation();
    }
    positionSubtitleOverlay(r);
    positionSettingsDrawer();
    positionFloatingControls(r);
  }

  function positionFloatingControls(videoRect) {
    if (!UI.controls || !isAnimeSite() || !videoRect) return;
    if (UI.controls.parentNode !== UI.root) UI.root.appendChild(UI.controls);
    const w = UI.controls.offsetWidth || 160;
    const left = clampValue(videoRect.right - w - 10, 8, Math.max(8, window.innerWidth - w - 8));
    const top = clampValue(videoRect.top + 10, 8, Math.max(8, window.innerHeight - 48));
    UI.controls.style.left = Math.round(left) + "px";
    UI.controls.style.top = Math.round(top) + "px";
  }

  function positionSettingsDrawer() {
    if (!UI.drawer || UI.drawer.hidden) return;
    if (UI.panel && !UI.panel.hidden) {
      const r = UI.panel.getBoundingClientRect();
      UI.drawer.style.left = Math.round(r.left) + "px";
      UI.drawer.style.right = "auto";
      UI.drawer.style.top = Math.round(Math.max(12, r.top)) + "px";
      UI.drawer.style.width = Math.round(r.width) + "px";
      UI.drawer.style.height = Math.round(Math.min(r.height, window.innerHeight - 24)) + "px";
      UI.drawer.style.maxHeight = "calc(100vh - 24px)";
    } else {
      UI.drawer.style.left = "auto";
      UI.drawer.style.right = "12px";
      UI.drawer.style.top = "76px";
      UI.drawer.style.width = "min(340px, 94vw)";
      UI.drawer.style.height = "auto";
      UI.drawer.style.maxHeight = "calc(100vh - 88px)";
    }
  }

  function renderAll() {
    syncDrawerLanguageSelects();
    renderSubtitles();
    renderHint();
    renderControlStates();
    syncCaptionVisibility();
    if (S.panelOpen && S.extensionEnabled) renderPanel();
  }

  function syncDrawerLanguageSelects() {
    if (UI.targetLangSelect && UI.targetLangSelect.value !== S.settings.targetLang) {
      UI.targetLangSelect.value = S.settings.targetLang;
    }
    if (UI.nativeLangSelect && UI.nativeLangSelect.value !== S.settings.nativeLang) {
      UI.nativeLangSelect.value = S.settings.nativeLang;
    }
    if (UI.dictProviderSelect && UI.dictProviderSelect.value !== S.settings.dictionaryProvider) {
      UI.dictProviderSelect.value = S.settings.dictionaryProvider;
    }
  }

  function currentTargetCue() {
    if (!S.video || !S.targetCues.length) return null;
    const i = TLR.subs.activeAt(S.targetCues, effectiveSubTime());
    return S.targetCues[i] || null;
  }

  function buildSavePayload(extra = {}) {
    const cue = currentTargetCue();
    const ctxTitle = S.tabContext && S.tabContext.title
      ? S.tabContext.title + (S.tabContext.episode
        ? " S" + String(S.tabContext.season || 1).padStart(2, "0") + "E" + String(S.tabContext.episode).padStart(2, "0")
        : "")
      : "";
    return Object.assign({
      context: cue ? cue.text : "",
      startTime: cue ? cueToVideoTime(cue.start) : undefined,
      sourceUrl: (S.tabContext && S.tabContext.pageUrl) || location.href,
      sourceTitle: ctxTitle || document.title
    }, extra);
  }
  function fallbackCueKey(cue) {
    return [S.settings.targetLang, S.settings.nativeLang, String((cue && cue.text) || "").trim()].join("|");
  }

  function nativeForCue(cue) {
    if (!cue) return null;
    if (S.settings.targetLang === S.settings.nativeLang) return cue;
    const list = S.nativeCues;
    if (list.length) {
      const cueStart = Number(cue.start) || 0;
      const cueEnd = Math.max(cueStart + 0.5, Number(cue.end) || cueStart + 2);
      const startIdx = Math.max(0, TLR.subs.activeAt(list, cueStart) - 1);
      const overlapping = [];
      for (let i = startIdx; i < list.length; i++) {
        const cand = list[i];
        if (!cand || !cand.text) continue;
        if (cand.start > cueEnd + 0.25) break;
        const candEnd = Math.max(cand.start + 0.2, Number(cand.end) || cand.start + 2);
        const overlap = Math.min(cueEnd, candEnd) - Math.max(cueStart, cand.start);
        const mid = (cand.start + candEnd) / 2;
        if ((mid >= cueStart - 0.25 && mid <= cueEnd + 0.25) || overlap >= 0.4) {
          overlapping.push(cand);
        }
      }
      if (overlapping.length === 1) return overlapping[0];
      if (overlapping.length > 1) {
        return {
          start: overlapping[0].start,
          end: overlapping[overlapping.length - 1].end,
          text: overlapping.map((c) => String(c.text || "").trim()).filter(Boolean).join(" ")
        };
      }
      // Fall back only to a close neighbour so unrelated far-away cues never leak in.
      const idx = TLR.subs.activeAt(list, cueStart);
      const near = [list[idx - 1], list[idx], list[idx + 1]]
        .find((candidate) => candidate && Math.abs(candidate.start - cueStart) < 1.2);
      return near || null;
    }
    const fallbackText = S.fallbackNativeMap.get(fallbackCueKey(cue));
    return fallbackText ? { start: cue.start, end: cue.end, text: fallbackText, fallback: true } : null;
  }

  async function translateCueBatch(cues, sourceLang, nativeLang, runId) {
    const clean = [];
    const seenKeys = new Set();
    for (const cue of cues) {
      if (!cue || !cue.text) continue;
      const key = fallbackCueKey(cue);
      if (seenKeys.has(key) || S.fallbackNativeMap.has(key) || S.fallbackTranslating.has(key)) continue;
      seenKeys.add(key);
      clean.push({ cue, key, text: cue.text.trim() });
    }
    if (!clean.length) return "skip";
    clean.forEach((item) => S.fallbackTranslating.add(item.key));
    try {
      const response = await chrome.runtime.sendMessage({
        type: "tlr:translateBatch",
        texts: clean.map((item) => item.text),
        sourceLang: sourceLang
      });
      if (runId !== S.fallbackQueueRunId || S.settings.targetLang !== sourceLang || S.settings.nativeLang !== nativeLang) {
        return "stale";
      }
      if (!response || !response.ok) return "error";
      if (response.error === "permission") return "permission";
      if (response.error === "offline") return "offline";
      const translations = Array.isArray(response.translations) ? response.translations : [];
      let anyHit = false;
      clean.forEach((item, idx) => {
        const tr = String(translations[idx] || "").trim();
        if (tr) {
          S.fallbackNativeMap.set(item.key, tr);
          anyHit = true;
        }
      });
      if (response.source) S.fallbackTranslationSource = response.source;
      return anyHit ? "ok" : "error";
    } catch (error) {
      return "error";
    } finally {
      clean.forEach((item) => S.fallbackTranslating.delete(item.key));
    }
  }

  async function startFallbackTranslation(priorityIndex = 0, forceRetry = false) {
    if (!S.extensionEnabled || !S.targetCues.length || S.nativeCues.length) return;
    const sourceLang = S.settings.targetLang;
    const nativeLang = S.settings.nativeLang;
    if (!sourceLang || !nativeLang || sourceLang === nativeLang) return;
    if (!forceRetry && (S.fallbackTranslationStatus === "permission" || S.fallbackTranslationStatus === "offline")) return;
    if (!forceRetry && Date.now() < (S.fallbackCooldownUntil || 0)) return;
    if (S.fallbackQueueRunning && !forceRetry) {
      const idx = Math.max(0, Math.min(S.targetCues.length - 1, priorityIndex | 0));
      const slice = S.targetCues.slice(idx, idx + 4);
      const outcome = await translateCueBatch(slice, sourceLang, nativeLang, S.fallbackQueueRunId);
      if (outcome === "ok") {
        clearTimeout(S.fallbackRetryTimer);
        S.fallbackRetryTimer = null;
        S.fallbackRetryCount = 0;
        S.fallbackCooldownUntil = 0;
        S.fallbackTranslationStatus = "active";
        renderSubtitles();
        renderSubtitleList();
      }
      return;
    }

    const runId = ++S.fallbackQueueRunId;
    S.fallbackQueueRunning = true;
    S.fallbackTranslationStatus = "translating";
    renderAll();

    try {
      const total = S.targetCues.length;
      const start = Math.max(0, Math.min(total - 1, priorityIndex | 0));
      const order = [];
      for (let i = start; i < total; i++) order.push(S.targetCues[i]);
      for (let i = 0; i < start; i++) order.push(S.targetCues[i]);

      let consecutiveErrors = 0;
      let i = 0;
      while (i < order.length) {
        if (runId !== S.fallbackQueueRunId || !S.extensionEnabled || S.nativeCues.length) break;
        const batch = [];
        let chars = 0;
        while (i < order.length && batch.length < 8) {
          const cue = order[i++];
          const key = fallbackCueKey(cue);
          if (S.fallbackNativeMap.has(key)) continue;
          const len = (cue.text || "").length;
          if (batch.length > 0 && chars + len + 1 > 900) {
            i--;
            break;
          }
          batch.push(cue);
          chars += len + 1;
        }
        if (!batch.length) continue;

        const outcome = await translateCueBatch(batch, sourceLang, nativeLang, runId);
        if (outcome === "stale") break;
        if (outcome === "permission" || outcome === "offline") {
          S.fallbackTranslationStatus = outcome;
          renderAll();
          break;
        }
        if (outcome === "ok") {
          consecutiveErrors = 0;
          clearTimeout(S.fallbackRetryTimer);
          S.fallbackRetryTimer = null;
          S.fallbackRetryCount = 0;
          S.fallbackCooldownUntil = 0;
          S.fallbackTranslationStatus = "active";
          renderSubtitles();
          renderSubtitleList();
        } else if (outcome === "error") {
          consecutiveErrors++;
          if (consecutiveErrors >= 2) {
            if (!S.fallbackNativeMap.size) S.fallbackTranslationStatus = "unavailable";
            const attempt = S.fallbackRetryCount = (S.fallbackRetryCount || 0) + 1;
            const delay = [15000, 45000, 120000][Math.min(attempt, 3) - 1];
            S.fallbackCooldownUntil = Date.now() + delay;
            if (attempt <= 3) {
              clearTimeout(S.fallbackRetryTimer);
              S.fallbackRetryTimer = setTimeout(
                () => {
                  S.fallbackRetryTimer = null;
                  startFallbackTranslation(Math.max(0, S.activeIndex), true);
                },
                delay
              );
            }
            renderAll();
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    } finally {
      if (runId === S.fallbackQueueRunId) S.fallbackQueueRunning = false;
    }
  }

  function renderSubtitles() {
    if (!UI.root) return;
    const cue = currentTargetCue();
    if (!cue) {
      S._lineSig = "";
      UI.target.textContent = "";
      UI.native.textContent = "";
      if (S.video) positionSubtitleOverlay(S.video.getBoundingClientRect());
      renderHint();
      return;
    }
    const natCue = nativeForCue(cue);
    const lang = S.settings.targetLang;
    // Rebuilding the line replaces the word spans, which cancels an in-progress hover
    // (the pause on hover triggers a re-render). Skip the rebuild when nothing that
    // affects this line has changed so hovering a word can open the card.
    const sig = [
      S.activeIndex, cue.text, lang, S.settings.nativeLang,
      S.settings.targetFontSize, S.settings.nativeFontSize,
      S.settings.showTarget ? 1 : 0, S.settings.showNative ? 1 : 0,
      S.settings.blurTarget ? 1 : 0, S.settings.blurNative ? 1 : 0,
      S.settings.highlightSavedWords ? 1 : 0, S.revealed ? 1 : 0,
      natCue ? natCue.text : "", S.state && S.state.savedItems ? S.state.savedItems.length : 0,
      S.state ? TLR.vocab.studyCount(S.state) : 0,
      S.fallbackTranslationStatus, S.fallbackTranslationSource, S.nativeTranslationState
    ].join("|");
    if (sig === S._lineSig) return;
    S._lineSig = sig;

    UI.target.replaceChildren();
    UI.target.classList.toggle("tlr-blur", !!S.settings.blurTarget && !S.revealed);

    UI.target.lang = TLR.langToBcp47(lang);
    UI.target.dir = lang === "ar" ? "rtl" : "auto";
    TLR.segment.words(cue.text, lang).forEach((w) => {
      if (w.isWord) {
        UI.target.appendChild(wordSpan(w.text, lang));
      } else {
        UI.target.appendChild(document.createTextNode(w.text));
      }
    });
    UI.target.style.display = S.settings.showTarget ? "" : "none";
    UI.target.style.fontSize = (S.settings.targetFontSize || 24) + "px";

    // native line
    const nativeLang = S.settings.nativeLang;
    UI.native.replaceChildren();
    UI.native.style.fontSize = (S.settings.nativeFontSize || 16) + "px";
    UI.native.style.display = S.settings.showNative ? "" : "none";
    UI.native.lang = TLR.langToBcp47(nativeLang);
    UI.native.dir = nativeLang === "ar" ? "rtl" : "auto";
    delete UI.native.dataset.source;
    delete UI.native.dataset.approx;
    if (natCue) {
      renderNativeText(UI.native, natCue.text, nativeLang);
      UI.native.dataset.source = natCue.fallback ? "fallback" : "track";
    } else if (S.fallbackTranslationStatus === "permission") {
      UI.native.replaceChildren(
        document.createTextNode("Translation needs permission "),
        Object.assign(el("button", { class: "tlr-inline-btn", type: "button", text: "Enable" }), {
          onclick: (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            chrome.runtime.sendMessage({ type: "tlr:openOptions", hash: "privacyChoice" });
          }
        })
      );
      UI.native.dataset.source = "unavailable";
    } else {
      UI.native.textContent = S.nativeTranslationError === "no-native-track"
        ? "Translating via " + (S.fallbackTranslationSource || "fallback translator") + "."
        : S.fallbackTranslationStatus === "translating" || S.fallbackTranslationStatus === "active"
        ? "Translating to " + TLR.langName(nativeLang) + "…"
        : S.nativeTranslationState === "unavailable"
            ? /\bHTTP 429\b/.test(S.nativeTranslationError)
              ? S.nativeRateLimitRetryPending
                ? "Translation rate-limited; retrying soon"
                : "Translation rate-limited (HTTP 429)"
              : S.nativeTranslationError
                ? "Auto-translation unavailable: " + S.nativeTranslationError
                : "YouTube auto-translation unavailable"
            : "Translating to " + TLR.langName(nativeLang) + "…";
      if (S.fallbackTranslationStatus !== "permission") {
        UI.native.dataset.source = S.nativeTranslationState === "unavailable" ? "unavailable" : "loading";
      }
      delete UI.native.dataset.approx;
    }
    UI.native.classList.toggle("tlr-blur", !!S.settings.blurNative && !S.revealed);
    if (S.video) positionSubtitleOverlay(S.video.getBoundingClientRect());

  }

  /* Colour-code saved/studied words inside the transcript panel rows. Falls back to a
   * single text node when nothing matches so long transcripts stay cheap to render. */
  function appendPanelWords(container, text, lang) {
    if (!text) return;
    const highlight = S.settings.highlightSavedWords;
    const parts = TLR.segment.words(text, lang);
    const isMarked = (w) => w.isWord && (isStudyFast(w.text, lang) || (highlight && isSavedFast(w.text, lang)));
    if (!parts.some(isMarked)) {
      container.textContent = text;
      return;
    }
    parts.forEach((w) => {
      if (!w.isWord) {
        container.appendChild(document.createTextNode(w.text));
        return;
      }
      const span = el("span", { class: "tlr-sub-word", text: w.text });
      if (isStudyFast(w.text, lang)) span.classList.add("tlr-study");
      else if (highlight && isSavedFast(w.text, lang)) span.classList.add("tlr-saved");
      container.appendChild(span);
    });
  }

  /* Native (translation) words are read-only: they keep the saved/study colour
   * coding but must not react to hover, click or keyboard. */
  function renderNativeText(container, text, displayLang) {
    const lang = displayLang || S.settings.nativeLang;
    if (!text) return;
    const highlight = S.settings.highlightSavedWords;
    const parts = TLR.segment.words(text, lang);
    const marked = parts.some((w) => w.isWord && (isStudyFast(w.text, lang) || (highlight && isSavedFast(w.text, lang))));
    if (!marked) {
      container.textContent = text;
      return;
    }
    parts.forEach((w) => {
      if (!w.isWord) {
        container.appendChild(document.createTextNode(w.text));
        return;
      }
      const span = el("span", { class: "tlr-word tlr-word-static", text: w.text });
      if (isStudyFast(w.text, lang)) span.classList.add("tlr-study");
      else if (highlight && isSavedFast(w.text, lang)) span.classList.add("tlr-saved");
      container.appendChild(span);
    });
  }

  function pauseForWordHover() {
    clearTimeout(S.hoverResumeTimer);
    if (!S.video || S.video.paused) return;
    S.hoverPauseWasPlaying = true;
    S.video.pause();
  }

  function pauseForWordClick() {
    clearTimeout(S.hoverResumeTimer);
    S.hoverPauseWasPlaying = false;
    if (S.video && !S.video.paused) S.video.pause();
  }

  function resumeAfterWordHover() {
    clearTimeout(S.hoverResumeTimer);
    S.hoverResumeTimer = setTimeout(() => {
      if (S.hoverPauseWasPlaying && S.video && S.video.paused) {
        safePlay(S.video);
      }
      S.hoverPauseWasPlaying = false;
    }, 100);
  }

  function wordSpan(word, lang) {
    const span = el("span", { class: "tlr-word", text: word, dataset: { word: TLR.utils.normalizeTerm(word), lang } });
    span.tabIndex = 0;
    span.setAttribute("role", "button");
    if (isStudyFast(word, lang)) span.classList.add("tlr-study");
    else if (S.settings.highlightSavedWords && isSavedFast(word, lang)) span.classList.add("tlr-saved");
    return span;
  }

  function wireWordEvents(container) {
    const wordOf = (event) => event.target.closest && event.target.closest(".tlr-word");
    const context = () => {
      const cue = currentTargetCue();
      return cue ? cue.text : "";
    };
    container.addEventListener("click", (event) => {
      const span = wordOf(event);
      if (!span) return;
      event.preventDefault();
      event.stopPropagation();
      pauseForWordClick();
      cancelCardClose();
      clearTimeout(S.hoverCardTimer);
      openCard(span.textContent, span.dataset.lang, context(), span, true);
    });
    container.addEventListener("keydown", (event) => {
      const span = wordOf(event);
      if (!span || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      event.stopPropagation();
      pauseForWordClick();
      cancelCardClose();
      clearTimeout(S.hoverCardTimer);
      openCard(span.textContent, span.dataset.lang, context(), span, true);
    });
    container.addEventListener("pointerover", (event) => {
      const span = wordOf(event);
      if (!span || span.contains(event.relatedTarget)) return;
      cancelCardClose();
      pauseForWordHover();
      clearTimeout(S.hoverCardTimer);
      S.hoverCardTimer = setTimeout(() => {
        if (span.isConnected) openCard(span.textContent, span.dataset.lang, context(), span, false);
      }, 150);
    });
    container.addEventListener("pointerout", (event) => {
      const span = wordOf(event);
      if (!span || span.contains(event.relatedTarget)) return;
      clearTimeout(S.hoverCardTimer);
      resumeAfterWordHover();
      scheduleCardClose();
    });
    container.addEventListener("contextmenu", (event) => {
      const span = wordOf(event);
      if (!span) return;
      event.preventDefault();
      event.stopPropagation();
      const word = span.textContent;
      const lang = span.dataset.lang;
      const key = TLR.vocab.keyFor(word, lang);
      const contextText = context();

      const entry = rightClickTracker.get(key);
      const now = Date.now();

      if (entry && now - entry.time < RIGHT_CLICK_WINDOW) {
        // Double right-click → study (orange)
        clearTimeout(entry.timer);
        rightClickTracker.delete(key);
        processRightClick(word, lang, contextText, true);
      } else {
        // Single right-click → wait for possible double-click
        if (entry && entry.timer) clearTimeout(entry.timer);
        const timer = setTimeout(() => {
          rightClickTracker.delete(key);
          processRightClick(word, lang, contextText, false);
        }, RIGHT_CLICK_WINDOW);
        rightClickTracker.set(key, { time: now, timer });
      }
    });
  }

  // Save / study / remove a word straight from the subtitles via right-click.
  // Single right-click on normal word → save (green)
  // Double fast right-click on normal word → study (orange)
  // Single right-click on saved (green) or study (orange) → remove (white)
  async function processRightClick(word, lang, contextText, isDouble) {
    const saved = isSavedFast(word, lang);
    const studying = isStudyFast(word, lang);
    const cur = currentTargetCue();

    if (studying) {
      // study → remove
      await write("removeStudy", word, lang);
      flash(ICONS.study + " Removed from study “" + TLR.utils.normalizeTerm(word) + "”");
    } else if (saved) {
      // saved → remove
      await write("remove", word, lang);
      flash(ICONS.star + " Removed “" + TLR.utils.normalizeTerm(word) + "”");
    } else if (isDouble) {
      // normal → study (orange)
      const res = await dictLookup(word, lang, false);
      await write("addStudy", word, lang, buildSavePayload({
        translation: res.translation || "",
        pos: res.pos || "",
        lemma: res.lemma || TLR.utils.normalizeTerm(word),
        context: contextText || "",
        startTime: cur ? cueToVideoTime(cur.start) : undefined
      }));
      flash(ICONS.study + " “" + TLR.utils.normalizeTerm(word) + "” marked as study (orange)");
    } else {
      // normal → save (green)
      const res = await dictLookup(word, lang, false);
      await write("add", word, lang, buildSavePayload({
        translation: res.translation || "",
        pos: res.pos || "",
        lemma: res.lemma || TLR.utils.normalizeTerm(word),
        context: contextText || "",
        startTime: cur ? cueToVideoTime(cur.start) : undefined
      }));
      flash(ICONS.saved + " Saved “" + TLR.utils.normalizeTerm(word) + "”");
    }
    renderSubtitles();
    renderSavedList();
    renderSubtitleList();
  }

  function renderHint() {
    if (!UI.hint) return;
    if (!S.extensionEnabled) {
      UI.hint.style.display = "none";
      return;
    }
    if (!S.video) {
      UI.hint.textContent = "Waiting for a video on this page…";
      UI.hint.style.display = "";
      return;
    }
    if (S.targetCues.length) {
      UI.hint.style.display = "none";
      return;
    }
    if (S.captionState === "none" || (isAnimeSite() && !S.targetCues.length && S.autoFetchStatus)) {
      if (S.siteMode === "aniworld-frame" || S.siteMode === "aniworld-top") {
        if (S.autoFetchStatus === "searching") {
          UI.hint.textContent = "Searching subtitle sources (OpenSubtitles, Kitsunekko, SubtitleCat, Gestdown, Podnapisi, Subf2m, anime.nexus)…";
        } else if (S.autoFetchStatus === "loading-nexus") {
          UI.hint.textContent = "Found on anime.nexus — capturing subtitle track…";
        } else if (S.autoFetchStatus === "needs-interaction" && S.autoFetchNexusTabId) {
          UI.hint.replaceChildren(
            document.createTextNode("anime.nexus tab opened — "),
            Object.assign(el("button", { class: "tlr-inline-btn", type: "button", text: "Open tab to load subtitle" }), {
              onclick: (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                chrome.runtime.sendMessage({ type: "tlr:focusTab", tabId: S.autoFetchNexusTabId }).catch(() => {});
              }
            })
          );
        } else {
          UI.hint.textContent = S.animeSavedCount === 0
            ? "No subtitles found automatically across sources — try another title or save from anime.nexus."
            : "No automatic match (" + S.animeSavedCount + " saved) — pick subtitle in popup or ☰ panel.";
        }
      } else {
        UI.hint.textContent = "This video has no captions available.";
      }
    } else {
      UI.hint.textContent = "Loading captions… subtitles appear here as soon as they are ready.";
    }
    UI.hint.style.display = "";
  }

  function renderControlStates() {
    if (!UI.toggle) return;
    UI.toggle.setAttribute("aria-checked", String(S.extensionEnabled));
    UI.toggle.classList.toggle("tlr-enabled", S.extensionEnabled);
    UI.toggle.dataset.state = S.extensionEnabled ? "on" : "off";
    UI.toggle.setAttribute(
      "aria-label",
      "Talal Reactor subtitles " + (S.extensionEnabled ? "on" : "off")
    );
    UI.toggle.title = S.extensionEnabled
      ? "Talal Reactor subtitles are ON — click to turn off"
      : "Talal Reactor subtitles are OFF — click to turn on";
    if (UI.toggleLabel) {
      UI.toggleLabel.textContent = S.extensionEnabled ? "ON" : "OFF";
      UI.toggleLabel.classList.toggle("tlr-on", S.extensionEnabled);
    }
    updateAnimeSaveButtonUI();
    updateOffsetControlsUI();
    if (UI.panelToggleBtn) {
      UI.panelToggleBtn.classList.toggle("tlr-on", S.panelOpen);
    }
    const videoPageActive = isVideoPage() && !!S.video;
    UI.subsWrap.hidden = !S.extensionEnabled || !S.youtubeCaptionsEnabled || !videoPageActive;
    const wasPanelHidden = UI.panel.hidden;
    UI.panel.hidden = !S.extensionEnabled || !S.youtubeCaptionsEnabled || !S.panelOpen || !videoPageActive;
    if (!UI.panel.hidden) {
      syncPanelTabUI();
      if (wasPanelHidden || (isYouTubeHost && !document.fullscreenElement && window.innerWidth > 640 && !UI.panel.classList.contains("tlr-panel-docked"))) {
        queueReposition();
      }
    }
    if (UI.panelCollapse) {
      UI.panel.classList.toggle("tlr-panel-collapsed", S.panelCollapsed);
      UI.panelCollapse.classList.toggle("tlr-collapse-flipped", S.panelCollapsed);
      UI.panelCollapse.setAttribute("aria-expanded", String(!S.panelCollapsed));
      UI.panelCollapse.setAttribute("aria-label", S.panelCollapsed ? "Expand transcript panel" : "Collapse transcript panel");
      UI.panelCollapse.title = S.panelCollapsed ? "Expand panel" : "Collapse panel";
    }
  }

  /* ------------------------------------------------------------------ *
   * Dictionary card
   * ------------------------------------------------------------------ */
  async function openCard(term, lang, contextText, anchorEl, persistent) {
    const request = { persistent: !!persistent, term: term, lang: lang, contextText: contextText, anchorEl: anchorEl };
    S.cardRequest = request;
    const card = UI.card;
    card.classList.toggle("tlr-card-preview", !persistent);
    card.hidden = false;
    card.replaceChildren();
    card.appendChild(el("div", { class: "tlr-card-loading", text: "Looking up “" + term + "”…" }));
    positionCard(anchorEl);

    try {
      if (!persistent) {
        const nativeLang = S.settings.nativeLang || "en";
        const hoverRes = await dictLookupHover(term, lang);
        if (S.cardRequest !== request) return;
        const cleanBidi = (v) => String(v || "").replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
        const variants = (hoverRes && Array.isArray(hoverRes.variants) ? hoverRes.variants : [])
          .map(cleanBidi)
          .filter(Boolean)
          .slice(0, 3);
        const preview = el("div", {
          class: "tlr-hover-translation",
          role: "tooltip",
          dir: nativeLang === "ar" ? "rtl" : "ltr"
        });
        if (variants.length) {
          variants.forEach((variant) => {
            preview.appendChild(el("div", { class: "tlr-hover-translation-line", text: variant }));
          });
        } else {
          preview.appendChild(el("div", { class: "tlr-hover-translation-line", text: "Can't translate right now" }));
        }
        card.replaceChildren(preview);
        positionCard(anchorEl);
        return;
      }

      let res = await dictLookup(term, lang, false);
      if (S.cardRequest !== request) return;
      card.classList.remove("tlr-card-preview");
      renderDictionaryResult(card, res, { term, lang, contextText, withStudy: true });
      positionCard(anchorEl);
    } catch (error) {
      if (S.cardRequest !== request) return;
      if (!persistent) {
        closeCard();
        return;
      }
      card.classList.remove("tlr-card-preview");
      card.replaceChildren(el("div", { class: "tlr-card-loading tlr-card-error", text: "Dictionary lookup unavailable" }));
      positionCard(anchorEl);
    }
  }

  function positionCard(anchorEl) {
    const card = UI.card;
    // When the card is refreshed (e.g. native language changed) the original word
    // span may already be replaced; keep the current position instead of jumping.
    if (anchorEl && !anchorEl.isConnected) return;
    const r = anchorEl ? anchorEl.getBoundingClientRect() : { left: window.innerWidth / 2, top: 120, width: 0, bottom: 140 };
    const gap = 10;
    const margin = 8;
    const cardW = card.offsetWidth || 290;
    const cardH = card.offsetHeight || 220;

    // Horizontal: centre the card on the word, then clamp it to the viewport.
    let left = r.left + r.width / 2 - cardW / 2;
    left = Math.max(margin, Math.min(window.innerWidth - cardW - margin, left));
    card.style.left = left + "px";

    // Vertical: always place the card above the word so it can never cover it.
    const top = Math.max(margin, r.top - gap - cardH);
    card.style.top = top + "px";
    card.classList.remove("tlr-below");
  }

  function cancelCardClose() {
    clearTimeout(S.cardCloseTimer);
    S.cardCloseTimer = null;
  }

  // Close a hover-opened (non-persistent) card after a short grace period so the
  // pointer can move from the word onto the card without dismissing it. Cards opened
  // by a click are persistent and are never closed by this.
  function scheduleCardClose(delay) {
    clearTimeout(S.cardCloseTimer);
    S.cardCloseTimer = setTimeout(() => {
      S.cardCloseTimer = null;
      if (!S.cardRequest || !S.cardRequest.persistent) {
        closeCard();
        resumeAfterWordHover();
      }
    }, typeof delay === "number" ? delay : 260);
  }

  function closeCard() {
    cancelCardClose();
    clearTimeout(S.hoverCardTimer);
    S.cardRequest = null;
    S.refreshCardButtons = null;
    if (UI.card) UI.card.hidden = true;
  }

  function onDocumentClick(event) {
    if (
      UI.drawer &&
      !UI.drawer.hidden &&
      !UI.drawer.contains(event.target) &&
      !(UI.playerSettings && UI.playerSettings.contains(event.target))
    ) {
      toggleDrawer(false);
    }
    if (!UI.card || UI.card.hidden || UI.card.contains(event.target)) return;
    closeCard();
  }

  /* ------------------------------------------------------------------ *
   * Playback actions
   * ------------------------------------------------------------------ */
  function tickTime() {
    return TLR.utils.clamp(S.video ? S.video.currentTime : 0, 0, S.video ? S.video.duration || 1e9 : 1e9);
  }

  function safePlay(video) {
    if (!video) return;
    try {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === "function") playPromise.catch(() => {});
    } catch (error) {
      /* Ignore rejected playback requests. */
    }
  }

  function togglePlay() {
    if (!S.video) return;
    if (S.video.paused) safePlay(S.video);
    else S.video.pause();
  }
  function seekTo(t) {
    if (!S.video) return;
    S.video.currentTime = Math.max(0, t);
  }
  function replayLine() {
    const cue = currentTargetCue();
    if (!cue || !S.video) return;
    seekTo(Math.max(0, cueToVideoTime(cue.start) - 0.05));
    S.pausedCueIndex = -1;
    safePlay(S.video);
  }
  function goPrev() {
    if (!S.targetCues.length || !S.video) return;
    const t = effectiveSubTime();
    let idx = TLR.subs.activeAt(S.targetCues, t);
    // if we're more than 1.5s into the current cue, restart it; otherwise go to the previous cue.
    const cur = S.targetCues[idx];
    if (cur && t - cur.start > 1.5) {
      seekTo(cueToVideoTime(cur.start));
    } else {
      idx = Math.max(0, idx - 1);
      seekTo(cueToVideoTime(S.targetCues[idx].start));
    }
    S.pausedCueIndex = -1;
  }
  function goNext() {
    if (!S.targetCues.length || !S.video) return;
    let idx = TLR.subs.activeAt(S.targetCues, effectiveSubTime());
    idx = Math.min(S.targetCues.length - 1, idx + 1);
    seekTo(cueToVideoTime(S.targetCues[idx].start));
    S.pausedCueIndex = -1;
  }
  function toggleReveal() {
    S.revealed = !S.revealed;
    renderSubtitles();
    renderControlStates();
  }
  function toggleLoop() {
    if (S.loopCue !== -1) {
      S.loopCue = -1;
      flash("Loop off");
      return;
    }
    if (S.activeIndex < 0 || !S.targetCues[S.activeIndex]) {
      flash("No subtitle line to loop");
      return;
    }
    S.loopCue = S.activeIndex;
    flash("🔁 Looping line");
  }

  function loopCheck() {
    const cue = S.targetCues[S.loopCue];
    if (cue && S.video && effectiveSubTime() >= cue.end - 0.04) seekTo(cueToVideoTime(cue.start));
  }
  function toggleDrawer(force) {
    if (!UI.drawer) return;
    const open = force === undefined ? UI.drawer.hidden : !!force;
    if (open && S.extensionEnabled && !S.panelOpen) togglePanel(true);
    UI.drawer.hidden = !open;
    positionSettingsDrawer();
    if (open) {
      const close = $('[data-name="close"]', UI.drawer);
      if (close) close.focus();
    } else if (UI.playerSettings) {
      UI.playerSettings.focus();
    }
  }
  async function saveSentence() {
    const cue = currentTargetCue();
    if (!cue) return;
    const nat = nativeForCue(cue);
    await write("add", cue.text, S.settings.targetLang, buildSavePayload({
      term: cue.text,
      lemma: cue.text,
      context: cue.text,
      contextTranslation: nat ? nat.text : "",
      translation: nat ? nat.text : "",
      startTime: cueToVideoTime(cue.start)
    }));
    flash(ICONS.saved + " Sentence saved");
    renderSubtitles();
    renderSavedList();
    renderSubtitleList();
  }

  function onTimeUpdate() {
    if (S.loopCue !== -1) return;
    if (!S.video || !S.targetCues.length) return;
    const cue = currentTargetCue();
    if (!cue) return;
  }

  /* ------------------------------------------------------------------ *
   * Settings update
   * ------------------------------------------------------------------ */
  async function updateSetting(key, value, silent) {
    S.settings = Object.assign({}, S.settings, { [key]: value });
    await write("patchSettings", { [key]: value });
    if (key === "subtitleBgOpacity") applySubtitleAppearance();
    if (!silent) {
      if (key === "targetLang" || key === "nativeLang") {
        resetCaptionState({ clearCues: true });
        if (S.video) gatherCues(S.video);
      }
      renderSubtitles();
      renderControlStates();
      if (key === "targetLang" || key === "nativeLang") refreshDictionaryLanguage();
    }
  }

  boot();
})();
