// The setup page with its real HTML and English words.

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { SETTINGS_KEY } from "../../src/settings.mjs";
import { openSetup } from "../../src/ui/setup.mjs";
import { fakeChrome, page, settle, speak } from "./helpers.mjs";

const SETTINGS = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "female", microphone: "default" };
let word = null;
beforeEach(() => {
  word = speak("en");
  mock.method(console, "warn", () => {});
});
afterEach(() => mock.restoreAll());

function later() {
  const promise = {};
  promise.wait = new Promise((resolve, reject) => Object.assign(promise, { resolve, reject }));
  return promise;
}

async function setup({ has = { ears: false, voice: false }, packMegabytes = 44, mic = "prompt", prepare, download, request, estimate = { quota: 9e9, usage: 0 }, settings = SETTINGS } = {}) {
  const api = fakeChrome();
  api.local[SETTINGS_KEY] = settings;
  const doc = page("extension/options.html");
  const state = { ...has, packMegabytes, mic, microphones: [{ value: "default", label: "Default - Built-in" }, { value: "h1", label: "Headset" }].map((one) => ({ ...one, own: one.label })) };
  const models = {
    device: async () => "webgpu",
    ready: async ({ withVoice }) => ({ ok: state.ears && (!withVoice || state.voice) }),
    prepare: mock.fn(prepare ?? (async ({ withVoice, onProgress }) => {
      onProgress(0.5);
      state.ears = true;
      state.voice ||= withVoice;
    })),
  };
  const packs = {
    missing: async () => state.packMegabytes,
    download: mock.fn(download ?? (async () => { state.packMegabytes = 0; })),
  };
  let changed = null;
  const microphone = {
    state: async () => state.mic,
    request: mock.fn(request ?? (async () => { state.mic = "granted"; })),
    list: async () => (state.mic === "granted" ? state.microphones : []),
    onChange: (listener) => { changed = listener; },
  };
  const disk = { estimate: async () => estimate, persist: mock.fn(async () => true) };
  await openSetup({ doc, api, packs, models, microphone, disk });
  const at = (id) => doc.getElementById(id);
  return {
    api, at, disk, doc, microphone, models, packs, state,
    permission: () => changed(),
    part: (name) => [at(`part-${name}`).dataset.state, at(`${name}-text`).textContent],
    text: (id) => (at(id).isShown ? at(id).textContent : null),
  };
}

test("the page says what is needed and how large it is, before anything is downloaded", async () => {
  const { at, models, packs, part, text } = await setup();
  assert.equal(text("heading"), "Set up MeetVoice");
  assert.deepEqual(part("models"), ["todo", "About 764 MB, once"]);
  assert.deepEqual(part("translation"), ["todo", "About 44 MB, once"]);
  assert.deepEqual(part("microphone"), ["todo", word("microphoneAsk")]);
  assert.equal(text("main"), "Download and finish");
  assert.equal(at("ready").isShown, false);
  assert.equal(models.prepare.mock.calls.length + packs.download.mock.calls.length, 0);
});

test("one click starts everything", async () => {
  const download = later();
  const { at, disk, microphone, models, packs, part, state, text } = await setup({
    prepare: async ({ onProgress }) => {
      onProgress(0.25);
      await download.wait;
    },
  });
  at("main").fire("click");
  // The browser wants this one inside the click itself.
  assert.equal(microphone.request.mock.calls.length, 1);
  await settle();
  assert.equal(disk.persist.mock.calls.length, 2);
  assert.deepEqual(packs.download.mock.calls.map(({ arguments: [{ theirLanguage }] }) => theirLanguage), ["en"]);
  assert.deepEqual(part("translation"), ["done", "Ready"]);
  assert.deepEqual(models.prepare.mock.calls[0].arguments[0].withVoice, true);
  assert.deepEqual(part("models"), ["working", "Downloading: 25%"]);
  assert.equal(at("models-progress").getAttribute("aria-valuenow"), "25");
  assert.equal(at("models-progress").style["--done"], "25%");
  assert.deepEqual(part("microphone"), ["done", "Ready"]);
  assert.equal(at("choices").inert, true, "the choices rest during a download");
  assert.equal(text("keep-open"), word("keepOpen"));
  assert.equal(text("main"), null, "nothing starts twice");

  Object.assign(state, { ears: true, voice: true });
  download.resolve();
  await settle();
  assert.equal(at("choices").inert, false);
  assert.equal(text("keep-open"), null);
  assert.equal(text("heading"), "MeetVoice settings");
  assert.equal(at("ready").isShown, true);
  assert.equal(text("shortcut"), "Shortcut: Alt+Shift+M");
});

test("another language later needs the translation only, and a stopped download can be tried again", async () => {
  let isDown = true;
  const world = await setup({
    has: { ears: true, voice: true },
    mic: "granted",
    download: async (_settings, onProgress) => {
      onProgress(0.4);
      if (isDown) throw new Error("network");
      world.state.packMegabytes = 0;
    },
  });
  assert.equal(world.text("main"), "Download the translation");
  await world.at("main").click();
  assert.deepEqual(world.part("translation"), ["problem", word("downloadFailed")]);
  isDown = false;
  await world.at("main").click();
  assert.deepEqual(world.part("translation"), ["done", "Ready"]);
  assert.equal(world.models.prepare.mock.calls.length, 0);
  assert.equal(world.at("ready").isShown, true);
});

test("a stopped download says so and can be tried again", async () => {
  let isDown = true;
  const world = await setup({
    packMegabytes: 0,
    mic: "granted",
    prepare: async () => {
      if (isDown) throw new Error("network");
      Object.assign(world.state, { ears: true, voice: true });
    },
  });
  await world.at("main").click();
  assert.deepEqual(world.part("models"), ["problem", word("downloadFailed")]);
  assert.equal(world.text("main"), "Download and finish");
  isDown = false;
  await world.at("main").click();
  assert.deepEqual(world.part("models"), ["done", "Ready"]);
  assert.equal(world.at("ready").isShown, true);
});

test("a full disk is noticed before the download starts", async () => {
  const { at, models, packs, part } = await setup({ estimate: { quota: 5e8, usage: 1e8 }, mic: "granted" });
  await at("main").click();
  assert.equal(models.prepare.mock.calls.length + packs.download.mock.calls.length, 0);
  assert.deepEqual(part("models"), ["problem", "There is not enough free space. MeetVoice needs about 808 MB."]);
});

test("a blocked or missing microphone is explained, and a later permission is noticed", async () => {
  for (const [name, problem] of [["NotAllowedError", "microphoneBlocked"], ["NotFoundError", "microphoneNone"]]) {
    const { at, part, permission, state, text } = await setup({
      has: { ears: true, voice: true },
      packMegabytes: 0,
      request: async () => { throw Object.assign(new Error("no"), { name }); },
    });
    assert.equal(text("main"), "Allow the microphone");
    await at("main").click();
    assert.deepEqual(part("microphone"), ["problem", word(problem)]);
    state.mic = "granted";
    await permission();
    assert.deepEqual(part("microphone"), ["done", "Ready"]);
    assert.equal(at("ready").isShown, true);
  }
});

test("captions only: no microphone, no voice, a smaller download", async () => {
  const { api, at, doc, models, part, text } = await setup();
  for (const node of doc.querySelectorAll("[data-switch]")) await node.click();
  assert.equal(api.local[SETTINGS_KEY].speakOut, false);
  assert.equal(at("part-microphone").isShown, false);
  assert.equal(at("voice").isShown, false);
  assert.deepEqual(part("models"), ["todo", "About 564 MB, once"]);
  await at("main").click();
  assert.equal(models.prepare.mock.calls[0].arguments[0].withVoice, false);
  assert.equal(at("ready").isShown, true);
  // Asking for the voice later needs the voice only.
  await doc.querySelectorAll("[data-switch]")[1].click();
  assert.deepEqual(part("models"), ["todo", "About 200 MB, once"]);
  assert.equal(text("main"), "Download and finish");
});

test("the voice is chosen with a click or the arrow keys", async () => {
  const { api, doc } = await setup();
  const [woman, man] = doc.querySelectorAll("[data-voice]");
  assert.deepEqual([woman.tabIndex, man.tabIndex], [0, -1]);
  assert.equal(woman.fire("keydown", { key: "ArrowRight" }), true);
  await settle();
  assert.equal(api.local[SETTINGS_KEY].voice, "male");
  assert.deepEqual([woman.getAttribute("aria-checked"), man.getAttribute("aria-checked")], ["false", "true"]);
  await woman.click();
  assert.equal(api.local[SETTINGS_KEY].voice, "female");
  assert.equal(woman.fire("keydown", { key: "Tab" }), false);
});

test("the microphone MeetVoice hears is shown once the browser tells its name, and another one can be chosen", async () => {
  const { api, at, doc, permission, state } = await setup({ has: { ears: true, voice: true }, packMegabytes: 0 });
  const field = at("microphone-field");
  assert.equal(field.isShown, false, "no names before the permission");
  state.mic = "granted";
  await permission();
  await settle();
  const shown = () => field.querySelector("[data-part=value]").textContent;
  assert.equal(field.isShown, true);
  assert.equal(shown(), "Default - Built-in");
  await field.querySelector("[data-part=button]").click();
  const names = () => field.querySelectorAll("[role=option]").map((item) => item.textContent);
  assert.deepEqual(names(), ["Default - Built-in", "Headset"]);
  field.querySelector("[data-value=h1]").fire("click");
  await settle();
  assert.equal(shown(), "Headset");
  assert.equal(api.local[SETTINGS_KEY].microphone, "h1");

  // Unplugged: the browser takes its default one, and the choice is kept for the next time.
  state.microphones = state.microphones.slice(0, 1);
  await permission();
  await settle();
  assert.equal(shown(), "Default - Built-in");
  assert.equal(api.local[SETTINGS_KEY].microphone, "h1");
  assert.ok(doc.getElementById("voice").contains(field), "it belongs to being spoken for");
});

test("a browser that cannot do it sees one sentence and no controls", async () => {
  const doc = page("extension/options.html");
  await openSetup({ doc, api: { ...fakeChrome(), offscreen: undefined } });
  assert.equal(doc.getElementById("intro").textContent, word("unsupported"));
  assert.equal(doc.getElementById("setup").isShown, false);
});

test("a choice made in the small window is not undone by this page", async () => {
  const { api, doc } = await setup({ has: { ears: true, voice: true }, packMegabytes: 0, mic: "granted" });
  await api.storage.local.set({ [SETTINGS_KEY]: { ...SETTINGS, theirLanguage: "de" } });
  await settle();
  await doc.querySelector("[data-voice=male]").click();
  assert.deepEqual(api.local[SETTINGS_KEY], { ...SETTINGS, theirLanguage: "de", voice: "male" });
});

test("a disk that gets full during the download is called by its name", async () => {
  const { at, part } = await setup({
    has: { ears: true, voice: true },
    mic: "granted",
    download: async () => { throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); },
  });
  await at("main").click();
  assert.deepEqual(part("translation"), ["problem", word("noSpace", 44)]);
});
