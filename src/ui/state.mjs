// What the popup and the setup page show, as plain decisions without a page.

import { isCallUrl, isMeetUrl } from "../session/meet.mjs";
import { needsVoice } from "../settings.mjs";
import { modelFor } from "../voice/models.mjs";

/** What MeetVoice needs from the browser: the sound of a tab, and a hidden document that may listen. */
export const isSupported = (api) => Boolean(api && api.tabCapture && api.offscreen);

/** The one thing the popup shows now. A running session comes first: it can always be stopped. */
export function popupView({ session, supported, models, packs, tab }) {
  if (session && (session.state === "running" || session.state === "preparing")) return session.state;
  if (!supported) return "unsupported";
  if (!models || !packs) return "setup";
  if (!tab || !isMeetUrl(tab.url)) return "openMeet";
  return isCallUrl(tab.url) ? "ready" : "joinCall";
}

/** Megabytes of speech models that are still to be downloaded for this choice. */
export function missingModelMegabytes({ settings, device, hasEars, hasVoice }) {
  const ears = hasEars ? 0 : modelFor("asr", device).megabytes;
  return ears + (needsVoice(settings) && !hasVoice ? modelFor("tts", device).megabytes : 0);
}

/** What still has to be started on the setup page, most important first. Work under way does not count. */
export function setupJobs({ settings, modelMegabytes, packMegabytes, mic, isWorking }) {
  const needed = {
    models: modelMegabytes > 0,
    translation: packMegabytes > 0,
    microphone: settings.speakOut && mic !== "granted",
  };
  return Object.keys(needed).filter((name) => needed[name] && !isWorking(name));
}

/** Choosing the language of the other side swaps the two: a call never has one language twice. */
export function chooseLanguage(settings, side, language) {
  const other = side === "myLanguage" ? "theirLanguage" : "myLanguage";
  const next = { ...settings, [side]: language };
  if (language === settings[other]) next[other] = settings[side];
  return next;
}
