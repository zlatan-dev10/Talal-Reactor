// subtitles.js - SRT / WebVTT parsing and serialisation.
import { srtTimeToSeconds, secondsToSrtTime } from "./text.js";

/** Parse SRT text into an array of cues { start, end, text }. */
export function parseSRT(text) {
  const cues = [];
  const blocks = String(text || "").replace(/\r/g, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    if (!lines.length) continue;
    let ti = 0;
    if (/^\d+$/.test(lines[0].trim())) ti = 1;
    const timeLine = lines[ti];
    if (!timeLine || timeLine.indexOf("-->") === -1) continue;
    const [a, b] = timeLine.split("-->");
    const start = srtTimeToSeconds(a);
    const end = srtTimeToSeconds((b || "").split(/\s+/)[0]);
    const txt = lines.slice(ti + 1).join("\n").trim();
    if (txt) cues.push({ start, end, text: txt.replace(/<[^>]+>/g, "") });
  }
  return cues;
}

/** Parse WebVTT text into an array of cues { start, end, text }. */
export function parseVTT(text) {
  const cues = [];
  const body = String(text || "").replace(/\r/g, "").replace(/^WEBVTT[^\n]*\n/, "");
  const blocks = body.split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim() !== "" && !/^NOTE\b/.test(l));
    if (!lines.length) continue;
    const tIdx = lines.findIndex((l) => l.indexOf("-->") !== -1);
    if (tIdx === -1) continue;
    const [a, b] = lines[tIdx].split("-->");
    const start = srtTimeToSeconds(a);
    const end = srtTimeToSeconds((b || "").trim().split(/\s+/)[0]);
    const txt = lines.slice(tIdx + 1).join("\n").trim();
    if (txt) cues.push({ start, end, text: txt.replace(/<[^>]+>/g, "") });
  }
  return cues;
}

/** Auto-detect SRT vs VTT and parse accordingly. */
export function parse(text) {
  const t = String(text || "");
  if (/^WEBVTT/.test(t.trim()) || (t.indexOf("-->") !== -1 && t.indexOf(",") === -1)) {
    const vtt = parseVTT(t);
    if (vtt.length) return vtt;
  }
  const srt = parseSRT(t);
  return srt.length ? srt : parseVTT(t);
}

/**
 * Serialise cues to SRT. Each cue may use `text` or `lines` (array of strings
 * which are joined with newlines, e.g. bilingual output).
 */
export function toSRT(cues) {
  return (cues || [])
    .map((c, i) => {
      const start = secondsToSrtTime(c.start);
      const end = secondsToSrtTime(c.end);
      const text = Array.isArray(c.lines) ? c.lines.join("\n") : c.text;
      return `${i + 1}\n${start} --> ${end}\n${String(text || "").trim()}\n`;
    })
    .join("\n");
}

/**
 * Return the index of the cue active at `time`. If the time falls in a gap, the
 * last cue that already started is returned (useful for auto-pause behaviour).
 */
export function activeAt(cues, time) {
  if (!cues || !cues.length) return -1;
  for (let i = 0; i < cues.length; i++) {
    if (time >= cues[i].start && time < cues[i].end) return i;
  }
  for (let i = cues.length - 1; i >= 0; i--) {
    if (time >= cues[i].start) return i;
  }
  return 0;
}
