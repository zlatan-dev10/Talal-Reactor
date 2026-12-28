// segment.js - word and sentence segmentation.
// Uses Intl.Segmenter when available and falls back to regex for older engines.

const WORD_RE = /[\p{L}\p{N}']+|[\s\S]/gu;
const SENTENCE_SPLIT = /(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"'¿¡])/u;

/**
 * Split text into word tokens.
 * @returns {Array<{text:string, isWord:boolean, index:number}>}
 */
export function words(text, lang) {
  const out = [];
  const src = String(text || "");
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    try {
      const seg = new Intl.Segmenter(lang || undefined, { granularity: "word" });
      for (const part of seg.segment(src)) {
        out.push({ text: part.segment, isWord: part.isWordLike === true, index: part.index });
      }
      return out;
    } catch (e) {
      /* fall through to regex */
    }
  }
  let m;
  let idx = 0;
  WORD_RE.lastIndex = 0;
  while ((m = WORD_RE.exec(src))) {
    const isWord = /[\p{L}\p{N}']/u.test(m[0]) && m[0].trim().length > 0;
    out.push({ text: m[0], isWord, index: idx });
    idx += m[0].length;
  }
  return out;
}

/**
 * Split text into sentence strings.
 * @returns {string[]}
 */
export function sentences(text) {
  const src = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!src) return [];
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: "sentence" });
      return Array.from(seg.segment(src))
        .map((s) => s.segment.trim())
        .filter(Boolean);
    } catch (e) {
      /* fall through */
    }
  }
  return src
    .split(SENTENCE_SPLIT)
    .map((s) => s.trim())
    .filter(Boolean);
}
