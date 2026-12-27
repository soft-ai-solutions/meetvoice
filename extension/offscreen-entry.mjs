// Offscreen document: connects the browser to src/session/offscreen.mjs. Nothing leaves the computer.
// Models and translations are downloaded on the setup page; here they load from the browser cache.

import * as transformers from "@huggingface/transformers";
import { createOffscreen } from "../src/session/offscreen.mjs";
import { createTranslator } from "../src/translate/engine.mjs";
import { readPack } from "../src/translate/packs.mjs";
import { createLocalVoice } from "../src/voice/local.mjs";
import { pickDevice } from "../src/voice/ready.mjs";

const { runtime } = chrome;

const offscreen = createOffscreen({
  send: (message) => {
    runtime.sendMessage(message).catch(() => {});
  },
  getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  AudioContextClass: AudioContext,
  WorkletNode: AudioWorkletNode,
  workletUrl: runtime.getURL("capture-worklet-entry.mjs"),
  // The device the models were downloaded for, so the files in the cache are the ones loaded.
  createVoice: async (device) => createLocalVoice({
    lib: transformers,
    device: device || (await pickDevice()),
    getURL: (path) => runtime.getURL(path),
  }),
  translator: createTranslator({
    // From bergamot/bergamot-translator.js, which offscreen.html loads first.
    loadBergamot: globalThis.loadBergamot,
    readEngine: async () => (await fetch(runtime.getURL("bergamot/bergamot-translator.wasm"))).arrayBuffer(),
    readPack,
  }),
});

runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Popup and service worker traffic is not for this document. Leave it unanswered.
  if (!message || message.target !== "offscreen") return undefined;
  offscreen.handle(message).then(sendResponse, (error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
  return true;
});
