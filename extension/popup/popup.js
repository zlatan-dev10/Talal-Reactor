/* Talal Reactor - popup logic */
(function () {
  "use strict";
  const TLR = globalThis.TLR;
  const $ = (s) => document.querySelector(s);
  let renderRun = 0;
  let animeContext = null;
  let animeActiveTabId = null;
  let animeStore = null;
  let animeMatchedItem = null;
  let animeOffset = 0;
  let animeAutoStatus = null;
  let justSavedUntil = 0;
  const writeSettings = (patch) => chrome.runtime.sendMessage({
    type: "tlr:write",
    op: "patchSettings",
    args: [patch]
  }).then((response) => {
    if (!response || !response.ok) throw new Error((response && response.error) || "write failed");
    return response;
  });

  function fillLangSelect(sel, value) {
    if (!sel) return;
    if (!sel.options.length) {
      TLR.LANGS.forEach((l) => sel.append(new Option(l.name + " (" + l.code + ")", l.code)));
    }
    if (sel.value !== value) sel.value = value;
  }

  function renderStats(state) {
    const now = Date.now();
    const due = (state.savedItems || []).filter((it) => !it.srs || !it.srs.due || it.srs.due <= now).length;
    $("#wordCount").textContent = String((state.savedItems || []).length);
    $("#dueCount").textContent = String(due);
  }

  function setChecked(id, value) {
    const input = $("#" + id);
    if (input) input.checked = !!value;
  }

  function renderSettings(state) {
    const settings = TLR.settings(state);
    setChecked("tgExtensionEnabled", settings.extensionEnabled);
    setChecked("tgTarget", settings.showTarget);
    setChecked("tgNative", settings.showNative);
    setChecked("tgBlur", settings.blurNative);
    setChecked("tgHighlight", settings.highlightSavedWords);
    const status = $("#extensionStatus");
    if (status) status.textContent = settings.extensionEnabled ? "On" : "Off";
  }

  async function renderState(state) {
    const run = ++renderRun;
    const settings = TLR.settings(state);
    fillLangSelect($("#targetLang"), settings.targetLang);
    fillLangSelect($("#nativeLang"), settings.nativeLang);
    renderSettings(state);
    renderStats(state);
    const needsPermission = settings.nativeLang !== settings.targetLang &&
      settings.dictionaryProvider !== "offline";
    let hasPermission = false;
    if (needsPermission) {
      try {
        hasPermission = await chrome.permissions.contains({ origins: TLR.TRANSLATE_ORIGINS });
      } catch (error) {
        console.warn("Talal Reactor: could not check translation permission", error);
      }
    }
    if (run === renderRun) $("#translateNotice").hidden = !needsPermission || hasPermission;
  }

  function formatEpTag(season, episode) {
    return "S" + String(season == null ? 1 : season).padStart(2, "0") + "E" + String(episode == null ? 1 : episode).padStart(2, "0");
  }

  async function refreshAnimeSync() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs && tabs[0];
      animeActiveTabId = activeTab && activeTab.id ? activeTab.id : null;
      const [ctxRes, listRes, statusRes] = await Promise.all([
        animeActiveTabId ? chrome.runtime.sendMessage({ type: "tlr:getTabContext", tabId: animeActiveTabId }) : Promise.resolve(null),
        chrome.runtime.sendMessage({ type: "tlr:animeSubList", summaryOnly: true }),
        animeActiveTabId ? chrome.runtime.sendMessage({ type: "tlr:getAutoFetchStatus", tabId: animeActiveTabId }) : Promise.resolve(null)
      ]);
      animeContext = ctxRes && ctxRes.ok ? ctxRes.context : null;
      animeStore = TLR.anime.ensureStore(listRes && listRes.ok ? listRes.store : null);
      animeAutoStatus = statusRes && statusRes.ok ? statusRes.status : null;

      let matchRes = null;
      if (animeContext && (animeContext.site === "aniworld" || animeContext.site === "anime.nexus")) {
        matchRes = await chrome.runtime.sendMessage({
          type: "tlr:animeSubMatch",
          tabId: animeActiveTabId,
          query: animeContext
        });
      }
      animeMatchedItem = matchRes && matchRes.ok && matchRes.match ? matchRes.match.item : null;
      const matchType = matchRes && matchRes.ok && matchRes.match ? matchRes.match.matchType : "";
      animeOffset = matchRes && matchRes.ok && matchRes.match ? (Number(matchRes.match.offset) || 0) : 0;

      renderAnimeSyncUI(matchType);
    } catch (error) {
      console.warn("Talal Reactor: failed to load anime sync state", error);
    }
  }

  function renderAnimeSyncUI(matchType) {
    const store = animeStore || TLR.anime.ensureStore(null);
    const items = store.items || [];
    $("#animeSavedCount").textContent = items.length + " saved";

    const statusEl = $("#animeSyncStatus");
    const nexusControls = $("#animeNexusControls");
    const aniworldControls = $("#animeAniworldControls");
    const focusNexusBtn = $("#focusNexusTabBtn");
    const offsetWrap = $("#animeOffsetWrap");

    statusEl.classList.remove("pr-ok", "pr-warn");
    const site = animeContext && animeContext.site;
    if (aniworldControls) aniworldControls.hidden = site !== "aniworld";
    if (focusNexusBtn) {
      focusNexusBtn.hidden = !(animeAutoStatus && animeAutoStatus.status === "needs-interaction" && animeAutoStatus.nexusTabId);
    }

    if (site === "anime.nexus") {
      nexusControls.hidden = false;
      offsetWrap.hidden = false;
      const epLabel = animeContext.title + " · " + formatEpTag(animeContext.season, animeContext.episode);
      if (animeMatchedItem && (matchType === "exact" || matchType === "fuzzy")) {
        statusEl.textContent = "✓ Loaded from anime.nexus: " + epLabel + " (" + (animeMatchedItem.tracks || []).length + " track(s))";
        statusEl.classList.add("pr-ok");
      } else {
        statusEl.textContent = "Watching on anime.nexus: " + epLabel + ". Subtitles auto-load when played, or click Save below.";
      }
    } else if (site === "aniworld") {
      nexusControls.hidden = true;
      offsetWrap.hidden = !animeMatchedItem;
      const epLabel = animeContext.title + " · " + formatEpTag(animeContext.season, animeContext.episode);
      if (animeMatchedItem) {
        const how = matchType === "manual"
          ? "manual selection"
          : matchType === "alias"
            ? "saved title alias"
            : matchType === "fuzzy"
              ? "fuzzy match"
              : matchType === "recent"
                ? "recent episode match"
                : "auto-matched";
        const srcTag = animeMatchedItem.sourceSite ? " · " + animeMatchedItem.sourceSite : "";
        statusEl.textContent = "✓ " + epLabel + " → " + animeMatchedItem.title + " " + formatEpTag(animeMatchedItem.season, animeMatchedItem.episode) + " (" + how + srcTag + ")";
        statusEl.classList.add("pr-ok");
      } else if (animeAutoStatus && animeAutoStatus.status === "searching") {
        statusEl.textContent = "Searching OpenSubtitles, Kitsunekko, SubtitleCat & anime.nexus for " + epLabel + "…";
      } else if (animeAutoStatus && animeAutoStatus.status === "loading-nexus") {
        statusEl.textContent = "Capturing subtitle from anime.nexus for " + epLabel + "…";
      } else if (animeAutoStatus && animeAutoStatus.status === "needs-interaction") {
        statusEl.textContent = "anime.nexus tab opened for " + epLabel + ". Click Open Tab to complete loading.";
        statusEl.classList.add("pr-warn");
      } else {
        statusEl.textContent = "No automatic match for " + epLabel + ". Click Auto-Fetch or Try anime.nexus below.";
        statusEl.classList.add("pr-warn");
      }
    } else {
      nexusControls.hidden = true;
      offsetWrap.hidden = true;
      statusEl.textContent = items.length
        ? "Subtitles loaded for the current episode. Open aniworld.to to sync automatically."
        : "Visit an episode on anime.nexus to load subtitles, then watch on aniworld.to.";
    }

    $("#animeOffsetValue").textContent = TLR.anime.formatOffset(animeOffset);
  }

  async function setPopupOffset(nextOffset) {
    animeOffset = Math.round((Number(nextOffset) || 0) * 10) / 10;
    $("#animeOffsetValue").textContent = TLR.anime.formatOffset(animeOffset);
    const offsetKey = (animeContext && animeContext.episodeKey) || (animeMatchedItem && animeMatchedItem.id) || "";
    if (!offsetKey) return;
    await chrome.runtime.sendMessage({
      type: "tlr:animeSubSetOffset",
      tabId: animeActiveTabId,
      offsetKey,
      offset: animeOffset
    });
  }

  function formatBackupTime(iso) {
    if (!iso) return "never";
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? d.toLocaleString() : String(iso);
  }

  function setBackupStatus(text, tone) {
    const el = $("#backupStatusLine");
    if (!el) return;
    el.classList.remove("pr-ok", "pr-warn");
    if (tone === "ok") el.classList.add("pr-ok");
    else if (tone === "warn") el.classList.add("pr-warn");
    el.textContent = text || "";
    el.hidden = !text;
  }

  async function renderBackupNotice() {
    const notice = $("#backupNotice");
    const text = $("#backupNoticeText");
    const saveBtn = $("#saveBackupBtn");
    const changeBtn = $("#changeBackupFileBtn");
    if (!notice || !text || !globalThis.TLRBackup) return;
    try {
      const meta = await globalThis.TLRBackup.readMeta();
      const needsAlert =
        meta.configured &&
        (meta.status === "needs-reconnect" ||
          meta.status === "error" ||
          meta.status === "paused-empty" ||
          meta.status === "paused-drop" ||
          meta.status === "paused-unreadable");
      notice.hidden = !needsAlert;
      if (needsAlert) {
        text.textContent = meta.status === "needs-reconnect"
          ? "Backup file access lost — reconnect to resume."
          : meta.status === "paused-drop" || meta.status === "paused-empty" || meta.status === "paused-unreadable"
            ? "Auto-backup paused to protect your file."
            : meta.lastError || "Auto-backup failed — check Settings.";
      }
      if (saveBtn) {
        if (Date.now() < justSavedUntil) {
          saveBtn.textContent = "Saved!";
        } else {
          saveBtn.textContent = meta.configured ? "Save backup" : "Choose & save backup";
        }
        saveBtn.title = meta.configured && meta.fileName
          ? "Save latest data to " + meta.fileName
          : "Choose where to save your backup file";
      }
      if (changeBtn) {
        changeBtn.hidden = !meta.configured;
      }
      if (meta.configured) {
        if (needsAlert && meta.lastError) {
          setBackupStatus(meta.lastError, "warn");
        } else if (Date.now() < justSavedUntil) {
          setBackupStatus(
            "✓ Saved to " + (meta.fileName || globalThis.TLRBackup.core.DEFAULT_FILENAME) +
            " · " + formatBackupTime(meta.lastSavedAt),
            "ok"
          );
        } else if (meta.fileName) {
          setBackupStatus(
            meta.fileName + " · Last saved: " + formatBackupTime(meta.lastSavedAt),
            ""
          );
        } else {
          setBackupStatus("Last saved: " + formatBackupTime(meta.lastSavedAt), "");
        }
      } else {
        setBackupStatus("", "");
      }
    } catch (e) {
      notice.hidden = true;
    }
  }

  function openBackupSettings(hash) {
    chrome.tabs.create({ url: chrome.runtime.getURL("options/options.html#" + (hash || "autoBackup")) });
  }

  async function saveBackupNow() {
    const B = globalThis.TLRBackup;
    const saveBtn = $("#saveBackupBtn");
    if (!B || !saveBtn) return;

    saveBtn.disabled = true;
    const prevLabel = saveBtn.textContent;
    saveBtn.textContent = "Saving…";

    try {
      const meta = await B.readMeta();
      const handle = await B.loadHandle().catch(() => null);

      if (!meta.configured || !handle) {
        setBackupStatus("Opening Settings so you can choose your backup file…", "warn");
        openBackupSettings("changeBackup");
        return;
      }

      if (meta.paused) {
        setBackupStatus(meta.lastError || "Backup paused to protect your file. Opening Settings…", "warn");
        openBackupSettings("autoBackup");
        return;
      }

      let perm = "granted";
      if (typeof handle.queryPermission === "function") {
        try {
          perm = await handle.queryPermission({ mode: "readwrite" });
        } catch (err) {
          perm = "prompt";
        }
      }
      if (perm !== "granted") {
        const msg = "Backup file access was lost. Click Reconnect file in Settings and choose \"Allow on every visit\".";
        const next = await B.writeMeta({ status: "needs-reconnect", lastError: msg, dirty: true });
        B.updateBadge(next);
        setBackupStatus(msg, "warn");
        openBackupSettings("autoBackup");
        return;
      }

      // Detect moved, renamed, or deleted files instead of silently creating a stray file.
      if (typeof handle.getFile === "function") {
        try {
          await handle.getFile();
        } catch (err) {
          if (err && err.name === "NotFoundError") {
            const msg = "Backup file not found (moved or renamed). Click Change file to locate it.";
            const next = await B.writeMeta({ status: "error", lastError: msg, dirty: true });
            B.updateBadge(next);
            setBackupStatus(msg, "warn");
            await renderBackupNotice();
            return;
          }
          if (err && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
            const msg = "Backup file access was denied. Click Reconnect file in Settings.";
            const next = await B.writeMeta({ status: "needs-reconnect", lastError: msg, dirty: true });
            B.updateBadge(next);
            setBackupStatus(msg, "warn");
            openBackupSettings("autoBackup");
            return;
          }
        }
      }

      const res = await B.runSave();
      if (res && res.ok) {
        justSavedUntil = Date.now() + 1800;
        saveBtn.textContent = "Saved!";
        setBackupStatus(
          "✓ Saved to " + (res.fileName || meta.fileName || B.core.DEFAULT_FILENAME) +
          " · " + formatBackupTime(res.savedAt),
          "ok"
        );
        setTimeout(() => {
          justSavedUntil = 0;
          if (saveBtn.isConnected) renderBackupNotice();
        }, 1850);
      } else {
        const errMsg = (res && res.error) || "Could not save backup file.";
        setBackupStatus(errMsg, "warn");
        await renderBackupNotice();
      }
    } catch (err) {
      setBackupStatus("Save failed: " + ((err && err.message) || String(err)), "warn");
    } finally {
      saveBtn.disabled = false;
      if (saveBtn.textContent === "Saving…") saveBtn.textContent = prevLabel;
    }
  }

  async function init() {
    const state = await TLR.storage.ensure();
    renderState(state);
    renderBackupNotice();
    const fixBackupBtn = $("#fixBackupBtn");
    if (fixBackupBtn) {
      fixBackupBtn.addEventListener("click", () => {
        openBackupSettings("autoBackup");
      });
    }
    const saveBackupBtn = $("#saveBackupBtn");
    if (saveBackupBtn) {
      saveBackupBtn.addEventListener("click", () => saveBackupNow());
    }
    const changeBackupFileBtn = $("#changeBackupFileBtn");
    if (changeBackupFileBtn) {
      changeBackupFileBtn.addEventListener("click", () => openBackupSettings("changeBackup"));
    }

    async function patch(key, value) {
      try {
        const update = { [key]: value };
        if (key === "targetLang" || key === "nativeLang") {
          update.languageUpdatedAt = Date.now();
        }
        await writeSettings(update);
        if (key === "targetLang" || key === "nativeLang") {
          renderState(await TLR.storage.ensure());
        }
      } catch (error) {
        console.error("Talal Reactor: failed to save popup setting", error);
      }
    }

    $("#targetLang").addEventListener("change", (e) => patch("targetLang", e.target.value));
    $("#nativeLang").addEventListener("change", (e) => patch("nativeLang", e.target.value));
    $("#tgExtensionEnabled").addEventListener("change", (e) => patch("extensionEnabled", e.target.checked));
    $("#tgTarget").addEventListener("change", (e) => patch("showTarget", e.target.checked));
    $("#tgNative").addEventListener("change", (e) => patch("showNative", e.target.checked));
    $("#tgBlur").addEventListener("change", (e) => patch("blurNative", e.target.checked));
    $("#tgHighlight").addEventListener("change", (e) => patch("highlightSavedWords", e.target.checked));

    $("#openWebsite").addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "tlr:openWebsite" });
    });
    $("#grantTranslate").addEventListener("click", () => {
      chrome.permissions.request({ origins: TLR.TRANSLATE_ORIGINS }).catch(() => {});
    });
    $("#openOptions").addEventListener("click", () => {
      chrome.runtime.openOptionsPage();
    });

    $("#saveAnimeSubNow").addEventListener("click", async () => {
      const btn = $("#saveAnimeSubNow");
      if (!animeActiveTabId) return;
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        const res = await chrome.tabs.sendMessage(animeActiveTabId, { type: "tlr:saveCurrentAnimeSub" });
        await refreshAnimeSync();
        if (!res || !res.ok) {
          $("#animeSyncStatus").textContent = "No .vtt/.srt track detected yet. Start playing the video on anime.nexus and try again.";
          $("#animeSyncStatus").classList.add("pr-warn");
        }
      } catch (e) {
        $("#animeSyncStatus").textContent = "Reload the anime.nexus tab and start playback to extract subtitles.";
        $("#animeSyncStatus").classList.add("pr-warn");
      } finally {
        btn.disabled = false;
        btn.textContent = "Save Subtitle Now";
      }
    });

    const runAutoFetchFromPopup = async (preferAnimeNexus) => {
      if (!animeContext || !animeActiveTabId) return;
      const statusEl = $("#animeSyncStatus");
      statusEl.classList.remove("pr-ok", "pr-warn");
      statusEl.textContent = preferAnimeNexus
        ? "Searching anime.nexus and loading subtitle…"
        : "Searching OpenSubtitles, Kitsunekko, SubtitleCat & anime.nexus…";
      const fetchBtn = $("#autoFetchAnimeSubBtn");
      const nexusBtn = $("#tryAnimeNexusBtn");
      fetchBtn.disabled = true;
      nexusBtn.disabled = true;
      try {
        await chrome.runtime.sendMessage({
          type: "tlr:autoFetchAnimeSub",
          tabId: animeActiveTabId,
          query: animeContext,
          preferAnimeNexus: !!preferAnimeNexus,
          force: true
        });
      } finally {
        fetchBtn.disabled = false;
        nexusBtn.disabled = false;
        await refreshAnimeSync();
      }
    };
    $("#autoFetchAnimeSubBtn").addEventListener("click", () => runAutoFetchFromPopup(false));
    $("#tryAnimeNexusBtn").addEventListener("click", () => runAutoFetchFromPopup(true));
    $("#focusNexusTabBtn").addEventListener("click", async () => {
      if (animeAutoStatus && animeAutoStatus.nexusTabId) {
        await chrome.runtime.sendMessage({ type: "tlr:focusTab", tabId: animeAutoStatus.nexusTabId });
      }
    });

    document.querySelectorAll("[data-offset-delta]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delta = parseFloat(btn.getAttribute("data-offset-delta") || "0");
        setPopupOffset(animeOffset + delta);
      });
    });
    $("#animeOffsetReset").addEventListener("click", () => setPopupOffset(0));

    refreshAnimeSync();

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "session" && changes[TLR.ANIME_SUBS_KEY || "tlr_anime_subs"]) {
          refreshAnimeSync();
        }
        if (area === "local" && globalThis.TLRBackup && changes[globalThis.TLRBackup.core.META_KEY]) {
          renderBackupNotice();
        }
      });
    }

    TLR.storage.subscribe((newState, previousState) => {
      const settingsChanged = !previousState ||
        JSON.stringify(previousState.settings) !== JSON.stringify(newState.settings);
      const vocabChanged = !previousState ||
        previousState.savedItems.length !== newState.savedItems.length ||
        previousState.studyItems.length !== newState.studyItems.length;
      const statsChanged = !previousState ||
        JSON.stringify(previousState.stats) !== JSON.stringify(newState.stats);
      if (settingsChanged || vocabChanged || statsChanged) renderState(newState);
    });

    chrome.permissions.onAdded.addListener(async () => renderState(await TLR.storage.ensure()));
    chrome.permissions.onRemoved.addListener(async () => renderState(await TLR.storage.ensure()));
  }

  document.addEventListener("DOMContentLoaded", init);
})();
