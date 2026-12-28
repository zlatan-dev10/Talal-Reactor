import { getYouTubeApiKey, sanitizeApiMessage, validYouTubeApiKey } from "./apiKey.js";
import { cacheKey, getCached, setCached } from "./cache.js";

const API_BASE = "https://www.googleapis.com/youtube/v3";

/* Search orderings the feed samples from so each page load returns different videos. */
export const YOUTUBE_ORDERS = ["relevance", "viewCount", "date"];

export function parseIsoDuration(value) {
  const match = String(value || "").match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return 0;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

function decodeTitle(value) {
  return new DOMParser().parseFromString(String(value || ""), "text/html").documentElement.textContent || "";
}

function apiError(response, payload) {
  const reason = payload && payload.error && payload.error.errors && payload.error.errors[0]
    ? payload.error.errors[0].reason
    : "";
  if (reason === "keyInvalid" || response.status === 400) {
    return new Error("Your YouTube API key was rejected.");
  }
  if (reason === "quotaExceeded") {
    return new Error("YouTube search quota is exhausted for today. Cached results remain available.");
  }
  if (response.status === 403 && reason) {
    return new Error("YouTube denied the request (" + sanitizeApiMessage(reason) + ").");
  }
  return new Error("YouTube could not load results (HTTP " + response.status + "). Retry.");
}

async function requestJson(endpoint, params, key, signal) {
  const url = new URL(API_BASE + "/" + endpoint);
  Object.entries({ ...params, key }).forEach(([name, value]) => {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, String(value));
  });
  let response;
  try {
    response = await fetch(url.href, { signal });
  } catch (error) {
    if (error && error.name === "AbortError") throw error;
    throw new Error("Network error contacting YouTube. Retry.");
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch (error) {
    if (response.ok) throw new Error("YouTube returned an unreadable response.");
  }
  if (!response.ok) throw apiError(response, payload);
  return payload;
}

function normalizeVideo(video) {
  const snippet = video.snippet || {};
  const id = video.id && typeof video.id === "object" ? video.id.videoId : video.id;
  const thumbnails = snippet.thumbnails || {};
  const thumbnail = thumbnails.medium || thumbnails.high || thumbnails.default || {};
  return {
    id: String(id || ""),
    title: decodeTitle(snippet.title),
    channel: snippet.channelTitle || "",
    thumb: thumbnail.url || "",
    duration: parseIsoDuration(video.contentDetails && video.contentDetails.duration),
    views: Number(video.statistics && video.statistics.viewCount) || 0,
    publishedAt: snippet.publishedAt || "",
    url: "https://www.youtube.com/watch?v=" + encodeURIComponent(id || ""),
    defaultAudioLanguage: snippet.defaultAudioLanguage || "",
    defaultLanguage: snippet.defaultLanguage || "",
    categoryId: snippet.categoryId || "",
    tags: Array.isArray(snippet.tags) ? snippet.tags.slice(0, 30) : [],
    liveBroadcastContent: snippet.liveBroadcastContent || "none"
  };
}

export async function fetchYouTubePage({ seed, cursor, language, type, signal, order }) {
  const key = getYouTubeApiKey();
  if (!validYouTubeApiKey(key)) throw new Error("Add a valid YouTube API key in Settings to load this feed.");
  const duration = type === "podcasts" ? "long" : "medium";
  const searchParams = {
    part: "snippet",
    type: "video",
    maxResults: 25,
    q: seed,
    relevanceLanguage: language,
    safeSearch: "moderate",
    videoDuration: duration,
    order,
    pageToken: cursor
  };
  const requestKey = cacheKey(["youtube", type, language, seed, cursor || "", duration, order || ""]);
  const cached = getCached(requestKey);
  if (cached) return cached;

  // search.list costs 100 quota units; videos.list costs 1. The default 10,000/day is about 99 feed loads, so cache aggressively.
  const search = await requestJson("search", searchParams, key, signal);
  const ids = (search.items || []).map((item) => item.id && item.id.videoId).filter(Boolean);
  if (!ids.length) {
    const empty = { items: [], nextCursor: search.nextPageToken || null };
    setCached(requestKey, empty);
    return empty;
  }
  const details = await requestJson("videos", {
    part: "snippet,contentDetails,statistics",
    id: ids.join(",")
  }, key, signal);
  const result = {
    items: (details.items || []).map(normalizeVideo).filter((item) => item.id),
    nextCursor: search.nextPageToken || null
  };
  setCached(requestKey, result);
  return result;
}

export async function testYouTubeApiKey(key, signal) {
  if (!validYouTubeApiKey(key)) return { valid: false, message: "Enter a key in the expected API-key format." };
  try {
    await requestJson("videos", { part: "id", id: "dQw4w9WgXcQ" }, key.trim(), signal);
    return { valid: true, message: "Key is valid." };
  } catch (error) {
    return {
      valid: false,
      message: sanitizeApiMessage(error && error.message || "Key test failed.", key)
    };
  }
}
