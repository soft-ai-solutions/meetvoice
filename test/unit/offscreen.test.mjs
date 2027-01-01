// The offscreen document's work with a stand-in for the browser's audio.

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { pcmFromBase64 } from "../../src/audio/pcm.mjs";
import { createOffscreen } from "../../src/session/offscreen.mjs";
import { fakeTranslator, settle } from "./helpers.mjs";

const SETTINGS = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "female" };
const node = () => ({ connect() {}, port: {}, gain: { value: 1, setTargetAtTime(value) { this.value = value; } } });

class AudioContextClass {
  state = "suspended";
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: async () => undefined };
  async resume() { this.state = "running"; }
  createMediaStreamSource() { return { ...node(), disconnect() {} }; }
  createGain() { return node(); }
  createBuffer(_channels, length) { return { length, duration: length / 24000, getChannelData: () => new Float32Array(length) }; }
  createBufferSource() { return { connect() {}, start() {} }; }
}
const isTab = (constraints) => JSON.stringify(constraints).includes("chromeMediaSource");
class WorkletNode {
  port = {};
  connect() {}
}

function offscreen({ missingPacks, denyMicrophone = false, prepare = async () => ({ ok: true }), wait } = {}) {
  const sent = [];
  // What the browser hands over: { tab, mic }, each with a way to end it.
  const streams = {};
  const device = { isDenied: denyMicrophone };
  const voice = {
    prepare: mock.fn(prepare),
    transcribe: mock.fn(async (_samples, language) => `words ${language}`),
    speech: mock.fn(async () => new Int16Array([5, -5])),
  };
  const translator = fakeTranslator(missingPacks);
  const getUserMedia = mock.fn(async (constraints) => {
    if (device.isSlow) await settle(5);
    if (device.isDenied && !isTab(constraints)) throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
    const track = { stop: () => { track.isStopped = true; }, addEventListener: (_type, listener) => { track.end = listener; } };
    streams[isTab(constraints) ? "tab" : "mic"] = track;
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  });
  const createVoice = mock.fn(async () => voice);
  const work = createOffscreen({ send: (message) => sent.push(message), getUserMedia, AudioContextClass, WorkletNode, createVoice, translator, ...(wait && { wait }) });
  const attach = (settings = {}) => work.handle({ type: "attach-stream", streamId: "sid", tabId: 7, device: "webgpu", settings: { ...SETTINGS, ...settings } });
  const of = (type) => sent.filter((message) => message.type === type);
  // Loud speech and then silence, so the sentence is finished.
  const speech = [...new Array(16000).fill(6000), ...new Array(16000).fill(0)];
  return { device, streams, attach, createVoice, getUserMedia, of, sent, speech, translator, voice, handle: work.handle };
}

beforeEach(() => mock.method(console, "warn", () => {}));
afterEach(() => mock.restoreAll());

test("attach answers at once, and voice-ready comes after the models and both translations", async () => {
  let finish = null;
  const work = offscreen({ prepare: () => new Promise((resolve) => { finish = resolve; }) });
  const answer = await work.attach();
  assert.deepEqual([answer.ok, answer.mic, answer.audio], [true, true, "running"]);
  await settle();
  assert.deepEqual(work.of("voice-ready"), []);
  assert.deepEqual(await work.handle({ type: "feed", channel: "tab", samples: work.speech }), { ok: false }, "speech from before is dropped");
  finish();
  await settle();
  assert.deepEqual(work.of("voice-ready"), [{ type: "voice-ready", mic: true }]);
  assert.deepEqual(work.createVoice.mock.calls[0].arguments, ["webgpu"]);
  assert.deepEqual(work.voice.prepare.mock.calls[0].arguments[0], { withVoice: true });
  assert.equal(work.translator.create.mock.calls.length, 2);
});

test("captions only: no voice is loaded and the microphone is never opened", async () => {
  const work = offscreen();
  const answer = await work.attach({ speakOut: false, readAloud: false });
  await settle();
  assert.equal(answer.mic, false);
  assert.equal(work.getUserMedia.mock.calls.length, 1, "only the sound of the tab");
  assert.deepEqual(work.voice.prepare.mock.calls[0].arguments[0], { withVoice: false });
  assert.equal(work.translator.create.mock.calls.length, 1, "only theirs to mine");
});

test("a refused microphone is told, and their side still runs", async () => {
  const work = offscreen({ denyMicrophone: true });
  const answer = await work.attach();
  await settle();
  assert.deepEqual([answer.ok, answer.mic, answer.micError], [true, false, "NotAllowedError"]);
  assert.deepEqual(work.of("voice-ready"), [{ type: "voice-ready", mic: false }]);
});

test("a missing translation is never downloaded here, it is reported", async () => {
  const work = offscreen({ missingPacks: ["tr>en"] });
  await work.attach();
  await settle();
  assert.deepEqual(work.of("voice-failed"), [{ type: "voice-failed", problem: "problemPack" }]);
});

test("models that do not load are reported", async () => {
  for (const [error, problem] of [
    [Object.assign(new Error("evicted"), { code: "modelsMissing" }), "problemModels"],
    [new Error("no graphics memory"), "problemStart"],
  ]) {
    const work = offscreen({ prepare: async () => { throw error; } });
    await work.attach();
    await settle();
    assert.deepEqual(work.of("voice-failed"), [{ type: "voice-failed", problem }]);
  }
});

test("speech runs through recognition, translation and voice to the right side", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  assert.deepEqual(await work.handle({ type: "feed", channel: "tab", samples: work.speech }), { ok: true });
  await settle(30);
  const caption = work.of("to-meet")[0];
  assert.equal(caption.tabId, 7);
  assert.deepEqual(caption.payload, { type: "caption", text: "words en (tr)", original: "words en", language: "tr" });

  // Audio arrives in blocks: first the words, then the silence after them.
  await work.handle({ type: "feed", channel: "mic", samples: work.speech.slice(0, 16000) });
  await work.handle({ type: "feed", channel: "mic", samples: work.speech.slice(16000) });
  await settle(30);
  const outbound = work.of("to-meet").at(-1).payload;
  assert.equal(outbound.type, "enqueueOutbound");
  assert.deepEqual([...pcmFromBase64(outbound.pcm)], [5, -5]);
  assert.deepEqual(work.of("spoken-line").map(({ line }) => `${line.channel} ${line.stage}`), ["tab translating", "tab sent", "mic translating", "mic sent"]);
  assert.deepEqual(work.of("mic-activity").map(({ listening }) => listening), [true, false]);

  const count = work.voice.transcribe.mock.calls.length;
  await work.handle({ type: "mute", muted: true });
  await work.handle({ type: "feed", channel: "mic", samples: work.speech });
  await settle(30);
  assert.equal(work.voice.transcribe.mock.calls.length, count, "muted in Meet");
});

test("what I say while muted in Meet, or have half said, is never heard by the others", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  const feed = (samples) => work.handle({ type: "feed", channel: "mic", samples });
  const words = work.speech.slice(0, 16000);
  const pause = work.speech.slice(16000);
  await feed(words);
  await work.handle({ type: "mute", muted: true });
  await feed(words);
  await work.handle({ type: "mute", muted: false });
  await feed(pause);
  await settle(30);
  assert.equal(work.voice.transcribe.mock.calls.length, 0, "neither the words before the mute nor those during it");
  await feed(words);
  await feed(pause);
  await settle(30);
  assert.equal(work.voice.transcribe.mock.calls.length, 1);
});

test("muted before the session began counts too", async () => {
  const work = offscreen();
  await work.handle({ type: "mute", muted: true });
  await work.attach();
  await settle();
  await work.handle({ type: "feed", channel: "mic", samples: work.speech });
  await settle(30);
  assert.equal(work.voice.transcribe.mock.calls.length, 0);
});

test("another choice in the middle of a call counts from the next sentence on, without a new capture", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  const change = async (settings) => {
    assert.deepEqual(await work.handle({ type: "settings", settings: { ...SETTINGS, ...settings } }), { ok: true });
    await settle();
  };
  await change({ theirLanguage: "de" });
  assert.equal(work.of("voice-ready").length, 2);
  await work.handle({ type: "feed", channel: "tab", samples: work.speech });
  await settle(30);
  assert.equal(work.of("to-meet")[0].payload.original, "words de");
  assert.equal(work.getUserMedia.mock.calls.length, 2, "tab and microphone, once each");

  await change({ microphone: "headset" });
  assert.deepEqual(work.getUserMedia.mock.calls.at(-1).arguments[0].audio.deviceId, { ideal: "headset" });
  const headset = work.streams.mic;
  await change({ microphone: "headset", speakOut: false });
  assert.equal(headset.isStopped, true, "captions only: the microphone is closed");
  assert.deepEqual(work.of("voice-ready").at(-1), { type: "voice-ready", mic: false });
  await change({ microphone: "headset" });
  assert.deepEqual(work.of("voice-ready").at(-1), { type: "voice-ready", mic: true });

  // Two changes in a row: only the last one is reported.
  const count = work.of("voice-ready").length;
  await Promise.all([change({ theirLanguage: "fr" }), change({ theirLanguage: "it" })]);
  assert.equal(work.of("voice-ready").length, count + 1);
  assert.deepEqual(await offscreen().handle({ type: "settings", settings: SETTINGS }), { ok: false }, "nothing to change without a session");
});

test("an unplugged microphone gives way to another one, or the user's own voice returns", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  work.streams.mic.end();
  await settle();
  assert.equal(work.getUserMedia.mock.calls.length, 3);
  assert.deepEqual(work.of("mic-lost"), []);
  work.device.isDenied = true;
  work.streams.mic.end();
  await settle();
  assert.equal(work.of("mic-lost").length, 1);
});

test("a tab that can no longer be heard, or a chip that is gone, ends the session instead of staying silent", async () => {
  const quiet = offscreen();
  await quiet.attach();
  await settle();
  quiet.streams.tab.end();
  assert.deepEqual(quiet.of("voice-failed"), [{ type: "voice-failed", problem: "problemStopped" }]);

  const work = offscreen();
  await work.attach();
  await settle();
  const say = async () => {
    await work.handle({ type: "feed", channel: "mic", samples: work.speech });
    await settle(30);
  };
  let isBroken = true;
  work.voice.transcribe.mock.mockImplementation(async () => {
    if (isBroken) throw new Error("gpu lost");
    return "merhaba";
  });
  await say();
  await say();
  isBroken = false;
  await say();
  isBroken = true;
  await say();
  await say();
  assert.deepEqual(work.of("voice-failed"), [], "a sentence that worked starts the count again");
  await say();
  assert.deepEqual(work.of("voice-failed"), [{ type: "voice-failed", problem: "problemStopped" }]);
});

test("my translated words wait until the earlier ones have been heard", async () => {
  const waited = [];
  const work = offscreen({ wait: async (ms) => void waited.push(ms) });
  work.voice.speech.mock.mockImplementation(async () => new Int16Array(24000 * 10).fill(5));
  await work.attach();
  await settle();
  for (let i = 0; i < 2; i += 1) {
    await work.handle({ type: "feed", channel: "mic", samples: work.speech });
    await settle(40);
  }
  assert.equal(waited.length, 1);
  assert.ok(waited[0] > 3000 && waited[0] <= 4000, String(waited[0]));
  assert.equal(work.voice.speech.mock.calls[1].arguments[0].isHurried, true);
});

test("an error in the middle of a call is shown as a caption the worker puts into words", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  work.voice.speech.mock.mockImplementation(async () => { throw new Error("gpu lost"); });
  await work.handle({ type: "feed", channel: "mic", samples: work.speech });
  await settle(30);
  assert.deepEqual(work.of("to-meet").at(-1).payload, { type: "caption", key: "captionFailed" });
  assert.equal(work.of("spoken-line").at(-1).line.stage, "failed");
});

test("unknown messages are refused, and a mute before any session is harmless", async () => {
  const work = offscreen();
  assert.deepEqual(await work.handle({ type: "nothing" }), { ok: false });
  assert.deepEqual(await work.handle({ type: "mute", muted: true }), { ok: true });
});

test("a sentence for the old language is not sent after the change", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  let finish = null;
  work.voice.speech.mock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await work.handle({ type: "feed", channel: "mic", samples: work.speech });
  await settle(30);
  await work.handle({ type: "settings", settings: { ...SETTINGS, theirLanguage: "de" } });
  await settle();
  assert.equal(work.of("voice-ready").length, 2, "the new language is already on the line");
  finish(new Int16Array([5, -5]));
  await settle(30);
  assert.deepEqual(work.of("to-meet").filter(({ payload }) => payload.type === "enqueueOutbound"), []);
});

test("quick changes one after another leave one microphone open, or none", async () => {
  for (const [last, open] of [[{ voice: "male" }, 1], [{ speakOut: false }, 0]]) {
    const work = offscreen();
    const tracks = [];
    await work.attach({ speakOut: false });
    await settle();
    const change = (settings) => work.handle({ type: "settings", settings: { ...SETTINGS, ...settings } });
    await Promise.all([change({}), change(last)]);
    await settle();
    for (const { result } of work.getUserMedia.mock.calls.slice(1)) tracks.push(...(await result).getTracks());
    assert.equal(tracks.filter(({ isStopped }) => !isStopped).length, open);
  }
});

test("their translated caption stays when only the voice fails", async () => {
  const work = offscreen();
  await work.attach();
  await settle();
  work.voice.speech.mock.mockImplementation(async () => { throw new Error("gpu lost"); });
  await work.handle({ type: "feed", channel: "tab", samples: work.speech });
  await settle(30);
  assert.equal(work.of("to-meet").at(-1).payload.text, "words en (tr)");
});

test("a sentence on its way is still heard after a change that leaves the languages alone, unless the user mutes", async () => {
  for (const [isMuted, sent] of [[false, 1], [true, 0]]) {
    const work = offscreen();
    await work.attach();
    await settle();
    let finish = null;
    work.voice.speech.mock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await work.handle({ type: "feed", channel: "mic", samples: work.speech });
    await settle(30);
    await work.handle({ type: "settings", settings: { ...SETTINGS, readAloud: false } });
    await settle();
    if (isMuted) for (const muted of [true, false]) await work.handle({ type: "mute", muted });
    finish(new Int16Array([5, -5]));
    await settle(30);
    assert.equal(work.of("to-meet").filter(({ payload }) => payload.type === "enqueueOutbound").length, sent);
  }
});

test("a microphone that is unplugged during a change leaves one open, or none", async () => {
  for (const [last, open] of [[{ microphone: "headset" }, 1], [{ speakOut: false }, 0]]) {
    const work = offscreen();
    await work.attach();
    await settle();
    // A browser needs a moment to open a microphone.
    work.device.isSlow = true;
    work.streams.mic.end();
    await work.handle({ type: "settings", settings: { ...SETTINGS, ...last } });
    await settle(30);
    const tracks = [];
    for (const { result } of work.getUserMedia.mock.calls.slice(2)) tracks.push(...(await result).getTracks());
    assert.equal(tracks.filter(({ isStopped }) => !isStopped).length, open);
  }
});
