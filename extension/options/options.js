/* Talal Reactor - options page logic */
(function () {
  "use strict";
  const TLR = globalThis.TLR;
  const $ = (s) => document.querySelector(s);
  const writeSettings = (patch) => chrome.runtime.sendMessage({
    type: "tlr:write",
    op: "patchSettings",
    args: [patch]
  }).then((response) => {
    if (!response || !response.ok) throw new Error((response && response.error) || "write failed");
    return response;
  });
  const DICTIONARY_ORIGINS = [
    "https://en.wiktionary.org/*",
    "https://api.dictionaryapi.dev/*",
    "https://freedictionaryapi.com/*",
    "https://api.datamuse.com/*",
    "https://jisho.org/*",
    "https://api.mymemory.translated.net/*",
    "https://lingva.ml/*",
    "https://translate.googleapis.com/*"
  ];

  let state;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), 1800);
  }

  function fillLangSelect(sel, value) {
    if (!sel) return;
    if (!sel.options.length) {
      TLR.LANGS.forEach((l) => sel.append(new Option(l.name + " (" + l.code + ")", l.code)));
    }
    if (sel.value !== value) sel.value = value;
  }

  function renderState(nextState) {
    state = nextState;
    state.settings = TLR.settings(nextState);
    const settings = state.settings;

    fillLangSelect($("#targetLang"), settings.targetLang);
    fillLangSelect($("#nativeLang"), settings.nativeLang);

    [
      ["targetFontSize", settings.targetFontSize],
      ["nativeFontSize", settings.nativeFontSize],
      ["showTarget", settings.showTarget],
      ["showNative", settings.showNative],
      ["blurNative", settings.blurNative],
      ["blurTarget", settings.blurTarget],
      ["showControls", settings.showControls],
      ["highlightSavedWords", settings.highlightSavedWords],
      ["extensionEnabled", settings.extensionEnabled],
      ["dictionaryProvider", settings.dictionaryProvider],
      ["dictionaryEndpoint", settings.dictionaryEndpoint],
      ["requestTimeoutMs", settings.requestTimeoutMs]
    ].forEach(([id, value]) => {
      const node = $("#" + id);
      if (!node) return;
      if (node === document.activeElement) return;
      if (node.type === "checkbox") node.checked = !!value;
      else node.value = String(value == null ? "" : value);
    });

    $("#playbackRate").value = String(settings.playbackRate || 1);
    $("#siteYoutube").checked = !settings.enabledSites || settings.enabledSites.youtube !== false;
    $("#websiteUrl").value = settings.websiteUrl || "";
    const freshBanner = $("#freshRestoreBanner");
    if (freshBanner && globalThis.TLRLanguageSync) {
      freshBanner.hidden = !globalThis.TLRLanguageSync.isFreshInstall(nextState);
    }
    updateLookupChoiceNotice(settings);
  }

  async function updateLookupChoiceNotice(settings) {
    let hasPermission = true;
    if (settings.dictionaryProvider === "wiktionary") {
      try {
        hasPermission = await chrome.permissions.contains({ origins: DICTIONARY_ORIGINS });
      } catch (error) {
        console.warn("Talal Reactor: could not check Wiktionary permission", error);
        hasPermission = false;
      }
    }
    const current = TLR.settings(state);
    if (
      current.dictionaryProvider !== settings.dictionaryProvider
    ) return;
    $("#privacyChoice").hidden = settings.dictionaryProvider !== "wiktionary" || hasPermission;
  }

  async function save(patch) {
    try {
      await writeSettings(patch || {});
      toast("Saved");
    } catch (error) {
      toast("Save failed: " + error.message);
    }
  }

  function bind(id, key, type) {
    const node = $("#" + id);
    if (!node) {
      console.warn("Talal Reactor: missing options control #" + id);
      return;
    }
    if (type === "bool") {
      node.checked = !!state.settings[key];
      node.addEventListener("change", () => {
        state.settings[key] = node.checked;
        save({ [key]: node.checked });
      });
    } else if (type === "number") {
      node.value = state.settings[key];
      node.addEventListener("change", () => {
        state.settings[key] = Number(node.value);
        save({ [key]: Number(node.value) });
      });
    } else if (type === "float") {
      node.value = state.settings[key];
      node.addEventListener("change", () => {
        state.settings[key] = parseFloat(node.value);
        save({ [key]: parseFloat(node.value) });
      });
    } else {
      node.value = state.settings[key] || "";
      node.addEventListener("change", () => {
        state.settings[key] = node.value.trim();
        save({ [key]: node.value.trim() });
      });
    }
  }

  function toCSV(rows, sep) {
    const esc = (v) => {
      let s = String(v == null ? "" : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /["\n\r\t,;]/.test(s) || sep === "\t" ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return rows.map((r) => r.map(esc).join(sep)).join("\n");
  }

  function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function exportRows() {
    return (state.savedItems || []).map((it) => [
      it.term, it.translation, it.pos, it.context, it.lang, it.sourceUrl, it.createdAt, it.startTime
    ]);
  }

  function videoLink(item) {
    try {
      const url = new URL(item.sourceUrl);
      if (!/(^|\.)youtube\.com$/.test(url.hostname) || !url.searchParams.get("v")) return "";
      const output = new URL("https://www.youtube.com/watch");
      output.searchParams.set("v", url.searchParams.get("v"));
      if (Number.isFinite(item.startTime)) {
        output.searchParams.set("t", Math.max(0, Math.floor(item.startTime - 1)) + "s");
      }
      return output.href;
    } catch (error) {
      return "";
    }
  }

  const str = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : "");
  function sanitizeItem(item) {
    if (!item || typeof item.term !== "string" || !item.term.trim()) return null;
    const now = Date.now();
    const srs = item.srs && typeof item.srs === "object" ? item.srs : {};
    return {
      id: TLR.utils.uuid(),
      term: str(item.term, 300),
      surface: str(item.surface || item.term, 300),
      lemma: str(item.lemma || item.term, 300),
      lang: TLR.LANGS.some((language) => language.code === item.lang) ? item.lang : "",
      translation: str(item.translation, 500),
      pos: str(item.pos, 40),
      context: str(item.context, 1000),
      contextTranslation: str(item.contextTranslation, 1000),
      sourceUrl: /^https?:\/\//i.test(item.sourceUrl || "") ? str(item.sourceUrl, 500) : "",
      sourceTitle: str(item.sourceTitle, 200),
      startTime: Number.isFinite(item.startTime) ? item.startTime : undefined,
      tags: Array.isArray(item.tags) ? item.tags.slice(0, 20).map((tag) => str(tag, 40)) : [],
      createdAt: Number(item.createdAt) || now,
      updatedAt: now,
      srs: {
        box: Math.min(9, Math.max(1, srs.box | 0 || 1)),
        due: Number(srs.due) || now,
        reps: srs.reps | 0,
        lapses: srs.lapses | 0
      }
    };
  }

  async function init() {
    state = await TLR.storage.ensure();
    state.settings = TLR.settings(state);
    await updateLookupChoiceNotice(state.settings);
    if (location.hash === "#privacyChoice") {
      const privacyChoice = $("#privacyChoice");
      privacyChoice.hidden = false;
      privacyChoice.scrollIntoView();
    }

    fillLangSelect($("#targetLang"), state.settings.targetLang);
    fillLangSelect($("#nativeLang"), state.settings.nativeLang);
    const freshBanner = $("#freshRestoreBanner");
    if (freshBanner && globalThis.TLRLanguageSync) {
      freshBanner.hidden = !globalThis.TLRLanguageSync.isFreshInstall(state);
    }
    $("#targetLang").addEventListener("change", (e) => {
      const ts = Date.now();
      state.settings.targetLang = e.target.value;
      state.settings.languageUpdatedAt = ts;
      save({ targetLang: e.target.value, languageUpdatedAt: ts });
    });
    $("#nativeLang").addEventListener("change", (e) => {
      const ts = Date.now();
      state.settings.nativeLang = e.target.value;
      state.settings.languageUpdatedAt = ts;
      save({ nativeLang: e.target.value, languageUpdatedAt: ts });
    });

    bind("targetFontSize", "targetFontSize", "number");
    bind("nativeFontSize", "nativeFontSize", "number");
    bind("showTarget", "showTarget", "bool");
    bind("showNative", "showNative", "bool");
    bind("blurNative", "blurNative", "bool");
    bind("blurTarget", "blurTarget", "bool");
    bind("showControls", "showControls", "bool");
    bind("highlightSavedWords", "highlightSavedWords", "bool");
    bind("extensionEnabled", "extensionEnabled", "bool");
    $("#dictionaryProvider").addEventListener("change", (event) => {
      chooseLookupProvider(event.target.value);
    });
    bind("requestTimeoutMs", "requestTimeoutMs", "number");

    const dictionaryEndpoint = $("#dictionaryEndpoint");
    dictionaryEndpoint.addEventListener("change", async () => {
      const endpoint = TLR.validateEndpoint(dictionaryEndpoint.value.trim());
      if (!endpoint) {
        dictionaryEndpoint.value = state.settings.dictionaryEndpoint || "";
        toast("Endpoint must use HTTPS or a localhost HTTP address.");
        return;
      }
      try {
        const origin = new URL(endpoint).origin + "/*";
        const granted = await chrome.permissions.request({ origins: [origin] });
        if (!granted) {
          dictionaryEndpoint.value = state.settings.dictionaryEndpoint || "";
          toast("Host permission was not granted.");
          return;
        }
        state.settings.dictionaryEndpoint = endpoint;
        await save({ dictionaryEndpoint: endpoint });
      } catch (error) {
        dictionaryEndpoint.value = state.settings.dictionaryEndpoint || "";
        toast("Could not request endpoint permission: " + error.message);
      }
    });

    // playback speed
    const rate = $("#playbackRate");
    rate.value = String(state.settings.playbackRate || 1);
    rate.addEventListener("change", () => {
      state.settings.playbackRate = parseFloat(rate.value);
      save({ playbackRate: parseFloat(rate.value) });
    });

    // enabled sites (YouTube only)
    const siteYoutube = $("#siteYoutube");
    if (siteYoutube) {
      siteYoutube.checked = !state.settings.enabledSites || state.settings.enabledSites.youtube !== false;
      siteYoutube.addEventListener("change", (e) => {
        writeSettings({
          enabledSites: Object.assign({}, state.settings.enabledSites, { youtube: e.target.checked })
        }).then(() => toast("Saved"), (error) => toast("Save failed: " + error.message));
      });
    }

    TLR.storage.subscribe((newState, previousState) => {
      const settingsChanged = !previousState ||
        JSON.stringify(previousState.settings) !== JSON.stringify(newState.settings);
      const vocabChanged = !previousState ||
        previousState.savedItems.length !== newState.savedItems.length ||
        previousState.studyItems.length !== newState.studyItems.length;
      state = newState;
      if (settingsChanged || vocabChanged) renderState(newState);
    });

    // website url (empty = the companion website bundled inside the extension)
    const website = state.settings.websiteUrl || "";
    $("#websiteUrl").value = website;
    $("#websiteUrl").addEventListener("change", () => {
      const value = $("#websiteUrl").value.trim();
      if (value) {
        try {
          const url = new URL(value);
          if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("URL must use http or https.");
        } catch (error) {
          $("#websiteUrl").value = state.settings.websiteUrl || "";
          toast("Invalid website URL. Use http:// or https://, or leave empty.");
          return;
        }
      }
      state.settings.websiteUrl = value;
      save({ websiteUrl: value });
    });
    $("#openWebsite").addEventListener("click", () => chrome.runtime.sendMessage({ type: "tlr:openWebsite" }));
    $("#pairWebsite").addEventListener("click", async () => {
      const value = $("#websiteUrl").value.trim();
      if (!value) {
        toast("The bundled website pairs automatically; no token needed.");
        return;
      }
      try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Use an http or https website URL.");
        const token = crypto.randomUUID();
        await chrome.storage.local.set({ tlr_pairing: { origin: url.origin, token } });
        const output = $("#pairingToken");
        output.textContent = "Pairing token: " + token;
        output.hidden = false;
        toast("Pairing token generated.");
      } catch (error) {
        toast("Could not pair website: " + error.message);
      }
    });
    // TODO: This remains dormant until the website is relayed through a content script on its own HTTPS origin.
    $("#useWiktionary").addEventListener("click", () => chooseLookupProvider("wiktionary"));
    $("#keepOffline").addEventListener("click", () => chooseLookupProvider("offline"));

    initAutoBackupUI();

    // data management
    $("#exportJson").addEventListener("click", async () => {
      const B = globalThis.TLRBackup;
      if (B && B.hasPickerSupport()) {
        const proceed = window.confirm(
          "Don't save inside the extension or project folder.\n" +
          "Anyone you give that folder to would get your data.\n\n" +
          "When Chrome asks for permission, choose \"Allow on every visit\" so the Save button in the popup can update this file later.\n\n" +
          "Continue to choose where to export?"
        );
        if (!proceed) return;
        try {
          const handle = await B.pickSaveHandle();
          const granted = await B.ensureWritePermission(handle);
          if (!granted) {
            toast("Write permission was not granted.");
            return;
          }
          const meta = await B.readMeta();
          await B.saveHandle(handle);
          await B.writeMeta({
            configured: true,
            fileName: handle.name || B.core.DEFAULT_FILENAME,
            paused: false,
            dropInfo: null,
            dirty: true,
            lastError: ""
          });
          const res = await B.runSave({ force: true });
          if (res && res.ok) {
            toast("Exported & remembered: " + (res.fileName || handle.name || B.core.DEFAULT_FILENAME));
          } else {
            // Fallback to download only if the direct write unexpectedly failed.
            toast((res && res.error) || "Could not write directly to the chosen file.");
            const extras = await B.readExtras();
            const payload = B.core.buildBackupPayload(state, extras, { includeApiKey: meta.includeApiKey === true });
            download("talal-reactor-backup.json", JSON.stringify(payload, null, 2), "application/json");
          }
        } catch (err) {
          if (err && err.name !== "AbortError") {
            toast("Export failed: " + err.message);
          }
        }
        return;
      }
      download("talal-reactor-backup.json", JSON.stringify(state, null, 2), "application/json");
    });
    $("#exportCsv").addEventListener("click", () => {
      download(
        "talal-reactor-vocab.csv",
        toCSV([["term", "translation", "pos", "context", "lang", "sourceUrl", "createdAt", "startTime"], ...exportRows()], ","),
        "text/csv"
      );
    });
    $("#exportTsv").addEventListener("click", () => {
      download(
        "talal-reactor-anki.tsv",
        toCSV(
          [
            ["Front", "Back", "Context", "Source", "Tags"],
            ...(state.savedItems || []).map((item) => {
              const link = videoLink(item);
              const source = link
                ? '<a href="' + TLR.utils.escapeHtml(link) + '">' + TLR.utils.escapeHtml(item.sourceTitle || "video") + "</a>"
                : "";
              return [
                item.term,
                item.translation,
                TLR.utils.escapeHtml(item.context || ""),
                source,
                "talal-reactor " + (item.lang || "")
              ];
            })
          ],
          "\t"
        ),
        "text/tab-separated-values"
      );
    });

    $("#importFile").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const incoming = Array.isArray(data) ? data : data && Array.isArray(data.savedItems) ? data.savedItems : [];
        let added = 0;
        state = await TLR.storage.mutate((current) => {
          current.savedItems = current.savedItems || [];
          current.studyItems = current.studyItems || [];
          for (const source of incoming) {
            const item = sanitizeItem(source);
            if (!item || TLR.vocab.find(current, item.term, item.lang)) continue;
            current.savedItems.push(item);
            added++;
          }
          if (data && !Array.isArray(data) && Array.isArray(data.studyItems)) {
            for (const source of data.studyItems) {
              const item = sanitizeItem(source);
              if (!item || TLR.vocab.isStudy(current, item.term, item.lang)) continue;
              const key = TLR.vocab.keyFor(item.term, item.lang);
              current.savedItems = current.savedItems.filter((saved) =>
                TLR.vocab.keyFor(saved.term, saved.lang) !== key
              );
              current.studyItems.unshift(item);
            }
          }
          return current;
        });
        toast("Imported " + added + " item(s)");
      } catch (err) {
        toast("Import failed: " + err.message);
      }
      e.target.value = "";
    });

    $("#clearData").addEventListener("click", async () => {
      if (!confirm("Erase ALL local Talal Reactor data (vocabulary, settings, profile)? This cannot be undone.")) return;
      await TLR.storage.mutate((current) => {
        const initial = TLR.createInitialState();
        Object.keys(current).forEach((key) => delete current[key]);
        Object.assign(current, initial);
      });
      await chrome.storage.local.remove(["tlr_pairing", "tlr_tx_cache"]);
      state = await TLR.storage.ensure();
      toast("All local data erased");
      setTimeout(() => location.reload(), 600);
    });
  }

  async function chooseLookupProvider(provider) {
    try {
      if (provider === "wiktionary") {
        const granted = await chrome.permissions.request({
          origins: DICTIONARY_ORIGINS
        });
        if (!granted) {
          $("#dictionaryProvider").value = state.settings.dictionaryProvider || "offline";
          toast("Online lookup permission was not granted.");
          return;
        }
      }
      await writeSettings({ dictionaryProvider: provider, lookupChoiceMade: true });
      state.settings.dictionaryProvider = provider;
      state.settings.lookupChoiceMade = true;
      $("#privacyChoice").hidden = true;
      toast("Saved");
    } catch (error) {
      const provider = $("#dictionaryProvider");
      if (provider) provider.value = state.settings.dictionaryProvider || "offline";
      toast("Could not save lookup preference: " + error.message);
    }
  }

  function initAutoBackupUI() {
    const B = globalThis.TLRBackup;
    if (!B) return;
    const unsupported = $("#backupUnsupported");
    const chooseBtn = $("#chooseBackupBtn");
    const connectBtn = $("#connectExistingBackupBtn");
    const changeBtn = $("#changeBackupBtn");
    const restoreBtn = $("#restoreBackupBtn");
    const stopBtn = $("#stopBackupBtn");
    const reconnectBtn = $("#reconnectBackupBtn");
    const includeKeyBox = $("#backupIncludeApiKey");
    const fileLabel = $("#backupFileLabel");
    const pathNote = $("#backupPathNote");
    const lastSavedEl = $("#backupLastSaved");
    const alertBox = $("#backupAlert");
    const alertText = $("#backupAlertText");
    const dropOverwriteBtn = $("#resolveDropOverwriteBtn");
    const dropRestoreBtn = $("#resolveDropRestoreBtn");
    const existingPrompt = $("#backupExistingPrompt");
    const existingText = $("#backupExistingText");
    const existingRestoreBtn = $("#existingRestoreBtn");
    const existingReplaceBtn = $("#existingReplaceBtn");
    const existingCancelBtn = $("#existingCancelBtn");

    let pendingExisting = null; // { handle, data, counts }

    const supported = B.hasPickerSupport();
    if (!supported) {
      unsupported.hidden = false;
      chooseBtn.disabled = true;
      connectBtn.disabled = true;
      changeBtn.disabled = true;
      restoreBtn.disabled = true;
    }

    function formatTime(iso) {
      if (!iso) return "never";
      const d = new Date(iso);
      return Number.isFinite(d.getTime()) ? d.toLocaleString() : iso;
    }

    function renderMeta(meta) {
      const m = meta || B.DEFAULT_META;
      fileLabel.textContent = m.configured && m.fileName ? m.fileName : "No backup file chosen";
      pathNote.hidden = !(m.configured && m.fileName);
      lastSavedEl.textContent = "Last saved: " + formatTime(m.lastSavedAt);
      includeKeyBox.checked = m.includeApiKey === true;

      chooseBtn.hidden = m.configured;
      changeBtn.hidden = !m.configured;
      stopBtn.hidden = !m.configured;

      const isUnreadable = m.configured && m.status === "paused-unreadable";
      const isPaused = m.configured && (m.status === "paused-empty" || m.status === "paused-drop");
      const needsReconnect = m.configured && m.status === "needs-reconnect";
      const hasError = m.configured && m.status === "error";
      alertBox.hidden = !(isPaused || isUnreadable || needsReconnect || hasError);
      if (!alertBox.hidden) {
        alertText.textContent = m.lastError || (needsReconnect
          ? "Backup file permission was lost. Click Reconnect file and choose \"Allow on every visit\"."
          : "Auto-backup encountered an error.");
        reconnectBtn.hidden = !(needsReconnect || hasError);
        dropOverwriteBtn.hidden = !isPaused;
        dropRestoreBtn.hidden = !isPaused;
      }
      B.updateBadge(m);
    }

    async function refreshMeta() {
      renderMeta(await B.readMeta());
    }

    async function applyRestore(parsedData, connectedHandle) {
      const meta = await B.readMeta();
      const extras = await B.readExtras();
      if (meta.includeApiKey === true && !extras.youtubeApiKey) {
        const localKey = B.readLocalYouTubeApiKey();
        if (localKey) extras.youtubeApiKey = localKey;
      }
      const currentSnapshot = B.core.buildBackupPayload(state, extras, { includeApiKey: meta.includeApiKey === true });
      B.downloadJson(B.core.snapshotFilename("local"), currentSnapshot);

      const restored = B.core.buildRestoredData(parsedData, state, TLR.createInitialState().profile);
      await TLR.storage.mutate((current) => {
        Object.keys(current).forEach((k) => delete current[k]);
        Object.assign(current, restored.state);
      });
      state = await TLR.storage.ensure();
      renderState(state);

      // Always restore a YouTube API key stored in the backup file into localStorage so the
      // companion website immediately picks it up (shared chrome-extension:// origin).
      if (restored.youtubeApiKey) {
        B.writeLocalYouTubeApiKey(restored.youtubeApiKey);
      }

      const nextExtras = Object.assign({}, restored.extras);
      if (restored.youtubeApiKey && meta.includeApiKey === true) {
        nextExtras.youtubeApiKey = restored.youtubeApiKey;
      } else {
        delete nextExtras.youtubeApiKey;
      }
      await B.writeExtras(nextExtras, { removeApiKey: !(restored.youtubeApiKey && meta.includeApiKey === true) });

      if (connectedHandle) {
        await B.saveHandle(connectedHandle);
        await B.writeMeta({
          configured: true,
          fileName: connectedHandle.name || B.core.DEFAULT_FILENAME,
          paused: false,
          dropInfo: null,
          status: "saved",
          lastError: "",
          lastSavedAt: (parsedData.backupMeta && parsedData.backupMeta.exportedAt) || new Date().toISOString(),
          lastSavedCounts: restored.counts,
          dirty: false
        });
      } else {
        await B.writeMeta({ paused: false, dropInfo: null, status: "saved", lastError: "" });
      }
      pendingExisting = null;
      existingPrompt.hidden = true;
      await refreshMeta();
      toast("Restored " + restored.counts.savedWords + " saved & " + restored.counts.studyWords + " study word(s).");
    }

    async function finalizeConnect(handle, opts) {
      const granted = await B.ensureWritePermission(handle);
      if (!granted) {
        toast("Write permission was not granted. Choose \"Allow on every visit\" when prompted.");
        return;
      }
      const inspected = await B.inspectHandle(handle);
      if (!inspected.ok) {
        toast("Could not read file: " + inspected.error);
        return;
      }
      if (!inspected.empty && !(opts && opts.skipExistingPrompt)) {
        const fileCounts = inspected.counts;
        const localCounts = B.core.countData(state);
        pendingExisting = { handle, data: inspected.data, counts: fileCounts };
        existingText.textContent =
          `“${handle.name || B.core.DEFAULT_FILENAME}” already contains data: ` +
          `${fileCounts.savedWords} saved word(s), ${fileCounts.studyWords} study word(s). ` +
          `Your current local state has ${localCounts.savedWords} saved word(s), ${localCounts.studyWords} study word(s). ` +
          `What would you like to do?`;
        existingPrompt.hidden = false;
        return;
      }

      if (opts && opts.downloadPreviousFile && inspected.data) {
        B.downloadJson(B.core.snapshotFilename("backup"), inspected.data);
      }

      await B.saveHandle(handle);
      await B.writeMeta({
        configured: true,
        fileName: handle.name || B.core.DEFAULT_FILENAME,
        paused: false,
        dropInfo: null,
        dirty: true,
        lastError: ""
      });
      const res = await B.runSave({ force: true });
      await refreshMeta();
      if (res.ok) toast("Auto-backup connected: " + (handle.name || B.core.DEFAULT_FILENAME));
      else toast(res.error || "Could not write backup file.");
    }

    const warnBeforeSaveDialog = () => window.confirm(
      "Don't save inside the extension or project folder.\n" +
      "Anyone you give that folder to would get your data.\n\n" +
      "When Chrome asks for permission, choose \"Allow on every visit\" so auto-backup keeps working after you restart.\n\n" +
      "Continue to choose a backup location?"
    );

    chooseBtn.addEventListener("click", async () => {
      if (!warnBeforeSaveDialog()) return;
      try {
        const handle = await B.pickSaveHandle();
        await finalizeConnect(handle);
      } catch (err) {
        if (err && err.name !== "AbortError") toast("Could not choose file: " + err.message);
      }
    });

    changeBtn.addEventListener("click", async () => {
      if (!warnBeforeSaveDialog()) return;
      try {
        const handle = await B.pickSaveHandle();
        await finalizeConnect(handle);
      } catch (err) {
        if (err && err.name !== "AbortError") toast("Could not change file: " + err.message);
      }
    });

    connectBtn.addEventListener("click", async () => {
      try {
        const handle = await B.pickOpenHandle();
        await finalizeConnect(handle);
      } catch (err) {
        if (err && err.name !== "AbortError") toast("Could not open file: " + err.message);
      }
    });

    restoreBtn.addEventListener("click", async () => {
      try {
        const handle = await B.pickOpenHandle();
        const inspected = await B.inspectHandle(handle);
        if (!inspected.ok || !inspected.data) {
          toast(inspected.error || "That backup file is empty.");
          return;
        }
        if (!window.confirm(
          `Restore from “${handle.name}” (${inspected.counts.savedWords} saved, ${inspected.counts.studyWords} study word(s))?\n\n` +
          "A copy of your current local data will be downloaded first."
        )) return;
        await applyRestore(inspected.data, null);
      } catch (err) {
        if (err && err.name !== "AbortError") toast("Restore failed: " + err.message);
      }
    });

    existingRestoreBtn.addEventListener("click", async () => {
      if (!pendingExisting) return;
      try {
        await applyRestore(pendingExisting.data, pendingExisting.handle);
      } catch (err) {
        toast("Restore failed: " + err.message);
      }
    });

    existingReplaceBtn.addEventListener("click", async () => {
      if (!pendingExisting) return;
      const target = pendingExisting;
      pendingExisting = null;
      existingPrompt.hidden = true;
      try {
        B.downloadJson(B.core.snapshotFilename("backup"), target.data);
        await finalizeConnect(target.handle, { skipExistingPrompt: true });
      } catch (err) {
        toast("Replace failed: " + err.message);
      }
    });

    existingCancelBtn.addEventListener("click", () => {
      pendingExisting = null;
      existingPrompt.hidden = true;
    });

    reconnectBtn.addEventListener("click", async () => {
      try {
        const handle = await B.loadHandle();
        if (!handle) {
          toast("No saved file handle — click Choose backup location or Connect existing file.");
          return;
        }
        const granted = await B.ensureWritePermission(handle);
        if (!granted) {
          toast("Permission denied. Choose \"Allow on every visit\" to reconnect.");
          return;
        }
        await B.writeMeta({ paused: false, dropInfo: null, lastError: "" });
        const res = await B.runSave();
        await refreshMeta();
        if (res.ok) toast("Backup reconnected and saved.");
        else toast(res.error || "Could not save backup.");
      } catch (err) {
        toast("Reconnect failed: " + err.message);
      }
    });

    dropOverwriteBtn.addEventListener("click", async () => {
      try {
        const handle = await B.loadHandle();
        if (!handle) return;
        const inspected = await B.inspectHandle(handle);
        if (inspected.ok && inspected.data) {
          B.downloadJson(B.core.snapshotFilename("backup"), inspected.data);
        }
        const res = await B.runSave({ force: true });
        await refreshMeta();
        if (res.ok) toast("Previous backup downloaded and file updated.");
        else toast(res.error || "Overwrite failed.");
      } catch (err) {
        toast("Overwrite failed: " + err.message);
      }
    });

    dropRestoreBtn.addEventListener("click", async () => {
      try {
        const handle = await B.loadHandle();
        if (!handle) return;
        const inspected = await B.inspectHandle(handle);
        if (!inspected.ok || !inspected.data) {
          toast(inspected.error || "Could not read backup file.");
          return;
        }
        await applyRestore(inspected.data, handle);
      } catch (err) {
        toast("Restore failed: " + err.message);
      }
    });

    stopBtn.addEventListener("click", async () => {
      if (!window.confirm("Stop auto-backup to file? Your existing backup file on disk will not be deleted.")) return;
      await B.clearHandle();
      await B.writeMeta(Object.assign({}, B.DEFAULT_META));
      pendingExisting = null;
      existingPrompt.hidden = true;
      await refreshMeta();
      toast("Auto-backup stopped.");
    });

    includeKeyBox.addEventListener("change", async () => {
      const checked = includeKeyBox.checked;
      await B.writeMeta({ includeApiKey: checked });
      const syncedKey = await B.syncLocalYouTubeApiKey(checked);
      const meta = await B.readMeta();
      if (meta.configured && !meta.paused) {
        const res = await B.runSave({ force: checked === false });
        await refreshMeta();
        if (res.ok) {
          toast(
            checked
              ? (syncedKey
                ? "API key included in backup (plain text)."
                : "API key option enabled, but no YouTube API key is saved in this browser yet.")
              : "API key removed from backup."
          );
        } else {
          toast(res.error || "Could not update backup.");
        }
      } else if (checked && !syncedKey) {
        toast("API key option enabled, but no YouTube API key is saved in this browser yet.");
      }
    });

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes[B.core.META_KEY]) {
          renderMeta(changes[B.core.META_KEY].newValue);
        }
      });
    }

    const freshRestoreBtn = $("#freshRestoreBtn");
    if (freshRestoreBtn) {
      freshRestoreBtn.addEventListener("click", () => {
        if (restoreBtn) restoreBtn.click();
      });
    }

    refreshMeta();
    // Keep tlr_backup_extras.youtubeApiKey aligned with localStorage when opted in.
    B.syncLocalYouTubeApiKey().catch(() => {});
    if (location.hash === "#autoBackup" || location.hash === "#changeBackup") {
      const sec = $("#autoBackup");
      if (sec) {
        sec.scrollIntoView();
        sec.style.outline = "2px solid rgba(90, 134, 214, 0.7)";
        sec.style.outlineOffset = "2px";
        setTimeout(() => {
          sec.style.outline = "";
          sec.style.outlineOffset = "";
        }, 2500);
      }
      if (location.hash === "#changeBackup") {
        toast("Choose \"Change location\" or \"Connect existing file\" to update your backup file.");
      }
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
