// On-device speech: Whisper for speech-to-text, Supertonic 3 for text-to-speech. No server, no key.
// transcribe(samples16k, lang) -> text, speech({ text, language, voice }) -> Int16Array at 24 kHz
// (what the players expect). lib is @huggingface/transformers ({ env, pipeline }); injected so
// tests run without models.
// Files come from the browser's cache. Only the setup page may download (canDownload): a call never
// asks the network for anything, not even whether a file has changed.

import { WHISPER_LANGUAGE } from "../languages.mjs";
import { MODEL_CACHE, VOICES, modelFor, pinnedUrl, totalMegabytes, voiceUrl } from "./models.mjs";

const MAX_CODE_POINTS = 600;
// The voice reads at most this much at once; longer text is split between sentences or words.
const MAX_CHUNK = 300;
const MAX_CHUNK_DENSE = 120; // Korean and Japanese
const OUTPUT_RATE = 24000;
const WEIGHTS = /\.(onnx|onnx_data|bin)$/;
// Whisper writes these for music, noise, or silence. They are not speech.
const NON_SPEECH = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+/g;

export function int16ToFloat32(samples) {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] / 32768;
  return out;
}

// To 24 kHz int16. Going down, each output sample is a weighted average of its surroundings, so
// sounds above the new range do not fold back as a metallic noise.
export function toPcm24(audio, rate) {
  const ratio = rate / OUTPUT_RATE;
  const length = Math.max(0, Math.floor(audio.length / ratio));
  const out = new Int16Array(length);
  const reach = Math.max(1, ratio);
  for (let i = 0; i < length; i += 1) {
    const at = i * ratio;
    const to = Math.min(audio.length - 1, Math.floor(at + reach));
    let sum = 0;
    let weights = 0;
    for (let k = Math.max(0, Math.ceil(at - reach)); k <= to; k += 1) {
      const weight = 1 - Math.abs(k - at) / reach;
      sum += audio[k] * weight;
      weights += weight;
    }
    const value = weights > 0 ? sum / weights : 0;
    const clipped = Math.max(-1, Math.min(1, value));
    out[i] = clipped < 0 ? Math.round(clipped * 32768) : Math.round(clipped * 32767);
  }
  return out;
}

// Whole outputs Whisper is known to invent from noise or silence (from its subtitle training
// data). Only an exact whole-transcript match is dropped; real sentences that contain the
// words are kept.
const HALLUCINATIONS = new Set([
  "altyazı m.k",
  "altyazı mk",
  "izlediğiniz için teşekkürler",
  "izlediğiniz için teşekkür ederim",
  "abone olmayı unutmayın",
  "altyazılar amara.org topluluğu tarafından",
  "thanks for watching",
  "thank you for watching",
  "subtitles by the amara.org community",
  "sous-titres réalisés par la communauté d'amara.org",
  "untertitel der amara.org-community",
  "untertitel im auftrag des zdf für funk, 2017",
  "subtítulos realizados por la comunidad de amara.org",
  "sottotitoli creati dalla comunità amara.org",
  "legendas pela comunidade amara.org",
  "ご視聴ありがとうございました",
  "시청해주셔서 감사합니다",
  "продолжение следует",
]);

const plainKey = (text) => text.replace(/[!.?,。！？…]+$/u, "").replace(/\s+/g, " ").trim();

export function cleanTranscript(text) {
  const cleaned = String(text || "").replace(NON_SPEECH, " ").replace(/\s+/g, " ").trim();
  // "I" is "ı" in Turkish and "i" elsewhere: try both.
  const isInvented = [cleaned.toLowerCase(), cleaned.toLocaleLowerCase("tr")].some((key) => HALLUCINATIONS.has(plainKey(key)));
  return isInvented ? "" : cleaned;
}

/** Text the voice can read at once: cut at the end of a sentence, a comma or a word. */
export function speechChunks(text, language) {
  // "<" and ">" would read as language marks.
  const plain = String(text).replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
  let rest = [...plain].slice(0, MAX_CODE_POINTS).join("").trim();
  const limit = language === "ko" || language === "ja" ? MAX_CHUNK_DENSE : MAX_CHUNK;
  const chunks = [];
  while (rest.length > limit) {
    const head = rest.slice(0, limit);
    const at = [/[.!?](?=\s)|[。！？]/g, /[,;:](?=\s)|、/g, /\s/g]
      .map((mark) => ([...head.matchAll(mark)].at(-1)?.index ?? -1) + 1)
      .find((index) => index > limit / 3) ?? limit;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function joined(parts) {
  if (parts.length === 1) return parts[0];
  const out = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function createLocalVoice({
  lib,
  device = "wasm",
  getURL = (path) => path,
  canDownload = false,
  fetchImpl = (url, options) => globalThis.fetch(url, options),
  caches = globalThis.caches,
} = {}) {
  if (!lib || typeof lib.pipeline !== "function") throw new Error("speech model library missing");
  const { env } = lib;
  let isIncomplete = false;
  const downloaded = new Set();

  // The library asks for some files without the commit they are pinned to: every address is pinned here.
  async function request(address, options) {
    const url = pinnedUrl(String(address), device);
    if (!url) {
      // The runtime inside the extension.
      if (String(address).startsWith(getURL("ort/"))) return fetchImpl(address, options);
      throw new Error(`not a file of MeetVoice: ${address}`);
    }
    if (canDownload) {
      const response = await fetchImpl(url, options);
      // A network filter answers with a page of its own. It must not be kept as a model.
      if (response.ok && /html/i.test(response.headers.get("content-type") || "")) throw new Error(`not a model file: ${url}`);
      if (response.status === 200 && WEIGHTS.test(url)) downloaded.add(url);
      return response;
    }
    const stored = await (await caches.open(MODEL_CACHE)).match(url);
    if (stored) return stored;
    // Some files do not exist for every model, and the library asks for them all the same.
    if (WEIGHTS.test(url) || url.endsWith("/config.json")) isIncomplete = true;
    return new Response(null, { status: 404 });
  }

  if (env) {
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    env.fetch = request;
    const wasm = env.backends && env.backends.onnx && env.backends.onnx.wasm;
    if (wasm) {
      // The runtime ships inside the extension: no code is loaded from a CDN.
      wasm.wasmPaths = getURL("ort/");
      wasm.numThreads = 1;
      wasm.proxy = false;
    }
  }

  const loading = new Map();
  let progress = null;

  // A failed load (network, eviction) may be retried later.
  function once(key, load) {
    if (!loading.has(key)) {
      const promise = load();
      promise.catch(() => loading.delete(key));
      loading.set(key, promise);
    }
    return loading.get(key);
  }

  const model = (kind, task) => once(kind, () => {
    const { id, revision, dtype } = modelFor(kind, device);
    return lib.pipeline(task, id, {
      device,
      dtype,
      revision,
      progress_callback: (event) => {
        if (progress) progress(event);
      },
    });
  });
  const asr = () => model("asr", "automatic-speech-recognition");
  const tts = () => model("tts", "text-to-speech");

  // The sound of a voice: 50 KB of numbers, kept next to the models so a call needs no network.
  const timbre = (voice) => once(`voice:${voice}`, async () => {
    const url = voiceUrl(voice, device);
    const cache = await caches.open(MODEL_CACHE);
    let response = await cache.match(url);
    if (!response) {
      response = await request(url);
      if (!response.ok) throw new Error(`voice ${voice}: ${response.status}`);
      await cache.put(url, response.clone());
    }
    return new Float32Array(await response.arrayBuffer());
  });

  async function transcribe(samples, language) {
    if (!samples || !samples.length) return "";
    const recognizer = await asr();
    const options = { task: "transcribe" };
    if (WHISPER_LANGUAGE[language]) options.language = WHISPER_LANGUAGE[language];
    const result = await recognizer(samples instanceof Float32Array ? samples : int16ToFloat32(samples), options);
    return cleanTranscript(result && result.text);
  }

  async function speech({ text, language = "en", voice = "female", isHurried = false } = {}) {
    const chunks = typeof text === "string" ? speechChunks(text, language) : [];
    if (chunks.length === 0) return { code: "empty" };
    const [synth, speaker] = await Promise.all([tts(), timbre(voice)]);
    const mark = WHISPER_LANGUAGE[language] ? language : "na";
    const parts = [];
    for (const chunk of chunks) {
      const out = await synth(`<${mark}>${chunk}</${mark}>`, {
        speaker_embeddings: speaker,
        num_inference_steps: 5,
        speed: isHurried ? 1.25 : 1.05,
      });
      if (out && out.audio && out.audio.length) parts.push(toPcm24(out.audio, out.sampling_rate || 44100));
    }
    return parts.length ? joined(parts) : { code: "empty" };
  }

  async function forget(kind) {
    const cache = await caches.open(MODEL_CACHE);
    for (const request of await cache.keys()) {
      if (request.url.includes(`/${modelFor(kind, device).id}/`)) await cache.delete(request);
    }
  }

  // Download (or load from cache) every needed model with combined progress, then run each once
  // so a broken file is found here, and the first sentence of a call does not wait.
  async function prepare({ withVoice = true, onProgress } = {}) {
    const totals = new Map();
    const loaded = new Map();
    const expected = totalMegabytes(device, withVoice) * 1e6;
    const add = (values) => [...values].reduce((a, b) => a + b, 0);
    progress = (event) => {
      if (!event || event.status !== "progress" || !event.file) return;
      const file = `${event.name || ""}/${event.file}`;
      if (event.total) totals.set(file, event.total);
      loaded.set(file, event.loaded || 0);
      const total = Math.max(expected, add(totals.values()));
      if (typeof onProgress === "function") onProgress(Math.min(0.99, add(loaded.values()) / total));
    };
    let kind = "asr";
    try {
      const recognizer = await asr();
      await recognizer(new Float32Array(16000), { task: "transcribe", language: "english" });
      if (withVoice) {
        kind = "tts";
        await Promise.all(Object.keys(VOICES).map(timbre));
        await speech({ text: "hello", language: "en" });
      }
    } catch (error) {
      // A file that cannot be read must not stay: the next try would find it again. The other model is whole.
      if (canDownload && (error instanceof SyntaxError || /protobuf|multiple of 4/i.test(String(error)))) await forget(kind);
      if (!isIncomplete) throw error;
      isIncomplete = false;
      throw Object.assign(new Error("model files are missing", { cause: error }), { code: "modelsMissing" });
    } finally {
      progress = null;
    }
    // On a full disk the library only logs that a file was not kept. The next call would miss it.
    const kept = new Set((await (await caches.open(MODEL_CACHE)).keys()).map(({ url }) => pinnedUrl(url, device)));
    if ([...downloaded].some((url) => !kept.has(url))) throw Object.assign(new Error("model files were not kept"), { problem: "noSpace" });
    if (typeof onProgress === "function") onProgress(1);
    return { ok: true, device };
  }

  return { transcribe, speech, prepare, device };
}
