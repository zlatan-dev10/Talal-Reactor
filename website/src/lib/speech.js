// speech.js - browser speech synthesis (fully local Web Speech API).
import { langToBcp47 } from "./languages.js";

export function available() {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/**
 * Speak `text` in `lang`. Picks a voice whose language prefix matches.
 * @returns {boolean} false when unsupported or text is empty.
 */
export function speak(text, lang, opts) {
  if (!available() || !text) return false;
  try {
    const u = new SpeechSynthesisUtterance(String(text));
    u.lang = langToBcp47(lang);
    if (opts && opts.rate) u.rate = opts.rate;
    if (opts && opts.pitch) u.pitch = opts.pitch;
    const voices = window.speechSynthesis.getVoices();
    const match = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith((lang || "").toLowerCase()));
    if (match) u.voice = match;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
    return true;
  } catch (e) {
    return false;
  }
}

export function stop() {
  if (available()) window.speechSynthesis.cancel();
}
