// BookTextReader.jsx - reads a public-domain book as plain text so every word
// can be hovered for a quick translation and clicked for the dictionary panel.
// The framed reader (Reader.jsx) embeds a cross-origin iframe whose text the
// page cannot touch, so the text is fetched and rendered locally instead.
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store.jsx";
import { buildStatusSets, statusOf } from "../lib/words.js";
import { normalizeTerm } from "../lib/text.js";
import { sentences } from "../lib/segment.js";
import {
  add as addWord,
  addStudy as addStudyWord,
  keyFor,
  remove,
  removeStudy,
  update,
  find as findVocab
} from "../lib/vocab.js";
import { Button, Card, cx } from "./ui.jsx";
import { getReadingProgress, saveReadingProgress } from "../lib/storage.js";
import DictionaryPanel from "./DictionaryPanel.jsx";
import WordHoverTranslation from "./WordHoverTranslation.jsx";

const PARAGRAPH_BATCH = 40;
const EMPTY_LIST = [];

// A lookup word: letters, digits and apostrophes.
const BOOK_WORD_RE = /\p{L}[\p{L}\p{N}'\u2019]*/gu;

// Gutenberg wraps every text in a licence header/footer between these markers.
const START_RE = /^\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*$/im;
const END_RE = /^\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*$/im;

// A letter, digit, or apostrophe - the characters a lookup word is made of.
const WORD_CHAR = /[\p{L}\p{N}'\u2019]/u;

// Two right-clicks on the same word within this window count as one gesture.
const RIGHT_CLICK_WINDOW = 350;

function stripBoilerplate(raw) {
  let text = String(raw || "").replace(/\r\n?/g, "\n");
  const start = text.search(START_RE);
  if (start !== -1) {
    const lineEnd = text.indexOf("\n", start);
    text = lineEnd === -1 ? "" : text.slice(lineEnd + 1);
  }
  const end = text.search(END_RE);
  if (end !== -1) text = text.slice(0, end);
  return text;
}

// Gutenberg hard-wraps prose at ~70 columns and separates paragraphs with a
// blank line, so single newlines fold back into spaces.
function toParagraphs(text) {
  return text
    .split(/\n{2,}/)
    .map((block) => block.replace(/\s*\n\s*/g, " ").replace(/[ \t]{2,}/g, " ").trim())
    .filter(Boolean);
}

function findMatchingStudyItems(items, word, lang, nativeLang) {
  const wordKey = keyFor(word, lang, nativeLang);
  return items.filter(
    (item) =>
      item.lang === lang &&
      item.nativeLang === nativeLang &&
      [item.term, item.lemma].some((value) => keyFor(value, lang, nativeLang) === wordKey)
  );
}

// One sentence of surrounding text so the panel can show the word in context.
function contextFor(paragraph, word) {
  const text = paragraph ? paragraph.textContent || "" : "";
  if (!text) return "";
  const lower = String(word).toLowerCase();
  const found = sentences(text).find((sentence) => sentence.toLowerCase().includes(lower));
  return found || text.slice(0, 240);
}

// Build the inline content of one paragraph, wrapping saved/study words in spans
// so they can be tinted (and, for saved words, drawn bold and slightly larger).
// Spans keep plain text nodes inside them, so hit-testing still works.
function paragraphParts(text, paragraphKey, savedClass, studyClass, resolve) {
  const parts = [];
  let last = 0;
  let match;
  BOOK_WORD_RE.lastIndex = 0;
  while ((match = BOOK_WORD_RE.exec(text))) {
    const word = match[0];
    if (match.index > last) parts.push(text.slice(last, match.index));
    const status = resolve(word);
    if (status === "new") {
      parts.push(word);
    } else {
      parts.push(
        <span key={`${paragraphKey}-${match.index}`} className={status === "study" ? studyClass : savedClass}>
          {word}
        </span>
      );
    }
    last = match.index + word.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export default function BookTextReader({ url, lang, title, dark, fontSize = 18 }) {
  const { state, settings, commit } = useApp();
  const savedItems = state.savedItems || EMPTY_LIST;
  const studyItems = state.studyItems || EMPTY_LIST;
  const nativeLang = settings.nativeLang || "en";

  const [status, setStatus] = useState("loading");
  const [paragraphs, setParagraphs] = useState([]);
  const [visibleCount, setVisibleCount] = useState(PARAGRAPH_BATCH);
  const [attempt, setAttempt] = useState(0);
  const [hovered, setHovered] = useState(null);
  const [active, setActive] = useState(null);
  const [resumedAt, setResumedAt] = useState(0);

  const textRef = useRef(null);
  const sentinelRef = useRef(null);
  const hoverTimerRef = useRef(null);
  const rightClickRef = useRef(new Map());
  const saveTimerRef = useRef(null);
  const restoredRef = useRef(false);
  const pendingRestoreRef = useRef(null);
  const progressRef = useRef(0);

  const statusSets = useMemo(
    () => buildStatusSets({ savedItems, studyItems }, lang),
    [savedItems, studyItems, lang]
  );

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setStatus("loading");
    setParagraphs([]);
    setVisibleCount(PARAGRAPH_BATCH);
    // A fresh book starts at the top until its saved position is restored below.
    setResumedAt(0);
    restoredRef.current = false;
    pendingRestoreRef.current = null;
    progressRef.current = 0;
    fetch(url, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.text();
      })
      .then((raw) => {
        if (!alive) return;
        const list = toParagraphs(stripBoilerplate(raw));
        if (!list.length) throw new Error("empty");
        setParagraphs(list);
        setStatus("ready");
      })
      .catch((error) => {
        if (!alive || (error && error.name === "AbortError")) return;
        setStatus("error");
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [url, attempt]);

  useEffect(
    () => () => {
      clearTimeout(hoverTimerRef.current);
      rightClickRef.current.forEach((entry) => clearTimeout(entry.timer));
    },
    []
  );

  // Save the reading position when leaving the book (or switching to another).
  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (url && progressRef.current > 0) saveReadingProgress(url, progressRef.current);
    },
    [url]
  );

  // Once the text is ready, jump back to the paragraph last reached. Extra
  // paragraphs are rendered up front so the target is already in the DOM.
  useEffect(() => {
    if (status !== "ready" || restoredRef.current || !url) return;
    restoredRef.current = true;
    const index = getReadingProgress(url);
    if (index <= 0) return;
    pendingRestoreRef.current = index;
    setVisibleCount((count) => Math.max(count, index + PARAGRAPH_BATCH));
    setResumedAt(index);
  }, [status, url]);

  // The restore lands on the paragraph as soon as it has been rendered.
  useEffect(() => {
    const index = pendingRestoreRef.current;
    if (index == null) return;
    const container = textRef.current;
    if (!container) return;
    const node = container.querySelector(`p[data-para="${index}"]`);
    if (!node) return;
    pendingRestoreRef.current = null;
    const offset = node.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTop += offset;
    progressRef.current = index;
  }, [visibleCount, paragraphs]);

  // The "resumed" note is a gentle nudge, so it fades on its own.
  useEffect(() => {
    if (!resumedAt) return undefined;
    const timer = setTimeout(() => setResumedAt(0), 8000);
    return () => clearTimeout(timer);
  }, [resumedAt]);

  // Long books render in batches; more paragraphs load as the reader scrolls.
  const hasMore = paragraphs.length > visibleCount;
  useEffect(() => {
    if (!hasMore || !sentinelRef.current || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) setVisibleCount((count) => count + PARAGRAPH_BATCH);
      },
      { rootMargin: "800px" }
    );
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [hasMore, visibleCount, paragraphs]);

  useEffect(() => {
    setHovered(null);
  }, [lang]);

  // Saved and study words are both drawn bold and a little larger; saved words are
  // green while study words are tinted red in light mode and orange in dark mode.
  // They are rendered as inline spans in the paragraph markup below, because the CSS
  // Custom Highlight API cannot set font weight or size. Recomputed only when the
  // text, vocabulary or theme change.
  const savedClass = cx("book-word-saved", dark ? "book-word-dark" : "book-word-light");
  const studyClass = cx("book-word-study", dark ? "book-word-dark" : "book-word-light");

  const renderedParagraphs = useMemo(() => {
    const resolve = (word) => statusOf(word, lang, statusSets);
    return paragraphs.slice(0, visibleCount).map((paragraph, index) => (
      <p key={index} data-para={index}>{paragraphParts(paragraph, index, savedClass, studyClass, resolve)}</p>
    ));
  }, [paragraphs, visibleCount, statusSets, lang, savedClass, studyClass]);

  // Resolve the word under the pointer from the text caret at that point.
  function hitTest(x, y) {
    let range = null;
    if (typeof document.caretRangeFromPoint === "function") {
      range = document.caretRangeFromPoint(x, y);
    } else if (typeof document.caretPositionFromPoint === "function") {
      const position = document.caretPositionFromPoint(x, y);
      if (position && position.offsetNode) {
        range = document.createRange();
        range.setStart(position.offsetNode, position.offset);
        range.collapse(true);
      }
    }
    if (!range || !range.startContainer || range.startContainer.nodeType !== 3) return null;
    const node = range.startContainer;
    if (!textRef.current || !textRef.current.contains(node)) return null;
    const data = node.data || "";
    const offset = range.startOffset;
    const hasRight = offset < data.length && WORD_CHAR.test(data[offset]);
    const hasLeft = offset > 0 && WORD_CHAR.test(data[offset - 1]);
    if (!hasRight && !hasLeft) return null;
    let start = offset;
    let end = offset;
    if (hasRight) while (end < data.length && WORD_CHAR.test(data[end])) end += 1;
    if (hasLeft) while (start > 0 && WORD_CHAR.test(data[start - 1])) start -= 1;
    const word = normalizeTerm(data.slice(start, end));
    if (!word || !/\p{L}/u.test(word)) return null;
    const wordRange = document.createRange();
    wordRange.setStart(node, start);
    wordRange.setEnd(node, end);
    const rect = wordRange.getBoundingClientRect();
    // caretRangeFromPoint snaps to the nearest character, so pointing at the
    // blank space past a line's end still reports that line's last word. Only
    // count a hit when the pointer is actually inside the word's own box.
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    return { word, node, rect };
  }

  function scheduleHoverClose() {
    if (hoverTimerRef.current) return;
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setHovered(null);
    }, 180);
  }

  function cancelHoverClose() {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }

  // The text has no per-word elements, so the pointer cursor is toggled by hand
  // whenever the word under the pointer changes.
  function setCursor(isWord) {
    const target = textRef.current;
    if (!target) return;
    const next = isWord ? "pointer" : "";
    if (target.style.cursor !== next) target.style.cursor = next;
  }

  // Index of the paragraph currently at the top of the viewport. Paragraphs are
  // laid out in order, so a binary search over their boxes finds it cheaply.
  function topParagraphIndex() {
    const container = textRef.current;
    if (!container) return 0;
    const nodes = container.querySelectorAll("p[data-para]");
    if (!nodes.length) return 0;
    const top = container.getBoundingClientRect().top + 4;
    let lo = 0;
    let hi = nodes.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (nodes[mid].getBoundingClientRect().bottom > top) {
        found = Number(nodes[mid].dataset.para) || 0;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    return found;
  }

  // Throttled so scrolling stays smooth: the position is written at most every
  // 600 ms, and again when the reader leaves the book.
  function onScroll() {
    setHovered(null);
    if (!url || saveTimerRef.current) return;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const index = topParagraphIndex();
      progressRef.current = index;
      saveReadingProgress(url, index);
    }, 600);
  }

  function startOver() {
    const container = textRef.current;
    if (container) container.scrollTop = 0;
    progressRef.current = 0;
    if (url) saveReadingProgress(url, 0);
    setResumedAt(0);
  }

  function onPointerMove(event) {
    if (event.pointerType && event.pointerType !== "mouse") return;
    const hit = hitTest(event.clientX, event.clientY);
    setCursor(Boolean(hit));
    if (!hit) {
      scheduleHoverClose();
      return;
    }
    cancelHoverClose();
    const rect = hit.rect;
    setHovered((current) =>
      current && current.word === hit.word && current.node === hit.node
        ? current
        : { word: hit.word, node: hit.node, anchor: { isConnected: true, getBoundingClientRect: () => rect } }
    );
  }

  function onPointerLeave() {
    setCursor(false);
    scheduleHoverClose();
  }

  function onClick(event) {
    const hit = hitTest(event.clientX, event.clientY);
    if (!hit) return;
    cancelHoverClose();
    setHovered(null);
    // The word may be wrapped in a span now, so walk up to the paragraph for context.
    const paragraph = hit.node.parentElement ? hit.node.parentElement.closest("p") : null;
    setActive({ word: hit.word, context: contextFor(paragraph, hit.word) });
  }

  // Right-click a word to save it; right-click it twice quickly to mark it for
  // study instead. Right-clicking an already saved/study word removes it, so the
  // same gesture toggles. The single-click action waits briefly so a second
  // click can still be read as "study".
  function onContextMenu(event) {
    const hit = hitTest(event.clientX, event.clientY);
    if (!hit) return;
    event.preventDefault();
    cancelHoverClose();
    setHovered(null);
    const wordKey = keyFor(hit.word, lang);
    const wordStatus = statusOf(hit.word, lang, statusSets);
    const now = Date.now();
    const pending = rightClickRef.current.get(wordKey);
    const apply = (mode) => {
      if (wordStatus === "study") removeStudy(state, hit.word, lang, nativeLang);
      else if (wordStatus === "saved") remove(state, hit.word, lang, nativeLang);
      else if (mode === "study") addStudyWord(state, hit.word, lang, { nativeLang });
      else addWord(state, hit.word, lang, { nativeLang });
      commit(state);
    };
    if (pending && now - pending.time < RIGHT_CLICK_WINDOW) {
      clearTimeout(pending.timer);
      rightClickRef.current.delete(wordKey);
      apply("study");
      return;
    }
    if (pending) clearTimeout(pending.timer);
    const timer = setTimeout(() => {
      rightClickRef.current.delete(wordKey);
      apply("save");
    }, RIGHT_CLICK_WINDOW);
    rightClickRef.current.set(wordKey, { time: now, timer });
  }

  function saveWord(vocabItem) {
    if (!vocabItem) return;
    const itemNativeLang = vocabItem.nativeLang || nativeLang;
    findMatchingStudyItems(studyItems, vocabItem.term, vocabItem.lang, itemNativeLang).forEach((item) => {
      if (item.id !== undefined && item.id !== null) removeStudy(state, item.id);
      else removeStudy(state, item.term, vocabItem.lang, itemNativeLang);
    });
    addWord(state, vocabItem.term, vocabItem.lang, {
      translation: vocabItem.translation || "",
      lemma: vocabItem.lemma || normalizeTerm(vocabItem.term),
      pos: vocabItem.pos || "",
      context: vocabItem.context || "",
      contextTranslation: vocabItem.contextTranslation || "",
      sourceUrl: vocabItem.sourceUrl || "",
      sourceTitle: vocabItem.sourceTitle || title || "Book",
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
    const itemNativeLang = vocabItem.nativeLang || nativeLang;
    if (statusOf(vocabItem.term, vocabItem.lang, statusSets) === "study") {
      findMatchingStudyItems(studyItems, vocabItem.term, vocabItem.lang, itemNativeLang).forEach((item) => {
        if (item.id !== undefined && item.id !== null) removeStudy(state, item.id);
        else removeStudy(state, item.term, vocabItem.lang, itemNativeLang);
      });
    } else {
      addStudyWord(state, vocabItem.term, vocabItem.lang, {
        translation: vocabItem.translation || "",
        lemma: vocabItem.lemma || normalizeTerm(vocabItem.term),
        context: vocabItem.context || "",
        contextTranslation: vocabItem.contextTranslation || "",
        sourceUrl: vocabItem.sourceUrl || "",
        sourceTitle: vocabItem.sourceTitle || title || "Book",
        tags: vocabItem.tags || [],
        definitions: vocabItem.definitions || [],
        examples: vocabItem.examples || [],
        synonyms: vocabItem.synonyms || [],
        antonyms: vocabItem.antonyms || [],
        related: vocabItem.related || [],
        nativeLang: itemNativeLang
      });
    }
    commit(state);
  }

  function toggleDifficult(vocabItem) {
    if (!vocabItem) return;
    const existing = findVocab(state, vocabItem.term, vocabItem.lang);
    if (existing) {
      update(state, existing.id, { learningStatus: existing.learningStatus === "difficult" ? "saved" : "difficult" });
    } else {
      addWord(state, vocabItem.term, vocabItem.lang, { ...vocabItem, learningStatus: "difficult" });
    }
    commit(state);
  }

  function toggleIgnored(vocabItem) {
    if (!vocabItem) return;
    const existing = findVocab(state, vocabItem.term, vocabItem.lang);
    if (existing) {
      update(state, existing.id, { learningStatus: existing.learningStatus === "ignored" ? "saved" : "ignored" });
    } else {
      addWord(state, vocabItem.term, vocabItem.lang, { ...vocabItem, learningStatus: "ignored" });
    }
    commit(state);
  }

  const frameClass = cx(
    "overflow-hidden rounded-xl border border-white/[0.08] shadow-card",
    dark ? "bg-ink-surface" : "bg-[#f7f4ee]"
  );
  const scrollClass =
    "book-text-body h-[calc(100dvh-16rem)] min-h-[60vh] w-full overflow-y-auto px-6 py-8 sm:h-[calc(100dvh-13rem)] sm:min-h-[70vh] sm:px-12";

  if (status === "loading") {
    return (
      <div className={frameClass}>
        <div className={cx(scrollClass, "animate-pulse text-sm text-slate-400")}>Loading the book…</div>
      </div>
    );
  }

  if (status === "error") {
    return (
      <Card className="flex flex-col items-center gap-3 p-8 text-center">
        <h2 className="text-lg font-semibold text-white">This book’s text couldn’t be opened</h2>
        <p className="max-w-md text-sm text-slate-400">
          The plain-text edition is only available when the extension can reach Project Gutenberg. Open the
          original page instead to keep reading.
        </p>
        <Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
      </Card>
    );
  }

  const existing = active ? findVocab(state, active.word, lang) : null;

  return (
    <>
      <div className={frameClass}>
        {resumedAt > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-accent/10 px-5 py-2 text-xs">
            <span className="text-slate-200">Resumed where you left off.</span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={startOver}>Start from the beginning</Button>
              <button
                type="button"
                onClick={() => setResumedAt(0)}
                aria-label="Dismiss"
                className="grid h-5 w-5 place-items-center rounded-full text-slate-400 transition hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                ×
              </button>
            </div>
          </div>
        ) : null}
        <div
          ref={textRef}
          style={{ "--tlr-reader-size": `${fontSize}px` }}
          className={cx(scrollClass, dark ? "text-[#e5e7eb]" : "text-[#262320]")}
          onPointerMove={onPointerMove}
          onPointerLeave={onPointerLeave}
          onClick={onClick}
          onContextMenu={onContextMenu}
          onScroll={onScroll}
        >
          {renderedParagraphs}
          {hasMore ? <div ref={sentinelRef} className="h-2" aria-hidden="true" /> : null}
        </div>
      </div>

      {hovered ? (
        <WordHoverTranslation
          word={hovered.word}
          lang={lang}
          anchor={hovered.anchor}
          settings={settings}
          onPointerEnter={cancelHoverClose}
          onPointerLeave={scheduleHoverClose}
        />
      ) : null}

      {active ? (
        <DictionaryPanel
          open
          word={active.word}
          lang={lang}
          nativeLang={nativeLang}
          contextText={active.context}
          onClose={() => setActive(null)}
          onSave={saveWord}
          onStudy={toggleStudyWord}
          onToggleDifficult={toggleDifficult}
          onToggleIgnored={toggleIgnored}
          isSaved={statusOf(active.word, lang, statusSets) === "saved"}
          isStudy={statusOf(active.word, lang, statusSets) === "study"}
          isDifficult={existing ? existing.learningStatus === "difficult" : false}
          isIgnored={existing ? existing.learningStatus === "ignored" : false}
          existingVocabItem={existing}
          settings={settings}
        />
      ) : null}
    </>
  );
}
