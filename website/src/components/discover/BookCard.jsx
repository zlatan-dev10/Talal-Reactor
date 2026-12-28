import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Badge, Card, cx } from "../ui.jsx";
import { useApp } from "../../store.jsx";
import {
  bookKey,
  getCachedRealCover,
  isGeneratedGutenbergCover,
  readerHref,
  resolveRealBookCover,
  toggleSavedBook
} from "../../lib/discover/books.js";

function BookmarkIcon({ filled }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-[18px] w-[18px]"
      aria-hidden="true"
    >
      <path d="M6 4h12a1 1 0 011 1v15l-7-4-7 4V5a1 1 0 011-1z" />
    </svg>
  );
}

// Muted editorial cloth-book tones (no neon gradients).
const COVER_PALETTES = [
  "bg-[#252930]", // slate
  "bg-[#242e2a]", // deep pine
  "bg-[#2f2326]", // muted burgundy
  "bg-[#2c2722]", // espresso
  "bg-[#212933]", // charcoal navy
  "bg-[#2a2b23]"  // warm olive
];

function paletteForTitle(title) {
  let hash = 0;
  const s = String(title || "");
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return COVER_PALETTES[hash % COVER_PALETTES.length];
}

function TypographicCover({ title, authors }) {
  const author = Array.isArray(authors) && authors[0]
    ? String(authors[0]).replace(/,\s*\d{3,4}-?\d{0,4}.*$/, "").trim()
    : "";
  return (
    <div className={cx(
      "relative flex aspect-[2/3] flex-col justify-between overflow-hidden p-5",
      paletteForTitle(title)
    )}>
      <div className="pointer-events-none absolute inset-y-0 left-0 w-2.5 bg-gradient-to-r from-black/35 to-transparent" />
      <div className="pointer-events-none absolute inset-3 rounded border border-white/[0.08]" />
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-2 text-center">
        <span className="mb-3 h-px w-7 bg-white/20" aria-hidden="true" />
        <span className="line-clamp-5 font-serif text-[15px] font-medium leading-snug text-[#eef0f3]">
          {title}
        </span>
        <span className="mt-3 h-px w-7 bg-white/20" aria-hidden="true" />
      </div>
      {author ? (
        <span className="relative z-10 line-clamp-1 text-center text-[10.5px] uppercase tracking-[0.12em] text-[#a3aab6]">
          {author}
        </span>
      ) : null}
    </div>
  );
}

function fastInitialCover(item) {
  const cached = getCachedRealCover(item);
  if (cached !== null) return { cover: cached, loading: false };
  const raw = item && item.coverUrl ? String(item.coverUrl) : "";
  // Trust explicit OpenLibrary curated cover URLs immediately while verifying
  // in the background; hold back unverified Gutenberg URLs so auto-generated
  // geometric templates never flash on screen.
  if (raw && !isGeneratedGutenbergCover(raw) && raw.includes("covers.openlibrary.org")) {
    return { cover: raw, loading: false };
  }
  return { cover: "", loading: true };
}

export default function BookCard({ item }) {
  const { state, commit } = useApp();
  const key = bookKey(item);
  const [coverState, setCoverState] = useState(() => fastInitialCover(item));

  useEffect(() => {
    let alive = true;
    const cached = getCachedRealCover(item);
    if (cached !== null) {
      setCoverState({ cover: cached, loading: false });
      return () => { alive = false; };
    }
    setCoverState(fastInitialCover(item));
    resolveRealBookCover(item).then((resolved) => {
      if (alive) setCoverState({ cover: resolved || "", loading: false });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const handleCoverError = () => {
    setCoverState({ cover: "", loading: false });
  };
  const { cover, loading } = coverState;
  const readTo = readerHref(item);
  const free = item.ebookAccess === "public" || item.hasFulltext;
  const saved = (state.savedBooks || []).some((entry) => bookKey(entry) === key);

  const Wrapper = readTo ? Link : "a";
  const wrapperProps = readTo
    ? { to: readTo }
    : { href: item.url, target: "_blank", rel: "noopener noreferrer" };

  function toggleSave(event) {
    // The button sits over the card link, so keep the click from opening it.
    event.preventDefault();
    event.stopPropagation();
    toggleSavedBook(state, item);
    commit(state);
  }

  return (
    <div className="group relative">
      <Wrapper
        {...wrapperProps}
        className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Card className="h-full overflow-hidden transition-colors duration-150 group-hover:border-white/[0.16]">
          {cover ? (
            <div className="aspect-[2/3] overflow-hidden bg-ink-surface2">
              <img
                src={cover}
                alt=""
                loading="lazy"
                onError={handleCoverError}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
              />
            </div>
          ) : loading ? (
            <div className="aspect-[2/3] animate-pulse bg-white/[0.04]" />
          ) : (
            <TypographicCover title={item.title} authors={item.authors} />
          )}
          <div className="space-y-1.5 p-3.5">
            <h3 className="line-clamp-2 min-h-10 text-[13.5px] font-medium leading-snug text-[#eceef1]">{item.title}</h3>
            <p className="line-clamp-1 text-xs text-[#8d94a0]">{item.authors.join(", ") || "Unknown author"}</p>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {item.year ? <span className="text-[11px] tabular-nums text-[#69707c]">{item.year}</span> : null}
              {readTo ? <Badge tone="slate">Read here</Badge> : null}
              {!readTo && free ? <Badge tone="slate">Free</Badge> : null}
            </div>
          </div>
        </Card>
      </Wrapper>
      <button
        type="button"
        onClick={toggleSave}
        aria-pressed={saved}
        aria-label={saved ? `Remove ${item.title} from saved books` : `Save ${item.title} to read later`}
        title={saved ? "Saved to read later — click to remove" : "Save to read later"}
        className={cx(
          "absolute right-2 top-2 z-10 grid h-9 w-9 place-items-center rounded-full border backdrop-blur transition focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
          !saved && "md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100",
          saved
            ? "border-accent/60 bg-accent/85 text-white"
            : "border-white/15 bg-black/55 text-slate-100 hover:bg-black/75"
        )}
      >
        <BookmarkIcon filled={saved} />
      </button>
    </div>
  );
}
