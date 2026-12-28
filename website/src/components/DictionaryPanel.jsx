// DictionaryPanel.jsx - Unified dictionary panel with tabs
// Used by both website and extension (via shared logic)
import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { Badge, Button, cx } from "./ui.jsx";
import { langName } from "../lib/languages.js";
import { normalizeTerm } from "../lib/text.js";
import { speak } from "../lib/speech.js";
import { lookupHover, lookupFull, resetDictCore } from "../lib/dictionary-service.js";
import { createVocabItem, vocabKey, mergeVocabItem, migrateVocabItem } from "../lib/vocab-schema.js";

const TABS = [
  { id: "dictionary", label: "Explaining", icon: "📖" },
  { id: "examples", label: "Examples", icon: "💬" },
  { id: "grammar", label: "Grammar", icon: "📝" }
];

function formatTranslation(translations, nativeLang) {
  if (!translations?.length) return "";
  return translations
    .filter(t => t.text && !isPlaceholder(t.text))
    .map(t => t.text).join("; ");
}

function isPlaceholder(text) {
  if (text === null || text === undefined) return true;
  const t = String(text).trim();
  if (!t) return true;
  if (t === "—") return true;
  if (/\{[^{}]*\}/.test(t)) return true;
  if (/\.[\w-]+\s*\{/.test(t)) return true;
  // Nothing but zeros/punctuation ("0", "0000", "0.0", "...") => placeholder.
  const hasMeaning = /[1-9A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF]/.test(t);
  return !hasMeaning;
}

// Clean a lookup/vocab result before rendering so placeholder ("0000") and
// leaked-CSS values never reach the drawer — including values served from the
// localStorage cache or a previously-saved vocabulary item.
function sanitizeData(data) {
  if (!data || typeof data !== "object") return data;
  const keep = (value) => !isPlaceholder(value);
  const clean = (arr, getter) =>
    (Array.isArray(arr) ? arr : []).filter((item) => keep(typeof getter === "function" ? getter(item) : item));

  const next = { ...data };
  if (isPlaceholder(next.lemma)) next.lemma = next.word;
  if (next.formOf && isPlaceholder(next.formOf.lemma)) next.formOf = null;

  next.gloss = clean(next.gloss);
  next.synonyms = clean(next.synonyms);
  next.antonyms = clean(next.antonyms);
  next.related = clean(next.related);
  next.grammarTags = clean(next.grammarTags);
  next.usageNotes = clean(next.usageNotes);
  next.translations = clean(next.translations, (t) => t && t.text);
  next.examples = clean(next.examples, (e) => e && (e.text || e.src));
  next.forms = clean(next.forms, (f) => f && f.word);

  if (Array.isArray(next.groups)) {
    next.groups = next.groups
      .map((group) => {
        if (!group || typeof group !== "object") return null;
        const g = { ...group };
        if (isPlaceholder(g.pos)) g.pos = "";
        g.translations = clean(g.translations, (t) => t && t.text);
        g.definitions = (Array.isArray(g.definitions) ? g.definitions : [])
          .map((def) => {
            if (!def || typeof def !== "object") return null;
            const d = { ...def };
            if (isPlaceholder(d.textNative)) d.textNative = null;
            if (isPlaceholder(d.text)) d.text = d.textNative || "";
            d.examples = clean(d.examples, (ex) => ex && (ex.text || ex.src));
            return d;
          })
          .filter((d) => !isPlaceholder(d.text) || !isPlaceholder(d.textNative));
        return g;
      })
      .filter((g) => g && (g.translations.length > 0 || g.definitions.length > 0));
  }

  return next;
}

function formatDefinitions(groups) {
  if (!groups?.length) return [];
  const result = [];
  for (const group of groups) {
    if (group.definitions?.length) {
      for (const def of group.definitions) {
        const text = def.textNative || def.text;
        if (isPlaceholder(text)) continue;
        result.push({
          pos: group.pos || "—",
          text: text,
          textNative: def.textNative,
          textEn: def.text,
          examples: (def.examples || []).filter(ex => {
            const et = ex.text || ex.src || "";
            return !isPlaceholder(et);
          }),
          nativeAuto: def.nativeAuto
        });
      }
    }
  }
  return result;
}

function getExamplesBySource(data) {
  const examples = Array.isArray(data?.examples) ? data.examples : [];
  const current = examples.filter(e => e.source === "current");
  const saved = examples.filter(e => e.source === "saved");
  const tatoeba = examples.filter(e => e.source === "tatoeba");
  // Any dictionary source (wiktionary, freedictionary, …) that isn't context/saved/tatoeba.
  const dictionary = examples.filter(e => !["current", "saved", "tatoeba"].includes(e.source || ""));
  return { current, saved, dictionary, tatoeba };
}

function HighlightWord({ text, word, lang }) {
  if (!word) return <span lang={lang}>{text}</span>;
  const parts = [];
  let lastIndex = 0;
  const regex = new RegExp(`(\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b)`, 'gi');
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<span key={`${lastIndex}-${match.index}`}>{text.slice(lastIndex, match.index)}</span>);
    }
    parts.push(<mark key={match.index} className="tlr-highlight">{match[1]}</mark>);
    lastIndex = match.index + match[1].length;
  }
  if (lastIndex < text.length) {
    parts.push(<span key={lastIndex}>{text.slice(lastIndex)}</span>);
  }
  return <span lang={lang} dir={lang === "ar" ? "rtl" : "auto"}>{parts}</span>;
}

function TranslationChip({ translation, onClick, nativeLang }) {
  return (
    <button
      type="button"
      className="tlr-trans-chip"
      onClick={onClick}
      style={{ dir: "auto" }}
    >
      {translation}
    </button>
  );
}

function ExampleItem({ example, term, lang, nativeLang }) {
  const translation = example.translation || example.tr;
  return (
    <div className="tlr-ex-item">
      <div className="tlr-ex-src">
        <HighlightWord text={example.text || example.src} word={term} lang={lang} />
      </div>
      {translation && !isPlaceholder(translation) ? (
        <div className="tlr-ex-tr" dir="auto">
          {translation}
          {example.translationAuto && <span className="tlr-auto-tag"> auto-translated</span>}
        </div>
      ) : null}
      {example.url && (
        <a href={example.url} target="_blank" rel="noopener noreferrer" className="tlr-ex-link">↗</a>
      )}
    </div>
  );
}

function DefinitionItem({ definition, term, lang, nativeLang }) {
  return (
    <div className="tlr-drawer-def-wrap">
      <div className="tlr-drawer-def-pos">{definition.pos}</div>
      {definition.textNative ? (
        <>
          <div className="tlr-drawer-def-native" dir="auto">{definition.textNative}</div>
          {definition.nativeAuto && <span className="tlr-drawer-auto-tag">auto-translated</span>}
        </>
      ) : (
        <div className="tlr-drawer-def" dir="auto">{definition.text}</div>
      )}
      {definition.examples?.length > 0 && (
        <div className="tlr-drawer-def-examples">
          {definition.examples.map((ex, i) => (
            <ExampleItem key={i} example={ex} term={term} lang={lang} nativeLang={nativeLang} />
          ))}
        </div>
      )}
    </div>
  );
}

function SourceChips({ sources }) {
  if (!sources?.length) return null;
  return (
    <div className="tlr-drawer-source-chips">
      {sources.map((src, i) => (
        <span key={i} className={`tlr-drawer-source-chip ${src.status === "ok" ? "tlr-ok" : src.status === "missing" ? "tlr-missing" : "tlr-error"}`}>
          {src.name}: {src.status}
        </span>
      ))}
    </div>
  );
}

function ExternalLinks({ links }) {
  if (!links?.length) return null;
  return (
    <div className="tlr-drawer-link-chips">
      {links.map((link, i) => (
        <a key={i} href={link.url} target="_blank" rel="noopener noreferrer" className="tlr-drawer-link-chip">
          {link.name}
        </a>
      ))}
    </div>
  );
}

function FrequencyBar({ rank }) {
  if (!rank) return null;
  const listLen = 10000;
  const ratio = 1 - Math.log(rank) / Math.log(listLen);
  const width = Math.max(0, Math.min(100, ratio * 100));
  return (
    <div className="tlr-freq-wrap">
      <span className="tlr-freq-label">Rank: {rank}</span>
      <div className="tlr-freq-bar">
        <div className="tlr-freq-fill" style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

export default function DictionaryPanel({
  open,
  word,
  lang,
  nativeLang,
  contextText = "",
  anchorEl,
  onClose,
  onSave,
  onStudy,
  onToggleDifficult,
  onToggleIgnored,
  isSaved = false,
  isStudy = false,
  isDifficult = false,
  isIgnored = false,
  existingVocabItem = null,
  settings,
}) {
  const [activeTab, setActiveTab] = useState("dictionary");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const hoverTokenRef = useRef(0);
  const cardRef = useRef(null);
  const requestIdRef = useRef(0);
  // Latest rendered data, so a background refresh never downgrades richer data
  // (which used to wipe the loaded examples) with the hover summary.
  const dataRef = useRef(null);
  const loadedForRef = useRef("");
  // Only the settings that actually change lookup results should re-trigger the
  // lookup; the settings object otherwise gets a new identity on every state
  // change, which used to reset the panel and lose the loaded examples.
  const settingsKey = [
    settings?.nativeLang,
    settings?.hoverTranslations,
    settings?.requestTimeoutMs,
    settings?.dictionaryProvider,
    settings?.translationProvider
  ].join("|");

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  // Initial load: use existing vocab data or start lookup
  useEffect(() => {
    if (!open || !word) return;

    const currentRequestId = ++requestIdRef.current;
    const loadedKey = `${lang}|${word}`;
    const isNewWord = loadedForRef.current !== loadedKey;
    if (isNewWord) {
      loadedForRef.current = loadedKey;
      dataRef.current = null;
      setData(null);
    }
    setError("");

    // If we have existing vocab data, show it immediately, then enrich it with a
    // fresh lookup (grammar/forms/ipa aren't stored on vocab items).
    if (existingVocabItem && isNewWord) {
      const migrated = sanitizeData(migrateVocabItem(existingVocabItem));
      if (currentRequestId === requestIdRef.current) {
        dataRef.current = migrated;
        setData(migrated);
        setLoading(false);
      }
    }

    // Only show the loading state when nothing is on screen yet.
    if (!dataRef.current) setLoading(true);

    // Start with hover (fast) then upgrade to full
    const token = ++hoverTokenRef.current;

    (async () => {
      try {
        // First, quick hover lookup for immediate feedback
        const hoverData = await lookupHover(word, lang, nativeLang, settings);
        if (token !== hoverTokenRef.current || currentRequestId !== requestIdRef.current) return;

        // Convert hover data to vocab-like structure — but never replace data
        // already on screen (e.g. a loaded full result) with this summary.
        if (!dataRef.current) {
          const initialData = sanitizeData({
            ...hoverData,
            term: word,
            lang,
            nativeLang,
            schemaVersion: 2
          });
          dataRef.current = initialData;
          setData(initialData);
        }

        // Then full lookup for complete data
        if (currentRequestId === requestIdRef.current) {
          setLoading(true);
        }
        const fullData = await lookupFull(word, lang, nativeLang, contextText, settings);
        if (token !== hoverTokenRef.current || currentRequestId !== requestIdRef.current) return;

        // Merge with what is already shown so nothing loaded is lost.
        const base = dataRef.current;
        const merged = base ? mergeVocabItem(base, fullData) : fullData;
        const next = sanitizeData({ ...merged, term: word, lang, nativeLang, schemaVersion: 2 });
        dataRef.current = next;
        if (currentRequestId === requestIdRef.current) {
          setData(next);
          setLoading(false);
        }
      } catch (err) {
        if (currentRequestId === requestIdRef.current) {
          setError(err.message || "Dictionary lookup failed");
          setLoading(false);
        }
      }
    })();
  }, [open, word, lang, nativeLang, contextText, settingsKey, existingVocabItem]);

  // Handle escape key
  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // Click outside to close
  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (cardRef.current && !cardRef.current.contains(e.target)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, onClose]);

  if (!open) return null;

  const examplesBySource = useMemo(() => getExamplesBySource(data || {}), [data]);
  const definitions = useMemo(() => formatDefinitions(data?.groups), [data?.groups]);
  const translations = data?.translations || [];
  const synonyms = data?.synonyms || [];
  const antonyms = data?.antonyms || [];
  const related = data?.related || [];
  const sources = data?.sources || [];
  const externalLinks = data?.externalLinks || [];

  const currentVocab = useMemo(() => {
    if (existingVocabItem) return migrateVocabItem(existingVocabItem);
    if (!data) return null;
    return createVocabItem({
      term: word,
      lemma: data.lemma || data.formOf?.lemma || word,
      lang,
      nativeLang,
      translation: formatTranslation(translations, nativeLang),
      pos: data.groups?.[0]?.pos || "",
      context: contextText,
      definitions,
      translations,
      examples: data.examples || [],
      synonyms,
      antonyms,
      related,
      learningStatus: isStudy ? "study" : isSaved ? "saved" : isDifficult ? "difficult" : isIgnored ? "ignored" : "new"
    });
  }, [existingVocabItem, data, word, lang, nativeLang, contextText, definitions, translations, synonyms, antonyms, related, isSaved, isStudy, isDifficult, isIgnored]);

  const handleSave = useCallback(async () => {
    if (!currentVocab) return;
    await onSave?.(currentVocab);
    if (data) {
      setData({ ...data, ...currentVocab });
    }
  }, [currentVocab, data, onSave]);

  const handleStudy = useCallback(async () => {
    if (!currentVocab) return;
    const newStatus = isStudy ? "saved" : "study";
    await onStudy?.({ ...currentVocab, learningStatus: newStatus });
    if (data) {
      setData({ ...data, learningStatus: newStatus });
    }
  }, [currentVocab, data, isStudy, onStudy]);

  const handleListen = useCallback(() => {
    speak(data?.lemma || word, lang);
  }, [data, word, lang]);

  const handleFormOfClick = useCallback((lemma) => {
    onClose();
  }, [onClose]);

  return createPortal(
    <>
      <div className="tlr-drawer-backdrop" onClick={onClose} />
      <div
        ref={cardRef}
        className={cx("tr-drawer", open && "open")}
        role="dialog"
        aria-modal="true"
        aria-label={`Dictionary: ${word}`}
      >
        <div className="tlr-drawer-inner">
          <div className="tlr-drawer-header">

            {/* Sticky Header */}
            <div className="tlr-drawer-word-row">
              <span className="tlr-drawer-word" dir="auto">
                {data?.lemma || data?.word || word}
              </span>
              {data?.formOf && (
                <button className="tlr-drawer-form-chip" onClick={() => handleFormOfClick(data.formOf.lemma)}>
                  form of {data.formOf.lemma}
                </button>
              )}
              <button className="tlr-drawer-speaker" onClick={handleListen} title="Pronounce" aria-label="Pronounce">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M11 5L6 9H3v6h3l5 4z" strokeLinejoin="round" />
                  <path d="M16 9a4 4 0 010 6" strokeLinecap="round" />
                </svg>
              </button>
              <button className="tlr-drawer-close" onClick={onClose} title="Close" aria-label="Close">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            {data?.gloss?.filter(g => g && !isPlaceholder(g)).length > 0 && nativeLang === "en" ? (
              <div className="tlr-drawer-gloss" dir="auto">
                {data.gloss.filter(g => g && !isPlaceholder(g)).join(", ")}
              </div>
            ) : null}

            <div className="tlr-drawer-meta">
              <FrequencyBar rank={data?.rank} />
              <div className="tlr-drawer-actions">
                <Button
                  variant={currentVocab?.learningStatus === "saved" ? "outline" : "primary"}
                  size="sm"
                  onClick={handleSave}
                  disabled={currentVocab?.learningStatus === "saved"}
                >
                  {currentVocab?.learningStatus === "saved" ? "✓ Saved" : "+ Save word"}
                </Button>
                <Button
                  variant={currentVocab?.learningStatus === "study" ? "outline" : "subtle"}
                  size="sm"
                  onClick={handleStudy}
                >
                  {currentVocab?.learningStatus === "study" ? "📖 Studying" : "📖 Study word"}
                </Button>
              </div>
            </div>
          </div>

          {/* Tab Navigation */}
          <div className="tlr-drawer-tabs" role="tablist">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`panel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={cx(
                  "tlr-drawer-tab",
                  activeTab === tab.id && "tlr-tab-on"
                )}
              >
                <span>{tab.icon}</span>
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {/* Tab Panels - Scrollable Body */}
          <div className="tlr-drawer-body">
            {loading && !data && (
              <div className="tlr-drawer-loading">
                <div className="tlr-spinner" />
                <p style={{ margin: 0, fontSize: "14px" }}>Please wait — looking up “{word}”…</p>
                <p style={{ margin: "6px 0 0", fontSize: "12px", opacity: 0.7 }}>
                  Fetching the dictionary entry, this can take a moment.
                </p>
              </div>
            )}

            {loading && data && (
              <div className="tlr-drawer-waiting" role="status">
                <span className="tlr-spinner" />
                <span>Please wait — loading full details for “{word}”…</span>
              </div>
            )}

            {error && !data && (
              <div className="tlr-drawer-empty">
                <p style={{ margin: 0, fontSize: "14px", color: "#fca5a5" }}>{error}</p>
              </div>
            )}

            {/* Dictionary Tab */}
            <div role="tabpanel" id="panel-dictionary" hidden={activeTab !== "dictionary"}>
              {/* Translations in your native language (from Google Translate) */}
              {data?.translations?.filter(t => !isPlaceholder(t.text)).length ? (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Translations ({langName(nativeLang)})</h4>
                  <div className="tlr-drawer-trans-list">
                    {data.translations
                      .filter(t => !isPlaceholder(t.text))
                      .map((t, i) => (
                        <div key={i} className="tlr-drawer-trans-item" dir="auto">{t.text}</div>
                      ))}
                  </div>
                </div>
              ) : null}

              {/* Dictionary definitions by POS */}
              {/* Definitions */}
              {definitions.length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Definitions</h4>
                  {definitions.map((def, di) => (
                    <DefinitionItem key={di} definition={def} term={word} lang={lang} nativeLang={nativeLang} />
                  ))}
                </div>
              )}

              {/* Synonyms / Antonyms / Related */}
              {synonyms.filter(s => !isPlaceholder(s)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Synonyms</h4>
                  <div className="tlr-drawer-chip-wrap">
                    {synonyms.filter(s => !isPlaceholder(s)).map((s, i) => (
                      <button key={i} className="tlr-drawer-chip" onClick={() => { /* re-open with synonym */ }}>
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {antonyms.filter(a => !isPlaceholder(a)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Antonyms</h4>
                  <div className="tlr-drawer-chip-wrap">
                    {antonyms.filter(a => !isPlaceholder(a)).map((a, i) => (
                      <button key={i} className="tlr-drawer-chip" onClick={() => { /* re-open with antonym */ }}>
                        {a}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {related.filter(r => !isPlaceholder(r)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Related</h4>
                  <div className="tlr-drawer-chip-wrap">
                    {related.filter(r => !isPlaceholder(r)).map((r, i) => (
                      <button key={i} className="tlr-drawer-chip" onClick={() => { /* re-open with related */ }}>
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Sources */}
              <SourceChips sources={sources} />

              {/* External Links */}
              <ExternalLinks links={externalLinks} />

              {/* Licence Footer */}
              <div className="tlr-drawer-licence">
                Wiktionary — CC BY-SA · Tatoeba — CC BY 2.0 FR · Google Translate
              </div>
            </div>

            {/* Examples Tab */}
            <div role="tabpanel" id="panel-examples" hidden={activeTab !== "examples"}>
              {/* Current Content Examples */}
              {examplesBySource.current.filter(ex => !isPlaceholder(ex.text || ex.src)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Current Content</h4>
                  {examplesBySource.current.filter(ex => !isPlaceholder(ex.text || ex.src)).map((ex, i) => (
                    <ExampleItem key={i} example={ex} term={word} lang={lang} nativeLang={nativeLang} />
                  ))}
                </div>
              )}

              {/* Saved Vocabulary Examples */}
              {examplesBySource.saved.filter(ex => !isPlaceholder(ex.text || ex.src)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Saved Vocabulary</h4>
                  {examplesBySource.saved.filter(ex => !isPlaceholder(ex.text || ex.src)).map((ex, i) => (
                    <div key={i} className="tlr-drawer-ex-item">
                      <HighlightWord text={ex.text || ex.src} word={word} lang={lang} />
                      {(ex.translation || ex.tr) && !isPlaceholder(ex.translation || ex.tr) && (
                        <div className="tlr-drawer-ex-tr" dir="auto">{ex.translation || ex.tr}</div>
                      )}
                      {ex.sourceUrl && (
                        <a href={ex.sourceUrl} target="_blank" rel="noopener noreferrer" className="tlr-ex-link">↗</a>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Dictionary/Tatoeba Examples */}
              {examplesBySource.dictionary.filter(ex => !isPlaceholder(ex.text || ex.src)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Dictionary Examples</h4>
                  {examplesBySource.dictionary.filter(ex => !isPlaceholder(ex.text || ex.src)).map((ex, i) => (
                    <div key={i} className="tlr-drawer-ex-item">
                      <HighlightWord text={ex.text || ex.src} word={word} lang={lang} />
                      {(ex.translation || ex.tr) && !isPlaceholder(ex.translation || ex.tr) && (
                        <div className="tlr-drawer-ex-tr" dir="auto">{ex.translation || ex.tr}</div>
                      )}
                      {ex.url && (
                        <a href={ex.url} target="_blank" rel="noopener noreferrer" className="tlr-ex-link">↗</a>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {examplesBySource.tatoeba.filter(ex => !isPlaceholder(ex.text || ex.src)).length > 0 && (
                <div className="tlr-drawer-section">
                  <h4 className="tlr-drawer-section-title">Tatoeba</h4>
                  {examplesBySource.tatoeba.filter(ex => !isPlaceholder(ex.text || ex.src)).map((ex, i) => (
                    <div key={i} className="tlr-drawer-ex-item">
                      <HighlightWord text={ex.text || ex.src} word={word} lang={lang} />
                      {(ex.translation || ex.tr) && !isPlaceholder(ex.translation || ex.tr) && (
                        <div className="tlr-drawer-ex-tr" dir="auto">{ex.translation || ex.tr}</div>
                      )}
                      {ex.url && (
                        <a href={ex.url} target="_blank" rel="noopener noreferrer" className="tlr-ex-link">↗</a>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {!examplesBySource.current.length && !examplesBySource.saved.length &&
                !examplesBySource.dictionary.length && !examplesBySource.tatoeba.length && (
                  <p className="tlr-muted">No examples available for this word.</p>
                )}
            </div>

            {/* Grammar Tab */}
            <div role="tabpanel" id="panel-grammar" hidden={activeTab !== "grammar"}>
              <GrammarSection
                word={word}
                lang={lang}
                nativeLang={nativeLang}
                contextText={contextText}
                dictionaryData={data}
                vocabItem={currentVocab}
              />
            </div>

          </div>

        </div>

      </div>
    </>,
    document.body
  );
}

// Grammar Section Component (pure dictionary info, no AI)
function GrammarSection({ word, lang, nativeLang, contextText, dictionaryData, vocabItem }) {
  const groups = dictionaryData?.groups || [];
  const formOf = dictionaryData?.formOf;
  const lemma = dictionaryData?.lemma;
  const ipa = dictionaryData?.ipa;
  const grammarTags = dictionaryData?.grammarTags || [];
  const forms = Array.isArray(dictionaryData?.forms) ? dictionaryData.forms : [];
  const usageNotes = Array.isArray(dictionaryData?.usageNotes) ? dictionaryData.usageNotes : [];
  const grammarDict = dictionaryData?.grammarNative?.dict || null;
  const trGrammar = (s) => (grammarDict && s && grammarDict[s] ? grammarDict[s] : s);

  const posList = useMemo(() => {
    const seen = new Set();
    return groups
      .map(g => g.pos)
      .filter(Boolean)
      .filter(p => {
        if (seen.has(p)) return false;
        seen.add(p);
        return true;
      });
  }, [groups]);

  // Only show a separate "base form" note when it adds information.
  const baseForm = lemma && normalizeTerm(lemma) !== normalizeTerm(word) ? lemma : "";

  // Grammar / conjugation references (opened externally).
  const grammarLinks = useMemo(() => {
    const enc = encodeURIComponent(word);
    const links = [];
    if (["es", "fr", "it", "pt", "de", "ru"].includes(lang)) {
      links.push({ name: "Conjugation — Reverso", url: `https://conjugator.reverso.net/conjugation-${lang}-verb-${enc}.html` });
    }
    links.push({ name: "Wiktionary", url: `https://en.wiktionary.org/wiki/${enc}#${langName(lang)}` });
    links.push({ name: "Context — Reverso", url: `https://context.reverso.net/translation/${lang}-${nativeLang}/${enc}` });
    return links;
  }, [word, lang, nativeLang]);

  const hasData = posList.length > 0 || !!ipa || !!formOf || !!baseForm ||
    grammarTags.length > 0 || forms.length > 0 || usageNotes.length > 0;

  return (
    <div className="tlr-drawer-grammar">
      <div className="tlr-drawer-grammar-header">
        <div className="tlr-drawer-grammar-title">
          <span>📝</span>
          Grammar
        </div>
        <p className="tlr-drawer-grammar-desc">
          Grammar, inflections and usage for "{word}".
        </p>
      </div>

      <div className="tlr-drawer-grammar-messages">
        {!hasData && (
          <div className="tlr-drawer-grammar-empty">
            <p style={{ margin: 0, fontSize: "14px", color: "#94a3b8" }}>
              No grammar data available for this word.
            </p>
          </div>
        )}

        {posList.length > 0 && (
          <div className="tlr-drawer-section">
            <h4 className="tlr-drawer-section-title">Part of Speech</h4>
            <div className="tlr-drawer-chip-wrap">
              {posList.map((pos, i) => (
                <span key={i} className="tlr-drawer-chip" style={{ cursor: "default" }}>
                  {trGrammar(pos)}
                </span>
              ))}
            </div>
          </div>
        )}

        {grammarTags.length > 0 && (
          <div className="tlr-drawer-section">
            <h4 className="tlr-drawer-section-title">Grammatical Info</h4>
            <div className="tlr-drawer-chip-wrap">
              {grammarTags.map((tag, i) => (
                <span key={i} className="tlr-drawer-chip" style={{ cursor: "default" }}>
                  {trGrammar(tag)}
                </span>
              ))}
            </div>
          </div>
        )}

        {usageNotes.length > 0 && (
          <div className="tlr-drawer-section">
            <h4 className="tlr-drawer-section-title">Usage</h4>
            {usageNotes.map((note, i) => (
              <div key={i} className="tlr-drawer-trans-item" style={{ cursor: "default" }} dir="auto">
                {trGrammar(note)}
              </div>
            ))}
          </div>
        )}

        {forms.length > 0 && (
          <div className="tlr-drawer-section">
            <h4 className="tlr-drawer-section-title">Inflections</h4>
            <div className="tlr-drawer-trans-list">
              {forms.map((form, i) => (
                <div key={i} className="tlr-drawer-trans-item" style={{ cursor: "default" }} dir="auto">
                  <span className="tlr-drawer-def-native" style={{ display: "inline" }}>{form.word}</span>
                  {form.tags?.length ? (
                    <span className="tlr-muted" style={{ marginInlineStart: 8, fontSize: 12 }}>
                      {form.tags.map(trGrammar).join(", ")}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        )}

        {ipa && (
          <div className="tlr-drawer-section">
            <h4 className="tlr-drawer-section-title">Pronunciation</h4>
            <div className="tlr-drawer-trans-item" style={{ cursor: "default" }} dir="ltr">{ipa}</div>
          </div>
        )}

        {(formOf || baseForm) && (
          <div className="tlr-drawer-section">
            <h4 className="tlr-drawer-section-title">Word Form</h4>
            <div className="tlr-drawer-trans-item" style={{ cursor: "default" }} dir="auto">
              {formOf ? (
                <span>
                  "{word}" is an inflected form of <strong>{formOf.lemma}</strong>
                  {formOf.description ? ` — ${trGrammar(formOf.description)}` : ""}.
                </span>
              ) : (
                <span>Base form: <strong>{baseForm}</strong></span>
              )}
            </div>
          </div>
        )}

        <div className="tlr-drawer-section">
          <h4 className="tlr-drawer-section-title">Grammar Reference</h4>
          <div className="tlr-drawer-link-chips">
            {grammarLinks.map((link, i) => (
              <a key={i} href={link.url} target="_blank" rel="noopener noreferrer" className="tlr-drawer-link-chip">
                {link.name}
              </a>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
