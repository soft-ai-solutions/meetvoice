// The offscreen document's work: tab audio and microphone in, recognition, translation and voice on
// this computer, results out. Everything it needs is passed in, so it runs in tests as it is.
// Only chrome.runtime exists there: settings arrive with "attach-stream" and "settings", and
// everything for the Meet tab goes through the service worker ("to-meet").

import { pcmToBase64 } from "../audio/pcm.mjs";
import { createPcmPlayer } from "../audio/play.mjs";
import { neededPacks, needsVoice, normalizeSettings } from "../settings.mjs";
import { createChannelPumps, openMicrophone, openTab } from "./capture.mjs";
import { createLiveSession } from "./live.mjs";

// The call gets quieter while a translation is read aloud.
const QUIET = 0.2;
const FADE_SECONDS = 0.08;
// So many sentences in a row that fail on one side: the graphics chip or a model is gone.
const MAX_FAILURES = 3;
// "Some sentences were skipped" is said once, not with every sentence.
const SKIP_NOTE_MS = 30_000;
const VOICE_RATE = 24_000;

export function createOffscreen({
  send, getUserMedia, AudioContextClass, WorkletNode, workletUrl = "", createVoice, translator, now = Date.now,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let tabId = null;
  let context = null;
  let voice = null;
  let player = null;
  let settings = null;
  let session = null;
  let pumps = null;
  let call = null;
  let microphone = null;
  let isReady = false;
  let isMuted = false;
  let round = 0;
  let changing = Promise.resolve();
  // The session before the last change: its sentence may still be on the way.
  let earlier = null;
  // When the translated speech that is on its way into the call will have been heard.
  let lineEndsAt = 0;
  let skipNotedAt = -Infinity;
  const failures = { tab: 0, mic: 0 };
  const translators = new Map();

  const toMeet = (payload) => send({ type: "to-meet", tabId, payload });

  function fail(problem, error) {
    if (error) console.warn("MeetVoice:", error);
    isReady = false;
    send({ type: "voice-failed", problem });
  }

  // Words in the user's language come from the service worker, which can read them.
  function report(error, channel, isTranslated = false) {
    console.warn("MeetVoice:", error);
    failures[channel] += 1;
    if (failures[channel] >= MAX_FAILURES) fail("problemStopped");
    // Only the voice is missing: the caption with their words stays.
    else if (!(isTranslated && channel === "tab")) toMeet({ type: "caption", key: error && error.code === "packMissing" ? "captionPackMissing" : "captionFailed" });
  }

  async function translatorFor(sourceLanguage, targetLanguage) {
    const key = `${sourceLanguage}>${targetLanguage}`;
    if (!translators.has(key)) translators.set(key, await translator.create({ sourceLanguage, targetLanguage }));
    return translators.get(key);
  }

  function noteSkipped() {
    if (now() - skipNotedAt < SKIP_NOTE_MS) return;
    skipNotedAt = now();
    toMeet({ type: "caption", key: "captionBehind" });
  }

  const lineLag = () => Math.max(0, (lineEndsAt - now()) / 1000);

  function newSession() {
    const sideOf = (language) => (language === settings.myLanguage ? "tab" : "mic");
    const guarded = (work, sideFor, fallback, isTranslated) => async (input) => {
      try {
        return await work(input);
      } catch (error) {
        report(error, sideFor(input), isTranslated);
        return fallback;
      }
    };
    session = createLiveSession({
      transcribe: async (samples, language) => (await voice).transcribe(samples, language),
      translate: guarded(
        async ({ text, source, target }) => (await translatorFor(source, target)).translate(text),
        ({ target }) => sideOf(target),
        "",
      ),
      speech: guarded(async (words) => (await voice).speech(words), ({ language }) => sideOf(language), { code: "failed" }, true),
      headphone: { playIncomingPcm: (pcm) => player.play(pcm), lag: () => player.lag },
      page: {
        setCaption: (caption) => toMeet({ type: "caption", ...caption }),
        enqueueOutbound(pcm) {
          lineEndsAt = Math.max(now(), lineEndsAt) + (pcm.length / VOICE_RATE) * 1000;
          toMeet({ type: "enqueueOutbound", pcm: pcmToBase64(pcm) });
        },
        lag: lineLag,
        rest: (seconds) => wait(seconds * 1000),
      },
      onLine(line) {
        if (line.stage === "sent") failures[line.channel] = 0;
        send({ type: "spoken-line", line });
      },
      settings,
    });
    session.setMuted(isMuted);
  }

  // The browser hands over the microphone that is chosen, or the next best one. Returns why not.
  async function hear() {
    try {
      microphone = await openMicrophone(settings.microphone, {
        getUserMedia,
        audioContext: context,
        WorkletNode,
        // What was said before the models are loaded, or while muted in Meet, is not for the others.
        onBlock: (pcm) => isReady && !isMuted && pumps.mic.push(pcm),
        onEnded: () => {
          const lost = microphone;
          void inTurn(() => microphone === lost && listenAgain());
        },
      });
      return null;
    } catch (error) {
      microphone = null;
      return String((error && error.name) || error);
    }
  }

  // Unplugged in the middle of a call: another microphone takes over, or the user's own voice returns.
  async function listenAgain() {
    pumps.mic.reset();
    if (await hear()) send({ type: "mic-lost" });
  }

  async function attach({ streamId, tabId: tab, settings: input, device }) {
    tabId = tab;
    isReady = false;
    settings = normalizeSettings(input);
    context = new AudioContextClass({ sampleRate: 48000 });
    // Playback must not stay suspended by the autoplay policy.
    if (context.state === "suspended") await context.resume().catch(() => {});

    const setCallVolume = (value) => {
      if (call) call.volume.gain.setTargetAtTime(value, context.currentTime, FADE_SECONDS);
    };
    player = createPcmPlayer(context, {
      onBusy: () => setCallVolume(QUIET),
      onIdle: () => setCallVolume(1),
    });
    voice = createVoice(device);
    newSession();
    pumps = createChannelPumps({
      onTab: (samples, meta) => session.onPcm("tab", samples, meta),
      onMic: (samples, meta) => session.onPcm("mic", samples, meta),
      onMicActivity: (listening) => send({ type: "mic-activity", listening }),
      onTabError: (error) => report(error, "tab"),
      onMicError: (error) => report(error, "mic"),
      onSkip: noteSkipped,
    });
    call = await openTab(streamId, {
      getUserMedia,
      audioContext: context,
      workletUrl,
      WorkletNode,
      onBlock: (pcm) => isReady && pumps.tab.push(pcm),
      onEnded: () => fail("problemStopped"),
    });
    // Only when the others should hear my words is the microphone opened at all.
    const micError = settings.speakOut ? await hear() : null;
    void warmUp();
    return { ok: true, mic: Boolean(microphone), micError, audio: context.state };
  }

  // Load the models and the translators once, so the first sentence does not wait for them.
  async function warmUp() {
    const mine = (round += 1);
    isReady = false;
    try {
      const { prepare } = await voice;
      await prepare({ withVoice: needsVoice(settings) });
      for (const pack of neededPacks(settings)) await translatorFor(pack.sourceLanguage, pack.targetLanguage);
      if (mine !== round) return;
      isReady = true;
      send({ type: "voice-ready", mic: Boolean(microphone) });
    } catch (error) {
      if (mine !== round) return;
      const problems = { packMissing: "problemPack", modelsMissing: "problemModels" };
      fail(problems[error && error.code] || "problemStart", error);
    }
  }

  // Another language, voice or microphone in the middle of a call.
  async function change(input) {
    const before = settings;
    settings = normalizeSettings(input);
    pumps.tab.reset();
    pumps.mic.reset();
    if (earlier) earlier.setMuted(true);
    earlier = session;
    // The others do not hear the old language after the change, nor a voice that was switched off.
    const isSamePair = settings.myLanguage === before.myLanguage && settings.theirLanguage === before.theirLanguage;
    if (!isSamePair || !settings.speakOut) earlier.setMuted(true);
    lineEndsAt = 0;
    newSession();
    if (microphone && (!settings.speakOut || settings.microphone !== before.microphone)) {
      microphone.close();
      microphone = null;
    }
    if (settings.speakOut && !microphone) await hear();
    void warmUp();
    return { ok: true };
  }

  function mute(muted) {
    isMuted = muted;
    if (!session) return;
    session.setMuted(muted);
    if (!muted) return;
    if (earlier) earlier.setMuted(true);
    // Half a sentence from before the pause must not come out after it.
    pumps.mic.reset();
    lineEndsAt = 0;
  }

  // One change at a time: two at once would open two microphones.
  function inTurn(work) {
    changing = changing.catch(() => {}).then(work);
    return changing;
  }

  async function handle(message) {
    if (message.type === "attach-stream") return attach(message);
    if (message.type === "settings" && session) return inTurn(() => change(message.settings));
    if (message.type === "mute") {
      mute(message.muted === true);
      return { ok: true };
    }
    // Recorded 16 kHz speech through the real 48 kHz capture path, for the end-to-end test.
    // Only the extension's own pages can send it.
    if (message.type === "feed" && isReady && Array.isArray(message.samples)) {
      const block = new Int16Array(message.samples.length * 3);
      for (let i = 0; i < block.length; i += 1) block[i] = message.samples[Math.floor(i / 3)];
      if (message.channel === "tab") pumps.tab.push(block);
      else if (!isMuted) pumps.mic.push(block);
      return { ok: true };
    }
    return { ok: false };
  }

  return { handle };
}
