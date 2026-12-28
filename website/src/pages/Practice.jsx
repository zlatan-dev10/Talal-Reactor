// Practice.jsx - PhrasePump-style spaced-repetition review of saved items.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useApp } from "../store.jsx";
import * as vocab from "../lib/vocab.js";
import { speak } from "../lib/speech.js";
import { langName } from "../lib/languages.js";
import { lookup, translate } from "../lib/dictionary.js";
import { loadWordList } from "../lib/words.js";
import { normalizeTerm } from "../lib/text.js";
import { Badge, Button, Card, EmptyState, ProgressBar, cx } from "../components/ui.jsx";

// Leitner-style intervals in minutes, indexed by box (box 1 -> first entry).
const INTERVALS_MIN = [1, 10, 60 * 24, 60 * 24 * 3, 60 * 24 * 7, 60 * 24 * 16, 60 * 24 * 35];

// Practice "boxes" mirror the 100-word ranges on the Words page: box 1 covers
// the frequency ranks 1..100, box 2 covers 101..200, and so on.
const CHUNK_SIZE = 100;

// Resolve a word's 1-based rank in the frequency list (0 when it is not listed).
function rankFor(item, rankMap, lang) {
  if (!rankMap || !item) return 0;
  if (item.lang && lang && item.lang !== lang) return 0;
  return rankMap.get(normalizeTerm(item.term)) || rankMap.get(normalizeTerm(item.lemma)) || 0;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildQueue(items) {
  const now = Date.now();
  const due = items.filter((i) => !i.srs || (i.srs.due || 0) <= now);
  const rest = items.filter((i) => i.srs && (i.srs.due || 0) > now);
  return [...shuffle(due), ...shuffle(rest)].map((i) => i.id);
}

// A stored translation is only trusted when it came from the canonical machine
// translation (google) or was edited by the user. Anything else is a stale
// dictionary gloss or a low-quality translation and gets re-resolved.
const TRUSTED_TRANSLATION_SOURCES = new Set(["google", "libre", "custom", "manual"]);

function needsResolvedTranslation(item) {
  return !!item && !TRUSTED_TRANSLATION_SOURCES.has(item.translationSource);
}

export default function Practice() {
  const { state, settings, commit } = useApp();
  const savedItems = state.savedItems || [];
  const studyItems = state.studyItems || [];
  const [direction, setDirection] = useState("translate"); // translate | recognize
  const [source, setSource] = useState("all"); // all | saved | study
  const [boxFilters, setBoxFilters] = useState([]); // selected box numbers; empty = all boxes
  const [rankMap, setRankMap] = useState(null); // normalized word -> rank in the frequency list
  const [queue, setQueue] = useState(() =>
    buildQueue([...(state.savedItems || []), ...(state.studyItems || [])])
  );
  const [idx, setIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [term, setTerm] = useState("");
  const [savedMsg, setSavedMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [resolving, setResolving] = useState(false);

  // Words offered for review: saved + study, narrowed by the source filter.
  const pool = useMemo(() => {
    const saved = source === "study" ? [] : savedItems;
    const study = source === "saved" ? [] : studyItems;
    return [...saved, ...study];
  }, [savedItems, studyItems, source]);

  // Load the target-language frequency list so each saved word can be mapped to
  // the same 100-word range the Words page shows.
  useEffect(() => {
    let active = true;
    setRankMap(null);
    loadWordList(settings.targetLang)
      .then((list) => {
        if (!active) return;
        const map = new Map();
        list.forEach((word, index) => {
          const key = normalizeTerm(word);
          if (key && !map.has(key)) map.set(key, index + 1);
        });
        setRankMap(map);
      })
      .catch(() => {
        if (active) setRankMap(new Map());
      });
    return () => {
      active = false;
    };
  }, [settings.targetLang]);

  // Boxes ("100-word ranges") that actually hold saved/study words. Empty ones
  // are never offered. Only boxes in this list are selectable.
  const boxOptions = useMemo(() => {
    if (!rankMap) return [];
    const set = new Set();
    for (const it of pool) {
      const rank = rankFor(it, rankMap, settings.targetLang);
      if (rank) set.add(Math.floor((rank - 1) / CHUNK_SIZE) + 1);
    }
    return [...set].sort((a, b) => a - b);
  }, [pool, rankMap, settings.targetLang]);

  // A word's box number (0 when it is not in the frequency list).
  function boxOf(item) {
    const rank = rankFor(item, rankMap, settings.targetLang);
    return rank ? Math.floor((rank - 1) / CHUNK_SIZE) + 1 : 0;
  }

  function toggleBox(b) {
    setBoxFilters((cur) => (cur.includes(b) ? cur.filter((x) => x !== b) : [...cur, b]));
  }

  const filtered = useMemo(() => {
    if (!boxFilters.length) return pool;
    return pool.filter((it) => boxFilters.includes(boxOf(it)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool, boxFilters, rankMap, settings.targetLang]);

  // Drop selected boxes that are no longer available (e.g. after a source switch).
  useEffect(() => {
    setBoxFilters((cur) => {
      const next = cur.filter((b) => boxOptions.includes(b));
      return next.length === cur.length ? cur : next;
    });
  }, [boxOptions]);

  // Rebuild the session when the filters change (not on each grade).
  useEffect(() => {
    setQueue(buildQueue(filtered));
    setIdx(0);
    setRevealed(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, boxFilters]);

  const byId = useMemo(() => {
    const m = {};
    for (const i of savedItems) m[i.id] = i;
    for (const i of studyItems) m[i.id] = i;
    return m;
  }, [savedItems, studyItems]);

  const current = queue[idx] ? byId[queue[idx]] : null;
  const reviewed = idx;
  const total = queue.length;

  const promptText = current ? (direction === "translate" ? current.translation : current.term) : "";
  const promptLang = current ? (direction === "translate" ? settings.nativeLang : current.lang) : "es";
  const answerText = current ? (direction === "translate" ? current.term : current.translation) : "";

  // Saved words may carry a dictionary gloss, a stale or wrong machine
  // translation. Resolve the exact translation once through the canonical
  // provider and record the source so it is not re-fetched on later reviews.
  const currentId = current ? current.id : null;
  useEffect(() => {
    if (!needsResolvedTranslation(current)) {
      setResolving(false);
      return;
    }
    let alive = true;
    setResolving(true);
    translate(current.term, current.lang, settings.nativeLang, settings)
      .then((res) => {
        const text = res && res.text ? res.text.trim() : "";
        if (!alive || !text || !TRUSTED_TRANSLATION_SOURCES.has(res.source)) return;
        vocab.update(state, current.id, { translation: text, translationSource: res.source });
        commit(state);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setResolving(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId]);

  function restart() {
    setQueue(buildQueue(filtered));
    setIdx(0);
    setRevealed(false);
  }

  function grade(kind) {
    if (!current) return;
    const srs = current.srs || { box: 1, due: Date.now(), reps: 0, lapses: 0 };
    let box = srs.box || 1;
    if (kind === "again") box = 1;
    else if (kind === "good") box = Math.min(INTERVALS_MIN.length, box + 1);
    else box = Math.min(INTERVALS_MIN.length, box + 2);
    const mins = kind === "again" ? 1 : INTERVALS_MIN[box - 1];
    vocab.update(state, current.id, {
      srs: {
        box,
        due: Date.now() + mins * 60 * 1000,
        reps: (srs.reps || 0) + 1,
        lapses: (srs.lapses || 0) + (kind === "again" ? 1 : 0)
      }
    });
    state.stats = state.stats || {};
    state.stats.reviewsDone = (state.stats.reviewsDone || 0) + 1;
    commit(state);
    setRevealed(false);
    setIdx((i) => i + 1);
  }

  // Keyboard-first review flow: Space/Enter reveals, 1/2/3 grades, A speaks.
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target && e.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!current || idx >= total) return;
      if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        speak(promptText, promptLang);
        return;
      }
      if (!revealed) {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          setRevealed(true);
        }
        return;
      }
      if (e.key === "1") { e.preventDefault(); grade("again"); }
      else if (e.key === "2" || e.key === " ") { e.preventDefault(); grade("good"); }
      else if (e.key === "3") { e.preventDefault(); grade("easy"); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, idx, total, revealed, promptText, promptLang]);

  async function saveWord(e) {
    e.preventDefault();
    const t = term.trim();
    if (!t || saving) return;
    setSaving(true);
    try {
      const [entry, exact] = await Promise.all([
        lookup(t, settings.targetLang, settings),
        translate(t, settings.targetLang, settings.nativeLang, settings)
      ]);
      const exactText = exact && exact.text ? exact.text.trim() : "";
      const translation = exactText || entry.translation || "";
      vocab.add(state, t, settings.targetLang, {
        translation,
        translationSource: exactText ? exact.source : "",
        pos: entry.pos || "",
        lemma: entry.lemma || t,
        context: ""
      });
      commit(state);
      setTerm("");
      setSavedMsg(`Saved “${t}”${translation ? ` — ${translation}` : ""}`);
      setTimeout(() => setSavedMsg(""), 2500);
    } finally {
      setSaving(false);
    }
  }

  const saveForm = (
    <Card className="p-4">
      <form onSubmit={saveWord} className="flex flex-wrap items-end gap-2">
        <div className="min-w-[200px] flex-1">
          <label className="mb-1 block text-xs font-medium text-slate-300">Save a word or phrase</label>
          <input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder={`Add a word in ${langName(settings.targetLang)}…`}
            className="w-full rounded-lg border border-white/[0.09] bg-ink-surface2 px-3 py-2 text-sm text-[#eceef1] placeholder:text-[#666d78] transition-colors focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25"
          />
        </div>
        <Button variant="primary" type="submit" disabled={saving || !term.trim()}>
          Save
        </Button>
      </form>
      {savedMsg ? <p className="mt-2 text-xs text-emerald-300">{savedMsg}</p> : null}
    </Card>
  );

  if (!savedItems.length && !studyItems.length) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold text-white">Practice</h1>
        {saveForm}
        <EmptyState
          title="No items to review yet"
          description="Save some words or phrases first - click words in the Library player, then come back to review them here."
          action={
            <div className="mt-2 flex gap-2">
              <Link to="/">
                <Button variant="primary">Open Library</Button>
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  const done = idx >= total || !current;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-white">Practice</h1>
          <p className="mt-1 text-sm text-slate-400">Recall your saved words with spaced repetition.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            aria-label="Words to practice"
            className="rounded-xl border border-white/10 bg-ink-surface2/70 px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-accent/60"
          >
            <option value="all">Saved + Study</option>
            <option value="saved">Saved only</option>
            <option value="study">Study only</option>
          </select>
          {boxOptions.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setBoxFilters([])}
                aria-pressed={boxFilters.length === 0}
                className={cx(
                  "rounded-full border px-3 py-1 text-xs transition",
                  boxFilters.length === 0
                    ? "border-accent/60 bg-accent/20 text-accent"
                    : "border-white/10 bg-ink-surface2/70 text-slate-300 hover:border-white/20"
                )}
              >
                All boxes
              </button>
              {boxOptions.map((b) => {
                const active = boxFilters.includes(b);
                return (
                  <button
                    key={b}
                    type="button"
                    onClick={() => toggleBox(b)}
                    aria-pressed={active}
                    className={cx(
                      "rounded-full border px-3 py-1 text-xs transition",
                      active
                        ? "border-accent/60 bg-accent/20 text-accent"
                        : "border-white/10 bg-ink-surface2/70 text-slate-300 hover:border-white/20"
                    )}
                  >
                    Box {b}
                  </button>
                );
              })}
            </div>
          ) : null}
          <Button
            variant="subtle"
            size="sm"
            onClick={() => setDirection((d) => (d === "translate" ? "recognize" : "translate"))}
          >
            {direction === "translate" ? "Translation → Target" : "Target → Translation"}
          </Button>
          <Button variant="ghost" size="sm" onClick={restart}>
            New session
          </Button>
        </div>
      </div>

      {saveForm}

      {total === 0 ? (
        <Card className="p-8 text-center">
          <h2 className="text-lg font-semibold text-white">Nothing to review here</h2>
          <p className="mt-1 text-sm text-slate-400">No words match this box and source selection.</p>
          <Button
            variant="subtle"
            className="mt-4"
            onClick={() => {
              setSource("all");
              setBoxFilters([]);
            }}
          >
            Show all words
          </Button>
        </Card>
      ) : done ? (
        <Card className="p-8 text-center">
          <h2 className="text-lg font-semibold text-white">Session complete</h2>
          <p className="mt-1 text-sm text-slate-400">
            You reviewed {reviewed} item{reviewed === 1 ? "" : "s"}. Nice work.
          </p>
          <Button variant="primary" className="mt-4" onClick={restart}>
            Start another session
          </Button>
        </Card>
      ) : (
        <Card className="p-4 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              Card {idx + 1} of {total}
            </span>
            <div className="flex items-center gap-2">
              <Badge tone="sky">{langName(current.lang)}</Badge>
              {current.pos ? <Badge tone="slate">{current.pos}</Badge> : null}
              <Badge tone="accent">SRS {current.srs ? current.srs.box : 1}</Badge>
            </div>
          </div>
          <ProgressBar value={idx} max={total} />

          <div className="mt-8 text-center">
            <div className="text-xs uppercase tracking-wide text-slate-500">
              {direction === "translate" ? "Recall the target word" : "What does this mean?"}
            </div>
            <div
              className={cx("mt-3 text-2xl font-semibold", revealed ? "text-slate-300" : "text-white")}
            >
              {promptText || (
                <span className="text-slate-600">{resolving ? "Loading…" : "—"}</span>
              )}
            </div>

            <Button
              variant="subtle"
              size="sm"
              className="mt-4"
              onClick={() => speak(promptText, promptLang)}
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M11 5L6 9H3v6h3l5 4z" strokeLinejoin="round" />
                <path d="M16 9a4 4 0 010 6" strokeLinecap="round" />
              </svg>
              Listen
            </Button>

            {!revealed ? (
              <div className="mt-8">
                <Button variant="primary" onClick={() => setRevealed(true)}>
                  Reveal answer
                  <kbd className="rounded bg-black/20 px-1.5 py-0.5 font-sans text-[10px] font-medium text-white/80">Space</kbd>
                </Button>
              </div>
            ) : (
              <div className="mt-8">
                <div className="text-xs uppercase tracking-wide text-slate-500">Answer</div>
                <div className="mt-2 text-3xl font-semibold text-[#f3f4f6]">{answerText || "—"}</div>
                {current.context ? (
                  <p className="mx-auto mt-4 max-w-xl text-sm italic text-[#9097a3]">{current.context}</p>
                ) : null}
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  <Button variant="danger" onClick={() => grade("again")}>
                    Again
                    <kbd className="rounded bg-black/20 px-1.5 py-0.5 font-sans text-[10px] font-medium opacity-75">1</kbd>
                  </Button>
                  <Button variant="subtle" onClick={() => grade("good")}>
                    Good
                    <kbd className="rounded bg-white/10 px-1.5 py-0.5 font-sans text-[10px] font-medium opacity-75">2</kbd>
                  </Button>
                  <Button variant="primary" onClick={() => grade("easy")}>
                    Easy
                    <kbd className="rounded bg-black/20 px-1.5 py-0.5 font-sans text-[10px] font-medium text-white/80">3</kbd>
                  </Button>
                </div>
              </div>
            )}
          </div>
          <p className="mt-8 border-t border-white/[0.06] pt-3 text-center text-[11px] text-[#6d7480]">
            Shortcuts: <kbd className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-sans text-[#9aa1ad]">Space</kbd> reveal &middot;{" "}
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-sans text-[#9aa1ad]">1</kbd> again &middot;{" "}
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-sans text-[#9aa1ad]">2</kbd> good &middot;{" "}
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-sans text-[#9aa1ad]">3</kbd> easy &middot;{" "}
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-sans text-[#9aa1ad]">A</kbd> listen
          </p>
        </Card>
      )}
    </div>
  );
}
