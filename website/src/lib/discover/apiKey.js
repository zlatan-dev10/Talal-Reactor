export const YOUTUBE_KEY_STORAGE = "tlr_youtube_api_key";
const KEY_PATTERN = /^AIza[0-9A-Za-z_-]{35}$/;

export function validYouTubeApiKey(value) {
  return KEY_PATTERN.test(String(value || "").trim());
}

export function getYouTubeApiKey() {
  try {
    return localStorage.getItem(YOUTUBE_KEY_STORAGE) || "";
  } catch (error) {
    return "";
  }
}

export function saveYouTubeApiKey(value) {
  const key = String(value || "").trim();
  if (!validYouTubeApiKey(key)) throw new Error("Enter a valid YouTube API key.");
  try {
    localStorage.setItem(YOUTUBE_KEY_STORAGE, key);
  } catch (error) {
    throw new Error("Could not save the key in this browser.");
  }
}

export function removeYouTubeApiKey() {
  try {
    localStorage.removeItem(YOUTUBE_KEY_STORAGE);
  } catch (error) {
    throw new Error("Could not remove the key from this browser.");
  }
}

export function sanitizeApiMessage(message, key = getYouTubeApiKey()) {
  return String(message || "")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[redacted]")
    .replace(key ? new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g") : /$^/, "[redacted]");
}
