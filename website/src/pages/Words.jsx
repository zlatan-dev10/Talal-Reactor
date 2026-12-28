import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { buildStatusSets, groupAlphabetical, groupByFrequency, loadWordList, normalizeForSearch, statusOf, supportsAlphabetical } from "../lib/words.js";
import { normalizeTerm } from "../lib/text.js";
import { add as addWord, addStudy as addStudyWord, keyFor, remove, removeStudy, update, find as findVocab, isSaved, isStudy } from "../lib/vocab.js";
import { langName } from "../lib/languages.js";
import { Button, Card, EmptyState, cx } from "../components/ui.jsx";
import DictionaryPanel from "../components/DictionaryPanel.jsx";
import WordHoverTranslation from "../components/WordHoverTranslation.jsx";

const EMPTY_LIST = [];
const PREFS_KEY = "tlr_words_prefs";
const PAGE_SIZE = 8;
const STATUS_FILTERS = [
  { value: "study", label: "Study" },
  { value: "saved", label: "Saved" },
  { value: "new", label: "New" }
];

function readPreferences() {
  const defaults = { sort: "frequency", view: "cells", filters: [] };
  try {
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
    if (!stored || typeof stored !== "object") return defaults;
    return {
      sort: stored.sort === "alphabetical" ? "alphabetical" : "frequency",
      view: stored.view === "rows" ? "rows" : "cells",
      filters: Array.isArray(stored.filters)
        ? Array.from(new Set(stored.filters.filter((value) => STATUS_FILTERS.some((filter) => filter.value === value))))
        : []
    };
  } catch (error) {
    return defaults;
  }
}

function Skeleton() {
  return (
    <div className="space-y-4" aria-label="Loading word list" aria-busy="true">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-3">
          <div className="h-6 animate-pulse rounded bg-white/10" />
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: 8 }, (_, chip) => (
              <div key={chip} className="h-8 w-20 animate-pulse rounded-lg bg-white/[0.06]" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ToggleGroup({ label, options, value, onChange }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-xl border border-white/10 bg-white/[0.03] p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cx(
            "rounded-lg px-3 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
            value === option.value ? "bg-white/10 text-white" : "text-slate-400 hover:text-white"
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function SectionWord({ entry, view, sort, translation, onClick, onRightClick, onHover, onHoverEnd }) {
  const statusLabel = entry.status === "new" ? "not saved" : entry.status;
  const title = sort === "frequency" ? `#${entry.rank} · ${entry.word}` : entry.word;
  if (view === "cells") {
    return (
      <button
        type="button"
        title={title}
        aria-label={`${entry.word}, ${statusLabel}`}
        onClick={(e) => onClick(entry.word, e.currentTarget)}
        onContextMenu={(e) => {
          e.preventDefault();
          onRightClick(entry.word, e.currentTarget);
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") onHover(entry.word, event.currentTarget);
        }}
        onPointerLeave={(event) => onHoverEnd(entry.word, event.currentTarget)}
        className={cx("words-cell text-sm focus:outline-none", entry.status)}
      >
        {entry.word}
      </button>
    );
  }
  return (
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-3 border-b border-white/5 py-1.5 last:border-0">
      <span className="text-right text-xs tabular-nums text-slate-500">#{entry.rank}</span>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          title={title}
          aria-label={`${entry.word}, ${statusLabel}`}
          onClick={(e) => onClick(entry.word, e.currentTarget)}
          onContextMenu={(e) => {
            e.preventDefault();
            onRightClick(entry.word, e.currentTarget);
          }}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") onHover(entry.word, event.currentTarget);
          }}
          onPointerLeave={(event) => onHoverEnd(entry.word, event.currentTarget)}
          className={cx("words-cell min-w-24 text-left text-sm focus:outline-none", entry.status)}
        >
          {entry.word}
        </button>
        {entry.status !== "new" && translation ? (
          <span className="min-w-0 flex-1 truncate text-sm text-slate-400">{translation}</span>
        ) : null}
      </div>
    </div>
  );
}

function findMatchingStudyItems(items, word, lang, nativeLang) {
  const wordKey = keyFor(word, lang, nativeLang);
  return items.filter((item) =>
    item.lang === lang && item.nativeLang === nativeLang && [item.term, item.lemma].some((value) => keyFor(value, lang, nativeLang) === wordKey)
  );
}

export default function Words() {
  const { state, settings, commit } = useApp();
  const savedItems = state.savedItems || EMPTY_LIST;
  const studyItems = state.studyItems || EMPTY_LIST;
  const lang = settings.targetLang;
  const [preferences, setPreferences] = useState(readPreferences);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [visibleSectionCount, setVisibleSectionCount] = useState(PAGE_SIZE);
  const [activeSection, setActiveSection] = useState("");
  const [retry, setRetry] = useState(0);
  const [wordListState, setWordListState] = useState({ status: "loading", list: null, error: null });
  const [hoveredWord, setHoveredWord] = useState(null);
  const [activeWord, setActiveWord] = useState(null);
  const [activeWordLang, setActiveWordLang] = useState("");
  const [activeContext, setActiveContext] = useState("");
  const lookupRequestRef = useRef(0);
  const hoverCloseTimerRef = useRef(null);
  const rightClickTracker = useRef(new Map()); // wordKey → { time, timer }
  const RIGHT_CLICK_WINDOW = 350; // ms for double right-click
  const sentinelRef = useRef(null);
  const pendingSectionRef = useRef(null);
  const isAlphabeticalAvailable = supportsAlphabetical(lang);
  const sort = isAlphabeticalAvailable ? preferences.sort : "frequency";
  const wordList = wordListState.list || EMPTY_LIST;

  useEffect(() => {
    setHoveredWord(null);
  }, [lang]);

  useEffect(() => () => clearTimeout(hoverCloseTimerRef.current), []);

  function showWordPreview(word, anchor) {
    clearTimeout(hoverCloseTimerRef.current);
    setHoveredWord({ word, lang, anchor });
  }

  function scheduleWordPreviewClose(anchor) {
    clearTimeout(hoverCloseTimerRef.current);
    hoverCloseTimerRef.current = setTimeout(() => {
      setHoveredWord((current) => current && current.anchor === anchor ? null : current);
      hoverCloseTimerRef.current = null;
    }, 180);
  }

  const statusSets = useMemo(
    () => buildStatusSets({ savedItems, studyItems }, lang),
    [savedItems, studyItems, lang]
  );

  useEffect(() => {
    let active = true;
    setWordListState({ status: "loading", list: null, error: null });
    loadWordList(lang).then((list) => {
      if (active) setWordListState({ status: "ready", list, error: null });
    }).catch((error) => {
      if (active) setWordListState({ status: "error", list: null, error });
    });
    return () => {
      active = false;
    };
  }, [lang, retry]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(normalizeForSearch(search.trim())), 150);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(preferences));
      window.dispatchEvent(new CustomEvent("tlr:extras-changed"));
    } catch (error) {
      // Preferences remain usable for the current page if storage is unavailable.
    }
  }, [preferences]);

  useEffect(() => {
    if (!isAlphabeticalAvailable && preferences.sort !== "frequency") {
      setPreferences((current) => ({ ...current, sort: "frequency" }));
    }
  }, [isAlphabeticalAvailable, preferences.sort]);

  useEffect(() => {
    setVisibleSectionCount(PAGE_SIZE);
    setActiveSection("");
  }, [lang, debouncedSearch, sort, preferences.view, preferences.filters]);

  const entries = useMemo(
    () => wordList.map((word, index) => ({
      word,
      rank: index + 1,
      status: statusOf(word, lang, statusSets)
    })),
    [wordList, lang, statusSets]
  );
  const entryByWord = useMemo(() => new Map(entries.map((entry) => [entry.word, entry])), [entries]);
  const counts = useMemo(() => {
    const result = { study: 0, saved: 0, new: 0 };
    for (const entry of entries) result[entry.status]++;
    return result;
  }, [entries]);

  const translations = useMemo(() => {
    const result = new Map();
    function addItems(items, overwrite) {
      for (const item of items || []) {
        if (item.lang !== lang || !item.translation) continue;
        // Skip provider placeholders such as "0000".
        if (/^0{1,4}$/.test(String(item.translation).trim())) continue;
        for (const value of [item.term, item.lemma]) {
          const term = normalizeTerm(value);
          if (term && (overwrite || !result.has(term))) result.set(term, item.translation);
        }
      }
    }
    addItems(savedItems, false);
    addItems(studyItems, true);
    return result;
  }, [savedItems, studyItems, lang]);

  const sections = useMemo(() => {
    const grouped = sort === "frequency"
      ? groupByFrequency(wordList).map((group) => ({
          label: group.label,
          words: group.words.map((entry) => entryByWord.get(entry.word))
        }))
      : groupAlphabetical(wordList, lang).map((group) => ({
          label: group.label,
          words: group.words.map((word) => entryByWord.get(word))
        }));
    return grouped.map((section, index) => ({ ...section, id: `words-section-${index}` }));
  }, [wordList, sort, lang, entryByWord]);

  const filteredSections = useMemo(() => sections
    .map((section) => ({
      ...section,
      words: section.words.filter((entry) => {
        const matchesSearch = !debouncedSearch || normalizeForSearch(entry.word).includes(debouncedSearch);
        const matchesStatus = !preferences.filters.length || preferences.filters.includes(entry.status);
        return matchesSearch && matchesStatus;
      })
    }))
    .filter((section) => section.words.length), [sections, debouncedSearch, preferences.filters]);

  const visibleSections = useMemo(
    () => filteredSections.slice(0, visibleSectionCount),
    [filteredSections, visibleSectionCount]
  );
  const hasMoreSections = filteredSections.length > visibleSectionCount;

  useEffect(() => {
    if (!hasMoreSections || !sentinelRef.current || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((records) => {
      if (records.some((record) => record.isIntersecting)) {
        setVisibleSectionCount((count) => count + PAGE_SIZE);
      }
    }, { rootMargin: "600px" });
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [hasMoreSections, visibleSectionCount]);

  useEffect(() => {
    if (!pendingSectionRef.current) return;
    const element = document.getElementById(pendingSectionRef.current);
    if (element) {
      pendingSectionRef.current = null;
      const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      element.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
    }
  }, [visibleSections]);

  useEffect(() => {
    if (sort !== "alphabetical" || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((records) => {
      const current = records
        .filter((record) => record.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (current) setActiveSection(current.target.getAttribute("data-word-section") || "");
    }, { rootMargin: "-100px 0px -70% 0px", threshold: 0 });
    visibleSections.forEach((section) => {
      const element = document.getElementById(section.id);
      if (element) observer.observe(element);
    });
    return () => observer.disconnect();
  }, [sort, visibleSections]);

  function updatePreferences(patch) {
    setPreferences((current) => ({ ...current, ...patch }));
  }

  function toggleStatusFilter(status) {
    setPreferences((current) => ({
      ...current,
      filters: current.filters.includes(status)
        ? current.filters.filter((value) => value !== status)
        : [...current.filters, status]
    }));
  }

  function scrollToSection(section) {
    setActiveSection(section.label);
    const sectionIndex = filteredSections.findIndex((entry) => entry.id === section.id);
    if (sectionIndex >= visibleSectionCount) {
      pendingSectionRef.current = section.id;
      setVisibleSectionCount(sectionIndex + 1);
      return;
    }
    const element = document.getElementById(section.id);
    if (!element) return;
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
  }

  async function openWord(word, anchorEl, contextText = "") {
    setHoveredWord(null);
    setActiveWord(word);
    setActiveWordLang(lang);
    setActiveContext(contextText);
    // DictionaryPanel handles its own loading state internally
  }

  function closeDictionary() {
    setActiveWord(null);
    setActiveWordLang("");
    setActiveContext("");
    lookupRequestRef.current++;
  }

  function saveWord(vocabItem) {
    if (!vocabItem) return;
    // Remove from study if present
    const nativeLang = vocabItem.nativeLang || settings.nativeLang || "en";
    findMatchingStudyItems(studyItems, vocabItem.term, vocabItem.lang, nativeLang).forEach((item) => {
      if (item.id !== undefined && item.id !== null) removeStudy(state, item.id);
      else removeStudy(state, item.term, vocabItem.lang, nativeLang);
    });
    // Add to saved
    addWord(state, vocabItem.term, vocabItem.lang, {
      translation: vocabItem.translation || "",
      lemma: vocabItem.lemma || normalizeTerm(vocabItem.term),
      pos: vocabItem.pos || "",
      context: vocabItem.context || "",
      contextTranslation: vocabItem.contextTranslation || "",
      sourceUrl: vocabItem.sourceUrl || "",
      sourceTitle: vocabItem.sourceTitle || "Words",
      tags: vocabItem.tags || [],
      definitions: vocabItem.definitions || [],
      examples: vocabItem.examples || [],
      synonyms: vocabItem.synonyms || [],
      antonyms: vocabItem.antonyms || [],
      related: vocabItem.related || []
    });
    commit(state);
  }

  function toggleStudyWord(vocabItem) {
    if (!vocabItem) return;
    const nativeLang = vocabItem.nativeLang || settings.nativeLang || "en";
    const status = statusOf(vocabItem.term, vocabItem.lang, statusSets);
    if (status === "study") {
      findMatchingStudyItems(studyItems, vocabItem.term, vocabItem.lang, nativeLang).forEach((item) => {
        if (item.id !== undefined && item.id !== null) removeStudy(state, item.id);
        else removeStudy(state, item.term, vocabItem.lang, nativeLang);
      });
    } else {
      addStudyWord(state, vocabItem.term, vocabItem.lang, {
        translation: vocabItem.translation || "",
        lemma: vocabItem.lemma || normalizeTerm(vocabItem.term),
        context: vocabItem.context || "",
        contextTranslation: vocabItem.contextTranslation || "",
        sourceUrl: vocabItem.sourceUrl || "",
        sourceTitle: vocabItem.sourceTitle || "Words",
        tags: vocabItem.tags || [],
        definitions: vocabItem.definitions || [],
        examples: vocabItem.examples || [],
        synonyms: vocabItem.synonyms || [],
        antonyms: vocabItem.antonyms || [],
        related: vocabItem.related || [],
        nativeLang
      });
    }
    commit(state);
  }

  function toggleDifficult(vocabItem) {
    if (!vocabItem) return;
    const nativeLang = vocabItem.nativeLang || settings.nativeLang || "en";
    const existing = findVocab(state, vocabItem.term, vocabItem.lang);
    if (existing) {
      const newStatus = existing.learningStatus === "difficult" ? "saved" : "difficult";
      update(state, existing.id, { learningStatus: newStatus });
      commit(state);
    } else {
      addWord(state, vocabItem.term, vocabItem.lang, {
        ...vocabItem,
        learningStatus: "difficult"
      });
      commit(state);
    }
  }

  function toggleIgnored(vocabItem) {
    if (!vocabItem) return;
    const nativeLang = vocabItem.nativeLang || settings.nativeLang || "en";
    const existing = findVocab(state, vocabItem.term, vocabItem.lang);
    if (existing) {
      const newStatus = existing.learningStatus === "ignored" ? "saved" : "ignored";
      update(state, existing.id, { learningStatus: newStatus });
      commit(state);
    } else {
      addWord(state, vocabItem.term, vocabItem.lang, {
        ...vocabItem,
        learningStatus: "ignored"
      });
      commit(state);
    }
  }

  const nativeLang = settings.nativeLang || "en";

  async function handleRightClick(word, anchorEl) {
    const wordKey = keyFor(word, lang, nativeLang);
    const now = Date.now();
    const entry = rightClickTracker.current.get(wordKey);

    if (entry && now - entry.time < RIGHT_CLICK_WINDOW) {
      // Double right-click → study (orange)
      clearTimeout(entry.timer);
      rightClickTracker.current.delete(wordKey);
      const studying = isStudy(state, word, lang, nativeLang);
      const saved = isSaved(state, word, lang, nativeLang);
      if (studying) {
        removeStudy(state, word, lang, nativeLang);
        commit(state);
      } else if (saved) {
        remove(state, word, lang, nativeLang);
        commit(state);
      } else {
        addStudyWord(state, word, lang, { nativeLang });
        commit(state);
      }
      return;
    }

    // Single right-click → wait for possible double-click
    if (entry && entry.timer) clearTimeout(entry.timer);
    const timer = setTimeout(() => {
      rightClickTracker.current.delete(wordKey);
      const studying = isStudy(state, word, lang, nativeLang);
      const saved = isSaved(state, word, lang, nativeLang);
      if (studying) {
        removeStudy(state, word, lang, nativeLang);
        commit(state);
      } else if (saved) {
        remove(state, word, lang, nativeLang);
        commit(state);
      } else {
        addWord(state, word, lang, { nativeLang });
        commit(state);
      }
    }, RIGHT_CLICK_WINDOW);
    rightClickTracker.current.set(wordKey, { time: now, timer });
  }

  const total = wordList.length;
  const language = langName(lang);
  const loading = wordListState.status === "loading";

  return (
    <div className="words-page space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Words</h1>
        <p className="mt-1 text-sm text-slate-400">
          The {wordListState.list ? total.toLocaleString() : "…"} most common {language} words
        </p>
      </div>

      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[220px] flex-1">
            <span className="sr-only">Search words</span>
            <span className="relative block">
              <svg viewBox="0 0 24 24" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="10.8" cy="10.8" r="6.8" />
                <path d="m16 16 5 5" strokeLinecap="round" />
              </svg>
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search words…"
                className="w-full rounded-lg border border-white/[0.09] bg-ink-surface2 py-2 pl-9 pr-3 text-sm text-[#eceef1] placeholder:text-[#666d78] transition-colors focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25"
              />
            </span>
          </label>

          {isAlphabeticalAvailable ? (
            <ToggleGroup
              label="Word order"
              value={sort}
              onChange={(next) => updatePreferences({ sort: next })}
              options={[{ value: "frequency", label: "Frequency" }, { value: "alphabetical", label: "A–Z" }]}
            />
          ) : null}
          <ToggleGroup
            label="Word display"
            value={preferences.view}
            onChange={(next) => updatePreferences({ view: next })}
            options={[{ value: "cells", label: "Cells" }, { value: "rows", label: "Rows" }]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {STATUS_FILTERS.map((filter) => {
            const selected = preferences.filters.includes(filter.value);
            return (
              <button
                key={filter.value}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleStatusFilter(filter.value)}
                className={cx(
                  "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  filter.value === "study" && selected && "border-amber-500/40 bg-amber-500/12 text-[#ee9f56]",
                  filter.value === "saved" && selected && "border-emerald-500/40 bg-emerald-500/12 text-[#53ca90]",
                  filter.value === "new" && selected && "border-white/25 bg-white/[0.09] text-[#f3f4f6]",
                  !selected && "border-white/[0.08] bg-transparent text-[#98a0ac] hover:bg-white/[0.04] hover:text-[#e1e4e8]"
                )}
              >
                {filter.label} <span className="ml-1 tabular-nums opacity-75">{counts[filter.value]} / {total}</span>
              </button>
            );
          })}
        </div>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#7c838f]">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#e6e8ec]" /> New</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#53ca90]" /> Saved</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#ee9f56]" /> Study</span>
          <span>Click any word to look it up or save it</span>
        </p>
      </Card>

      {loading ? (
        <Skeleton />
      ) : wordListState.status === "error" && wordListState.error?.code === "NO_LIST" ? (
        <EmptyState title={`No frequency list for ${language} yet`} description="A frequency list is not available for this language yet." />
      ) : wordListState.status === "error" ? (
        <Card className="space-y-3 border-rose-400/20 p-5">
          <p role="alert" className="text-sm text-rose-200">
            Could not load the {language} frequency list: {wordListState.error?.message || "network error"}
          </p>
          <Button variant="subtle" size="sm" onClick={() => setRetry((count) => count + 1)}>Retry</Button>
        </Card>
      ) : filteredSections.length === 0 ? (
        <EmptyState title="No words found" description="Try a different search or clear the selected status filters." />
      ) : (
        <div className={cx(sort === "alphabetical" && "grid gap-3 sm:grid-cols-[3rem_minmax(0,1fr)]")}>
          {sort === "alphabetical" ? (
            <nav aria-label="Jump to letter" className="tlr-no-scrollbar flex flex-nowrap items-center gap-1 self-start overflow-x-auto pb-1 sm:sticky sm:top-[var(--tlr-topbar)] sm:max-h-[calc(100dvh-6rem)] sm:flex-col sm:flex-wrap sm:items-stretch sm:overflow-x-hidden sm:overflow-y-auto sm:pb-0">
              {filteredSections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  aria-label={`Jump to ${section.label}`}
                  aria-current={activeSection === section.label ? "location" : undefined}
                  onClick={() => scrollToSection(section)}
                  className={cx(
                    "min-w-8 rounded-md px-1.5 py-1 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    activeSection === section.label ? "bg-accent/25 text-white" : "text-slate-400 hover:bg-white/10 hover:text-white"
                  )}
                >
                  {section.label}
                </button>
              ))}
            </nav>
          ) : null}

          <div className="min-w-0 space-y-3">
            {visibleSections.map((section) => (
              <section key={section.id} id={section.id} data-word-section={section.label} className="words-section scroll-mt-[calc(var(--tlr-topbar)+0.75rem)]">
                <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-3">
                  <h2 className="sticky top-[var(--tlr-topbar)] pt-3 text-sm font-semibold text-slate-300">{section.label}</h2>
                  <Card className="min-w-0 p-3 sm:p-4">
                    {preferences.view === "cells" ? (
                      <div className="flex flex-wrap gap-2">
                        {section.words.map((entry) => (
                          <SectionWord
                            key={entry.word}
                            entry={entry}
                            view="cells"
                            sort={sort}
                            onClick={(word, anchor) => openWord(word, anchor, entry.word)}
                            onRightClick={handleRightClick}
                            onHover={showWordPreview}
                            onHoverEnd={(word, anchor) => scheduleWordPreviewClose(anchor)}
                          />
                        ))}
                      </div>
                    ) : (
                      <div>
                        {section.words.map((entry) => (
                          <SectionWord
                            key={entry.word}
                            entry={entry}
                            view="rows"
                            sort={sort}
                            translation={translations.get(normalizeTerm(entry.word))}
                            onClick={(word, anchor) => openWord(word, anchor, entry.word)}
                            onRightClick={handleRightClick}
                            onHover={showWordPreview}
                            onHoverEnd={(word, anchor) => scheduleWordPreviewClose(anchor)}
                          />
                        ))}
                      </div>
                    )}
                  </Card>
                </div>
              </section>
            ))}
            {hasMoreSections ? <div ref={sentinelRef} className="h-2" aria-hidden="true" /> : null}
          </div>
        </div>
      )}

      <footer className="border-t border-white/10 pt-4 text-xs text-slate-500">
        Word frequency data:{" "}
        <a
          href="https://github.com/hermitdave/FrequencyWords"
          target="_blank"
          rel="noopener noreferrer"
          className="text-slate-300 underline underline-offset-2 hover:text-white"
        >
          FrequencyWords by Hermit Dave (OpenSubtitles 2018)
        </a>
        {" — "}
        <a
          href="https://creativecommons.org/licenses/by-sa/4.0/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-slate-300 underline underline-offset-2 hover:text-white"
        >
          CC BY-SA 4.0
        </a>
      </footer>

      {activeWord && (
        <DictionaryPanel
          open={true}
          word={activeWord}
          lang={activeWordLang}
          nativeLang={settings.nativeLang}
          contextText={activeContext}
          anchorEl={document.activeElement instanceof HTMLElement ? document.activeElement : null}
          onClose={closeDictionary}
          onSave={saveWord}
          onStudy={toggleStudyWord}
          onToggleDifficult={toggleDifficult}
          onToggleIgnored={toggleIgnored}
          isSaved={statusOf(activeWord, activeWordLang, statusSets) === "saved"}
          isStudy={statusOf(activeWord, activeWordLang, statusSets) === "study"}
          isDifficult={statusOf(activeWord, activeWordLang, statusSets) === "difficult"}
          isIgnored={statusOf(activeWord, activeWordLang, statusSets) === "ignored"}
          existingVocabItem={findVocab(state, activeWord, activeWordLang)}
          settings={settings}
        />
      )}
      {hoveredWord ? (
        <WordHoverTranslation
          word={hoveredWord.word}
          lang={hoveredWord.lang}
          anchor={hoveredWord.anchor}
          settings={settings}
          onPointerEnter={() => clearTimeout(hoverCloseTimerRef.current)}
          onPointerLeave={() => scheduleWordPreviewClose(hoveredWord.anchor)}
        />
      ) : null}
    </div>
  );
}
