// End-to-end in a real Chromium-family browser with the packaged zip (the exact file users install)
// and the real on-device models: no server, no mock speech service.
// The stand-in Meet page is served at https://meet.google.com by a Playwright route. Its tab is
// captured for real, but tests are silent, so a real recorded English sentence enters where the
// captured sound arrives. Chain under test:
//   VAD -> Whisper -> Bergamot -> caption on the Meet page at once -> Supertonic 3 -> headphones.
// Setup is done like a user on the setup page: one click starts the speech models, the translation
// and the microphone question. The files come from a disk cache outside the repo (see
// model-cache.mjs), so repeated runs do not download again.
// The microphone is refused here on purpose: no test listens to this room. So the session must
// start without it and leave Meet's own microphone alone. The swap and my own words are tested by
// sending "activate" and a recorded Turkish sentence through the extension's own messages:
//   Whisper -> Bergamot -> Supertonic 3 -> Meet call track, and the popup shows the sentence and
//   its translation for at least 15 seconds.
// Chromium's --use-fake-device-for-media-stream breaks tab capture, so no fake capture device.

import '../../playwright.silent.cjs'; // silent tests: mute every browser Playwright opens (workspace rule 16)
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

import { pcmToBase64 } from "../../src/audio/pcm.mjs";
import { readZip } from "../../scripts/lib/zip.mjs";
import { routeModels } from "./model-cache.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MEET_URL = "https://meet.google.com/abc-defg-hij";
const SETTINGS_KEY = "meetvoice.settings.v1";
const WAIT = { timeout: 30000 };
const MODELS_MS = 20 * 60 * 1000;
const PACKS_MS = 5 * 60 * 1000;
const CAPTION_MS = 180000;
const HOLD_MS = 15000;

// 16 kHz mono 16-bit WAV to plain numbers (extension messaging is JSON).
function wavSamples(file) {
  const data = fs.readFileSync(path.join(here, "fixtures", file));
  let at = 12;
  while (at < data.length - 8) {
    const id = data.toString("ascii", at, at + 4);
    const size = data.readUInt32LE(at + 4);
    if (id === "data") {
      const out = [];
      for (let i = 0; i + 1 < size; i += 2) out.push(data.readInt16LE(at + 8 + i));
      return out;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}
// "Good morning, thank you for joining the meeting today."
const THEIR_SPEECH_EN = wavSamples("meeting-en.wav");
// "Merhaba, bugünkü toplantıya hoş geldiniz." (macOS Yelda voice, 16 kHz)
const MY_SPEECH_TR = wavSamples("meeting-tr.wav");
// About 17 s of continuous Turkish with only short comma pauses (one long sentence).
const MY_LONG_TR = wavSamples("meeting-tr-long.wav");
const FEED_BLOCK = 8000; // 0.5 s at 16 kHz

async function waitFor(check, problem, timeout = 10000) {
  const until = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > until) throw new Error(problem);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// A whole recording at once, into the session where the captured sound arrives. Tests make no sound
// (workspace rule 16), so nothing that the page plays can be heard by the capture.
async function feed(extPage, channel, samples) {
  const answer = await sendFromExtension(extPage, { target: "offscreen", type: "feed", channel, samples });
  assert.equal(answer.ok, true, JSON.stringify(answer));
}

// Plays a recording into the session's real mic capture path at real-time pace, then silence.
async function feedRealtime(extPage, samples) {
  const started = Date.now();
  const padded = samples.concat(new Array(16000 * 2).fill(0));
  for (let at = 0; at < padded.length; at += FEED_BLOCK) {
    await sendFromExtension(extPage, { target: "offscreen", type: "feed", channel: "mic", samples: padded.slice(at, at + FEED_BLOCK) });
    const due = started + ((at + FEED_BLOCK) / 16000) * 1000;
    const wait = due - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return { started, speechEnd: started + (samples.length / 16000) * 1000 };
}

// The packaged worklet, connected like in a session, with a sound that goes nowhere else.
async function loudestBlock(extPage) {
  return extPage.evaluate(async () => {
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.resume();
    await ctx.audioWorklet.addModule("capture-worklet-entry.mjs");
    const out = ctx.createMediaStreamDestination();
    const hum = new OscillatorNode(ctx, { frequency: 300 });
    hum.connect(new GainNode(ctx, { gain: 0.5 })).connect(out);
    hum.start();
    const reader = new AudioWorkletNode(ctx, "meetvoice-capture", { numberOfInputs: 1, numberOfOutputs: 0 });
    let loudest = 0;
    reader.port.onmessage = ({ data }) => { for (const value of data.pcm) loudest = Math.max(loudest, Math.abs(value)); };
    ctx.createMediaStreamSource(out.stream).connect(reader);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await ctx.close();
    return loudest;
  });
}

// My newest sentence in the popup.
function panelState(popup) {
  return popup.evaluate(() => {
    const item = document.querySelector('.line[data-side="me"]');
    if (!item) return { visible: false, stage: null, said: "", sent: "" };
    return {
      stage: item.dataset.stage,
      fresh: item.dataset.fresh,
      said: item.querySelector(".line-original").textContent || item.querySelector(".line-text").textContent,
      sent: item.querySelector(".line-text").textContent,
      visible: item.getBoundingClientRect().height > 0,
    };
  });
}

function extract(zipFile, dir) {
  for (const file of readZip(fs.readFileSync(zipFile))) {
    const target = path.join(dir, file.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.data);
  }
  return dir;
}

// Unpacked extension id: sha256 of the absolute path, first 32 hex digits mapped to a-p.
function extensionId(dir) {
  const hex = crypto.createHash("sha256").update(dir).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

function tone(seconds, rate, amplitude) {
  const out = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i += 1) out[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * amplitude);
  return out;
}

const partState = (setup, name) => setup.evaluate((id) => document.getElementById(id).dataset.state, `part-${name}`);

// One click starts everything.
async function setUp(setup) {
  await setup.waitForSelector("#main:not([hidden])", WAIT);
  await setup.click("#main");
  for (const [part, timeout] of [["translation", PACKS_MS], ["models", MODELS_MS]]) {
    await setup.waitForFunction((id) => document.getElementById(id).dataset.state !== "working", `part-${part}`, { timeout });
    assert.equal(await partState(setup, part), "done", await setup.textContent(`#${part}-text`));
  }
}

const MEET_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Meet stand-in</title></head>
<body>
<script>
  // Like Meet, audio starts only after the user joined (clicked): window.join() runs after that click.
  window.join = async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    // Meet's microphone: a live audio track (no capture device in this browser).
    // It hums, so the other side can tell the user's own sound from the translation and from silence.
    const micOut = ctx.createMediaStreamDestination();
    const hum = new OscillatorNode(ctx, { frequency: 300 });
    hum.connect(new GainNode(ctx, { gain: 0.05 })).connect(micOut);
    hum.start();
    const mic = micOut.stream;
    const micTrack = mic.getAudioTracks()[0];
    const pc = new RTCPeerConnection();
    const sender = pc.addTrack(micTrack, mic);
    // The other person: a real connection, and an ear at its end.
    const remote = new RTCPeerConnection();
    const heard = { now: 0, loudest: 0 };
    pc.onicecandidate = ({ candidate }) => candidate && remote.addIceCandidate(candidate);
    remote.onicecandidate = ({ candidate }) => candidate && pc.addIceCandidate(candidate);
    remote.ontrack = ({ streams: [stream] }) => {
      const element = new Audio();
      element.muted = true;
      element.srcObject = stream;
      void element.play();
      const ear = new AnalyserNode(ctx, { fftSize: 2048 });
      ctx.createMediaStreamSource(stream).connect(ear);
      const samples = new Float32Array(ear.fftSize);
      setInterval(() => {
        ear.getFloatTimeDomainData(samples);
        heard.now = samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
        heard.loudest = Math.max(heard.loudest, heard.now);
      }, 20);
    };
    await pc.setLocalDescription();
    await remote.setRemoteDescription(pc.localDescription);
    await remote.setLocalDescription();
    await pc.setRemoteDescription(remote.localDescription);
    // Everything the caption says, written down by a timer: a page behind another window draws no frames.
    const captions = [];
    setInterval(() => {
      const box = document.getElementById("meetvoice-caption");
      const [text, original] = box ? [...box.children].map((part) => part.textContent) : [];
      if (text && captions.at(-1)?.text !== text) captions.push({ text, original, shown: getComputedStyle(box).display });
    }, 100);
    window.meet = { pc, sender, micTrack, heard, captions, leave: () => { pc.close(); remote.close(); } };
    // The tab plays something, as a call does. The silent helper turns it to nothing.
    const other = new OscillatorNode(ctx, { frequency: 300 });
    other.connect(ctx.destination);
    other.start();
    return true;
  };
</script>
</body></html>`;

async function sendFromExtension(page, message) {
  return page.evaluate((msg) => chrome.runtime.sendMessage(msg), message);
}

// The session is running once the models are loaded in the offscreen document.
async function waitForState(page, state, timeout = MODELS_MS) {
  const until = Date.now() + timeout;
  let status = null;
  while (Date.now() < until) {
    status = await sendFromExtension(page, { type: "session-status" });
    if (status.state === state) return status;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the session did not become ${state}: ${JSON.stringify(status)}`);
}

export async function runExtensionE2e({ browser = { name: "chromium", channel: "chromium" }, zipFile }) {
  assert.ok(zipFile && fs.existsSync(zipFile), "package zip missing");
  // Chrome derives the id from the real path (/var is a symlink on macOS).
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `meetvoice-e2e-${browser.name}-`)));
  let context = null;
  let models = null;
  try {
    const dist = extract(zipFile, path.join(work, "extension"));
    const id = extensionId(dist);
    // Headless Chromium hands tab capture silence, so the window is real but placed off screen.
    context = await chromium.launchPersistentContext(path.join(work, "profile"), {
      headless: false,
      ...(browser.executablePath ? { executablePath: browser.executablePath } : { channel: browser.channel }),
      args: [
        `--disable-extensions-except=${dist}`,
        `--load-extension=${dist}`,
        `--allowlisted-extension-id=${id}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--window-position=-2400,-2400",
        "--window-size=480,360",
        // For looking into the offscreen document with another program while a test runs.
        ...(process.env.MEETVOICE_DEBUG_PORT ? [`--remote-debugging-port=${process.env.MEETVOICE_DEBUG_PORT}`] : []),
        ...(browser.args || []),
      ],
    });
    models = await routeModels(context);
    const worker = context.serviceWorkers()[0]
      || (await context.waitForEvent("serviceworker", { timeout: 20000 }).catch(() => null));
    // Branded Chrome and Edge 137+ ignore --load-extension: report it instead of failing.
    if (!worker) return { browser: browser.name, skipped: "the browser refused --load-extension" };
    assert.equal(new URL(worker.url()).host, id);
    const version = await worker.evaluate(() => navigator.userAgent.match(/Chrome\/([\d.]+)/)[1]);

    // Real pair first: their English to my Turkish, and back.
    const settings = { myLanguage: "tr", theirLanguage: "en", speakOut: true, readAloud: true, voice: "female" };
    await worker.evaluate(({ key, value }) => chrome.storage.local.set({ [key]: value }), { key: SETTINGS_KEY, value: settings });

    // Everything that is not listed is refused, so the microphone of this computer stays closed.
    await context.grantPermissions(["clipboard-read"]);
    const extPage = await context.newPage();
    const extErrors = [];
    extPage.on("pageerror", (err) => extErrors.push(err));
    await extPage.goto(`chrome-extension://${id}/options.html`);
    await extPage.locator("#swap").waitFor({ state: "visible", timeout: 15_000 });
    const modelsStarted = Date.now();
    await setUp(extPage);
    const modelSeconds = Math.round((Date.now() - modelsStarted) / 1000);
    assert.equal(await partState(extPage, "microphone"), "problem", "a refused microphone is explained");
    const device = await worker.evaluate(async () => (await chrome.storage.local.get("meetvoice.models.v2"))["meetvoice.models.v2"].device);
    if (browser.expectDevice) assert.equal(device, browser.expectDevice, "the models must take the expected device path");

    await context.route("https://meet.google.com/**", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: MEET_PAGE,
    }));
    const meet = await context.newPage();
    const errors = [];
    meet.on("pageerror", (err) => errors.push(err));
    await meet.goto(MEET_URL);
    // Joining a call is a click on the page; it is the gesture that lets the page play audio.
    await meet.mouse.click(20, 20);
    assert.equal(await meet.evaluate(() => window.join()), true);
    // What the other person hears now: "own" (the hum), "silence", or the loudest since the last reset.
    const waitToHear = (what, problem) => meet.waitForFunction((wanted) => {
      const { now } = window.meet.heard;
      return wanted === "own" ? now > 0.02 : now < 0.004;
    }, what, WAIT).catch(async (error) => {
      throw new Error(`${problem}: ${JSON.stringify(await meet.evaluate(() => window.meet.heard))}`, { cause: error });
    });
    const waitForVoice = () => meet.waitForFunction(() => window.meet.heard.loudest > 0.08, null, WAIT);
    const forget = () => meet.evaluate(() => { window.meet.heard.loudest = 0; });
    await waitToHear("own", "the call itself does not work");
    assert.deepEqual(await meet.evaluate(() => Object.keys(window).filter((name) => /meetvoice/i.test(name))), [], "nothing for the page to reach");

    const meetTabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, MEET_URL);
    const optionsTabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: "chrome-extension://*/*" }))[0].id);
    const refused = await sendFromExtension(extPage, { type: "start-session", tabId: optionsTabId });
    assert.deepEqual(refused, { ok: false, problem: "problemNotMeet" });

    // Everything is on this computer now: from here on nobody is asked for a model file.
    const asked = () => Object.values(models.stats).reduce((sum, count) => sum + count, 0);
    const askedBefore = asked();
    const started = await sendFromExtension(extPage, { type: "start-session", tabId: meetTabId });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.mic, false, "a refused microphone must not block their translation");
    assert.equal(started.audio, "running", "headphone playback is not held back by the autoplay policy");
    const loadStarted = Date.now();
    const status = await waitForState(extPage, "running");
    const loadSeconds = Math.round((Date.now() - loadStarted) / 1000);
    assert.equal(status.tabId, meetTabId);

    // Without a microphone nothing may replace the user's own voice in the call (a bug of 0.1.0).
    await waitToHear("own", "the user's own voice must stay");
    // The swap itself: the others stop hearing the microphone, and Meet still sees it.
    await sendFromExtension(extPage, { type: "to-meet", tabId: meetTabId, payload: { type: "activate" } });
    await waitToHear("silence", "the user's own voice is still in the call");
    assert.equal(await meet.evaluate(() => window.meet.sender.track === window.meet.micTrack), true);

    // Incoming: the tab is captured, and their sentence is recognised, translated and captioned.
    const captured = await extPage.evaluate(() => chrome.tabCapture.getCapturedTabs());
    assert.deepEqual(captured.map(({ tabId, status: state }) => ({ tabId, state })), [{ tabId: meetTabId, state: "active" }]);
    assert.ok(await loudestBlock(extPage) > 3000, "the capture worklet hands over the sound it is given");
    const heardStarted = Date.now();
    await feed(extPage, "tab", THEIR_SPEECH_EN.concat(new Array(16000).fill(0)));
    const spoken = () => meet.evaluate(() => window.meet.captions.find(({ text }) => !text.startsWith("MeetVoice:")));
    await waitFor(spoken, "", CAPTION_MS).catch(async () => {
      const seen = await meet.evaluate(() => window.meet.captions);
      const state = await sendFromExtension(extPage, { type: "session-status" });
      const lines = await extPage.evaluate(() => chrome.storage.session.get(null));
      throw new Error(`no incoming caption: ${JSON.stringify({ seen, state, lines })}`);
    });
    const firstCaptionSeconds = Math.round((Date.now() - heardStarted) / 1000);
    const { text: caption, original, shown } = await spoken();
    assert.equal(shown, "block");
    assert.match(caption, /günaydın|toplantı|teşekkür/i, `not the Turkish translation: ${caption}`);
    assert.match(original, /good morning|meeting/i, `not what was said: ${original}`);

    // Outgoing: translated PCM crosses JSON messaging as base64 and plays into the call track.
    const outbound = pcmToBase64(tone(0.3, 24000, 6000));
    await sendFromExtension(extPage, { type: "to-meet", tabId: meetTabId, payload: { type: "enqueueOutbound", pcm: outbound } });
    await waitForVoice();

    // Popup: reopened during a session it shows the conversation and Stop.
    const popup = await context.newPage();
    const popupErrors = [];
    popup.on("pageerror", (err) => popupErrors.push(err));
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.waitForSelector('#call:not([hidden])[data-state="running"]', WAIT);
    assert.equal(await popup.isVisible("#stop"), true);
    assert.equal(await popup.isVisible("#no-microphone"), true, "the missing microphone is explained");
    assert.equal(await popup.isVisible("#main"), false);
    await popup.waitForSelector('.line[data-side="them"][data-stage="sent"]', { timeout: CAPTION_MS });

    // My speech: a real recorded sentence into the mic channel of the running session.
    // It must reach the call track as translated speech and show in the open popup.
    await waitToHear("silence", "the clip did not end");
    await forget();
    const spokeAt = Date.now();
    await feed(extPage, "mic", MY_SPEECH_TR.concat(new Array(16000).fill(0)));
    await popup.waitForSelector('.line[data-side="me"][data-stage="sent"]', { timeout: CAPTION_MS });
    const sentAt = Date.now();
    const myLineSeconds = Math.round((sentAt - spokeAt) / 1000);
    const line = await panelState(popup);
    assert.match(line.said, /merhaba|toplantı|hoş geldiniz/i, `not my Turkish sentence: ${line.said}`);
    assert.match(line.sent, /hello|meeting|welcome/i, `not the English translation: ${line.sent}`);
    assert.equal(line.fresh, "true");
    assert.equal(line.visible, true);
    await waitForVoice();

    // The sentence stays on screen, unchanged, for at least 15 seconds.
    while (Date.now() - sentAt < HOLD_MS + 500) {
      const now = await panelState(popup);
      assert.equal(now.visible, true, `line gone after ${Date.now() - sentAt} ms`);
      assert.equal(now.said, line.said);
      assert.equal(now.sent, line.sent);
      await popup.waitForTimeout(1000);
    }
    // A long sentence (~17 s, short pauses only) through the real VAD at real-time pace.
    // Its words must show while it is still being spoken, and all of it must be sent.
    const firstSeen = popup.evaluate(() => new Promise((resolve) => {
      const known = new Set([...document.querySelectorAll('.line[data-side="me"]')].map((node) => node));
      const check = () => {
        const fresh = [...document.querySelectorAll('.line[data-side="me"]')].find((node) => !known.has(node) && node.dataset.stage === "sent");
        if (fresh) resolve(Date.now());
        else setTimeout(check, 100);
      };
      check();
    }));
    const fed = await feedRealtime(extPage, MY_LONG_TR);
    const firstSent = await firstSeen;
    await popup.waitForFunction(() => {
      const item = document.querySelector('.line[data-side="me"]');
      return item && item.dataset.stage === "sent" && /sakla|soru/i.test(item.querySelector(".line-original").textContent);
    }, null, { timeout: CAPTION_MS }).catch(async (error) => {
      throw new Error(`long sentence not completed: ${JSON.stringify(await panelState(popup))}`, { cause: error });
    });
    const done = Date.now();
    const all = await popup.evaluate(() => [...document.querySelectorAll('.line[data-side="me"]')].map((node) => ({
      said: node.querySelector(".line-original").textContent,
      sent: node.querySelector(".line-text").textContent,
    })));
    const longSpeech = {
      firstSentAfterStart: Math.round((firstSent - fed.started) / 100) / 10,
      lastSentAfterSpeechEnd: Math.round((done - fed.speechEnd) / 100) / 10,
      lines: all,
    };
    console.log("long speech:", JSON.stringify(longSpeech));

    // Muted in Meet is muted here.
    await meet.evaluate(() => { window.meet.micTrack.enabled = false; });
    await waitFor(async () => (await sendFromExtension(extPage, { type: "session-status" })).muted === true, "Meet's mute did not arrive");
    // The voice was cut in the middle of a sentence. What the connection had already taken may still arrive for a
    // moment, and a gap between two words is not silence: only a whole quiet second is.
    const tail = await meet.evaluate(async (limit) => {
      const { heard } = window.meet;
      const muted = performance.now();
      for (;;) {
        const begun = performance.now();
        heard.loudest = 0;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (heard.loudest < 0.01) return Math.round(begun - muted);
        if (begun - muted > limit) return null;
      }
    }, 5000);
    assert.notEqual(tail, null, "muted in Meet, and still heard");
    // What this side itself puts on the line, whatever the other side still has in its buffer.
    const energySent = () => meet.evaluate(async () => [...(await window.meet.pc.getStats()).values()]
      .find(({ type, kind }) => type === "media-source" && kind === "audio").totalAudioEnergy);
    await forget();
    const energyBefore = await energySent();
    await sendFromExtension(extPage, { type: "to-meet", tabId: meetTabId, payload: { type: "enqueueOutbound", pcm: outbound } });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(await energySent(), energyBefore, "nothing leaves this computer while muted in Meet");
    const leaked = await meet.evaluate(() => window.meet.heard.loudest);
    assert.ok(leaked < 0.01, `nothing is sent while muted in Meet, heard ${leaked}`);
    console.log(`muted: quiet after ${tail} ms, then nothing new (${leaked.toFixed(4)})`);
    await meet.evaluate(() => { window.meet.micTrack.enabled = true; });
    await waitFor(async () => (await sendFromExtension(extPage, { type: "session-status" })).muted === false, "Meet's unmute did not arrive");

    // Stop gives Meet its microphone back.
    await popup.click("#stop");
    await waitToHear("own", "Meet did not get its microphone back");
    await waitForState(extPage, "idle", 10000);
    const contexts = await worker.evaluate(async () => (await chrome.runtime.getContexts({})).map((c) => c.contextType));
    assert.equal(contexts.includes("OFFSCREEN_DOCUMENT"), false);
    await popup.waitForSelector("#call", { state: "hidden" });

    // Start again after Stop: a captured tab can be captured a second time. Leaving the call ends it.
    const again = await sendFromExtension(extPage, { type: "start-session", tabId: meetTabId });
    assert.equal(again.ok, true, JSON.stringify(again));
    await waitForState(extPage, "running");
    await meet.evaluate(() => window.meet.leave());
    await waitForState(extPage, "idle", 20000);

    assert.equal(asked(), askedBefore, "a call must work without the network");
    assert.deepEqual(errors, []);
    assert.deepEqual(extErrors, []);
    assert.deepEqual(popupErrors, []);
    return {
      browser: browser.name,
      version,
      device,
      translation: "en->tr and tr->en",
      caption,
      myLine: { said: line.said, sent: line.sent, seconds: myLineSeconds },
      longSpeech,
      modelSeconds,
      loadSeconds,
      firstCaptionSeconds,
      routed: { ...models.stats },
    };
  } finally {
    if (context) await context.close();
    if (models) await models.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}
