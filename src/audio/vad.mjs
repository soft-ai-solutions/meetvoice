// Streaming energy VAD for live translation. Audio is judged in 20 ms frames.
// A segment is cut:
//   - at the end of speech (endSilenceMs of quiet): final = true, the sentence is over;
//   - at a short pause (softSilenceMs) once the segment is longer than softAfterMs, so long
//     sentences are translated phrase by phrase while you keep talking: final = false;
//   - at maxMs with no pause at all, at the quietest frame of the last searchMs, so no word is
//     split in half; the rest carries over: final = false.
// After a non-final cut, a stretch of quiet emits an empty final segment: "the sentence ended".
// Segments with less than minSpeechMs of speech (a click, a cough) are dropped.
// The speech threshold follows the background noise (never below `amplitude`).

const DEFAULT_RATE = 16000;
const FRAME_MS = 20;

function asInt16(input) {
  return input instanceof Int16Array ? input : Int16Array.from(input);
}

function rms(samples, from = 0, to = samples.length) {
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (to - from));
}

export function createVad(options = {}) {
  const sampleRate = options.sampleRate ?? DEFAULT_RATE;
  const amplitude = options.amplitude ?? 200;
  const ms = (value) => Math.max(1, Math.round((value / 1000) * sampleRate));
  const frameLength = ms(options.frameMs ?? FRAME_MS);
  const endSilence = ms(options.endSilenceMs ?? options.silenceMs ?? 600);
  const softSilence = ms(options.softSilenceMs ?? 200);
  const softAfter = ms(options.softAfterMs ?? 2500);
  const maxLength = ms(options.maxMs ?? 6000);
  const search = ms(options.searchMs ?? 1500);
  const minSpeech = ms(options.minSpeechMs ?? 250);
  const keepSilence = ms(options.keepSilenceMs ?? 300);
  const cutWindow = ms(options.cutWindowMs ?? 100);

  let buffer = new Int16Array(Math.max(maxLength * 2, frameLength * 4));
  let length = 0; // samples in the open segment
  let voiced = 0; // speech samples in the open segment
  let trailing = 0; // quiet samples at the end of the open segment
  let pending = new Int16Array(0); // partial frame
  let open = false; // a sentence was cut and has not ended yet
  let quietSinceCut = 0;
  // The level of a very quiet room. A floor that sank to zero in digital silence would never rise
  // again, and one that stayed much higher would take a quiet speaker for noise.
  const noiseFloor = amplitude / 20;
  let noise = amplitude / 3;

  function append(frame) {
    if (length + frame.length > buffer.length) {
      const bigger = new Int16Array((length + frame.length) * 2);
      bigger.set(buffer.subarray(0, length));
      buffer = bigger;
    }
    buffer.set(frame, length);
    length += frame.length;
  }

  function reset() {
    length = 0;
    voiced = 0;
    trailing = 0;
  }

  // Cut the open segment at `at` samples. Keeps the remainder as the start of the next one.
  function cut(at, final, out) {
    const speechful = voiced >= minSpeech;
    // Drop most of the trailing quiet: it only slows recognition down.
    const end = Math.max(0, Math.min(at, length - Math.max(0, trailing - keepSilence)));
    const segment = buffer.slice(0, final ? end : at);
    const rest = buffer.slice(at, length);
    reset();
    if (rest.length) {
      append(rest);
      voiced = rest.length; // carried audio is mid-speech
    }
    if (speechful) {
      out.push({ samples: segment, final });
      open = !final;
      quietSinceCut = 0;
    }
  }

  // Quietest 100 ms in the last `search` samples: the least harmful place to cut. A window
  // (not one 20 ms frame) skips the short closures inside a word ("lansmanının") and finds
  // the longer gap between words. Cuts in the middle of that window.
  function quietestCut() {
    const window = Math.max(1, Math.round(cutWindow / frameLength));
    const from = Math.max(frameLength, length - search);
    const levels = [];
    for (let at = from; at + frameLength <= length; at += frameLength) levels.push(rms(buffer, at, at + frameLength));
    let best = length;
    let bestLevel = Infinity;
    for (let i = 0; i + window <= levels.length; i += 1) {
      let sum = 0;
      for (let k = i; k < i + window; k += 1) sum += levels[k];
      if (sum < bestLevel) {
        bestLevel = sum;
        best = from + i * frameLength + Math.floor((window * frameLength) / 2);
      }
    }
    return best;
  }

  function frame(samples, out) {
    const level = rms(samples);
    const threshold = Math.max(amplitude, noise * 3);
    const speech = level > threshold;
    // Background floor, a minimum follower: it drops at once to quieter frames and rises
    // slowly (about 7 s to follow a steady fan or hum). Gaps between syllables keep it
    // near the true floor while someone talks, so speech never raises it much.
    if (level < noise) noise = Math.max(noiseFloor, noise * 0.7 + level * 0.3);
    else noise = Math.min(level, noise * 1.005);
    if (!speech && length === 0) {
      // Quiet with no open segment: maybe close a sentence that was cut mid-way.
      if (open) {
        quietSinceCut += samples.length;
        if (quietSinceCut >= endSilence) {
          open = false;
          out.push({ samples: new Int16Array(0), final: true });
        }
      }
      return;
    }
    append(samples);
    if (speech) {
      voiced += samples.length;
      trailing = 0;
      quietSinceCut = 0;
    } else {
      trailing += samples.length;
    }
    if (trailing >= endSilence) cut(length, true, out);
    else if (trailing >= softSilence && length >= softAfter) cut(length, false, out);
    else if (length >= maxLength) cut(quietestCut(), false, out);
  }

  return {
    // True while a segment is open (someone is talking or just paused).
    get active() {
      return length > 0;
    },
    // Returns finished segments: [{ samples: Int16Array, final: boolean }].
    push(input) {
      const chunk = asInt16(input);
      const joined = new Int16Array(pending.length + chunk.length);
      joined.set(pending);
      joined.set(chunk, pending.length);
      const out = [];
      let at = 0;
      for (; at + frameLength <= joined.length; at += frameLength) frame(joined.subarray(at, at + frameLength), out);
      pending = joined.slice(at);
      return out;
    },
  };
}
