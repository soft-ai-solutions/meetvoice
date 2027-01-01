// The isolated script between the extension and the page.

import assert from "node:assert/strict";
import vm from "node:vm";
import { mock, test } from "node:test";

import { read } from "./helpers.mjs";

function bridge({ sendMessage = mock.fn(async () => undefined) } = {}) {
  const posted = [];
  const toPage = [];
  const mine = { postMessage: (message) => toPage.push(message) };
  let listener = null;
  let beat = null;
  const window = { postMessage: (...args) => posted.push(args) };
  const sandbox = {
    window,
    MessageChannel: class {
      port1 = mine;
      port2 = "port2";
    },
    setInterval: (callback, ms) => {
      assert.equal(ms, 5000);
      beat = callback;
      return 1;
    },
    clearInterval: () => { beat = null; },
    chrome: { runtime: { sendMessage, onMessage: { addListener: (added) => { listener = added; } } } },
  };
  vm.createContext(sandbox);
  const run = () => vm.runInContext(read("extension/bridge.js"), sandbox);
  run();
  return { posted, toPage, sendMessage, run, receive: (message, answer = () => {}) => listener(message, {}, answer), fromPage: (data) => mine.onmessage({ data }), beat: () => beat && beat(), isBeating: () => Boolean(beat) };
}

test("the bridge hands the page one port, once", () => {
  const { posted, run } = bridge();
  run();
  assert.equal(posted.length, 1);
  assert.deepEqual({ ...posted[0][0] }, { source: "meetvoice", type: "port" });
  assert.deepEqual([...posted[0][2]], ["port2"]);
});

test("the bridge answers the hello itself and passes commands on", () => {
  const { receive, toPage } = bridge();
  const answer = mock.fn();
  receive({ type: "hello" }, answer);
  assert.equal(answer.mock.calls[0].arguments[0].ok, true);
  assert.deepEqual(toPage, []);
  receive({ type: "caption", text: "merhaba" });
  assert.deepEqual(toPage, [{ type: "caption", text: "merhaba" }]);
});

test("the page can tell muted and ended, and nothing else", () => {
  const { fromPage, sendMessage } = bridge();
  fromPage({ type: "start-session", tabId: 1 });
  fromPage(null);
  assert.equal(sendMessage.mock.calls.length, 0);
  fromPage({ type: "call", muted: true, ended: "yes", tabId: 3, extra: "x" });
  assert.deepEqual({ ...sendMessage.mock.calls[0].arguments[0] }, { type: "call-status", muted: true, ended: false });
});

test("while a session runs the facts are told every few seconds, so the worker notices when its work is gone", () => {
  const { beat, fromPage, isBeating, receive, sendMessage } = bridge();
  receive({ type: "watch" });
  beat();
  assert.equal(sendMessage.mock.calls.length, 0, "nothing is known yet");
  fromPage({ type: "call", muted: true, ended: false });
  beat();
  beat();
  assert.equal(sendMessage.mock.calls.length, 3);
  assert.deepEqual({ ...sendMessage.mock.calls[2].arguments[0] }, { type: "call-status", muted: true, ended: false });
  receive({ type: "deactivate" });
  assert.equal(isBeating(), false);
});

test("an extension that is updated or removed in the middle of a call gives Meet its microphone back", () => {
  let isGone = false;
  const sendMessage = mock.fn(async () => { if (isGone) throw new Error("unreachable"); });
  const { beat, fromPage, isBeating, receive, toPage } = bridge({
    sendMessage: (message) => {
      if (isGone) throw new Error("Extension context invalidated.");
      return sendMessage(message);
    },
  });
  receive({ type: "watch" });
  fromPage({ type: "call", muted: false, ended: false });
  isGone = true;
  assert.doesNotThrow(beat);
  assert.deepEqual({ ...toPage.at(-1) }, { type: "deactivate" });
  assert.equal(isBeating(), false, "and it is not asked again");
});

test("a voice that is switched on after the stop is told about until the worker answers", () => {
  const { beat, fromPage, isBeating, receive, sendMessage } = bridge();
  for (const type of ["watch", "deactivate", "activate"]) receive({ type });
  assert.equal(isBeating(), true);
  fromPage({ type: "call", muted: false, ended: false });
  beat();
  assert.equal(sendMessage.mock.calls.length, 2);
});
