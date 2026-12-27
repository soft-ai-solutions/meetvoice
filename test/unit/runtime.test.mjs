// Regression locks for the real browser: JSON messaging, playback order, cutting long speech.

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { pcmFromBase64, pcmToBase64 } from "../../src/audio/pcm.mjs";
import { createPcmPlayer } from "../../src/audio/play.mjs";
import { createVad } from "../../src/audio/vad.mjs";
import { createPlaybackGraph } from "../../src/playback/graph.mjs";
import { createPump } from "../../src/session/pump.mjs";

test("PCM survives JSON messaging as base64", () => {
  const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
  const wire = JSON.parse(JSON.stringify({ pcm: pcmToBase64(pcm) }));
  assert.deepEqual(Array.from(pcmFromBase64(wire.pcm)), Array.from(pcm));
  // A raw Int16Array does not survive: this is why base64 is used.
  assert.equal(JSON.parse(JSON.stringify({ pcm })).pcm.length, undefined);
  assert.equal(pcmFromBase64("").length, 0);
});

function fakeAudioContext() {
  const sources = [];
  return {
    currentTime: 1,
    destination: { id: "speakers" },
    sources,
    createBuffer(_channels, length) {
      const data = new Float32Array(length);
      return { length, getChannelData: () => data };
    },
    createBufferSource() {
      const source = {
        connect(dest) {
          this.dest = dest;
        },
        start(at) {
          this.at = at;
        },
      };
      sources.push(source);
      return source;
    },
  };
}

test("translated clips play one after another and the tab ducks until the last one ends", () => {
  const ctx = fakeAudioContext();
  const onBusy = mock.fn();
  const onIdle = mock.fn();
  const player = createPcmPlayer(ctx, { onBusy, onIdle });
  player.play(new Int16Array(24000));
  player.play(new Int16Array(12000));
  assert.equal(ctx.sources[0].at, 1);
  assert.equal(ctx.sources[1].at, 2);
  assert.equal(onBusy.mock.calls.length, 1);
  ctx.sources[0].onended();
  assert.equal(onIdle.mock.calls.length, 0);
  ctx.sources[1].onended();
  assert.equal(onIdle.mock.calls.length, 1);
  assert.equal(player.play(new Int16Array(0)), null);
});

test("ducking returns to full volume when translated speech ends", () => {
  const graph = createPlaybackGraph();
  graph.playIncomingPcm(new Int16Array([3000]));
  assert.equal(graph.originalGain.gain.value, 0.2);
  graph.finishIncoming();
  assert.equal(graph.originalGain.gain.value, 1);
});

test("continuous speech is cut at maxMs instead of waiting for silence", () => {
  const vad = createVad({ sampleRate: 1000, maxMs: 1000, searchMs: 200, frameMs: 20 });
  const loud = new Int16Array(500).fill(4000);
  assert.equal(vad.push(loud).length, 0);
  const out = vad.push(loud);
  assert.equal(out.length, 1);
  assert.equal(out[0].final, false);
  assert.ok(out[0].samples.length > 800 && out[0].samples.length <= 1000);
});

test("pump runs utterances in order and reports a failure without stopping", async () => {
  const seen = [];
  const errors = [];
  const pump = createPump({
    sampleRate: 16000,
    onUtterance: async (utterance) => {
      seen.push(utterance.length);
      if (seen.length === 1) throw new Error("bridge down");
    },
    onError: (error) => errors.push(error.message),
  });
  const speech = new Int16Array(16000 * 0.4).fill(4000);
  const silence = new Int16Array(16000 * 0.7);
  pump.push(speech);
  pump.push(silence);
  pump.push(speech);
  await pump.push(silence);
  assert.equal(seen.length, 2);
  assert.deepEqual(errors, ["bridge down"]);
});

const speech = (seconds) => new Int16Array(16000 * seconds).fill(4000);
const quiet = new Int16Array(16000 * 0.7);

test("a computer that is slower than the talk skips the oldest sentences instead of falling behind", async () => {
  const seen = [];
  const release = [];
  const onSkip = mock.fn();
  const pump = createPump({
    sampleRate: 16000,
    maxWaitingMs: 5000,
    onSkip,
    onUtterance: async (samples, { final }) => {
      seen.push([Math.round(samples.length / 16000), final]);
      await new Promise((resolve) => release.push(resolve));
    },
  });
  // The first sentence is being worked on. Then a two-minute talk without an answer.
  for (let i = 0; i < 40; i += 1) {
    pump.push(speech(2));
    pump.push(quiet);
  }
  assert.ok(onSkip.mock.calls.length > 30);
  for (let i = 0; i < 12; i += 1) {
    release.splice(0).forEach((resolve) => resolve());
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(seen.length <= 5, `only the newest are left: ${JSON.stringify(seen)}`);
  assert.deepEqual(seen[1], [0, true], "the card of the sentence before the gap is closed");
});

test("a reset forgets what was heard and not handed over", async () => {
  const seen = [];
  const activity = [];
  const pump = createPump({
    sampleRate: 16000,
    onActivity: (isActive) => activity.push(isActive),
    onUtterance: async (samples) => void seen.push(samples.length),
  });
  await pump.push(speech(1));
  pump.reset();
  await pump.push(quiet);
  assert.deepEqual(seen, [], "half a sentence from before the mute does not come out after it");
  assert.deepEqual(activity, [true, false]);
  await pump.push(speech(1));
  await pump.push(quiet);
  assert.equal(seen.length, 1);
});
