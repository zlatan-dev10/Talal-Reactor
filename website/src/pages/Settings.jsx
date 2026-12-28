// Settings.jsx - all local preferences and data management.
import { useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { langName } from "../lib/languages.js";
import {
  getYouTubeApiKey,
  removeYouTubeApiKey,
  saveYouTubeApiKey
} from "../lib/discover/apiKey.js";
import { testYouTubeApiKey } from "../lib/discover/youtube.js";
import {
  download,
  mergeBackup,
  mergeItems,
  parseCSV,
  parseTSV,
  readFileText,
  toCSV,
  toTSV
} from "../lib/io.js";
import { Badge, Button, Card, CardHeader, Field, Select, Toggle } from "../components/ui.jsx";
import AutoBackupCard from "../components/AutoBackupCard.jsx";
import { scheduleLocalBackupSave, syncExtrasToExtension } from "../lib/backup.js";

export default function Settings() {
  const { state, settings, commit, reset, extensionId, extensionStatus, connectExtension } = useApp();
  const fileRef = useRef(null);
  const youtubeKeyRef = useRef(null);
  const [extensionIdInput, setExtensionIdInput] = useState(extensionId || "");
  const [connectionMessage, setConnectionMessage] = useState("");
  const [youtubeKeyStatus, setYoutubeKeyStatus] = useState(null);
  const [youtubeKeyBusy, setYoutubeKeyBusy] = useState(false);

  const patch = (p) => {
    const nextPatch = (p && (Object.prototype.hasOwnProperty.call(p, "targetLang") || Object.prototype.hasOwnProperty.call(p, "nativeLang")))
      ? { ...p, languageUpdatedAt: Date.now() }
      : p;
    state.settings = { ...(state.settings || {}), ...nextPatch };
    commit(state);
  };

  const langOptions = ["es", "en", "fr", "de", "it", "pt", "ru", "ja", "ko", "zh", "ar"].map((c) => ({
    value: c,
    label: langName(c)
  }));

  function saveLibraryKey() {
    try {
      saveYouTubeApiKey(youtubeKeyRef.current?.value || "");
      youtubeKeyRef.current.value = "";
      syncExtrasToExtension(undefined).catch(() => {});
      scheduleLocalBackupSave();
      setYoutubeKeyStatus({ ok: true, message: "Key saved in this browser only." });
    } catch (error) {
      setYoutubeKeyStatus({ ok: false, message: error.message });
    }
  }

  async function testLibraryKey() {
    setYoutubeKeyBusy(true);
    setYoutubeKeyStatus({ ok: null, message: "Testing key…" });
    try {
      const result = await testYouTubeApiKey(youtubeKeyRef.current?.value || getYouTubeApiKey());
      setYoutubeKeyStatus({ ok: result.valid, message: result.message });
    } finally {
      setYoutubeKeyBusy(false);
    }
  }

  function clearLibraryKey() {
    try {
      removeYouTubeApiKey();
      if (youtubeKeyRef.current) youtubeKeyRef.current.value = "";
      syncExtrasToExtension(undefined).catch(() => {});
      scheduleLocalBackupSave();
      setYoutubeKeyStatus({ ok: true, message: "YouTube API key removed." });
    } catch (error) {
      setYoutubeKeyStatus({ ok: false, message: error.message });
    }
  }

  function exportJSON() {
    download("talal-reactor-backup.json", JSON.stringify(state, null, 2), "application/json");
  }
  function exportCSV() {
    download("talal-reactor-vocab.csv", toCSV(state.savedItems || []), "text/csv");
  }
  function exportTSV() {
    download("talal-reactor-anki.tsv", toTSV(state.savedItems || []), "text/tab-separated-values");
  }

  async function importJSON(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await readFileText(file);
      const parsed = JSON.parse(text);
      if (parsed && Array.isArray(parsed.savedItems)) {
        mergeBackup(state, parsed);
      } else if (Array.isArray(parsed)) {
        state.savedItems = mergeItems(state.savedItems, parsed).items;
      }
      commit(state);
    } catch (err) {
      window.alert("Could not import that file: " + err.message);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function importDelimited(e, kind) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await readFileText(file);
      const recs = kind === "tsv" ? parseTSV(text) : parseCSV(text);
      state.savedItems = mergeItems(state.savedItems, recs).items;
      commit(state);
    } catch (err) {
      window.alert("Could not import that file: " + err.message);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function doReset() {
    if (window.confirm("Reset ALL local data (vocabulary, lessons, settings)? This cannot be undone.")) {
      reset();
    }
  }

  function pairExtension() {
    const id = extensionIdInput.trim().toLowerCase();
    if (!connectExtension(id)) {
      setConnectionMessage("Enter the 32-character ID shown on chrome://extensions.");
      return;
    }
    setExtensionIdInput(id);
    setConnectionMessage("Connecting to the extension on this device…");
  }

  const extensionStatusLabel = {
    connected: "Connected",
    connecting: "Connecting…",
    unavailable: "Chrome extension API unavailable",
    disconnected: "Not connected"
  }[extensionStatus] || "Not connected";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Settings</h1>
        <p className="mt-1 text-sm text-slate-400">Everything is stored locally in your browser. No account, no cloud.</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="lg:col-span-2">
          <CardHeader title="Library sources" subtitle="YouTube API key for Podcasts and Videos; Books do not need a key." />
          <div className="space-y-4 px-5 pb-5">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-300">YouTube Data API v3 key</span>
              <input
                ref={youtubeKeyRef}
                type="password"
                autoComplete="new-password"
                placeholder={getYouTubeApiKey() ? "Key saved in this browser — enter a new key to replace" : "AIza…"}
                className="w-full rounded-lg border border-white/[0.09] bg-ink-surface2 px-3 py-2 text-sm text-[#eceef1] placeholder:text-[#666d78] transition-colors focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={saveLibraryKey}>Save key</Button>
              <Button onClick={clearLibraryKey}>Remove key</Button>
              <Button onClick={testLibraryKey} disabled={youtubeKeyBusy}>
                {youtubeKeyBusy ? "Testing…" : "Test key"}
              </Button>
            </div>
            {youtubeKeyStatus ? (
              <p className={`text-xs ${youtubeKeyStatus.ok ? "text-emerald-300" : youtubeKeyStatus.ok === false ? "text-rose-300" : "text-slate-400"}`}>
                {youtubeKeyStatus.message}
              </p>
            ) : null}
            <div className="space-y-1 text-xs text-slate-400">
              <p>Setup: 1. Open Google Cloud Console. 2. Create a project. 3. Enable “YouTube Data API v3”. 4. Create an API key under Credentials. 5. Restrict the key to the YouTube Data API. Because the website now runs bundled inside the extension, HTTP-referrer restrictions do not apply — leave “Application restrictions” as None. Add these referrers only if you also run the dev server (npm run dev):</p>
              <code className="block text-slate-300">http://127.0.0.1:5173/*</code>
              <code className="block text-slate-300">http://localhost:5173/*</code>
              <p>The key is saved only in this browser’s localStorage. It is not part of Talal Reactor settings, backups, or extension sync.</p>
              <p>YouTube quota: search.list costs 100 units and videos.list costs 1 unit. The default 10,000 units/day allows about 99 uncached page loads, so results are cached for 12 hours.</p>
            </div>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Chrome extension sync"
            subtitle="After pairing once, changes sync live across the website, extension, and YouTube."
            right={<Badge tone={extensionStatus === "connected" ? "green" : "slate"}>{extensionStatusLabel}</Badge>}
          />
          <div className="space-y-3 px-5 pb-5">
            <p className="text-sm text-slate-400">
              Open the bundled website with “Open companion website” in the Talal Reactor extension — it connects
              automatically, with no manual pairing. After that, settings, vocabulary, study words, lessons, and history
              update in every open Talal Reactor interface without exporting or reloading.
              Only if you host the website yourself, enter the extension ID from chrome://extensions to pair it.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={extensionIdInput}
                onChange={(e) => setExtensionIdInput(e.target.value)}
                placeholder="32-character Chrome extension ID"
                aria-label="Chrome extension ID"
                className="min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-ink-surface2 px-3 py-2 text-sm text-[#eceef1] placeholder:text-[#666d78] transition-colors focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25"
              />
              <Button variant="primary" onClick={pairExtension}>Connect extension</Button>
            </div>
            {connectionMessage ? <p className="text-xs text-slate-400">{connectionMessage}</p> : null}
            {extensionStatus === "connected" ? (
              <p className="text-xs text-emerald-300">All changes now sync live between this website and the extension.</p>
            ) : null}
          </div>
        </Card>

        {/* Language pair */}
        <Card>
          <CardHeader title="Language pair" />
          <div className="grid grid-cols-2 gap-3 px-5 pb-5">
            <Select label="I'm learning" value={settings.targetLang} onChange={(e) => patch({ targetLang: e.target.value })} options={langOptions} />
            <Select label="Translate to" value={settings.nativeLang} onChange={(e) => patch({ nativeLang: e.target.value })} options={langOptions} />
          </div>
        </Card>

        {/* Typography & playback */}
        <Card>
          <CardHeader title="Typography & playback" />
          <div className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
            <Field
              label={`Target font size (${settings.targetFontSize}px)`}
              type="range"
              min={14}
              max={48}
              value={settings.targetFontSize}
              onChange={(e) => patch({ targetFontSize: Number(e.target.value) })}
            />
            <Field
              label={`Native font size (${settings.nativeFontSize}px)`}
              type="range"
              min={12}
              max={36}
              value={settings.nativeFontSize}
              onChange={(e) => patch({ nativeFontSize: Number(e.target.value) })}
            />
            <Select
              label="Playback speed"
              value={settings.playbackRate}
              onChange={(e) => patch({ playbackRate: Number(e.target.value) })}
              options={[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => ({ value: r, label: `${r}x` }))}
            />
          </div>
        </Card>
      </div>

      {/* Display & behaviour */}
      <Card>
        <CardHeader title="Display & behaviour" />
        <div className="grid gap-5 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-3">
          <Toggle
            label="Enable Talal Reactor on YouTube"
            description="When paired, this switch syncs with the extension toggle."
            checked={settings.extensionEnabled}
            onChange={(v) => patch({ extensionEnabled: v })}
          />
          <Toggle label="Show target subtitles" checked={settings.showTarget} onChange={(v) => patch({ showTarget: v })} />
          <Toggle label="Show native subtitles" checked={settings.showNative} onChange={(v) => patch({ showNative: v })} />
          <Toggle label="Blur native until hover" checked={settings.blurNative} onChange={(v) => patch({ blurNative: v })} />
          <Toggle label="Blur target until hover" checked={settings.blurTarget} onChange={(v) => patch({ blurTarget: v })} />
          <Toggle label="Auto-pause (master)" checked={settings.autoPause} onChange={(v) => patch({ autoPause: v })} />
          <Toggle label="Auto-pause at line end" checked={settings.autoPauseOnLineEnd} onChange={(v) => patch({ autoPauseOnLineEnd: v })} />
          <Toggle label="Auto-pause after replay" checked={settings.autoPauseAfterReplay} onChange={(v) => patch({ autoPauseAfterReplay: v })} />
          <Toggle label="Show player controls" checked={settings.showControls} onChange={(v) => patch({ showControls: v })} />
          <Toggle label="Highlight saved words" checked={settings.highlightSavedWords} onChange={(v) => patch({ highlightSavedWords: v })} />
        </div>
      </Card>

      {/* Providers */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Dictionary" subtitle="Automatically switches across online & offline sources" />
          <div className="space-y-4 px-5 pb-5">
            <Select
              label="Provider"
              value={settings.dictionaryProvider}
              onChange={(e) => patch({ dictionaryProvider: e.target.value })}
              options={[
                { value: "wiktionary", label: "Auto (multi-source online + offline)" },
                { value: "offline", label: "Offline (multi-source local)" },
                { value: "custom", label: "Custom endpoint (with fallback)" }
              ]}
            />
            <Field
              label="Custom endpoint"
              value={settings.dictionaryEndpoint}
              onChange={(e) => patch({ dictionaryEndpoint: e.target.value })}
              placeholder="http://localhost:8000/lookup"
              hint="Called as {endpoint}?term=…&lang=… (falls back if unavailable)"
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Translation" subtitle="Falls back to an offline gloss" />
          <div className="space-y-4 px-5 pb-5">
            <Select
              label="Provider"
              value={settings.translationProvider}
              onChange={(e) => patch({ translationProvider: e.target.value })}
              options={[
                { value: "offline", label: "Offline gloss" },
                { value: "libre", label: "LibreTranslate-compatible" },
                { value: "custom", label: "Custom local endpoint" }
              ]}
            />
            <Field
              label="Endpoint"
              value={settings.translationEndpoint}
              onChange={(e) => patch({ translationEndpoint: e.target.value })}
              placeholder="http://localhost:5000/translate"
            />
            <Field
              label="Request timeout (ms)"
              type="number"
              value={settings.requestTimeoutMs}
              onChange={(e) => patch({ requestTimeoutMs: Number(e.target.value) || 4000 })}
            />
          </div>
        </Card>
      </div>

      {/* Auto-backup to file */}
      <div className="grid gap-6 lg:grid-cols-2">
        <AutoBackupCard />
      </div>

      {/* Data management */}
      <Card>
        <CardHeader
          title="Data management"
          subtitle="Export a full backup, or import vocabulary"
          right={<Badge tone="green">{(state.savedItems || []).length} items</Badge>}
        />
        <div className="flex flex-wrap gap-2 px-5 pb-5">
          <input ref={fileRef} type="file" accept=".json" onChange={importJSON} className="hidden" />
          <Button variant="subtle" size="sm" onClick={exportJSON}>
            Export JSON
          </Button>
          <Button variant="subtle" size="sm" onClick={() => fileRef.current && fileRef.current.click()}>
            Import JSON
          </Button>
          <Button variant="subtle" size="sm" onClick={exportCSV}>
            Export CSV
          </Button>
          <Button variant="subtle" size="sm" onClick={exportTSV}>
            Export Anki TSV
          </Button>
          <label className="inline-flex cursor-pointer items-center rounded-lg border border-white/[0.09] bg-white/[0.045] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08]">
            Import CSV
            <input type="file" accept=".csv" className="hidden" onChange={(e) => importDelimited(e, "csv")} />
          </label>
          <label className="inline-flex cursor-pointer items-center rounded-lg border border-white/[0.09] bg-white/[0.045] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08]">
            Import TSV
            <input type="file" accept=".tsv,.txt" className="hidden" onChange={(e) => importDelimited(e, "tsv")} />
          </label>
          <Button variant="danger" size="sm" onClick={doReset}>
            Reset all local data
          </Button>
        </div>
      </Card>

      {/* Companion notes */}
      <Card className="p-5">
        <p className="text-xs text-slate-400">
          <span className="font-medium text-slate-300">Companion notes:</span> This website is the local companion to
          the Talal Reactor browser extension. They share the same local data schema (<code className="text-accent-200">tlr_state</code>)
          and the same accent palette. No data ever leaves your browser; the bundled dictionaries and sample files make
          everything work fully offline. Local endpoints (dictionary, translation, Ollama) are entirely optional.
        </p>
      </Card>
    </div>
  );
}
