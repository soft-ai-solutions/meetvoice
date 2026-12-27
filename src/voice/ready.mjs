// Are the speech models on this device? Cheap check for the popup: no model library is loaded.
// Ready means: the setup page finished a download of the current models, and the browser cache
// still holds their weights (the browser may evict caches when the disk is full).

import { MODEL_CACHE, MODELS, MODELS_KEY, VOICES, modelFor, modelKey, voiceUrl } from "./models.mjs";

// The GPU path needs 16-bit shaders (the turbo recognizer is q4f16). Without them: CPU.
export async function pickDevice(gpu = globalThis.navigator && globalThis.navigator.gpu) {
  if (!gpu || typeof gpu.requestAdapter !== "function") return "wasm";
  try {
    const adapter = await gpu.requestAdapter();
    return adapter && adapter.features && adapter.features.has("shader-f16") ? "webgpu" : "wasm";
  } catch {
    return "wasm";
  }
}

export async function modelsReady({ storage, caches = globalThis.caches, withVoice = true } = {}) {
  if (!storage || typeof storage.get !== "function" || !caches) return { ok: false };
  const saved = (await storage.get(MODELS_KEY))[MODELS_KEY];
  if (!saved || !Object.hasOwn(MODELS.asr, String(saved.device))) return { ok: false };
  const { device } = saved;
  const kinds = withVoice ? ["asr", "tts"] : ["asr"];
  if (kinds.some((kind) => saved[kind] !== modelKey(kind, device))) return { ok: false };
  try {
    const cache = await caches.open(MODEL_CACHE);
    const urls = (await cache.keys()).map((request) => request.url);
    const hasWeights = (kind) => urls.some((url) => url.includes(`/${modelFor(kind, device).id}/`) && url.endsWith(".onnx"));
    if (!kinds.every(hasWeights)) return { ok: false };
    if (withVoice && !Object.keys(VOICES).every((voice) => urls.includes(voiceUrl(voice, device)))) return { ok: false };
  } catch {
    return { ok: false };
  }
  return { ok: true, device };
}

export async function markModelsReady(storage, device, withVoice = true) {
  const saved = (await storage.get(MODELS_KEY))[MODELS_KEY];
  const value = { device, asr: modelKey("asr", device) };
  if (withVoice) value.tts = modelKey("tts", device);
  // A download without the voice does not forget a voice that is already there.
  else if (saved && saved.device === device && saved.tts) value.tts = saved.tts;
  await storage.set({ [MODELS_KEY]: value });
}

/** Files of models that are no longer used give their space back. Returns how many. */
export async function dropOldModels(device, caches = globalThis.caches) {
  const cache = await caches.open(MODEL_CACHE);
  const current = ["asr", "tts"].map((kind) => modelFor(kind, device)).map(({ id }) => `/${id}/`);
  let dropped = 0;
  for (const request of await cache.keys()) {
    if (!current.some((part) => request.url.includes(part)) && (await cache.delete(request))) dropped += 1;
  }
  return dropped;
}
