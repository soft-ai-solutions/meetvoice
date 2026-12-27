// 48 kHz capture blocks become 16 kHz speech segments (see vad.mjs for where they are cut).
// Segments of one channel run one at a time, in order: onUtterance(samples, { final }).
// An empty final segment means "the sentence that was cut mid-way has ended". A failure goes
// to onError and the next segment still runs.
// A computer that is slower than the talk must not fall further and further behind: when more than
// maxWaitingMs of speech waits, the oldest is dropped and onSkip is told.

import { createDownsampler } from "../audio/pcm.mjs";
import { createVad } from "../audio/vad.mjs";

const RATE = 16000;
const END = () => ({ samples: new Int16Array(0), final: true });

// onActivity(true/false) (optional) fires when speech starts and when the open segment closes.
export function createPump({ onUtterance, onError, onActivity, onSkip, sampleRate = 48000, maxWaitingMs = 12000, vad: vadOptions }) {
  const newVad = () => createVad({ ...vadOptions, sampleRate: RATE });
  const newFilter = () => (sampleRate === RATE ? (samples) => samples : createDownsampler());
  let vad = newVad();
  let toSpeech = newFilter();
  let waiting = [];
  let running = null;
  let active = false;

  function tellActivity() {
    if (vad.active === active) return;
    active = vad.active;
    if (typeof onActivity === "function") onActivity(active);
  }

  function skipOldest() {
    let samples = waiting.reduce((sum, segment) => sum + segment.samples.length, 0);
    let isSkipped = false;
    while (waiting.length > 1 && samples > (maxWaitingMs / 1000) * RATE) {
      samples -= waiting.shift().samples.length;
      isSkipped = true;
    }
    if (!isSkipped) return;
    // What comes next is not the rest of the sentence that was dropped.
    waiting.unshift(END());
    if (typeof onSkip === "function") onSkip();
  }

  async function run() {
    while (waiting.length) {
      const { samples, final } = waiting.shift();
      try {
        await onUtterance(samples, { final });
      } catch (error) {
        if (typeof onError === "function") onError(error);
      }
    }
    running = null;
  }

  return {
    push(samples) {
      const ready = vad.push(toSpeech(samples));
      tellActivity();
      waiting.push(...ready);
      skipOldest();
      if (waiting.length && !running) running = run();
      return Promise.resolve(running).then(() => ready.length);
    },
    /** Forgets everything that was heard and not handed over yet. */
    reset() {
      vad = newVad();
      toSpeech = newFilter();
      waiting = [];
      tellActivity();
    },
  };
}
