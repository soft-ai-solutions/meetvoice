// The script inside Meet: which track the others hear, captions, and what it may tell.

import assert from "node:assert/strict";
import { test } from "node:test";

import { pcmToBase64 } from "../../src/audio/pcm.mjs";
import { meetWindow, read, settle } from "./helpers.mjs";

/** A page whose bridge is connected, with one call that carries the user's microphone. */
function call({ hasBeenActive, isWatched = false } = {}) {
  const page = meetWindow({ hasBeenActive });
  page.connect();
  const own = page.microphone();
  const pc = new page.window.RTCPeerConnection();
  const sender = pc.addTrack(own);
  if (isWatched) page.command({ type: "watch" });
  const speech = (seconds = 1) => page.command({ type: "enqueueOutbound", pcm: pcmToBase64(new Int16Array(24000 * seconds).fill(900)) });
  const heard = () => page.player.clips.filter((clip) => !clip.isStopped);
  return { ...page, own, pc, sender, speech, heard };
}

test("the page scripts open no connection, write text only, and leave nothing on the page's window", () => {
  for (const file of ["extension/page-hook-entry.js", "extension/bridge.js"]) {
    for (const word of ["fetch", "WebSocket", "XMLHttpRequest", "innerHTML", "eval("]) assert.equal(read(file).includes(word), false, `${file}: ${word}`);
  }
  const { window } = call();
  assert.deepEqual(Object.keys(window).filter((name) => /meetvoice/i.test(name)), []);
});

test("activate swaps the wire, sender.track stays the Meet microphone, deactivate restores it", async () => {
  const { command, microphone, own, player, sender } = call();
  command({ type: "activate" });
  assert.equal(sender.wire, player.track);
  assert.equal(sender.track, own);

  // Meet switches its microphone while translating: the wire stays ours, the new one is remembered.
  const headset = microphone("headset");
  await sender.replaceTrack(headset);
  assert.equal(sender.wire, player.track);
  assert.equal(sender.track, headset);

  command({ type: "deactivate" });
  assert.equal(sender.wire, headset);
});

test("nothing is swapped before activate, and a sender added later is swapped too", () => {
  const { command, microphone, own, pc, player, sender } = call();
  assert.equal(sender.wire, own);
  command({ type: "activate" });
  assert.equal(pc.addTransceiver(microphone("second")).sender.wire, player.track);
  assert.equal(pc.addTransceiver("video").sender.wire, null, "video is not touched");
});

test("before any click on Meet the wire waits (no suspended AudioContext); the first click wires it", () => {
  for (const gesture of ["pointerdown", "keydown"]) {
    const { command, own, player, press, sender, window } = call({ hasBeenActive: false });
    command({ type: "activate" });
    assert.equal(sender.wire, own, "Meet keeps its own track until the page is used");
    window.navigator.userActivation.hasBeenActive = true;
    press(gesture);
    assert.equal(sender.wire, player.track);
    assert.equal(player.state, "running");
  }
});

test("translated speech plays clip after clip into the call, and only while a session is active", () => {
  const { command, heard, player, speech } = call();
  speech();
  assert.equal(player.clips.length, 0, "not before activate");
  command({ type: "activate" });
  speech(2);
  speech();
  assert.deepEqual(heard().map(({ at }) => at), [0, 2]);
  assert.equal(player.clips[0].buffer.length, 96000);
  assert.ok(Math.abs(player.clips[0].buffer.getChannelData()[1] - 900 / 32768) < 1e-6);
});

test("muted in Meet, by the track or by null, stops the translation at once and keeps the rest from being sent", async () => {
  const mutes = {
    async disabled({ own }) { own.enabled = false; },
    async "taken away"({ sender }) { await sender.replaceTrack(null); },
    async removed({ pc, sender }) { pc.removeTrack(sender); },
  };
  for (const [name, mute] of Object.entries(mutes)) {
    const page = call();
    const { command, heard, own, player, sender, speech } = page;
    command({ type: "activate" });
    speech(4);
    assert.equal(heard().length, 1);
    await mute(page);
    assert.deepEqual(heard(), [], `${name}: the clip that was playing ends`);
    assert.equal(player.track.enabled, false, name);
    speech();
    assert.deepEqual(heard(), [], `${name}: nothing new is sent`);

    own.enabled = true;
    await sender.replaceTrack(own);
    speech();
    assert.equal(heard().length, 1, `${name}: speaks again after unmuting`);
    assert.equal(heard()[0].at, 0, "and does not wait for the clips that were stopped");
    assert.equal(player.track.enabled, true);
  }
});

test("a stop never puts an open microphone on the line while Meet shows muted", async () => {
  const { command, own, sender } = call();
  command({ type: "activate" });
  await sender.replaceTrack(null);
  assert.equal(sender.wire, null);
  assert.equal(sender.track, null, "Meet sees what it did");
  command({ type: "deactivate" });
  assert.equal(sender.wire, null);
  await sender.replaceTrack(own);
  assert.equal(sender.wire, own, "Meet unmutes by itself");

  // Muted before the start: the line stays empty through start and stop.
  await sender.replaceTrack(null);
  command({ type: "activate" });
  assert.equal(sender.wire, null);
  command({ type: "deactivate" });
  assert.equal(sender.wire, null);
});

test("someone who joins muted is found when Meet adds the microphone later", async () => {
  const { command, connect, microphone, player, reports, window } = meetWindow();
  connect();
  const pc = new window.RTCPeerConnection();
  const { sender } = pc.addTransceiver("audio");
  command({ type: "watch" });
  command({ type: "activate" });
  assert.deepEqual(reports, [{ type: "call", muted: true, ended: false }]);
  const own = microphone();
  await sender.replaceTrack(own);
  assert.equal(sender.wire, player.track, "not the user's own voice");
  assert.equal(sender.track, own);
  assert.deepEqual(reports.at(-1), { type: "call", muted: false, ended: false });
  pc.close();
  assert.equal(sender.track, own, "a closed connection still shows Meet its own track");
});

test("a second call on the same page is not confused by the first one", () => {
  const { command, heard, microphone, pc, reports, speech, window } = call({ isWatched: true });
  pc.close();
  const own = microphone("second");
  new window.RTCPeerConnection().addTrack(own);
  command({ type: "activate" });
  speech();
  own.enabled = false;
  assert.deepEqual(heard(), []);
  assert.deepEqual(reports.at(-1), { type: "call", muted: true, ended: false }, "the open microphone of the old call does not count");

  // A line Meet has given up does not count either.
  const next = new window.RTCPeerConnection();
  next.addTrack(microphone("given-up"));
  assert.equal(reports.at(-1).muted, false);
  next.lines[0].direction = "stopped";
  own.enabled = false;
  assert.equal(reports.at(-1).muted, true);
});

test("the sound of a shared tab stays as it is, and does not count as an open microphone", async () => {
  const { command, own, pc, reports, window } = call({ isWatched: true });
  command({ type: "activate" });
  const [sound] = (await new window.MediaDevices().getDisplayMedia({ audio: true })).getAudioTracks();
  const sender = pc.addTrack(sound);
  assert.equal(sender.wire, sound);
  own.enabled = false;
  assert.equal(reports.at(-1).muted, true);
});

test("captions show the translation with what was said, stay long enough to read, then go", () => {
  const { connect, command, caption, pass } = meetWindow();
  connect();
  command({ type: "caption", text: "merhaba <b>dünya</b>", original: "hello world", language: "tr" });
  const box = caption();
  const [words, said] = box.children;
  assert.equal(box.getAttribute("role"), "status");
  assert.equal(words.textContent, "merhaba <b>dünya</b>", "text, never markup");
  assert.equal(words.getAttribute("lang"), "tr");
  assert.equal(words.getAttribute("dir"), "auto");
  assert.equal(said.textContent, "hello world");
  assert.equal(box.style.display, "block");
  pass(6000);
  assert.equal(box.style.display, "block", "a longer sentence stays longer");
  pass(2000);
  assert.equal(box.style.display, "none");

  command({ type: "caption", text: "tek" });
  assert.equal(said.style.display, "none", "no empty second line");
  assert.equal(words.getAttribute("lang"), null);
  pass(3000);
  command({ type: "caption", text: "yeni" });
  pass(4000);
  assert.equal(box.style.display, "block", "a new sentence starts its own time");
  command({ type: "deactivate" });
  assert.equal(box.style.display, "none", "nothing is left on the page after a stop");
});

test("only the bridge's port commands the hook", () => {
  const { post, connect, command, caption, microphone, player, window } = meetWindow();
  const own = microphone();
  const sender = new window.RTCPeerConnection().addTrack(own);
  assert.equal(post({ source: "meetvoice", type: "port" }, { source: {} }), false, "another frame");
  assert.equal(post({ source: "elsewhere" }), false, "Meet's own messages pass through");
  assert.equal(connect(), true, "Meet never sees the port");
  post({ source: "meetvoice", type: "activate" });
  post({ source: "meetvoice", type: "caption", text: "fake" });
  let isTaken = false;
  const intruder = { set onmessage(_listener) { isTaken = true; } };
  post({ source: "meetvoice", type: "port" }, { ports: [intruder] });
  assert.equal(isTaken, false, "a second port is ignored");
  assert.equal(sender.wire, own);
  assert.equal(caption(), null);
  for (const type of ["constructor", "toString", undefined]) assert.doesNotThrow(() => command({ type }));
  command({ type: "activate" });
  assert.equal(sender.wire, player.track);
});

test("while a session runs the hook tells two facts: muted, and call over", () => {
  const { window, own, pc, connect, command, reports, pass } = call();
  connect();
  pass(5000);
  own.enabled = false;
  own.enabled = true;
  assert.deepEqual(reports, [], "nothing without a session");
  command({ type: "watch" });
  assert.deepEqual(reports, [{ type: "call", muted: false, ended: false }]);
  pass(5000);
  assert.equal(reports.length, 1, "only changes are told");
  own.enabled = false;
  assert.deepEqual(reports.at(-1), { type: "call", muted: true, ended: false }, "at once: the first word after unmuting must not be lost");
  command({ type: "watch" });
  assert.equal(reports.length, 3, "asked again, it tells everything once more");

  // Meet may replace its connection in the middle of a call.
  pc.close();
  pass(7000);
  const next = new window.RTCPeerConnection();
  own.enabled = true;
  next.addTrack(own);
  pass(9000);
  assert.deepEqual(reports.at(-1), { type: "call", muted: false, ended: false });
  next.close();
  pass(9000);
  assert.equal(reports.at(-1).ended, true);

  const count = reports.length;
  command({ type: "deactivate" });
  own.enabled = false;
  pass(5000);
  assert.equal(reports.length, count, "a stopped session hears nothing more");
});

test("the end of a call is noticed without a microphone, and when Meet closes it while the models load", async () => {
  const { command, connect, pass, reports, window } = meetWindow();
  connect();
  const pc = new window.RTCPeerConnection();
  pc.line(null, "audio");
  await pc.setLocalDescription();
  command({ type: "watch" });
  pc.close();
  pass(4000);
  // The models are ready: the worker asks again. That must not start the clock from the beginning.
  command({ type: "watch" });
  pass(5000);
  assert.equal(reports.at(-1).ended, true);

  // A call that was over before the session began is not the end of this one.
  const late = meetWindow();
  late.connect();
  const old = new late.window.RTCPeerConnection();
  old.addTrack(late.microphone());
  old.close();
  late.command({ type: "watch" });
  late.pass(20000);
  assert.equal(late.reports.at(-1).ended, false);
  await settle();
});

test("a sentence that is ready before the first click does not keep that click from wiring the voice", () => {
  const { command, own, player, press, sender, speech, window } = call({ hasBeenActive: false });
  command({ type: "activate" });
  speech();
  assert.equal(sender.wire, own);
  window.navigator.userActivation.hasBeenActive = true;
  press();
  assert.ok(player.track);
  assert.equal(sender.wire, player.track);
});

test("a voice that is switched on after the stop still tells about the call, so the worker can answer", () => {
  const { command, own, player, reports, sender } = call();
  command({ type: "watch" });
  command({ type: "deactivate" });
  const told = reports.length;
  command({ type: "activate" });
  assert.equal(sender.wire, player.track);
  assert.equal(reports.length, told + 1);
  command({ type: "deactivate" });
  assert.equal(sender.wire, own);
});
