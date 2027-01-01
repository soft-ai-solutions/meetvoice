import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { schedulePcm24 } from "../../src/audio/play.mjs";
import { createChannelPumps, microphoneConstraints, openMicrophone, openTab } from "../../src/session/capture.mjs";
import { read } from "./helpers.mjs";

test("48 kHz speech plus 0.6 s of silence becomes one final 16 kHz segment, with mic activity", async () => {
  const heard = [];
  const activity = [];
  const pumps = createChannelPumps({
    onTab: async (utterance, meta) => {
      heard.push([utterance.length, meta.final]);
    },
    onMic: async () => {},
    onMicActivity: (value) => activity.push(value),
  });
  await pumps.tab.push(new Int16Array(48000 * 0.5).fill(4000));
  assert.equal(heard.length, 0);
  await pumps.tab.push(new Int16Array(48000 * 0.62));
  // Half a second of speech, 300 ms of the silence after it, and the filter's edge.
  assert.equal(heard.length, 1);
  assert.ok(Math.abs(heard[0][0] - 16000 * 0.8) <= 320, String(heard[0][0]));
  assert.equal(heard[0][1], true);

  await pumps.mic.push(new Int16Array(48000 * 0.5).fill(4000));
  await pumps.mic.push(new Int16Array(48000 * 0.62));
  assert.deepEqual(activity, [true, false]);
});

test("translated 24 kHz pcm is scheduled at 48 kHz", () => {
  const started = [];
  const ctx = {
    destination: { id: "out" },
    createBuffer(_channels, length, rate) {
      return {
        length,
        rate,
        data: new Float32Array(length),
        getChannelData() {
          return this.data;
        },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect(dest) {
          this.dest = dest;
        },
        start() {
          started.push(this);
        },
      };
    },
  };
  const buffer = schedulePcm24(ctx, new Int16Array([16000, -16000]));
  assert.equal(buffer.length, 4);
  assert.equal(buffer.rate, 48000);
  assert.equal(started.length, 1);
  assert.equal(started[0].dest, ctx.destination);
  assert.ok(Math.abs(buffer.getChannelData()[0] - 16000 / 32768) < 0.0001);
});

/** The browser's audio: who is connected to whom, the blocks of the worklet, and streams that can end. */
function audio() {
  const connections = [];
  const ports = [];
  const link = (name, more = {}) => ({ ...more, connect: (to) => connections.push([name, to]), disconnect: () => connections.push([name, null]) });
  class WorkletNode {
    port = {};
    constructor() { ports.push(this.port); }
  }
  const volume = link("volume", { gain: { value: 0 } });
  const audioContext = {
    destination: { id: "speakers" },
    audioWorklet: { addModule: async () => {} },
    createGain: () => volume,
    createMediaStreamSource: () => link("source"),
  };
  const track = { stop: () => { track.isStopped = true; }, addEventListener: (type, listener) => { track[type] = listener; } };
  const asked = [];
  const getUserMedia = async (constraints) => {
    asked.push(constraints);
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  };
  return { asked, audioContext, connections, getUserMedia, ports, track, volume, WorkletNode };
}

test("tab capture stays audible, is read block by block, and tells when it ends", async () => {
  const { asked, audioContext, connections, getUserMedia, ports, track, volume, WorkletNode } = audio();
  const blocks = [];
  let hasEnded = false;
  const opened = await openTab("stream-1", {
    getUserMedia, audioContext, WorkletNode, workletUrl: "capture-worklet-entry.mjs",
    onBlock: (pcm) => blocks.push(pcm),
    onEnded: () => { hasEnded = true; },
  });
  assert.equal(asked[0].audio.mandatory.chromeMediaSource, "tab");
  assert.equal(asked[0].audio.mandatory.chromeMediaSourceId, "stream-1");
  assert.equal(opened.volume, volume);
  assert.equal(connections[2][0], "source", "the sound is read straight from the call, not after the volume");
  assert.equal(volume.gain.value, 1);
  assert.deepEqual(connections.slice(0, 2), [["volume", audioContext.destination], ["source", volume]]);
  ports[0].onmessage({ data: { type: "pcm", pcm: new Int16Array([8, 9]) } });
  ports[0].onmessage({ data: { type: "other" } });
  assert.deepEqual(blocks.map((pcm) => [...pcm]), [[8, 9]]);
  track.ended();
  assert.equal(hasEnded, true);
});

test("the chosen microphone is asked for, and another one may take its place when it is not connected", async () => {
  assert.equal("deviceId" in microphoneConstraints().audio, false);
  assert.deepEqual(microphoneConstraints("headset").audio.deviceId, { ideal: "headset" });
  const { asked, connections, track, ...rest } = audio();
  const microphone = await openMicrophone("headset", { ...rest, onBlock() {}, onEnded() {} });
  assert.deepEqual(asked[0].audio.deviceId, { ideal: "headset" });
  assert.equal(asked[0].audio.echoCancellation, true);
  microphone.close();
  assert.equal(track.isStopped, true);
  assert.deepEqual(connections.at(-1), ["source", null]);
});

test("the worklet hears both sides of a stereo sound", () => {
  let Processor = null;
  const blocks = [];
  vm.runInNewContext(read("extension/capture-worklet-entry.mjs"), {
    AudioWorkletProcessor: class { port = { postMessage: (block) => blocks.push(block) }; },
    registerProcessor: (_name, made) => { Processor = made; },
  });
  new Processor().process([[new Float32Array(128), new Float32Array(128).fill(0.5)]]);
  assert.equal(blocks[0].pcm[0], Math.round(0.25 * 32767));
});
