// Schedule 24 kHz int16 speech on a 48 kHz AudioContext.

import { upsample24to48 } from "./pcm.mjs";

function bufferFor(ctx, samples) {
  const pcm = upsample24to48(samples);
  const buffer = ctx.createBuffer(1, pcm.length, 48000);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < pcm.length; i += 1) data[i] = pcm[i] / 32768;
  return buffer;
}

export function schedulePcm24(ctx, samples) {
  const buffer = bufferFor(ctx, samples);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  return buffer;
}

// Clips play one after another, never on top of each other.
// onBusy runs when the first clip starts, onIdle when the last one ends.
export function createPcmPlayer(ctx, { destination, onBusy, onIdle } = {}) {
  const out = destination || ctx.destination;
  let nextAt = 0;
  let pending = 0;

  return {
    get pending() {
      return pending;
    },
    /** Seconds until everything that was handed over has been heard. */
    get lag() {
      return Math.max(0, nextAt - (Number(ctx.currentTime) || 0));
    },
    play(samples) {
      if (!samples || !(samples.length > 0)) return null;
      const buffer = bufferFor(ctx, samples);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(out);
      const now = Number(ctx.currentTime) || 0;
      const at = Math.max(now, nextAt);
      nextAt = at + buffer.length / 48000;
      if (pending === 0 && typeof onBusy === "function") onBusy();
      pending += 1;
      source.onended = () => {
        pending -= 1;
        if (pending === 0 && typeof onIdle === "function") onIdle();
      };
      source.start(at);
      return { at, buffer };
    },
  };
}
