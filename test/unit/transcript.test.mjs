import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { HOLD_MS, KEEP_LATEST, MAX_LINES, mergeLine, sanitizeLine, visibleLines } from "../../src/session/lines.mjs";
import { agoText, createTranscript, isListening, lineView } from "../../src/ui/transcript.mjs";
import { Node, speak } from "./helpers.mjs";

const T0 = 1_000_000;
const said = (id, stage, extra = {}) => ({ id, stage, text: `cümle ${id}`, source: "tr", target: "en", ...extra });
const doc = { createElement: (tag) => new Node(tag) };
let word = null;
beforeEach(() => { word = speak("tr"); });

test("lines merge by id, keep their first time, and stay capped", () => {
  let lines = mergeLine([], said("a", "translating"), T0);
  lines = mergeLine(lines, said("a", "sent", { translated: "sentence a" }), T0 + 2000);
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].stage, lines[0].translated, lines[0].at, lines[0].updatedAt], ["sent", "sentence a", T0, T0 + 2000]);
  for (let i = 0; i < MAX_LINES + 5; i += 1) lines = mergeLine(lines, said(`n${i}`, "sent", { translated: "x" }), T0 + i);
  assert.equal(lines.length, MAX_LINES);
  assert.equal(lines.at(-1).id, `n${MAX_LINES + 4}`);
});

test("only known fields and stages are accepted", () => {
  assert.equal(sanitizeLine({ id: "a", text: "x", stage: "<img>" }), null);
  assert.equal(sanitizeLine({ id: "", text: "x", stage: "sent" }), null);
  assert.equal(sanitizeLine({ id: "a", text: "   ", stage: "sent" }), null);
  const line = sanitizeLine({ id: "a", channel: "tab", text: " merhaba ", stage: "sent", translated: "hello", html: "<b>", source: "tr", target: "en" });
  assert.deepEqual(line, { id: "a", channel: "tab", text: "merhaba", translated: "hello", source: "tr", target: "en", stage: "sent" });
  assert.equal(sanitizeLine({ ...line, channel: "x" }).channel, "mic");
});

test("every sentence stays visible for at least 15 seconds, and the latest few stay after that", () => {
  let lines = [];
  for (let i = 0; i < 7; i += 1) lines = mergeLine(lines, said(`s${i}`, "sent", { translated: "t" }), T0 + i * 100);
  assert.equal(visibleLines(lines, T0 + HOLD_MS - 1).length, 7);
  assert.deepEqual(visibleLines(lines, T0 + 700 + HOLD_MS).map(({ id }) => id), ["s6", "s5", "s4", "s3"]);
  assert.equal(KEEP_LATEST, 4);
  // An update (translating to sent) restarts the hold for that sentence.
  lines = mergeLine(lines, said("s0", "sent", { translated: "late" }), T0 + 10_000);
  assert.ok(visibleLines(lines, T0 + 10_000 + HOLD_MS - 1).some(({ id }) => id === "s0"));
});

test("a line says who spoke, the translation, what was said, and when", () => {
  const line = { ...said("a", "translating"), channel: "tab", at: T0, updatedAt: T0 };
  const waiting = lineView(line, T0 + 1000);
  assert.deepEqual([waiting.side, waiting.who, waiting.text, waiting.original, waiting.isFresh], ["them", word("they"), "Çevriliyor…", "cümle a", true]);
  const mine = lineView({ ...line, channel: "mic", stage: "sent", translated: "sentence a" }, T0);
  assert.deepEqual([mine.side, mine.who, mine.text, mine.language, mine.originalLanguage], ["me", "Siz", "sentence a", "en", "tr"]);
  assert.equal(lineView({ ...line, stage: "failed" }, T0).text, word("lineFailed"));
  // A growing sentence keeps its first part while the next piece is translated.
  assert.equal(lineView({ ...line, translated: "hello friends," }, T0).text, "hello friends, Çevriliyor…");
  assert.equal(lineView({ ...line, stage: "failed", translated: "hello friends," }, T0).text, `hello friends, ${word("lineFailed")}`);
  assert.equal(lineView({ ...line, stage: "sent", text: "OK", translated: "OK" }, T0).original, "", "the same words are not shown twice");
});

test("the time is told in the reader's language", () => {
  assert.equal(agoText(T0, T0 + 2000, "tr"), "şimdi");
  assert.equal(agoText(T0, T0 + 12_000, "tr"), "12 sn. önce");
  assert.equal(agoText(T0, T0 + 125_000, "en"), "2 min. ago");
  assert.equal(agoText(undefined, T0, "en"), "now");
});

test("the list updates in place, newest first, and drops old lines", () => {
  const list = new Node("ol");
  const transcript = createTranscript(doc, list);
  let lines = mergeLine([], said("a", "translating"), T0);
  assert.equal(transcript.render(lines, T0), 1);
  const [item] = list.children;
  assert.equal(item.dataset.stage, "translating");
  assert.equal(item.dataset.fresh, "true");

  lines = mergeLine(lines, said("a", "sent", { translated: "sentence a" }), T0 + 1500);
  transcript.render(lines, T0 + 1500);
  assert.equal(list.children[0], item, "the same node is updated, not rebuilt");
  assert.match(item.textContent, /sentence a.*cümle a/);

  const [, text] = item.children;
  const { writes } = text;
  transcript.render(lines, T0 + 2000);
  assert.equal(text.writes, writes, "a tick does not rewrite unchanged text");

  lines = mergeLine(lines, said("b", "sent", { translated: "sentence b" }), T0 + 3000);
  transcript.render(lines, T0 + 3000);
  assert.match(list.children[0].textContent, /sentence b/);
  assert.equal(list.children[1], item);
  transcript.render(lines, T0 + 1500 + HOLD_MS + 100);
  assert.equal(item.dataset.fresh, "false");

  for (const id of ["c", "d", "e"]) lines = mergeLine(lines, said(id, "sent", { translated: id }), T0 + 40_000);
  assert.equal(transcript.render(lines, T0 + 40_000 + HOLD_MS + 1), KEEP_LATEST);
  assert.equal(list.children.length, KEEP_LATEST);
  assert.equal(list.children.includes(item), false);
  assert.equal(transcript.render([], T0), 0);
  assert.equal(list.children.length, 0);
});

test("listening is shown from the first sound, and a flag nobody cleared expires", () => {
  assert.equal(isListening(null, T0), false);
  assert.equal(isListening({ listening: true, at: T0 }, T0 + 100), true);
  assert.equal(isListening({ listening: true, at: T0 }, T0 + 31_000), false);
  assert.equal(isListening({ listening: false, at: T0 }, T0), false);
});
