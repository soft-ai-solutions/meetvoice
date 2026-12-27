// The latest sentences of both sides with their translations, for the popup.
// The service worker keeps the list in chrome.storage.session (cleared when the browser closes),
// so a popup opened mid-call still shows the recent sentences.

export const LINES_KEY = "meetvoice.lines.v1";
// { listening: boolean, at: ms }: the microphone hears speech that is not yet a line.
export const LISTENING_KEY = "meetvoice.listening.v1";
// A "listening" flag older than this is stale (the session died without clearing it).
export const LISTENING_STALE_MS = 30000;
export const HOLD_MS = 15000;
export const KEEP_LATEST = 4;
export const MAX_LINES = 20;

const STAGES = new Set(["translating", "sent", "failed"]);

function clean(value, limit = 1000) {
  return typeof value === "string" ? [...value.trim()].slice(0, limit).join("") : "";
}

// Accept only the fields the popup draws. Anything else in a message is dropped.
export function sanitizeLine(input) {
  if (!input || typeof input !== "object") return null;
  const id = clean(input.id, 80);
  const text = clean(input.text);
  const stage = STAGES.has(input.stage) ? input.stage : null;
  if (!id || !text || !stage) return null;
  return {
    id,
    channel: input.channel === "tab" ? "tab" : "mic",
    text,
    translated: clean(input.translated),
    source: clean(input.source, 8),
    target: clean(input.target, 8),
    stage,
  };
}

// Insert or update by id. A line keeps the time it was first heard; updatedAt starts its hold.
export function mergeLine(lines, input, now = Date.now()) {
  const line = sanitizeLine(input);
  const list = Array.isArray(lines) ? lines.slice() : [];
  if (!line) return list;
  const index = list.findIndex((item) => item && item.id === line.id);
  if (index >= 0) {
    const previous = list[index];
    list[index] = { ...previous, ...line, translated: line.translated || previous.translated, at: previous.at, updatedAt: now };
  } else {
    list.push({ ...line, at: now, updatedAt: now });
  }
  return list.slice(-MAX_LINES);
}

// Newest first. A line stays for at least HOLD_MS after its last change; the latest few
// stay after that too, so the panel never empties while a call is running.
export function visibleLines(lines, now = Date.now(), { holdMs = HOLD_MS, keep = KEEP_LATEST } = {}) {
  const newest = (Array.isArray(lines) ? lines : []).filter(Boolean).slice().reverse();
  return newest.filter((line, index) => index < keep || now - (line.updatedAt || 0) < holdMs);
}

export function isFresh(line, now = Date.now(), holdMs = HOLD_MS) {
  return now - (line.updatedAt || 0) < holdMs;
}
