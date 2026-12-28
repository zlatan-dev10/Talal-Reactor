// AutoBackupCard.jsx - File System Access API auto-backup controls for Settings.
import { useEffect, useState } from "react";
import { useApp } from "../store.jsx";
import {
  CORE,
  clearHandle,
  clearYouTubeKeyForOptOut,
  downloadJson,
  ensureWritePermission,
  hasPickerSupport,
  inspectHandle,
  isBundledExtensionSite,
  loadHandle,
  performBackupWrite,
  pickOpenHandle,
  pickSaveHandle,
  readMeta,
  restoreFromParsedBackup,
  saveHandle,
  subscribeMeta,
  syncExtrasToExtension,
  writeMeta
} from "../lib/backup.js";
import { Badge, Button, Card, CardHeader } from "./ui.jsx";

function formatSavedTime(iso) {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : iso;
}

export default function AutoBackupCard() {
  const { state, reload } = useApp();
  const [meta, setMeta] = useState(null);
  const [message, setMessage] = useState("");
  const [pendingExisting, setPendingExisting] = useState(null); // { handle, data, counts }
  const supported = hasPickerSupport();
  const bundled = isBundledExtensionSite();

  useEffect(() => {
    let alive = true;
    readMeta().then((m) => {
      if (alive) setMeta(m);
    });
    const unsub = subscribeMeta((next) => {
      if (alive) setMeta(next);
    });
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  if (!meta) return null;

  const isUnreadable = meta.configured && meta.status === "paused-unreadable";
  const isPaused = meta.configured && (meta.status === "paused-empty" || meta.status === "paused-drop");
  const needsReconnect = meta.configured && meta.status === "needs-reconnect";
  const hasError = meta.configured && meta.status === "error";
  const badgeTone = needsReconnect || hasError || isPaused || isUnreadable ? "amber" : meta.configured && meta.status === "saved" ? "green" : "slate";
  const badgeLabel = needsReconnect
    ? "Needs reconnect"
    : isPaused || isUnreadable
      ? "Paused"
      : hasError
        ? "Save failed"
        : meta.configured && meta.status === "saved"
          ? "Active"
          : meta.configured
            ? "Connected"
            : "Off";

  function warnBeforeSaveDialog() {
    return window.confirm(
      "Don't save inside the extension or project folder.\n" +
      "Anyone you give that folder to would get your data.\n\n" +
      "When Chrome asks for permission, choose \"Allow on every visit\" so auto-backup keeps working after you restart.\n\n" +
      "Continue to choose a backup location?"
    );
  }

  async function finalizeConnect(handle, { skipExistingPrompt = false } = {}) {
    const granted = await ensureWritePermission(handle);
    if (!granted) {
      setMessage("Write permission was not granted. Choose \"Allow on every visit\" when prompted.");
      return;
    }
    const inspected = await inspectHandle(handle);
    if (!inspected.ok) {
      setMessage("Could not read file: " + inspected.error);
      return;
    }
    if (!inspected.empty && !skipExistingPrompt) {
      setPendingExisting({ handle, data: inspected.data, counts: inspected.counts });
      return;
    }
    await saveHandle(handle);
    await writeMeta({
      configured: true,
      fileName: handle.name || CORE.DEFAULT_FILENAME,
      paused: false,
      dropInfo: null,
      dirty: true,
      lastError: ""
    });
    const res = await performBackupWrite({ force: true });
    setMessage(res.ok ? `Auto-backup connected: ${handle.name || CORE.DEFAULT_FILENAME}` : (res.error || "Could not write backup file."));
  }

  async function chooseLocation() {
    if (!warnBeforeSaveDialog()) return;
    try {
      const handle = await pickSaveHandle();
      await finalizeConnect(handle);
    } catch (err) {
      if (err && err.name !== "AbortError") setMessage("Could not choose file: " + err.message);
    }
  }

  async function connectExisting() {
    try {
      const handle = await pickOpenHandle();
      await finalizeConnect(handle);
    } catch (err) {
      if (err && err.name !== "AbortError") setMessage("Could not open file: " + err.message);
    }
  }

  async function restoreFromFile() {
    try {
      const handle = await pickOpenHandle();
      const inspected = await inspectHandle(handle);
      if (!inspected.ok || !inspected.data) {
        setMessage(inspected.error || "That backup file is empty.");
        return;
      }
      if (!window.confirm(
        `Restore from “${handle.name}” (${inspected.counts.savedWords} saved, ${inspected.counts.studyWords} study word(s))?\n\n` +
        "A copy of your current local data will be downloaded first."
      )) return;
      const restored = await restoreFromParsedBackup(inspected.data, { downloadPrevious: true });
      reload();
      setMessage(`Restored ${restored.counts.savedWords} saved & ${restored.counts.studyWords} study word(s).`);
    } catch (err) {
      if (err && err.name !== "AbortError") setMessage("Restore failed: " + err.message);
    }
  }

  async function handleExistingRestore() {
    if (!pendingExisting) return;
    const { handle, data } = pendingExisting;
    setPendingExisting(null);
    try {
      const restored = await restoreFromParsedBackup(data, { downloadPrevious: true });
      await saveHandle(handle);
      await writeMeta({
        configured: true,
        fileName: handle.name || CORE.DEFAULT_FILENAME,
        paused: false,
        dropInfo: null,
        status: "saved",
        lastError: "",
        lastSavedAt: (data.backupMeta && data.backupMeta.exportedAt) || new Date().toISOString(),
        lastSavedCounts: restored.counts,
        dirty: false
      });
      reload();
      setMessage(`Restored ${restored.counts.savedWords} saved & ${restored.counts.studyWords} study word(s).`);
    } catch (err) {
      setMessage("Restore failed: " + err.message);
    }
  }

  async function handleExistingReplace() {
    if (!pendingExisting) return;
    const { handle, data } = pendingExisting;
    setPendingExisting(null);
    try {
      downloadJson(CORE.snapshotFilename("backup"), data);
      await finalizeConnect(handle, { skipExistingPrompt: true });
    } catch (err) {
      setMessage("Replace failed: " + err.message);
    }
  }

  async function reconnectFile() {
    try {
      const handle = await loadHandle();
      if (!handle) {
        setMessage("No saved file handle — click Choose backup location or Connect existing file.");
        return;
      }
      const granted = await ensureWritePermission(handle);
      if (!granted) {
        setMessage("Permission denied. Choose \"Allow on every visit\" to reconnect.");
        return;
      }
      await writeMeta({ paused: false, dropInfo: null, lastError: "" });
      const res = await performBackupWrite();
      setMessage(res.ok ? "Backup reconnected and saved." : (res.error || "Could not save backup."));
    } catch (err) {
      setMessage("Reconnect failed: " + err.message);
    }
  }

  async function resolveDropOverwrite() {
    try {
      const handle = await loadHandle();
      if (!handle) return;
      const inspected = await inspectHandle(handle);
      if (inspected.ok && inspected.data) {
        downloadJson(CORE.snapshotFilename("backup"), inspected.data);
      }
      const res = await performBackupWrite({ force: true });
      setMessage(res.ok ? "Previous backup downloaded and file updated." : (res.error || "Overwrite failed."));
    } catch (err) {
      setMessage("Overwrite failed: " + err.message);
    }
  }

  async function resolveDropRestore() {
    try {
      const handle = await loadHandle();
      if (!handle) return;
      const inspected = await inspectHandle(handle);
      if (!inspected.ok || !inspected.data) {
        setMessage(inspected.error || "Could not read backup file.");
        return;
      }
      const restored = await restoreFromParsedBackup(inspected.data, { downloadPrevious: true });
      await writeMeta({ paused: false, dropInfo: null, status: "saved", lastError: "", dirty: false, lastSavedCounts: restored.counts });
      reload();
      setMessage(`Restored ${restored.counts.savedWords} saved & ${restored.counts.studyWords} study word(s).`);
    } catch (err) {
      setMessage("Restore failed: " + err.message);
    }
  }

  async function stopBackup() {
    if (!window.confirm("Stop auto-backup to file? Your existing backup file on disk will not be deleted.")) return;
    await clearHandle();
    await writeMeta({
      configured: false,
      fileName: "",
      lastSavedAt: "",
      lastSavedCounts: null,
      status: "idle",
      lastError: "",
      dirty: false,
      paused: false,
      dropInfo: null
    });
    setPendingExisting(null);
    setMessage("Auto-backup stopped.");
  }

  async function toggleIncludeApiKey(e) {
    const checked = e.target.checked;
    await writeMeta({ includeApiKey: checked });
    if (checked) {
      await syncExtrasToExtension(true);
    } else {
      clearYouTubeKeyForOptOut();
    }
    if (meta.configured && !meta.paused) {
      const res = await performBackupWrite({ force: checked === false });
      if (res.ok) {
        setMessage(checked ? "API key will be included in plain text." : "API key removed from backup.");
      } else {
        setMessage(res.error || "Could not update backup.");
      }
    }
  }

  const localCounts = CORE.countData(state);

  return (
    <Card id="auto-backup" className="lg:col-span-2">
      <CardHeader
        title="Auto-backup to file"
        subtitle="Automatically saves words, study words, reviews, lessons, saved books, reading progress, and settings a few seconds after changes."
        right={<Badge tone={badgeTone}>{badgeLabel}</Badge>}
      />
      <div className="space-y-4 px-5 pb-5">
        <div className="rounded-lg border border-white/[0.08] bg-white/[0.025] px-3.5 py-2.5 text-xs leading-relaxed text-[#b2b9c5]">
          <strong className="text-[#e6e8ec]">Before choosing a location:</strong> Don’t save inside the extension or project folder. Anyone you give that folder to would get your data. When Chrome asks for permission, choose <strong className="text-[#e6e8ec]">“Allow on every visit”</strong> so auto-backup keeps working after you restart.
          {!bundled ? (
            <span className="mt-1 block text-[#8d94a0]">
              Note: background saving while the website is closed works when using the bundled companion site inside the extension.
            </span>
          ) : null}
        </div>

        {needsReconnect || hasError || isPaused || isUnreadable ? (
          <div className="space-y-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-3 text-xs text-[#f3c48e]">
            <p>{meta.lastError || "Auto-backup needs attention."}</p>
            <div className="flex flex-wrap gap-2">
              {needsReconnect || hasError ? (
                <Button variant="primary" size="sm" onClick={reconnectFile}>Reconnect file</Button>
              ) : null}
              {isPaused ? (
                <>
                  <Button variant="danger" size="sm" onClick={resolveDropOverwrite}>Download previous &amp; overwrite</Button>
                  <Button variant="subtle" size="sm" onClick={resolveDropRestore}>Restore from file</Button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        {pendingExisting ? (
          <div className="space-y-2.5 rounded-lg border border-accent/40 bg-accent/10 px-3.5 py-3 text-xs text-[#d3e0f7]">
            <p>
              <strong>“{pendingExisting.handle.name || CORE.DEFAULT_FILENAME}”</strong> already contains data: <strong>{pendingExisting.counts.savedWords} saved</strong>, <strong>{pendingExisting.counts.studyWords} study</strong> word(s). Your current local state has <strong>{localCounts.savedWords} saved</strong>, <strong>{localCounts.studyWords} study</strong> word(s). What would you like to do?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={handleExistingRestore}>Restore from file</Button>
              <Button variant="danger" size="sm" onClick={handleExistingReplace}>Replace file</Button>
              <Button variant="subtle" size="sm" onClick={() => setPendingExisting(null)}>Cancel</Button>
            </div>
          </div>
        ) : null}

        <div className="rounded-lg border border-white/[0.08] bg-ink-surface2 px-3.5 py-2.5 text-xs">
          <div className="font-medium text-[#eceef1]">
            {meta.configured && meta.fileName ? meta.fileName : "No backup file chosen"}
            {meta.configured && meta.fileName ? (
              <span className="ml-2 font-normal text-[#7f8693]">(Chrome doesn’t reveal the full path)</span>
            ) : null}
          </div>
          <div className="mt-1 text-[#8d94a0]">Last saved: {formatSavedTime(meta.lastSavedAt)}</div>
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-xs text-[#d3d8e0]">
          <input
            type="checkbox"
            checked={meta.includeApiKey === true}
            onChange={toggleIncludeApiKey}
            className="h-4 w-4 accent-[#5a86d6]"
          />
          <span>
            Include my YouTube API key{" "}
            <span className="text-[#8d94a0]">(stored as plain text — do not share this file)</span>
          </span>
        </label>

        <div className="flex flex-wrap gap-2">
          {!meta.configured ? (
            <Button variant="primary" size="sm" onClick={chooseLocation} disabled={!supported}>
              Choose backup location
            </Button>
          ) : (
            <Button variant="subtle" size="sm" onClick={chooseLocation} disabled={!supported}>
              Change location
            </Button>
          )}
          <Button variant="subtle" size="sm" onClick={connectExisting} disabled={!supported}>
            Connect existing file
          </Button>
          <Button variant="subtle" size="sm" onClick={restoreFromFile} disabled={!supported}>
            Restore from file
          </Button>
          {meta.configured ? (
            <Button variant="danger" size="sm" onClick={stopBackup}>
              Stop auto-backup
            </Button>
          ) : null}
        </div>

        {!supported ? (
          <p className="text-xs text-[#8d94a0]">
            This browser doesn’t support the File System Access API. Use Export JSON / Import JSON below instead.
          </p>
        ) : null}
        {message ? <p className="text-xs text-[#b8c0cc]">{message}</p> : null}
      </div>
    </Card>
  );
}
