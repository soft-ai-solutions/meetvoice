// The small window with its real HTML and Turkish words.

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { PROBLEM_KEY, SESSION_KEY } from "../../src/session/keys.mjs";
import { LINES_KEY, LISTENING_KEY } from "../../src/session/lines.mjs";
import { SETTINGS_KEY } from "../../src/settings.mjs";
import { MEET_URL, openPopup } from "../../src/ui/popup.mjs";
import { Node, fakeChrome, page, settle, speak } from "./helpers.mjs";

const SETTINGS = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "female", microphone: "default" };
const SESSION = { tabId: 7, state: "running", mic: true, muted: false, speakOut: true, readAloud: true };
let word = null;
beforeEach(() => {
  word = speak("tr");
  mock.timers.enable({ apis: ["setInterval"] });
});
afterEach(() => mock.timers.reset());

async function popup({ models = true, packs = () => true, session = null, stored = {}, answer, ...options } = {}) {
  const api = fakeChrome(options);
  api.local[SETTINGS_KEY] = { ...SETTINGS };
  Object.assign(api.session, stored);
  api.runtime.sendMessage.mock.mockImplementation(async ({ type }) => (type === "session-status" ? session ?? { state: "idle" } : answer ?? { ok: true }));
  const doc = page("extension/popup.html");
  const packsReady = mock.fn(async (settings) => packs(settings));
  const modelsReady = mock.fn(async () => ({ ok: models }));
  const close = mock.fn();
  await openPopup({ doc, api, packsReady, modelsReady, close });
  const at = (id) => doc.getElementById(id);
  const sent = () => api.runtime.sendMessage.mock.calls.map(({ arguments: [message] }) => message).filter(({ type }) => type !== "session-status");
  return { api, at, close, doc, modelsReady, sent, text: (id) => (at(id).isShown ? at(id).textContent : null) };
}

test("ready: the pair, two switches and one filled button", async () => {
  const { at, doc, sent, text } = await popup();
  assert.equal(doc.documentElement.lang, "tr");
  assert.equal(text("main"), "Çeviriyi başlat");
  assert.deepEqual(doc.querySelectorAll("[data-part=value]").map((node) => node.textContent), ["İngilizce", "Türkçe"]);
  assert.deepEqual(doc.querySelectorAll("[data-switch]").map((node) => node.getAttribute("aria-checked")), ["true", "true"]);
  assert.equal(text("call"), null);
  assert.equal(text("reload"), null);
  assert.equal(at("lead").textContent, "");
  await at("main").click();
  assert.deepEqual(sent(), [{ type: "start-session", tabId: 7 }]);
});

test("each state has one sentence, and at most one thing to press", async () => {
  for (const [options, lead, button] of [
    [{ url: "https://example.com/" }, "problemNotMeet", "openMeet"],
    [{ url: "https://meet.google.com/landing" }, "problemNoCall", null],
    [{ models: false }, "setupLead", "setupButton"],
    [{ packs: () => false }, "packLead", "setupButton"],
  ]) {
    const { text, at } = await popup(options);
    assert.equal(text("lead"), word(lead), lead);
    assert.equal(text("main"), button && word(button), lead);
    // Where another language can help, the languages stay.
    assert.equal(at("choices").isShown, lead === "packLead", lead);
  }
});

test("a browser that cannot do it says so and asks nothing else", async () => {
  const api = fakeChrome();
  api.runtime.sendMessage.mock.mockImplementation(async () => ({ state: "idle" }));
  const doc = page("extension/popup.html");
  api.tabCapture = undefined;
  await openPopup({ doc, api, packsReady: async () => true, modelsReady: async () => ({ ok: true }) });
  assert.equal(doc.getElementById("lead").textContent, word("unsupported"));
  assert.equal(doc.getElementById("main").isShown, false);
});

test("the buttons of the other states lead to Meet and to the setup", async () => {
  const outside = await popup({ url: "https://example.com/" });
  await outside.at("main").click();
  assert.deepEqual(outside.api.tabs.create.mock.calls[0].arguments[0], { url: MEET_URL });
  assert.equal(outside.close.mock.calls.length, 1);
  const fresh = await popup({ models: false });
  await fresh.at("main").click();
  await fresh.at("settings").click();
  assert.equal(fresh.api.runtime.openOptionsPage.mock.calls.length, 2);
});

test("switches and languages are saved at once and checked again", async () => {
  const { api, doc, modelsReady, text, at } = await popup({ packs: ({ theirLanguage }) => theirLanguage !== "de" });
  const [speakOut, readAloud] = doc.querySelectorAll("[data-switch]");
  await readAloud.click();
  assert.equal(readAloud.getAttribute("aria-checked"), "false");
  assert.equal(modelsReady.mock.calls.at(-1).arguments[0].withVoice, true);
  await speakOut.click();
  assert.equal(modelsReady.mock.calls.at(-1).arguments[0].withVoice, false, "captions only need no voice");
  assert.deepEqual(api.local[SETTINGS_KEY], { ...SETTINGS, speakOut: false, readAloud: false });

  const field = doc.querySelector('[data-language="theirLanguage"]');
  const [button] = field.children;
  await button.click();
  assert.equal(button.getAttribute("aria-expanded"), "true");
  const search = Node.focused;
  assert.equal(search.getAttribute("role"), "combobox");
  search.value = "alm";
  search.fire("input");
  assert.equal(search.fire("keydown", { key: "Enter" }), true);
  await settle();
  assert.equal(api.local[SETTINGS_KEY].theirLanguage, "de");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(Node.focused, button, "the focus comes back");
  assert.equal(text("lead"), word("packLead"));

  await at("swap").click();
  assert.deepEqual([api.local[SETTINGS_KEY].myLanguage, api.local[SETTINGS_KEY].theirLanguage], ["de", "tr"]);
});

test("the language list works with keys, mouse and Escape", async () => {
  const { api, doc } = await popup();
  const field = doc.querySelector('[data-language="myLanguage"]');
  const [button, panel] = field.children;
  await button.click();
  const search = Node.focused;
  const [, list, nothing] = panel.children;
  const active = () => list.children.find((item) => item.getAttribute("data-active") !== null);
  assert.equal(active().dataset.value, "tr", "the list opens at the current language");
  assert.equal(active().getAttribute("aria-selected"), "true");
  search.fire("keydown", { key: "ArrowUp" });
  assert.notEqual(active().dataset.value, "tr");
  assert.equal(search.getAttribute("aria-activedescendant"), active().id);
  assert.equal(search.fire("keydown", { key: "a" }), false, "typing is not swallowed");
  search.value = "xyz";
  search.fire("input");
  assert.equal(nothing.textContent, word("noLanguage"));
  assert.equal(list.isShown, false);
  search.fire("keydown", { key: "Enter" });
  assert.equal(panel.isShown, true, "nothing to pick");
  assert.equal(search.fire("keydown", { key: "Escape" }), true, "Escape closes the list, not the window");
  assert.equal(panel.isShown, false);

  await button.click();
  list.children.find((item) => item.dataset.value === "fr").fire("click");
  await settle();
  assert.equal(api.local[SETTINGS_KEY].myLanguage, "fr");
  await button.click();
  field.fire("focusout", { relatedTarget: doc.getElementById("settings") });
  assert.equal(panel.isShown, false, "leaving the field closes it");
});

test("a failed start explains itself and offers the reload that helps", async () => {
  const { at, api, close, text } = await popup({ answer: { ok: false, problem: "problemReload" } });
  await at("main").click();
  assert.equal(text("problem"), word("problemReload"));
  assert.equal(at("main").disabled, false);
  await at("reload").click();
  assert.deepEqual(api.tabs.reload.mock.calls[0].arguments, [7]);
  assert.equal(close.mock.calls.length, 1);

  const silent = await popup();
  silent.api.runtime.sendMessage.mock.mockImplementation(async () => { throw new Error("no worker"); });
  await silent.at("main").click();
  assert.equal(silent.text("problem"), word("problemStart"));
});

test("a problem from the last session is told once", async () => {
  const { api, text } = await popup({ stored: { [PROBLEM_KEY]: "problemModels" } });
  assert.equal(text("problem"), word("problemModels"));
  assert.equal(text("reload"), null);
  assert.equal(api.session[PROBLEM_KEY], undefined);
});

test("running: both sides appear live, and Stop is always there", async () => {
  const line = (id, channel, stage, translated = "") => ({ id, channel, stage, translated, text: `said ${id}`, source: "en", target: "tr", at: Date.now(), updatedAt: Date.now() });
  const { api, at, sent, text } = await popup({ session: SESSION, models: false });
  assert.equal(text("call-title"), "Çevriliyor");
  assert.equal(text("call-pair"), "İngilizce ⇄ Türkçe");
  assert.equal(text("lines-empty"), word("linesEmpty"));
  assert.equal(at("choices").isShown, false);
  await api.storage.session.set({ [LISTENING_KEY]: { listening: true, at: Date.now() } });
  assert.equal(at("listening").isShown, true);
  assert.equal(text("lines-empty"), null);
  await api.storage.session.set({ [LINES_KEY]: [line("a", "tab", "sent", "merhaba"), line("b", "mic", "translating")] });
  assert.deepEqual(at("lines").children.map((item) => item.dataset.side), ["me", "them"]);
  assert.match(at("lines").textContent, /merhaba/);
  await at("stop").click();
  assert.deepEqual(sent(), [{ type: "stop-session" }]);
  await api.storage.session.remove(SESSION_KEY);
  assert.equal(at("call").isShown, false);
});

test("running: muted, a missing microphone and a call in another tab are explained", async () => {
  const { api, at } = await popup({ session: { ...SESSION, muted: true } });
  assert.equal(at("muted").isShown, true);
  assert.equal(at("no-microphone").isShown, false);
  assert.equal(at("go-to-call").isShown, false);
  await api.storage.session.set({ [SESSION_KEY]: { ...SESSION, mic: false, tabId: 12 } });
  assert.equal(at("muted").isShown, false);
  assert.equal(at("no-microphone").isShown, true);
  await at("allow-microphone").click();
  assert.equal(api.runtime.openOptionsPage.mock.calls.length, 1);
  await at("go-to-call").click();
  assert.deepEqual(api.tabs.update.mock.calls[0].arguments, [12, { active: true }]);

  const captions = await popup({ session: { ...SESSION, speakOut: false, mic: false, muted: true } });
  assert.equal(captions.at("no-microphone").isShown, false, "nobody asked for the microphone");
  assert.equal(captions.at("muted").isShown, false);
  assert.equal(captions.text("call-pair"), "İngilizce → Türkçe");
});

test("preparing shows itself while the models load", async () => {
  const { at, text } = await popup({ session: { ...SESSION, state: "preparing" } });
  assert.equal(at("call").dataset.state, "preparing");
  assert.equal(text("call-title"), word("preparing"));
  assert.equal(text("lines-empty"), null);
  assert.equal(at("stop").isShown, true);
});

test("two quick choices are both kept", async () => {
  const { api, doc } = await popup();
  await Promise.all(["speakOut", "readAloud"].map((name) => doc.querySelector(`[data-switch=${name}]`).click()));
  assert.deepEqual(api.local[SETTINGS_KEY], { ...SETTINGS, speakOut: false, readAloud: false });
});
