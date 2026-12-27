import assert from "node:assert/strict";
import test from "node:test";

import { createPlaybackGraph } from "../../src/playback/graph.mjs";

test("captured tab stays audible and ducks while translation plays", () => {
  const graph = createPlaybackGraph();
  const { originalGain, destination, headphone, outboundQueue } = graph;
  const capturedStream = {
    id: "tab",
    samples: new Int16Array([1600, -800, 400]),
  };

  graph.connectTab(capturedStream);
  assert.equal(originalGain.source.stream, capturedStream);
  assert.equal(originalGain.connectedTo, destination);
  assert.equal(originalGain.gain.value, 1);
  assert.ok(destination.peak > 0);

  graph.playIncomingPcm(new Int16Array([3000, -1200]));
  assert.ok(headphone.peak > 0);
  assert.equal(originalGain.gain.value, 0.2);

  graph.setTranslationOn(false);
  assert.equal(originalGain.gain.value, 1);
  graph.playIncomingPcm(new Int16Array([3000, -1200]));
  assert.equal(originalGain.gain.value, 1);
  assert.equal(originalGain.connectedTo, destination);
  assert.equal(originalGain.source.stream, capturedStream);

  graph.enqueueOutbound(new Int16Array([50, 60]));
  assert.equal(outboundQueue.length, 0);
});

test("mute disables the outbound track and clears its queue", () => {
  const graph = createPlaybackGraph();
  graph.setTranslationOn(true);
  graph.enqueueOutbound(new Int16Array([50, 60]));
  assert.equal(graph.outboundQueue.length, 1);
  graph.setMuted(true);
  assert.equal(graph.track.enabled, false);
  assert.equal(graph.outboundQueue.length, 0);
});
