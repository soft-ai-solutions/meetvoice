// The two directions of a call. Tab audio: their language to mine, shown as a caption at once and
// then read aloud. Microphone: my language to theirs, spoken into the call.
// headphone: { playIncomingPcm, lag() }, page: { setCaption, enqueueOutbound, lag(), rest(seconds) }.

import { createUtterancePipeline } from "../pipeline/utterance.mjs";
import { otherVoice } from "../voice/models.mjs";

// Seconds of translated speech that may wait to be heard. A translation is often longer than what
// was said: from HURRY on the voice speaks faster. Words that are read to the user are skipped
// after READ_WAIT, because the caption has them; the user's own words wait for their turn.
const HURRY = 3;
const READ_WAIT = 8;
const LINE_WAIT = 6;

export function directionsFor({ myLanguage, theirLanguage }) {
  return {
    tab: { source: theirLanguage, target: myLanguage },
    mic: { source: myLanguage, target: theirLanguage },
  };
}

export function createLiveSession({ transcribe, translate, speech, headphone, page, onLine, onSpeechError, settings }) {
  const { speakOut, readAloud, voice } = settings;
  const directions = directionsFor(settings);

  async function voiced(input) {
    const pcm = await speech(input);
    if (pcm instanceof Int16Array && pcm.length) return pcm;
    if (typeof onSpeechError === "function") onSpeechError(pcm);
    return null;
  }

  const pipeline = (speak) => createUtterancePipeline({ transcribe, translate, directions, onLine, speak });

  const tab = pipeline(async ({ text, original, language }) => {
    // The words must not wait for the voice.
    page.setCaption({ text, original: original === text ? "" : original, language });
    if (readAloud && headphone.lag() < READ_WAIT) {
      const pcm = await voiced({ text, language, voice: otherVoice(voice), isHurried: headphone.lag() > HURRY });
      if (pcm) headphone.playIncomingPcm(pcm);
    }
    return true;
  });

  const mic = pipeline(async ({ text, language }, isCancelled) => {
    const pcm = await voiced({ text, language, voice, isHurried: page.lag() > HURRY });
    if (!pcm) return false;
    if (page.lag() > LINE_WAIT) await page.rest(page.lag() - LINE_WAIT);
    if (isCancelled()) return false;
    page.enqueueOutbound(pcm);
    return true;
  });

  return {
    // Muted in Meet: nothing I say is recognised, translated or sent.
    setMuted: (muted) => mic.setMuted(muted),
    async onPcm(channel, samples, meta) {
      if (channel === "tab") await tab.push("tab", samples, meta);
      else if (speakOut) await mic.push("mic", samples, meta);
    },
  };
}
