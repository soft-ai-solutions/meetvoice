// Settings, languages and the decisions both pages are drawn from.

import assert from "node:assert/strict";
import { test } from "node:test";

import { LANGUAGES, languageList, languageName, languageOf } from "../../src/languages.mjs";
import { SETTINGS_KEY, loadSettings, neededPacks, normalizeSettings, saveSettings } from "../../src/settings.mjs";
import { isCallUrl, isMeetUrl } from "../../src/session/meet.mjs";
import { chooseLanguage, isSupported, missingModelMegabytes, popupView, setupJobs } from "../../src/ui/state.mjs";
import { matching } from "../../src/ui/picker.mjs";
import { fakeChrome } from "./helpers.mjs";

const TURKISH = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "female", microphone: "default" };

test("first settings follow the language of the browser, and a call never starts with one language twice", () => {
  assert.deepEqual(normalizeSettings(undefined, "tr-TR"), TURKISH);
  assert.equal(normalizeSettings(undefined, "en-GB").theirLanguage, "es");
  assert.equal(normalizeSettings(undefined, "zh-CN").myLanguage, "en", "a language MeetVoice does not speak");
  assert.deepEqual(normalizeSettings({ ...TURKISH, voice: "__proto__", theirLanguage: "xx", speakOut: false }), { ...TURKISH, speakOut: false });
});

test("settings are kept on this computer only", async () => {
  const api = fakeChrome();
  await saveSettings(api.storage.local, { ...TURKISH, voice: "male", extra: "x" });
  assert.deepEqual(api.local, { [SETTINGS_KEY]: { ...TURKISH, voice: "male" } });
  assert.equal((await loadSettings(api.storage.local)).voice, "male");
  assert.equal(api.storage.sync, undefined);
});

test("one translation when only they are translated, two when I am spoken for", () => {
  assert.deepEqual(neededPacks({ ...TURKISH, speakOut: false }), [{ sourceLanguage: "en", targetLanguage: "tr" }]);
  assert.deepEqual(neededPacks(TURKISH), [{ sourceLanguage: "en", targetLanguage: "tr" }, { sourceLanguage: "tr", targetLanguage: "en" }]);
});

test("languages are named for the reader, in the reader's order", () => {
  assert.equal(LANGUAGES.length, 29);
  assert.equal(languageName("de", "tr"), "Almanca");
  const list = languageList("tr");
  assert.equal(list.length, 29);
  assert.equal(list.find(({ value }) => value === "ja").own, "日本語");
  assert.deepEqual(list.map(({ label }) => label), list.map(({ label }) => label).sort(new Intl.Collator("tr").compare));
  assert.equal(languageOf("pt-BR"), "pt");
  assert.equal(languageOf("zh-CN"), null);
  assert.equal(languageOf("constructor"), null);
});

test("a search finds the reader's name, the own name and the code, without accents", () => {
  const list = languageList("tr");
  const found = (query) => matching(list, query).map(({ value }) => value);
  assert.equal(found("").length, 29);
  assert.equal(found("alm")[0], "de");
  assert.equal(found("deutsch")[0], "de");
  assert.equal(found("ispanyolca")[0], "es", "dotted capital İ");
  assert.equal(found("turk")[0], "tr");
  assert.equal(found("fransizca")[0], "fr", "dotless ı typed as i");
  assert.equal(found("FRANSIZCA")[0], "fr", "capitals");
  const polish = languageList("pl");
  assert.equal(matching(polish, "wloski")[0].value, "it", "ł typed as l");
  assert.equal(found("日本")[0], "ja");
  assert.equal(found(" fr ")[0], "fr");
  assert.deepEqual(found("klingon"), []);
});

test("Meet pages: which are Meet, which are a call", () => {
  for (const url of ["https://meet.google.com/abc-defg-hij", "https://meet.google.com/abc-defg-hij?authuser=1", "https://meet.google.com/lookup/team"]) {
    assert.equal(isCallUrl(url), true, url);
  }
  for (const url of ["https://meet.google.com", "https://meet.google.com/", "https://meet.google.com/landing", "https://meet.google.com/new"]) {
    assert.equal(isMeetUrl(url), true, url);
    assert.equal(isCallUrl(url), false, url);
  }
  for (const url of ["http://meet.google.com/abc", "https://meet.google.com.evil.example/abc", "https://example.com/meet.google.com/", "", undefined]) {
    assert.equal(isMeetUrl(url), false, String(url));
    assert.equal(isCallUrl(url), false, String(url));
  }
});

test("the popup shows one thing at a time", () => {
  const call = { url: "https://meet.google.com/abc-defg-hij" };
  const all = { supported: true, models: true, packs: true, tab: call, session: null };
  assert.equal(popupView(all), "ready");
  assert.equal(popupView({ ...all, tab: { url: "https://meet.google.com/" } }), "joinCall");
  assert.equal(popupView({ ...all, tab: { url: "https://example.com/" } }), "openMeet");
  assert.equal(popupView({ ...all, tab: null }), "openMeet");
  assert.equal(popupView({ ...all, models: false }), "setup");
  assert.equal(popupView({ ...all, packs: false }), "setup");
  assert.equal(popupView({ ...all, supported: false, packs: false }), "unsupported");
  assert.equal(popupView({ ...all, supported: false, session: { state: "running" } }), "running", "a session can always be stopped");
  assert.equal(popupView({ ...all, session: { state: "preparing" } }), "preparing");
});

test("a browser without tab capture or offscreen documents is told apart", () => {
  const api = fakeChrome();
  assert.equal(isSupported(api), true);
  assert.equal(isSupported({ ...api, tabCapture: undefined }), false);
  assert.equal(isSupported({ ...api, offscreen: undefined }), false);
});

test("the setup asks for what is missing and nothing else", () => {
  const idle = () => false;
  const all = { settings: TURKISH, modelMegabytes: 764, packMegabytes: 44, mic: "prompt", isWorking: idle };
  assert.deepEqual(setupJobs(all), ["models", "translation", "microphone"]);
  assert.deepEqual(setupJobs({ ...all, isWorking: (name) => name === "models" }), ["translation", "microphone"], "work under way is not started twice");
  assert.deepEqual(setupJobs({ ...all, modelMegabytes: 0, packMegabytes: 0, mic: "granted" }), []);
  assert.deepEqual(setupJobs({ ...all, modelMegabytes: 0, packMegabytes: 0, settings: { ...TURKISH, speakOut: false } }), [], "no microphone without a reason");
  assert.deepEqual(setupJobs({ ...all, modelMegabytes: 0, mic: "granted" }), ["translation"], "another language later");
});

test("the size counts only what is still missing", () => {
  const all = { settings: TURKISH, device: "webgpu", hasEars: false, hasVoice: false };
  assert.equal(missingModelMegabytes(all), 764);
  assert.equal(missingModelMegabytes({ ...all, hasEars: true }), 200);
  assert.equal(missingModelMegabytes({ ...all, hasEars: true, hasVoice: true }), 0);
  assert.equal(missingModelMegabytes({ ...all, settings: { ...TURKISH, speakOut: false, readAloud: false } }), 564);
});

test("choosing the other side's language swaps the two", () => {
  assert.deepEqual(chooseLanguage(TURKISH, "myLanguage", "de"), { ...TURKISH, myLanguage: "de" });
  assert.deepEqual(chooseLanguage(TURKISH, "myLanguage", "en"), { ...TURKISH, myLanguage: "en", theirLanguage: "tr" });
  assert.deepEqual(chooseLanguage(TURKISH, "theirLanguage", "tr"), { ...TURKISH, myLanguage: "en", theirLanguage: "tr" });
});
