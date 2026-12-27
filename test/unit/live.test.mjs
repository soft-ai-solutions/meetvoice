// The two directions of a call.

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { createLiveSession, directionsFor } from "../../src/session/live.mjs";

const SETTINGS = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "female" };

function live({ settings = {}, said = "hello", translated = "merhaba", pcm = new Int16Array([100, -250, 30]), speech, waits = { read: 0, line: 0 }, whileResting = () => {} } = {}) {
  const steps = [];
  const parts = {
    transcribe: mock.fn(async () => said),
    translate: mock.fn(async () => translated),
    speech: mock.fn(speech ?? (async () => {
      steps.push("voice");
      return pcm;
    })),
    // Seconds of speech that still have to be heard, on each side.
    headphone: { playIncomingPcm: mock.fn(), lag: mock.fn(() => waits.read) },
    page: {
      setCaption: mock.fn(() => steps.push("caption")),
      enqueueOutbound: mock.fn(),
      lag: mock.fn(() => waits.line),
      rest: mock.fn(async () => whileResting()),
    },
    onSpeechError: mock.fn(),
    onLine: mock.fn(),
  };
  return { ...parts, steps, pcm, session: createLiveSession({ ...parts, settings: { ...SETTINGS, ...settings } }) };
}
const args = (fn, index = 0) => fn.mock.calls[index].arguments;

test("languages come from the settings: theirs to mine, mine to theirs", () => {
  assert.deepEqual(directionsFor({ myLanguage: "de", theirLanguage: "ja" }), {
    tab: { source: "ja", target: "de" },
    mic: { source: "de", target: "ja" },
  });
});

test("their words are captioned at once, then read to me in the other voice", async () => {
  const samples = new Int16Array([10, -20, 5]);
  const { session, transcribe, translate, speech, headphone, page, pcm, steps } = live();
  await session.onPcm("tab", samples);
  assert.deepEqual(args(transcribe), [samples, "en"]);
  assert.deepEqual(args(translate)[0], { text: "hello", source: "en", target: "tr" });
  assert.deepEqual(args(page.setCaption)[0], { text: "merhaba", original: "hello", language: "tr" });
  assert.deepEqual(args(speech)[0], { text: "merhaba", language: "tr", voice: "male", isHurried: false });
  assert.equal(args(headphone.playIncomingPcm)[0], pcm);
  assert.deepEqual(steps, ["caption", "voice"], "the words do not wait for the voice");
  assert.equal(page.enqueueOutbound.mock.calls.length, 0);
});

test("my words are spoken into the call in the voice I chose", async () => {
  const { session, translate, speech, headphone, page, pcm } = live({ said: "merhaba", translated: "hello", settings: { voice: "male" } });
  await session.onPcm("mic", new Int16Array([3, 1]));
  assert.deepEqual(args(translate)[0], { text: "merhaba", source: "tr", target: "en" });
  assert.deepEqual(args(speech)[0], { text: "hello", language: "en", voice: "male", isHurried: false });
  assert.equal(args(page.enqueueOutbound)[0], pcm);
  assert.equal(headphone.playIncomingPcm.mock.calls.length, 0);
  assert.equal(page.setCaption.mock.calls.length, 0);
});

test("captions only: nothing is read aloud and no voice is made", async () => {
  const { session, speech, headphone, page } = live({ settings: { readAloud: false } });
  await session.onPcm("tab", new Int16Array([2, -2]));
  assert.equal(page.setCaption.mock.calls.length, 1);
  assert.equal(speech.mock.calls.length, 0);
  assert.equal(headphone.playIncomingPcm.mock.calls.length, 0);
});

test("when nobody should be spoken for, my words are not even recognised", async () => {
  const { session, transcribe, page } = live({ settings: { speakOut: false } });
  await session.onPcm("mic", new Int16Array([1, -1]));
  assert.equal(transcribe.mock.calls.length, 0);
  assert.equal(page.enqueueOutbound.mock.calls.length, 0);
});

test("muted in Meet stops my words, not theirs", async () => {
  const { session, transcribe, page, headphone } = live();
  session.setMuted(true);
  await session.onPcm("mic", new Int16Array([1, -4]));
  assert.equal(transcribe.mock.calls.length, 0);
  await session.onPcm("tab", new Int16Array([6, -2]));
  assert.equal(headphone.playIncomingPcm.mock.calls.length, 1);
  assert.equal(page.setCaption.mock.calls.length, 1);
  session.setMuted(false);
  await session.onPcm("mic", new Int16Array([1, -4]));
  assert.equal(page.enqueueOutbound.mock.calls.length, 1);
});

test("when the voice falls behind it speaks faster, then reading gives way to the captions", async () => {
  const sample = new Int16Array([1, -1]);
  const slow = live({ waits: { read: 4, line: 4 } });
  await slow.session.onPcm("tab", sample);
  await slow.session.onPcm("mic", sample);
  assert.deepEqual(slow.speech.mock.calls.map(({ arguments: [{ isHurried }] }) => isHurried), [true, true]);
  assert.equal(slow.page.rest.mock.calls.length, 0);

  const late = live({ waits: { read: 9, line: 0 } });
  await late.session.onPcm("tab", sample);
  assert.equal(late.page.setCaption.mock.calls.length, 1);
  assert.equal(late.speech.mock.calls.length, 0);
});

test("my words wait for their turn, and a mute while they wait keeps them from being sent", async () => {
  const sample = new Int16Array([1, -1]);
  const patient = live({ waits: { read: 0, line: 10 } });
  await patient.session.onPcm("mic", sample);
  assert.deepEqual(args(patient.page.rest), [4]);
  assert.equal(patient.page.enqueueOutbound.mock.calls.length, 1);

  const muted = live({
    waits: { read: 0, line: 10 },
    whileResting() {
      muted.session.setMuted(true);
      muted.session.setMuted(false);
    },
  });
  await muted.session.onPcm("mic", sample);
  assert.equal(muted.page.enqueueOutbound.mock.calls.length, 0);
  assert.equal(args(muted.onLine, 1)[0].stage, "failed");
});

test("a failed voice sends nothing into the call, keeps the caption and tells the popup", async () => {
  const { session, page, headphone, onSpeechError, onLine } = live({ speech: async () => ({ code: "failed" }) });
  await session.onPcm("mic", new Int16Array([1]));
  assert.equal(page.enqueueOutbound.mock.calls.length, 0);
  assert.equal(args(onLine, 1)[0].stage, "failed");
  await session.onPcm("tab", new Int16Array([1]));
  assert.equal(headphone.playIncomingPcm.mock.calls.length, 0);
  assert.equal(page.setCaption.mock.calls.length, 1);
  assert.equal(args(onLine, 3)[0].stage, "sent", "the words did arrive");
  assert.equal(onSpeechError.mock.calls.length, 2);
});

test("both sides are listed for the popup, each with its languages", async () => {
  const { session, onLine } = live();
  await session.onPcm("tab", new Int16Array([1]));
  await session.onPcm("mic", new Int16Array([1]));
  const lines = onLine.mock.calls.map(({ arguments: [line] }) => [line.channel, line.source, line.target]);
  assert.deepEqual(lines, [["tab", "en", "tr"], ["tab", "en", "tr"], ["mic", "tr", "en"], ["mic", "tr", "en"]]);
});

test("a sentence said in the language of the reader is not repeated under the caption", async () => {
  const { session, page } = live({ said: "OK", translated: "OK" });
  await session.onPcm("tab", new Int16Array([1]));
  assert.equal(args(page.setCaption)[0].original, "");
});
