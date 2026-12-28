// WordText.jsx - renders a text string with every word individually clickable.
import { words } from "../lib/segment.js";
import { normalizeTerm } from "../lib/text.js";
import { keyFor } from "../lib/vocab.js";
import { cx } from "./ui.jsx";

/**
 * @param {string} text
 * @param {string} lang language code used for segmentation + saved-key matching
 * @param {(term:string, surface:string)=>void} onWordClick
 * @param {Set<string>} savedKeys and studyKeys are keyFor(term, lang) sets
 * @param {boolean} highlight whether to apply saved-word styles
 */
export default function WordText({
  text,
  lang,
  onWordClick,
  onWordHover,
  onWordHoverEnd,
  savedKeys,
  studyKeys,
  highlight = true,
  className
}) {
  const tokens = words(String(text || ""), lang);
  return (
    <span className={className}>
      {tokens.map((t, i) => {
        if (!t.isWord) return <span key={i}>{t.text}</span>;
        const saved = highlight && savedKeys && savedKeys.has(keyFor(normalizeTerm(t.text), lang));
        const study = studyKeys && studyKeys.has(keyFor(normalizeTerm(t.text), lang));
        return (
          <span
            key={i}
            role="button"
            tabIndex={0}
            className={cx("word-token", saved && "saved", study && !saved && "study")}
            onClick={(e) => {
              e.stopPropagation();
              onWordClick && onWordClick(t.text, normalizeTerm(t.text));
            }}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse" && onWordHover) {
                onWordHover(t.text, normalizeTerm(t.text), e.currentTarget);
              }
            }}
            onPointerLeave={(e) => {
              onWordHoverEnd && onWordHoverEnd(normalizeTerm(t.text), e.currentTarget);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                onWordClick && onWordClick(t.text, normalizeTerm(t.text));
              }
            }}
          >
            {t.text}
          </span>
        );
      })}
    </span>
  );
}
