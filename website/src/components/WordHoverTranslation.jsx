import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { lookupHover } from "../lib/dictionary-service.js";
import { translate } from "../lib/dictionary.js";

function cleanBidi(value) {
  return String(value || "").replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
}

// Split a machine translation ("House; Home") into individual glosses.
function splitVariants(value) {
  return cleanBidi(value)
    .split(/[;,]/)
    .map((part) => part.replace(/\([^)]*\)/g, "").trim())
    .filter(Boolean);
}

export default function WordHoverTranslation({ word, lang, anchor, settings, onPointerEnter, onPointerLeave }) {
  const [preview, setPreview] = useState({ status: "loading", variants: [] });
  const nativeLang = settings.nativeLang || "en";
  const hoverTranslations = settings.hoverTranslations;
  const requestTimeoutMs = settings.requestTimeoutMs || 6000;
  const dictionaryProvider = settings.dictionaryProvider || "wiktionary";

  useEffect(() => {
    let active = true;
    setPreview({ status: "loading", variants: [] });
    const timer = setTimeout(async () => {
      try {
        const crossLingual = nativeLang !== lang;
        const entry = dictionaryProvider === "offline"
          ? null
          : await lookupHover(word, lang, nativeLang, settings);
        let variants = (entry && Array.isArray(entry.translations) ? entry.translations : [])
          .map((t) => (t && t.text ? cleanBidi(t.text) : ""))
          .filter(Boolean);

        // Fallback only when the primary hover dictionary has no result.
        // Never append noisy crowd-sourced MyMemory matches on top of good hits.
        if (!variants.length && crossLingual) {
          const direct = await translate(word, lang, nativeLang, settings);
          if (direct && direct.text) variants = splitVariants(direct.text);
        }

        variants = Array.from(new Set(variants)).slice(0, 3);
        if (active) setPreview({ status: variants.length ? "ready" : "empty", variants });
      } catch {
        if (active) setPreview({ status: "error", variants: ["Translation unavailable"] });
      }
    }, 100);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [word, lang, nativeLang, hoverTranslations, requestTimeoutMs, dictionaryProvider]);

  if (!anchor || !anchor.isConnected) return null;
  const rect = anchor.getBoundingClientRect();
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const left = Math.max(100, Math.min(viewportWidth - 100, rect.left + rect.width / 2));
  const showTranslation = preview.status === "loading" ? ["…"] : preview.variants;
  if (!showTranslation.length) return null;
  const textLines = showTranslation.reduce((count, variant) => count + Math.max(1, Math.ceil(variant.length / 20)), 0);
  const heightEstimate = textLines * 20 + 14;
  const placeAbove = rect.top >= heightEstimate + 16;
  const top = placeAbove ? rect.top - 10 : rect.bottom + 10;

  return createPortal(
    <div
      role="tooltip"
      aria-live="polite"
      dir={nativeLang === "ar" ? "rtl" : "ltr"}
      className={`word-translation-preview${placeAbove ? "" : " word-translation-preview-below"}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      style={{
        left: `${left}px`,
        top: `${Math.max(8, top)}px`,
        transform: placeAbove ? "translate(-50%, -100%)" : "translate(-50%, 0)"
      }}
    >
      {showTranslation.map((variant, index) => (
        <div key={`${variant}-${index}`} className="word-translation-preview-line">{variant}</div>
      ))}
    </div>,
    document.body
  );
}
