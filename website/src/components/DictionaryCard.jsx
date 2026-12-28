// DictionaryCard.jsx - floating dictionary panel shown when a word is clicked.
import { Badge, Button } from "./ui.jsx";
import { langName } from "../lib/languages.js";

export default function DictionaryCard({
  open,
  entry,
  loading,
  context,
  error = "",
  onClose,
  onListen,
  onSave,
  onStudy,
  isSaved,
  isStudy,
  saveLabel = "Save word"
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 flex justify-center p-3 sm:justify-end sm:p-5">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-ink-surface/95 shadow-card backdrop-blur">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-lg font-semibold text-white">
              {entry ? entry.term || entry.lemma : "…"}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {entry && entry.lang ? <Badge tone="sky">{langName(entry.lang)}</Badge> : null}
              {entry && entry.pos ? <Badge tone="slate">{entry.pos}</Badge> : null}
              {entry && entry.source ? (
                <Badge tone={entry.source === "offline" ? "green" : "accent"}>{entry.source}</Badge>
              ) : null}
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
            aria-label="Close"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="px-4 py-3">
          {error ? (
            <p role="alert" className="text-sm text-rose-300">{error}</p>
          ) : loading ? (
            <div className="flex items-center gap-2 text-sm text-slate-300" role="status">
              <span className="tlr-spinner" />
              <span>Please wait — looking up this word…</span>
            </div>
          ) : entry && entry.translation ? (
            <p className="text-base text-slate-100">{entry.translation}</p>
          ) : (
            <p className="text-sm text-slate-400">
              No entry found across available sources. You can still save this word to your library.
            </p>
          )}

          {entry && entry.translationSource ? (
            <p className="mt-1 text-xs text-slate-400">
              Translated to {langName(entry.nativeLang)} via {entry.translationSource}
            </p>
          ) : entry && entry.nativeTranslationUnavailable && entry.nativeLang && entry.nativeLang !== "en" ? (
            <p className="mt-1 text-xs text-slate-400">
              English gloss shown; translation to {langName(entry.nativeLang)} is unavailable.
            </p>
          ) : null}

          {entry && Array.isArray(entry.triedSources) && entry.triedSources.length > 1 ? (
            <p className="mt-1 text-xs text-slate-500">
              Checked: {entry.triedSources.join(" → ")}
            </p>
          ) : null}

          {entry && entry.sourceUrl && /^https:\/\//i.test(entry.sourceUrl) ? (
            <p className="mt-1 text-xs">
              <a
                href={entry.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent-200 underline underline-offset-2 hover:text-white"
              >
                Open source ({entry.source})
              </a>
            </p>
          ) : null}

          {entry && entry.examples && entry.examples.length ? (
            <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <div className="text-xs font-medium text-slate-400">Example</div>
              <div className="mt-1 text-sm text-slate-200">{entry.examples[0].src}</div>
              <div className="text-sm italic text-slate-400">{entry.examples[0].tr}</div>
            </div>
          ) : null}

          {context ? (
            <div className="mt-3 text-xs text-slate-500">
              <span className="font-medium text-slate-400">Context: </span>
              {context}
            </div>
          ) : null}
          
          <div className="mt-4 flex items-center gap-2">
            <Button variant="subtle" size="sm" onClick={onListen}>
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M11 5L6 9H3v6h3l5 4z" strokeLinejoin="round" />
                <path d="M16 9a4 4 0 010 6" strokeLinecap="round" />
              </svg>
              Listen
            </Button>
            <Button variant={isSaved ? "outline" : "primary"} size="sm" onClick={onSave} disabled={isSaved}>
              {isSaved ? "Saved" : saveLabel}
            </Button>
            <Button variant={isStudy ? "outline" : "subtle"} size="sm" onClick={onStudy}>
              {isStudy ? "Studying" : "Study"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
