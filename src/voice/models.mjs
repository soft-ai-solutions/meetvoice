// On-device speech models. Revisions are pinned commits so a repo change cannot alter what runs.
// webgpu (a GPU with 16-bit shaders): Whisper large-v3-turbo, q4f16. Its Turkish is far better
//   than base: in a real 17 s Turkish recording base heard "satış rakamlarını" as
//   "satış ve kanlarını" and the translation said "sales and blood".
// wasm: CPU fallback, Whisper base q8 (turbo is far too slow without a GPU).
// Voice: Supertonic 3, one model for every language. On the CPU only the denoiser is quantized:
//   a quantized vocoder is unintelligible.
// Licences: Whisper Apache-2.0 / MIT, Supertonic 3 OpenRAIL-M (commercial use allowed; people must
//   be told that they hear a machine).

export const MODEL_CACHE = "transformers-cache";
export const MODELS_KEY = "meetvoice.models.v2";

const HUB = "https://huggingface.co";
const SUPERTONIC = {
  id: "open-world-group/Supertonic-3-ONNX",
  revision: "0642207fc25f1a390cde0d7a4536de477d372b4a",
};

export const MODELS = {
  asr: {
    webgpu: {
      id: "onnx-community/whisper-large-v3-turbo",
      revision: "360ebcde2559d60bb474678be3c1de9ef347d01a",
      dtype: { encoder_model: "q4f16", decoder_model_merged: "q4f16" },
      megabytes: 564,
    },
    wasm: {
      id: "onnx-community/whisper-base",
      revision: "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c",
      dtype: { encoder_model: "q8", decoder_model_merged: "q8" },
      megabytes: 77,
    },
  },
  tts: {
    webgpu: { ...SUPERTONIC, dtype: "fp16", megabytes: 200 },
    wasm: {
      ...SUPERTONIC,
      dtype: { text_encoder: "fp32", latent_denoiser: "q8", voice_decoder: "fp32" },
      megabytes: 207,
    },
  },
};

export const VOICES = { female: "F1", male: "M1" };
// The translation read to the user sounds different from the voice sent to the others.
export const otherVoice = (voice) => (voice === "male" ? "female" : "male");

export const modelFor = (kind, device) => MODELS[kind][device] || MODELS[kind].wasm;

export function voiceUrl(voice, device) {
  const { id, revision } = modelFor("tts", device);
  return `${HUB}/${id}/resolve/${revision}/voices/${VOICES[voice] || VOICES.female}.bin`;
}

/** The same file at the commit we use, for any address of one of our models. Else null. */
export function pinnedUrl(url, device) {
  const [, id, file] = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/.exec(url) || [];
  const model = ["asr", "tts"].map((kind) => modelFor(kind, device)).find((one) => one.id === id);
  return model ? `${HUB}/${id}/resolve/${model.revision}/${file}` : null;
}

export function totalMegabytes(device, withVoice = true) {
  return modelFor("asr", device).megabytes + (withVoice ? modelFor("tts", device).megabytes : 0);
}

/** Changes whenever the files of a model change. */
export function modelKey(kind, device) {
  const { id, revision, dtype } = modelFor(kind, device);
  return `${device}|${id}@${revision}:${JSON.stringify(dtype)}`;
}
