// Layout.jsx - calm editorial sidebar + topbar shell around the routed pages.
import { useEffect, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { useApp } from "../store.jsx";
import { langName } from "../lib/languages.js";
import "../lib/language-sync.js";
import {
  ensureWritePermission,
  hasPickerSupport,
  inspectHandle,
  loadHandle,
  performBackupWrite,
  pickOpenHandle,
  readMeta,
  restoreFromParsedBackup,
  subscribeMeta,
  writeMeta
} from "../lib/backup.js";
import { cx } from "./ui.jsx";

function Icon({ path, className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("h-[17px] w-[17px]", className)}
      aria-hidden="true"
    >
      {path}
    </svg>
  );
}

const LANG_CODES = ["es", "en", "fr", "de", "it", "pt", "ru", "ja", "ko", "zh", "ar"];

const NAV = [
  {
    to: "/",
    label: "Library",
    icon: (
      <Icon
        path={
          <>
            <rect x="3" y="4" width="18" height="14" rx="2" />
            <path d="M10 9l5 3-5 3z" />
            <path d="M8 21h8" />
          </>
        }
      />
    )
  },
  {
    to: "/practice",
    label: "Practice",
    icon: (
      <Icon
        path={
          <>
            <rect x="4" y="4" width="16" height="16" rx="3" />
            <path d="M8 10h8M8 14h5" />
          </>
        }
      />
    )
  },
  {
    to: "/words",
    label: "Words",
    icon: (
      <Icon
        path={
          <>
            <path d="M5 19l7-15 7 15M8 13h8" />
          </>
        }
      />
    )
  },
  {
    to: "/saved-books",
    label: "Saved Books",
    icon: (
      <Icon
        path={<path d="M6 4h12a1 1 0 011 1v15l-7-4-7 4V5a1 1 0 011-1z" />}
      />
    )
  },
  {
    to: "/settings",
    label: "Settings",
    icon: (
      <Icon
        path={
          <>
            <circle cx="12" cy="12" r="3" />
            <path d="M19 12a7 7 0 00-.1-1l2-1.5-2-3.4-2.3 1a7 7 0 00-1.7-1L14.5 3h-5l-.4 2.6a7 7 0 00-1.7 1l-2.3-1-2 3.4L5 11a7 7 0 000 2l-2 1.5 2 3.4 2.3-1a7 7 0 001.7 1l.4 2.6h5l.4-2.6a7 7 0 001.7-1l2.3 1 2-3.4L19 13a7 7 0 000-1z" />
          </>
        }
      />
    )
  }
];

function Brand() {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="tlr-brand-badge shrink-0">
        <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width="24" height="24" />
      </span>
      <div className="min-w-0 leading-tight">
        <div className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-[#f2f3f5]">Talal Reactor</div>
        <div className="truncate text-[11px] text-[#7c838f]">Local study space</div>
      </div>
    </div>
  );
}

function LanguageQuickSwitch({ settings, state, commit }) {
  const update = (key, value) => {
    commit({
      ...state,
      settings: { ...(state.settings || {}), [key]: value, languageUpdatedAt: Date.now() }
    });
  };
  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-ink-surface2 px-1.5 py-1 text-xs">
      <select
        aria-label="Target language"
        value={settings.targetLang}
        onChange={(e) => update("targetLang", e.target.value)}
        className="cursor-pointer rounded bg-transparent px-1.5 py-0.5 font-medium text-[#e6e8ec] focus:outline-none focus:ring-1 focus:ring-accent"
      >
        {LANG_CODES.map((c) => (
          <option key={c} value={c} className="bg-ink-surface text-[#e6e8ec]">{langName(c)}</option>
        ))}
      </select>
      <span className="select-none text-[#636a76]" aria-hidden="true">&rarr;</span>
      <select
        aria-label="Native language"
        value={settings.nativeLang}
        onChange={(e) => update("nativeLang", e.target.value)}
        className="cursor-pointer rounded bg-transparent px-1.5 py-0.5 text-[#a9b0bc] focus:outline-none focus:ring-1 focus:ring-accent"
      >
        {LANG_CODES.map((c) => (
          <option key={c} value={c} className="bg-ink-surface text-[#e6e8ec]">{langName(c)}</option>
        ))}
      </select>
    </div>
  );
}

export default function Layout({ children }) {
  const { state, settings, commit, reload, extensionStatus } = useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const showKofi = pathname === "/" || pathname === "/words";
  const [backupMeta, setBackupMeta] = useState(null);
  const [freshMessage, setFreshMessage] = useState("");
  const [reconnectBusy, setReconnectBusy] = useState(false);
  const [reconnectMessage, setReconnectMessage] = useState("");
  useEffect(() => {
    let alive = true;
    readMeta().then((m) => { if (alive) setBackupMeta(m); }).catch(() => {});
    const unsub = subscribeMeta((next) => { if (alive) setBackupMeta(next); });
    return () => { alive = false; unsub(); };
  }, []);
  const freshInstall = globalThis.TLRLanguageSync
    ? globalThis.TLRLanguageSync.isFreshInstall(state)
    : false;
  async function handleFreshRestore() {
    if (!hasPickerSupport()) return;
    try {
      const handle = await pickOpenHandle();
      const inspected = await inspectHandle(handle);
      if (!inspected.ok || !inspected.data) {
        setFreshMessage(inspected.error || "That backup file is empty.");
        return;
      }
      if (!window.confirm(
        `Restore from “${handle.name}” (${inspected.counts.savedWords} saved, ${inspected.counts.studyWords} study word(s))?\n\n` +
        "A copy of your current local data will be downloaded first."
      )) return;
      await restoreFromParsedBackup(inspected.data, { downloadPrevious: true });
      reload();
      setFreshMessage("");
    } catch (err) {
      if (err && err.name !== "AbortError") setFreshMessage("Restore failed: " + err.message);
    }
  }
  const backupAlert =
    backupMeta &&
    backupMeta.configured &&
    (backupMeta.status === "needs-reconnect" ||
      backupMeta.status === "error" ||
      backupMeta.status === "paused-empty" ||
      backupMeta.status === "paused-drop" ||
      backupMeta.status === "paused-unreadable");
  const backupIsPaused =
    backupMeta &&
    (backupMeta.status === "paused-empty" ||
      backupMeta.status === "paused-drop" ||
      backupMeta.status === "paused-unreadable");

  function scrollToAutoBackupCard() {
    navigate("/settings");
    setTimeout(() => {
      const card = document.getElementById("auto-backup");
      if (!card) return;
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.style.outline = "2px solid rgba(90, 134, 214, 0.75)";
      card.style.outlineOffset = "2px";
      setTimeout(() => {
        card.style.outline = "";
        card.style.outlineOffset = "";
      }, 2400);
    }, 80);
  }

  async function handleBannerReconnect() {
    setReconnectMessage("");
    if (backupIsPaused) {
      scrollToAutoBackupCard();
      return;
    }
    setReconnectBusy(true);
    try {
      const handle = await loadHandle();
      if (!handle) {
        setReconnectMessage("No saved file handle — choose your backup file below.");
        scrollToAutoBackupCard();
        return;
      }
      const granted = await ensureWritePermission(handle);
      if (!granted) {
        setReconnectMessage("Permission denied. Choose \"Allow on every visit\" to reconnect.");
        return;
      }
      await writeMeta({ paused: false, dropInfo: null, lastError: "" });
      const res = await performBackupWrite();
      if (!res || !res.ok) {
        setReconnectMessage((res && res.error) || "Could not save backup.");
        scrollToAutoBackupCard();
      }
    } catch (err) {
      setReconnectMessage("Reconnect failed: " + ((err && err.message) || String(err)));
    } finally {
      setReconnectBusy(false);
    }
  }
  const savedItems = state.savedItems || [];
  const studyItems = state.studyItems || [];
  const count = savedItems.length;
  const now = Date.now();
  const dueCount = [...savedItems, ...studyItems].filter(
    (it) => !it.srs || !it.srs.due || it.srs.due <= now
  ).length;

  const statusDot = extensionStatus === "connected"
    ? "bg-emerald-400"
    : extensionStatus === "connecting"
      ? "bg-amber-400"
      : "bg-slate-500";
  const extensionLabel = extensionStatus === "connected"
    ? "Extension linked"
    : extensionStatus === "connecting"
      ? "Connecting…"
      : extensionStatus === "unavailable"
        ? "Standalone"
        : "Not linked";

  return (
    <div className="flex min-h-[100dvh]">
      {/* Sidebar */}
      <aside className="tlr-sidebar sticky top-0 hidden h-[100dvh] w-[232px] shrink-0 flex-col overflow-y-auto px-3.5 py-4 md:flex">
        <div className="px-1.5">
          <Brand />
        </div>
        <nav className="mt-6 flex flex-1 flex-col gap-0.5">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/"}
              className={({ isActive }) =>
                cx(
                  "group relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors duration-150",
                  isActive
                    ? "bg-white/[0.065] text-[#f3f4f6]"
                    : "text-[#9097a3] hover:bg-white/[0.035] hover:text-[#e1e4e8]"
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={cx(
                      "absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent transition-opacity",
                      isActive ? "opacity-100" : "opacity-0"
                    )}
                    aria-hidden="true"
                  />
                  <span className={cx(isActive ? "text-accent-300" : "text-[#717885] group-hover:text-[#b4bac4]")}>
                    {item.icon}
                  </span>
                  <span className="flex-1">{item.label}</span>
                  {item.to === "/practice" && dueCount > 0 ? (
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#aeb5c0]">
                      {dueCount}
                    </span>
                  ) : null}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="mt-4 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
          <div className="flex items-center justify-between text-xs text-[#868d99]">
            <span>Saved words</span>
            <span className="font-medium tabular-nums text-[#e6e8ec]">{count}</span>
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-[#868d99]">
            <span>Study list</span>
            <span className="font-medium tabular-nums text-[#e6e8ec]">{studyItems.length}</span>
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-[#868d99]">
            <span>Reviews done</span>
            <span className="font-medium tabular-nums text-[#e6e8ec]">{state.stats ? state.stats.reviewsDone || 0 : 0}</span>
          </div>
        </div>
      </aside>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="tlr-header sticky top-0 z-20 flex items-center justify-between gap-4 px-4 py-2.5 md:px-6">
          <div className="flex min-w-0 items-center gap-3 md:hidden">
            <Brand />
          </div>
          <div className="hidden items-center gap-3 md:flex">
            <LanguageQuickSwitch settings={settings} state={state} commit={commit} />
            <span className="text-xs tabular-nums text-[#7c838f]">{count} saved</span>
          </div>
          <div className="flex shrink-0 items-center gap-4 text-xs text-[#8b929e]">
            {showKofi ? (
              <a
                href="https://ko-fi.com/fastpast"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-[#f4c6cf] transition hover:border-rose-400/45 hover:bg-rose-500/20 hover:text-[#ffe4e9] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                title="Support Talal Reactor on Ko-fi"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                >
                  <path d="M4 8h12v5a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6V8z" />
                  <path d="M16 9h2a2.5 2.5 0 0 1 0 5h-2" />
                  <path d="M10 11.2c-.7-1-2.2-.8-2.2.4 0 1 2.2 2.4 2.2 2.4s2.2-1.4 2.2-2.4c0-1.2-1.5-1.4-2.2-.4z" />
                </svg>
                <span className="hidden sm:inline">Support on Ko-fi</span>
                <span className="sm:hidden">Ko-fi</span>
              </a>
            ) : null}
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <span className={cx("h-1.5 w-1.5 rounded-full", statusDot)} aria-hidden="true" />
              {extensionLabel}
            </span>
            <span className="hidden text-[#6f7682] lg:inline">Offline &middot; No account</span>
          </div>
        </header>

        {/* Mobile nav */}
        <nav className="tlr-no-scrollbar flex gap-1 overflow-x-auto border-b border-white/[0.07] bg-ink-bg/95 px-3 py-2 md:hidden">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/"}
              className={({ isActive }) =>
                cx(
                  "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium",
                  isActive ? "bg-white/[0.08] text-white" : "text-[#9299a5]"
                )
              }
            >
              {item.icon}
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <main className="tlr-main mx-auto w-full max-w-[1180px] flex-1 px-4 py-6 md:px-7 md:py-7">
          {freshInstall ? (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/35 bg-accent/10 px-4 py-2.5 text-xs text-[#d3e0f7]">
              <span>
                <strong className="text-[#eef2fc]">Returning learner?</strong> Restore your words, settings, and language pair from a backup file before picking languages.
                {freshMessage ? <span className="ml-2 text-[#f3c48e]">{freshMessage}</span> : null}
              </span>
              {hasPickerSupport() ? (
                <button
                  type="button"
                  onClick={handleFreshRestore}
                  className="rounded-md border border-accent/45 bg-accent px-3 py-1 font-medium text-white transition hover:bg-accent-400"
                >
                  Restore from backup
                </button>
              ) : (
                <Link
                  to="/settings"
                  className="rounded-md border border-accent/45 bg-accent px-3 py-1 font-medium text-white transition hover:bg-accent-400"
                >
                  Restore from backup
                </Link>
              )}
            </div>
          ) : null}
          {backupAlert ? (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-[#f3c48e]">
              <span>
                {reconnectMessage || backupMeta.lastError || "Auto-backup needs attention."}
              </span>
              <button
                type="button"
                onClick={handleBannerReconnect}
                disabled={reconnectBusy}
                className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 font-medium text-[#fde3bd] transition hover:bg-amber-500/25 disabled:opacity-60"
              >
                {reconnectBusy
                  ? "Reconnecting…"
                  : backupIsPaused
                    ? "Review backup"
                    : "Reconnect file"}
              </button>
            </div>
          ) : null}
          {children}
        </main>

        <footer className="tlr-footer border-t border-white/[0.06] px-4 py-4 text-center text-[11.5px] text-[#666d79] md:px-6">
          Talal Reactor &middot; Stored locally in your browser &middot; No account, no cloud
        </footer>
      </div>
    </div>
  );
}
