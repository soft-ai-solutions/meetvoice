import assert from "node:assert/strict";
import test from "node:test";

import { alignPcm16, createDownsampler, upsample24to48 } from "../../src/audio/pcm.mjs";
import { createVad } from "../../src/audio/vad.mjs";

const RATE = 16000;

function msOf(ms, value) {
  const frame = new Int16Array(Math.round((RATE * ms) / 1000));
  if (value) frame.fill(value);
  return frame;
}

test("alignPcm16 makes an odd PCM buffer even without throwing", () => {
  const odd = new Uint8Array([1, 2, 3, 4, 5]);
  const aligned = alignPcm16(odd);
  assert.equal(aligned.byteLength % 2, 0);
  assert.equal(aligned.byteLength, 4);
  assert.deepEqual([...aligned], [1, 2, 3, 4]);
  assert.equal(alignPcm16(new Uint8Array([9])).byteLength, 0);
  const even = new Uint8Array([8, 7, 6, 5]);
  assert.deepEqual([...alignPcm16(even)], [8, 7, 6, 5]);
});

const tone = (hertz, count, rate = 48000) => Int16Array.from({ length: count }, (_, i) => Math.round(10000 * Math.sin((2 * Math.PI * hertz * i) / rate)));
const loudness = (pcm) => Math.sqrt(pcm.reduce((sum, value) => sum + value * value, 0) / pcm.length);

test("48 kHz becomes 16 kHz without losing or adding a sample, whatever the size of the blocks", () => {
  const input = tone(440, 48000);
  const whole = createDownsampler()(input);
  assert.equal(whole.length, 16000);
  // The browser hands over 128 samples at a time, which is not a multiple of three.
  for (const size of [128, 100, 7]) {
    const down = createDownsampler();
    const parts = [];
    for (let at = 0; at < input.length; at += size) parts.push(...down(input.subarray(at, at + size)));
    assert.deepEqual(parts, [...whole], `blocks of ${size}`);
  }
});

test("speech keeps its loudness, and sounds that 16 kHz cannot hold do not fold back into it", () => {
  const down = (hertz) => loudness(createDownsampler()(tone(hertz, 48000)).subarray(100));
  for (const hertz of [200, 1000, 3000, 5000]) assert.ok(Math.abs(down(hertz) / loudness(tone(hertz, 48000)) - 1) < 0.05, `${hertz} Hz`);
  for (const hertz of [10000, 12000, 15000, 20000]) assert.ok(down(hertz) < 100, `${hertz} Hz: ${down(hertz)}`);
});

test("upsample24to48 keeps every sample and puts one on the line between two", () => {
  const input = Int16Array.from([10, -20, 30]);
  assert.deepEqual([...upsample24to48(input)], [10, -5, -20, 5, 30, 30]);
});

test("600 ms of silence does not emit an utterance", () => {
  const vad = createVad();
  assert.deepEqual(vad.push(msOf(600, 0)), []);
});

test("a short sentence closes after 600 ms of quiet as one final segment", () => {
  const vad = createVad();
  const said = msOf(1000, 1000);
  assert.deepEqual(vad.push(said), []);
  assert.deepEqual(vad.push(msOf(580, 0)), [], "a breath is not the end");
  const out = vad.push(msOf(40, 0));
  assert.equal(out.length, 1);
  assert.equal(out[0].final, true);
  assert.ok(out[0].samples instanceof Int16Array);
  for (let i = 0; i < said.length; i += 1) assert.equal(out[0].samples[i], said[i]);
  // Trailing quiet is trimmed to 300 ms.
  assert.equal(out[0].samples.length, said.length + msOf(300, 0).length);
  assert.equal(vad.active, false);
});

test("a click or cough shorter than 250 ms is dropped", () => {
  const vad = createVad();
  vad.push(msOf(200, 3000));
  assert.deepEqual(vad.push(msOf(700, 0)), []);
});

test("a long sentence is cut at a short pause once it is over 2.5 s, then ends with an empty final", () => {
  const vad = createVad();
  // "Merhaba arkadaşlar," a short pause before 2.5 s is not a cut.
  assert.deepEqual(vad.push(msOf(1200, 1000)), []);
  assert.deepEqual(vad.push(msOf(250, 0)), []);
  assert.deepEqual(vad.push(msOf(1500, 1000)), []);
  assert.equal(vad.active, true);
  // A 200 ms pause after 2.5 s of speech cuts the first phrase.
  const first = vad.push(msOf(220, 0));
  assert.equal(first.length, 1);
  assert.equal(first[0].final, false);
  assert.ok(first[0].samples.length >= msOf(2950, 0).length);
  // The second phrase, then silence: it is cut early (soft) and the sentence closes after 600 ms.
  assert.deepEqual(vad.push(msOf(2600, 1000)), []);
  const second = vad.push(msOf(220, 0));
  assert.equal(second.length, 1);
  assert.equal(second[0].final, false);
  const end = vad.push(msOf(700, 0));
  assert.deepEqual(end.map((segment) => [segment.samples.length, segment.final]), [[0, true]]);
});

test("speech without any pause is cut before 6 s at its quietest moment, and nothing is lost", () => {
  const vad = createVad();
  // Loud speech with a 20 ms closure inside a word at 4.6 s (quieter, but short) and a
  // 120 ms gap between words at 5.0 s (a little louder, but longer): the gap wins.
  const speech = msOf(6500, 2000);
  speech.fill(150, msOf(4600, 0).length, msOf(4620, 0).length);
  speech.fill(300, msOf(5000, 0).length, msOf(5120, 0).length);
  const out = vad.push(speech);
  assert.equal(out.length, 1);
  assert.equal(out[0].final, false);
  const cutAt = out[0].samples.length;
  assert.ok(cutAt > msOf(5000, 0).length && cutAt < msOf(5120, 0).length, `cut at ${cutAt}`);
  const rest = vad.push(msOf(700, 0));
  const total = cutAt + rest.reduce((sum, segment) => sum + segment.samples.length, 0);
  assert.ok(total >= speech.length, "the carried part is sent in the next segment");
  assert.equal(rest.at(-1).final, true);
});

test("background noise raises the threshold, and a quiet voice over silence still counts", () => {
  const noisy = createVad();
  // Steady fan noise at 400 RMS: learned within seconds, then it is no longer speech.
  const fan = () => msOf(100, 0).fill(400).map((v, k) => (k % 2 ? v : -v));
  for (let i = 0; i < 200; i += 1) noisy.push(fan());
  assert.equal(noisy.active, false);
  for (let i = 0; i < 20; i += 1) assert.deepEqual(noisy.push(fan()), []);
  assert.equal(noisy.active, false);
  // A voice over the fan is still heard.
  noisy.push(msOf(500, 3000));
  assert.equal(noisy.active, true);
  const quiet = createVad();
  quiet.push(msOf(500, 300));
  assert.equal(quiet.active, true);
});

test("energy at the default amplitude is not speech", () => {
  const vad = createVad();
  assert.deepEqual(vad.push(msOf(80, 200)), []);
  assert.deepEqual(vad.push(msOf(700, 0)), []);
});

test("steady noise after a minute of digital silence is learned as fast as at the start", () => {
  const vad = createVad();
  vad.push(new Int16Array(16000 * 60));
  const fan = () => msOf(100, 0).fill(400).map((v, k) => (k % 2 ? v : -v));
  for (let i = 0; i < 200; i += 1) vad.push(fan());
  assert.equal(vad.active, false);
});

test("a quiet voice without a gap is not taken for noise after digital silence", () => {
  const vad = createVad();
  vad.push(new Int16Array(16000));
  const voice = new Int16Array(16000 * 4).map((_, k) => (k % 2 ? 300 : -300));
  const cut = [...vad.push(voice), ...vad.push(new Int16Array(16000))];
  assert.ok(cut.reduce((sum, { samples }) => sum + samples.length, 0) >= voice.length);
});
