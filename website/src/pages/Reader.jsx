import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, Card, cx } from "../components/ui.jsx";
import BookTextReader from "../components/BookTextReader.jsx";
import { safeReaderUrl } from "../lib/discover/books.js";
import { useApp } from "../store.jsx";

// The book is an iframe on another origin, so its styles can't be edited
// directly. Inverting the frame (then rotating the hue back) turns a white book
// page dark while keeping coloured images roughly correct.
const DARK_FILTER = "invert(1) hue-rotate(180deg)";

export default function Reader() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { state, settings, commit } = useApp();
  const src = safeReaderUrl(params.get("u") || "");
  const textSrc = safeReaderUrl(params.get("x") || "");
  const title = params.get("t") || "Reader";
  const author = params.get("a") || "";
  const original = params.get("o") || "";
  const dark = settings.readerTheme !== "light";
  const [mode, setMode] = useState(textSrc ? "text" : "page");
  const [fontSize, setFontSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("tlr_reader_font_px"));
      return Number.isFinite(saved) && saved >= 14 && saved <= 28 ? saved : 18;
    } catch {
      return 18;
    }
  });
  const adjustFontSize = (delta) => {
    setFontSize((prev) => {
      const next = Math.max(14, Math.min(28, prev + delta));
      try {
        localStorage.setItem("tlr_reader_font_px", String(next));
        window.dispatchEvent(new CustomEvent("tlr:extras-changed"));
      } catch { /* ignore */ }
      return next;
    });
  };
  const setTheme = (theme) =>
    commit({ ...state, settings: { ...state.settings, readerTheme: theme } });

  // Each new book starts in text mode when its plain text is available, so the
  // word lookups work straight away; the original page stays one tap away.
  useEffect(() => {
    setMode(textSrc ? "text" : "page");
  }, [textSrc]);

  if (!src) {
    return (
      <Card className="flex flex-col items-center gap-3 p-8 text-center">
        <h2 className="text-lg font-semibold text-white">This book can’t be opened here</h2>
        <p className="max-w-md text-sm text-slate-400">
          Only free, public-domain books can be read in the website. Borrowing-library titles need their own
          provider account, so they open on the catalog instead.
        </p>
        <div className="flex gap-2">
          <Button onClick={() => navigate(-1)}>Go back</Button>
          <Button as={Link} to="/" variant="primary">Back to Library</Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold text-white">{title}</h1>
          {author ? <p className="truncate text-xs text-slate-400">{author}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {textSrc ? (
            <div
              role="group"
              aria-label="Reading mode"
              className="inline-flex rounded-lg border border-white/10 bg-white/5 p-0.5"
            >
              <button
                type="button"
                aria-pressed={mode === "text"}
                onClick={() => setMode("text")}
                className={cx(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition",
                  mode === "text" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
                )}
              >
                Text
              </button>
              <button
                type="button"
                aria-pressed={mode === "page"}
                onClick={() => setMode("page")}
                className={cx(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition",
                  mode === "page" ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
                )}
              >
                Original page
              </button>
            </div>
          ) : null}
          {mode === "text" && textSrc ? (
            <div
              role="group"
              aria-label="Text size"
              className="inline-flex items-center rounded-lg border border-white/[0.09] bg-ink-surface p-0.5"
            >
              <button
                type="button"
                aria-label="Decrease text size"
                onClick={() => adjustFontSize(-2)}
                className="rounded-md px-2 py-1 text-xs font-medium text-[#9aa1ad] transition hover:bg-white/[0.07] hover:text-white"
              >
                A&minus;
              </button>
              <span className="min-w-[2.25rem] text-center text-[11px] tabular-nums text-[#787f8b]">{fontSize}</span>
              <button
                type="button"
                aria-label="Increase text size"
                onClick={() => adjustFontSize(2)}
                className="rounded-md px-2 py-1 text-xs font-medium text-[#9aa1ad] transition hover:bg-white/[0.07] hover:text-white"
              >
                A+
              </button>
            </div>
          ) : null}
          <div
            role="group"
            aria-label="Reading theme"
            className="inline-flex rounded-lg border border-white/[0.09] bg-ink-surface p-0.5"
          >
            <button
              type="button"
              aria-pressed={!dark}
              onClick={() => setTheme("light")}
              className={cx(
                "rounded-md px-2.5 py-1 text-xs font-medium transition",
                !dark ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
              )}
            >
              Light
            </button>
            <button
              type="button"
              aria-pressed={dark}
              onClick={() => setTheme("dark")}
              className={cx(
                "rounded-md px-2.5 py-1 text-xs font-medium transition",
                dark ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
              )}
            >
              Dark
            </button>
          </div>
          <Button size="sm" onClick={() => navigate(-1)}>Back</Button>
          {original ? (
            <Button as="a" size="sm" href={original} target="_blank" rel="noopener noreferrer" variant="subtle">
              Open original ↗
            </Button>
          ) : null}
        </div>
      </div>

      <p className="text-xs text-slate-500">
        {mode === "text" && textSrc
          ? "Hover a word for a quick translation, click it for the full dictionary entry, or right-click to save it (right-click twice to study). Nothing leaves your browser."
          : "Read free in your browser — no account, no login. Text stays inside the frame below."}
      </p>

      {mode === "text" && textSrc ? (
        <BookTextReader url={textSrc} lang={settings.targetLang} title={title} dark={dark} fontSize={fontSize} />
      ) : (
        <div className={cx("overflow-hidden rounded-xl border border-white/[0.08] shadow-card", dark ? "bg-ink-surface" : "bg-[#f7f4ee]")}>
          <iframe
            src={src}
            title={title}
            style={dark ? { filter: DARK_FILTER } : undefined}
            className="h-[calc(100dvh-16rem)] min-h-[60vh] w-full border-0 sm:h-[calc(100dvh-13rem)] sm:min-h-[70vh]"
            referrerPolicy="no-referrer"
            allow="fullscreen"
          />
        </div>
      )}
    </div>
  );
}
