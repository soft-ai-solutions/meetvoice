// The conversation in the popup: every sentence of both sides with its translation, newest first.
// Lines come from chrome.storage.session (written by the service worker) and update live. A line
// stays for at least 15 seconds (see visibleLines). Nodes are kept by line id, so a refresh never
// rebuilds the list and screen readers only hear new sentences.

import { LISTENING_STALE_MS, isFresh, visibleLines } from "../session/lines.mjs";
import { t, uiLocale } from "./i18n.mjs";

export function agoText(at, now, locale = uiLocale()) {
  const seconds = Math.max(0, Math.floor((now - (at || now)) / 1000));
  const words = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  if (seconds < 5) return words.format(0, "second");
  return seconds < 60 ? words.format(-seconds, "second") : words.format(-Math.floor(seconds / 60), "minute");
}

/** Plain data for one line. The translation is the main text, what was said stands under it. */
export function lineView(line, now) {
  // A growing sentence keeps what is already translated and shows that more is on the way.
  const pending = { translating: t("lineTranslating"), failed: t("lineFailed") }[line.stage];
  return {
    id: line.id,
    side: line.channel === "tab" ? "them" : "me",
    stage: line.stage,
    isFresh: isFresh(line, now),
    who: t(line.channel === "tab" ? "they" : "you"),
    text: [line.translated, pending].filter(Boolean).join(" "),
    language: line.translated ? line.target : "",
    original: line.text === line.translated ? "" : line.text,
    originalLanguage: line.source,
    ago: agoText(line.at, now),
  };
}

export const isListening = (heard, now) =>
  Boolean(heard && heard.listening) && now - (heard.at || 0) < LISTENING_STALE_MS;

function set(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function createItem(doc) {
  const item = doc.createElement("li");
  item.className = "line";
  const add = (tag, className) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (tag === "p") node.dir = "auto";
    return node;
  };
  const head = add("div", "line-head");
  const who = add("span", "line-who");
  const ago = add("span", "line-ago");
  ago.setAttribute("aria-hidden", "true");
  head.append(who, ago);
  const text = add("p", "line-text");
  const original = add("p", "line-original");
  item.append(head, text, original);
  return { item, who, ago, text, original };
}

export function createTranscript(doc, list) {
  const items = new Map();
  return {
    render(lines, now = Date.now()) {
      const shown = visibleLines(lines, now).map((line) => lineView(line, now));
      const keep = new Set(shown.map(({ id }) => id));
      for (const [id, { item }] of items) {
        if (keep.has(id)) continue;
        item.remove();
        items.delete(id);
      }
      shown.forEach((view, index) => {
        if (!items.has(view.id)) items.set(view.id, createItem(doc));
        const { item, who, ago, text, original } = items.get(view.id);
        Object.assign(item.dataset, { side: view.side, stage: view.stage, fresh: String(view.isFresh) });
        set(who, view.who);
        set(ago, view.ago);
        set(text, view.text);
        text.lang = view.language;
        set(original, view.original);
        original.lang = view.originalLanguage;
        original.hidden = !view.original;
        if (list.children[index] !== item) list.insertBefore(item, list.children[index] || null);
      });
      return shown.length;
    },
  };
}
