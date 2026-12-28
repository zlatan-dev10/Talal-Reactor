const CACHE_KEY = "tlr_discover_cache_v1";
const TTL_MS = 12 * 60 * 60 * 1000;
const MAX_ENTRIES = 200;

function readCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    return {};
  }
}

function writeCache(cache) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch (error) {
    // Discovery results remain usable in memory if local storage is unavailable or full.
  }
}

export function getCached(key) {
  try {
    const cache = readCache();
    const entry = cache[key];
    if (!entry || Date.now() - entry.savedAt > TTL_MS) {
      if (entry) {
        delete cache[key];
        writeCache(cache);
      }
      return null;
    }
    entry.usedAt = Date.now();
    writeCache(cache);
    return entry.value;
  } catch (error) {
    return null;
  }
}

export function setCached(key, value) {
  try {
    const cache = readCache();
    cache[key] = { savedAt: Date.now(), usedAt: Date.now(), value };
    const keys = Object.keys(cache).sort((a, b) => cache[a].usedAt - cache[b].usedAt);
    while (keys.length > MAX_ENTRIES) delete cache[keys.shift()];
    writeCache(cache);
  } catch (error) {
    // Cache writes are best effort; discovery fetches can be retried normally.
  }
}

export function cacheKey(parts) {
  return Array.isArray(parts) ? parts.map((part) => encodeURIComponent(String(part || ""))).join("|") : String(parts);
}
