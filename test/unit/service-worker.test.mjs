// Starting, watching and ending a session.

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
  callStatus, install, microphoneLost, recordLine, recordListening, relayToMeet, sessionReady, sessionStatus, settingsChanged, startSession,
  stopSession, tabChanged, voiceFailed,
} from "../../extension/service-worker.js";
import { PROBLEM_KEY, SESSION_KEY } from "../../src/session/keys.mjs";
import { LINES_KEY, LISTENING_KEY } from "../../src/session/lines.mjs";
import { SETTINGS_KEY } from "../../src/settings.mjs";
import { MODEL_CACHE, MODELS, MODELS_KEY, modelKey, voiceUrl } from "../../src/voice/models.mjs";
import { fakeChrome, read, settle } from "./helpers.mjs";

const CHOICE = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "male", microphone: "default" };
const types = (api) => api.sent.map(([, message]) => message.type);

async function running(options, { mic = true, settings = CHOICE } = {}) {
  const api = fakeChrome(options);
  api.local[SETTINGS_KEY] = settings;
  assert.equal((await startSession({ tabId: 7 }, api)).ok, true);
  await sessionReady({ mic }, api);
  return api;
}

test("the worker captures but never translates or listens itself", () => {
  const worker = read("extension/service-worker.js");
  for (const word of ["Translator", "getUserMedia", "fetch("]) assert.equal(worker.includes(word), false, word);
});

test("a start prepares first, and the user's own voice leaves the call only when the translation is ready", async () => {
  const api = fakeChrome();
  api.local[SETTINGS_KEY] = CHOICE;
  api.local[MODELS_KEY] = { device: "webgpu" };
  const started = await startSession({ tabId: 7 }, api);
  assert.equal(started.ok, true);
  assert.deepEqual(api.tabCapture.getMediaStreamId.mock.calls[0].arguments[0], { targetTabId: 7 });
  assert.deepEqual(api.offscreen.createDocument.mock.calls[0].arguments[0].reasons, ["USER_MEDIA"]);
  const attach = api.runtime.sendMessage.mock.calls[0].arguments[0];
  assert.equal(attach.target, "offscreen");
  assert.equal(attach.streamId, "sid");
  assert.equal(attach.tabId, 7);
  assert.equal(attach.device, "webgpu");
  assert.deepEqual(attach.settings, CHOICE);
  assert.deepEqual(await sessionStatus(api), { tabId: 7, state: "preparing", mic: true, muted: false, speakOut: true, readAloud: true });
  assert.equal(api.badge, "…");
  assert.equal(types(api).includes("activate"), false);

  await sessionReady({ mic: true }, api);
  assert.deepEqual(types(api), ["watch", "watch", "activate"], "watched from the first moment: a call can end while the models load");
  assert.equal((await sessionStatus(api)).state, "running");
  assert.equal(api.badge, "●");

  await stopSession(api);
  assert.equal(types(api).at(-1), "deactivate");
  assert.equal(api.documentOpen, false);
  assert.equal(api.badge, "");
  assert.deepEqual(await sessionStatus(api), { state: "idle" });
});

test("without a microphone, or when nobody should be spoken for, Meet's microphone is never touched", async () => {
  assert.deepEqual(types(await running({}, { mic: false })), ["watch", "watch"]);
  assert.deepEqual(types(await running({}, { settings: { ...CHOICE, speakOut: false } })), ["watch", "watch"]);
});

test("a start outside a call says what to do", async () => {
  for (const [url, problem] of [
    ["https://example.com/", "problemNotMeet"],
    ["https://meet.google.com.evil.example/abc-defg-hij", "problemNotMeet"],
    ["http://meet.google.com/abc-defg-hij", "problemNotMeet"],
    [undefined, "problemNotMeet"],
    ["https://meet.google.com/", "problemNoCall"],
    ["https://meet.google.com/landing", "problemNoCall"],
  ]) {
    const api = fakeChrome({ url });
    if (url === undefined) api.tabs.get = async () => ({ id: 7 });
    assert.deepEqual(await startSession({ tabId: 7 }, api), { ok: false, problem }, String(url));
    assert.equal(api.offscreen.createDocument.mock.calls.length, 0);
  }
  assert.equal((await startSession({}, fakeChrome())).problem, "problemNotMeet");
});

test("a Meet page from before the installation asks for a reload", async () => {
  for (const hello of [new Error("Could not establish connection."), undefined, null]) {
    const api = fakeChrome({ hello: hello ?? null });
    assert.deepEqual(await startSession({ tabId: 7 }, api), { ok: false, problem: "problemReload" });
    assert.equal(api.tabCapture.getMediaStreamId.mock.calls.length, 0);
  }
});

test("a start closes an older capture first, and a failed one leaves nothing behind", async () => {
  mock.method(console, "warn", () => {});
  const api = fakeChrome({ hasDocument: true, attach: { ok: false, error: "Requested device not found" } });
  assert.deepEqual(await startSession({ tabId: 7 }, api), { ok: false, problem: "problemStart" });
  assert.equal(api.offscreen.closeDocument.mock.calls.length, 2);
  assert.equal(types(api).includes("activate"), false);
  assert.deepEqual(await sessionStatus(api), { state: "idle" });
  mock.restoreAll();
});

test("two quick clicks start one session, and a popup opened meanwhile does not end it", async () => {
  const api = fakeChrome();
  const [first, second] = [startSession({ tabId: 7 }, api), startSession({ tabId: 7 }, api)];
  assert.equal(first, second);
  api.offscreen.createDocument.mock.mockImplementation(async () => {
    assert.equal((await sessionStatus(api)).state, "preparing");
    api.documentOpen = true;
  });
  await first;
  assert.equal(api.offscreen.createDocument.mock.calls.length, 1);
  assert.equal((await sessionStatus(api)).state, "preparing");
});

test("models that do not load end the session and say so once in the popup", async () => {
  const api = fakeChrome();
  await startSession({ tabId: 7 }, api);
  install(api);
  api.events.message({ type: "voice-failed", problem: "problemModels" }, {}, () => {});
  await settle();
  assert.equal(api.session[PROBLEM_KEY], "problemModels");
  assert.equal(api.session[SESSION_KEY], undefined);
  assert.equal(api.documentOpen, false);
  await startSession({ tabId: 7 }, api);
  assert.equal(api.session[PROBLEM_KEY], undefined, "a new start forgets the old problem");
});

test("a session whose work has vanished is cleaned up, so Meet gets its microphone back", async () => {
  const api = await running();
  api.documentOpen = false;
  assert.deepEqual(await sessionStatus(api), { state: "idle" });
  assert.deepEqual(api.sent.slice(-2), [[7, { type: "deactivate" }], [7, { type: "caption", text: "MeetVoice: [problemStopped]" }]], "and the call says it, too");
  assert.equal(api.session[PROBLEM_KEY], "problemStopped");
});

test("nobody has to open the popup: the page's own sign of life finds work that has vanished", async () => {
  const api = await running();
  const from = { tab: { id: 7 } };
  await callStatus({ muted: false, ended: false }, from, api);
  assert.equal(api.session[SESSION_KEY].state, "running");
  api.documentOpen = false;
  await callStatus({ muted: false, ended: false }, from, api);
  assert.equal(api.session[SESSION_KEY], undefined);
  assert.equal(api.session[PROBLEM_KEY], "problemStopped");

  // A page that missed the end of its session is told again.
  api.sent.length = 0;
  await callStatus({ muted: false, ended: false }, from, api);
  assert.deepEqual(api.sent, [[7, { type: "deactivate" }]]);
});

test("another choice in the middle of a call: the own voice is back until the new translation is ready", async () => {
  const api = await running();
  install(api);
  api.sent.length = 0;
  await api.storage.local.set({ [SETTINGS_KEY]: { ...CHOICE, theirLanguage: "de" } });
  await settle(12);
  assert.deepEqual(types(api), ["deactivate", "watch"]);
  const told = api.runtime.sendMessage.mock.calls.at(-1).arguments[0];
  assert.deepEqual([told.target, told.type, told.settings.theirLanguage], ["offscreen", "settings", "de"]);
  assert.equal(api.session[SESSION_KEY].state, "preparing");
  await sessionReady({ mic: true }, api);
  assert.equal(types(api).at(-1), "activate");

  await api.storage.local.set({ [SETTINGS_KEY]: { ...CHOICE, speakOut: false } });
  await settle(12);
  await sessionReady({ mic: false }, api);
  assert.equal(types(api).at(-1), "watch", "captions only");
  assert.equal(api.session[SESSION_KEY].speakOut, false);

  const idle = fakeChrome();
  await settingsChanged(idle);
  assert.equal(idle.runtime.sendMessage.mock.calls.length, 0, "nothing to do without a session");
});

test("without any microphone left the own voice returns and their side goes on", async () => {
  const api = await running();
  api.sent.length = 0;
  await microphoneLost(api);
  assert.deepEqual(types(api), ["deactivate", "watch"]);
  assert.deepEqual([api.session[SESSION_KEY].state, api.session[SESSION_KEY].mic], ["running", false]);
});

test("models that only seem complete are offered again on the setup page", async () => {
  const { id } = MODELS.asr.wasm;
  const urls = [`https://huggingface.co/${id}/x.onnx`, `https://huggingface.co/${MODELS.tts.wasm.id}/x.onnx`, voiceUrl("female", "wasm"), voiceUrl("male", "wasm")];
  const caches = { open: async (name) => (name === MODEL_CACHE ? { keys: async () => urls.map((url) => ({ url })) } : null) };
  const mark = { device: "wasm", asr: modelKey("asr", "wasm"), tts: modelKey("tts", "wasm") };
  const api = await running();
  api.local[MODELS_KEY] = mark;
  await voiceFailed({ problem: "problemStart" }, api, caches);
  assert.ok(api.local[MODELS_KEY], "another failure is not a reason to download again");
  await voiceFailed({ problem: "problemModels" }, api, caches);
  assert.equal(api.local[MODELS_KEY], undefined);

  // Only the voice is missing: the recognition that is there stays known.
  api.local[MODELS_KEY] = { ...mark, tts: undefined };
  await voiceFailed({ problem: "problemModels" }, api, caches);
  assert.ok(api.local[MODELS_KEY]);
});

test("muting in Meet reaches the translation, and the end of the call ends everything", async () => {
  const api = await running();
  const from = { tab: { id: 7 } };
  await callStatus({ muted: true, ended: false }, from, api);
  assert.deepEqual(api.runtime.sendMessage.mock.calls.at(-1).arguments[0], { target: "offscreen", type: "mute", muted: true });
  assert.equal(api.session[SESSION_KEY].muted, true);
  await callStatus({ muted: false, ended: true }, { tab: { id: 8 } }, api);
  assert.equal(api.session[SESSION_KEY].state, "running", "another Meet tab has no say");
  await callStatus({ muted: false, ended: true }, from, api);
  assert.equal(api.session[SESSION_KEY], undefined);
  assert.equal(types(api).at(-1), "deactivate");
});

test("a reloaded call is connected again; leaving the call or closing the tab ends the session", async () => {
  const call = { url: "https://meet.google.com/abc-defg-hij" };
  const api = await running();
  api.sent.length = 0;
  await tabChanged(7, { title: "x" }, call, api);
  await tabChanged(9, { status: "complete" }, call, api);
  assert.deepEqual(api.sent, []);
  await tabChanged(7, { status: "complete" }, call, api);
  assert.deepEqual(types(api), ["watch", "activate"]);
  await tabChanged(7, { url: "https://meet.google.com/landing" }, { url: "https://meet.google.com/landing" }, api);
  assert.equal(api.session[SESSION_KEY], undefined);

  const closed = await running();
  install(closed);
  await closed.events.removed(3);
  assert.ok(closed.session[SESSION_KEY]);
  await closed.events.removed(7);
  assert.equal(closed.session[SESSION_KEY], undefined);
});

test("captions reach only the Meet tab of this session, with words in the user's language", async () => {
  const api = await running();
  api.sent.length = 0;
  assert.equal(await relayToMeet({ tabId: 7, payload: { type: "caption", text: "hi" } }, api), true);
  await relayToMeet({ tabId: 7, payload: { type: "caption", key: "captionFailed" } }, api);
  assert.deepEqual(api.sent, [[7, { type: "caption", text: "hi" }], [7, { type: "caption", text: "[captionFailed]" }]]);
  assert.equal(await relayToMeet({ tabId: 8, payload: { type: "caption", text: "hi" } }, api), false);
  assert.equal(await relayToMeet({ tabId: 7 }, api), false);
  await stopSession(api);
  assert.equal(await relayToMeet({ tabId: 7, payload: { type: "caption", text: "late" } }, api), false);
});

test("a web page may only tell about the call; the popup gets answers", async () => {
  const api = await running();
  install(api);
  const answer = mock.fn();
  const meet = { tab: { id: 7 }, url: "https://meet.google.com/abc-defg-hij" };
  assert.equal(api.events.message({ type: "stop-session" }, meet, answer), undefined);
  assert.equal(api.events.message({ type: "to-meet", tabId: 7, payload: { type: "caption", text: "x" } }, meet, answer), undefined);
  assert.equal(api.events.message({ target: "offscreen", type: "mute" }, {}, answer), undefined);
  assert.equal(api.events.message({ type: "constructor" }, {}, answer), undefined);
  await settle();
  assert.equal(api.session[SESSION_KEY].state, "running");
  api.events.message({ type: "call-status", muted: true, ended: false }, meet, answer);
  await settle();
  assert.equal(api.session[SESSION_KEY].muted, true);
  assert.equal(answer.mock.calls.length, 0);

  // The setup page is a tab as well, but one of ours.
  assert.equal(api.events.message({ type: "session-status" }, { tab: { id: 2 }, url: "chrome-extension://id/options.html" }, answer), true);
  await settle();
  assert.equal(answer.mock.calls[0].arguments[0].state, "running");
  assert.equal(api.events.message({ type: "stop-session" }, {}, answer), true);
  await settle();
  assert.deepEqual(answer.mock.calls[1].arguments[0], { ok: true });
});

test("the setup page opens after installing, not after every update", async () => {
  const api = fakeChrome();
  install(api);
  api.events.installed({ reason: "update" });
  assert.equal(api.runtime.openOptionsPage.mock.calls.length, 0);
  api.events.installed({ reason: "install" });
  assert.equal(api.runtime.openOptionsPage.mock.calls.length, 1);
});

test("spoken lines are stored in order for the popup, and a new session starts with none", async () => {
  const api = fakeChrome();
  const line = { id: "mic-1", channel: "mic", text: "merhaba", source: "tr", target: "en" };
  // Sent close together: the second write must see the first.
  void recordLine({ ...line, stage: "translating" }, api, 1000);
  await recordLine({ ...line, stage: "sent", translated: "hello" }, api, 2500);
  await recordLine({ ...line, id: "tab-2", channel: "tab", stage: "translating" }, api, 3000);
  const lines = api.session[LINES_KEY];
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].stage, lines[0].translated, lines[0].at, lines[0].updatedAt], ["sent", "hello", 1000, 2500]);
  assert.equal(lines[1].channel, "tab");
  await startSession({ tabId: 7 }, api);
  assert.equal(api.session[LINES_KEY], undefined);
});

test("the listening flag is stored for the popup and cleared on stop", async () => {
  const api = await running();
  await recordListening(true, api, 5000);
  assert.deepEqual(api.session[LISTENING_KEY], { listening: true, at: 5000 });
  await recordListening("yes", api, 6000);
  assert.equal(api.session[LISTENING_KEY].listening, false, "only a real true counts");
  await stopSession(api);
  assert.equal(api.session[LISTENING_KEY], undefined);
});

test("someone who never changed a choice gets the languages both pages show", async () => {
  const api = fakeChrome();
  api.i18n.getUILanguage = () => "tr";
  await startSession({ tabId: 7 }, api);
  const { settings } = api.runtime.sendMessage.mock.calls[0].arguments[0];
  assert.deepEqual([settings.myLanguage, settings.theirLanguage], ["tr", "en"]);
});

test("a stop while the start is under way leaves nothing that listens", async () => {
  const api = fakeChrome();
  api.offscreen.createDocument.mock.mockImplementation(async () => {
    await stopSession(api);
    api.documentOpen = true;
  });
  await startSession({ tabId: 7 }, api);
  assert.equal(api.session[SESSION_KEY], undefined);
  assert.equal(api.documentOpen, false);
});

test("a stop that interrupts the start is not called a problem", async () => {
  const api = fakeChrome();
  api.runtime.sendMessage.mock.mockImplementation(async () => {
    await stopSession(api);
    throw new Error("The message port closed before a response was received.");
  });
  assert.equal((await startSession({ tabId: 7 }, api)).ok, true);
  assert.equal(api.session[SESSION_KEY], undefined);
});
