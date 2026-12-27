// 16-bit little-endian PCM helpers. Capture is 48 kHz, speech is 16 kHz, playback is 48 kHz.

export function alignPcm16(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const even = bytes.byteLength - (bytes.byteLength % 2);
  const out = new Uint8Array(even);
  out.set(bytes.subarray(0, even));
  return out;
}

// A low-pass at 7 kHz before every third sample is taken. Without it, everything between 8 and
// 24 kHz ("s", "sh", keyboards) folds back into the speech the recognizer hears.
const TAPS = 47;
const LOW_PASS = (() => {
  const middle = (TAPS - 1) / 2;
  const cut = 7000 / 48000;
  const taps = Float64Array.from({ length: TAPS }, (_, i) => {
    const x = i - middle;
    const ideal = x === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * x) / (Math.PI * x);
    return ideal * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (TAPS - 1)));
  });
  const sum = taps.reduce((a, b) => a + b, 0);
  return taps.map((tap) => tap / sum);
})();

/** 48 kHz blocks of any size in, 16 kHz out. One per stream: it carries the end of a block into the next. */
export function createDownsampler() {
  let kept = new Int16Array(TAPS - 1);
  return (block) => {
    const input = new Int16Array(kept.length + block.length);
    input.set(kept);
    input.set(block, kept.length);
    const count = Math.max(0, Math.floor((input.length - TAPS) / 3) + 1);
    const out = new Int16Array(count);
    for (let i = 0; i < count; i += 1) {
      let sum = 0;
      for (let k = 0; k < TAPS; k += 1) sum += input[i * 3 + k] * LOW_PASS[k];
      out[i] = Math.max(-32768, Math.min(32767, Math.round(sum)));
    }
    kept = input.slice(count * 3);
    return out;
  };
}

/** Twice the samples, the new ones on the line between their neighbours. */
export function upsample24to48(samples) {
  const out = new Int16Array(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const next = i + 1 < samples.length ? samples[i + 1] : samples[i];
    out[i * 2] = samples[i];
    out[i * 2 + 1] = Math.round((samples[i] + next) / 2);
  }
  return out;
}

// Extension messaging is JSON: an Int16Array arrives as a keyed object with no length.
// Send PCM as base64 of its little-endian bytes instead.
export function pcmToBase64(samples) {
  const pcm = samples instanceof Int16Array ? samples : Int16Array.from(samples || []);
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function pcmFromBase64(text) {
  if (typeof text !== "string" || text === "") return new Int16Array(0);
  const binary = atob(text);
  const even = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(even);
  for (let i = 0; i < even; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}
