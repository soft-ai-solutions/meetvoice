// On-device speech: the Whisper and Supertonic wrapper, and model readiness.
// The model library is a fake here; the real models run in the e2e (test/e2e/extension.mjs).

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { cleanTranscript, createLocalVoice, int16ToFloat32, speechChunks, toPcm24 } from "../../src/voice/local.mjs";
import { MODEL_CACHE, MODELS, MODELS_KEY, VOICES, modelKey, otherVoice, pinnedUrl, totalMegabytes, voiceUrl } from "../../src/voice/models.mjs";
import { dropOldModels, markModelsReady, modelsReady, pickDevice } from "../../src/voice/ready.mjs";

function fakeLib({ text = " hello [Music] ", audio = new Float32Array([0, 0.5, -0.5, 1]), failFirst = false } = {}) {
  const env = { backends: { onnx: { wasm: {} } } };
  const calls = [];
  let failed = false;
  const pipeline = mock.fn(async (task, id, options) => {
    calls.push({ task, id, options });
    if (failFirst && !failed) {
      failed = true;
      throw new Error("network");
    }
    options.progress_callback({ status: "progress", name: id, file: "onnx/model.onnx", loaded: 50e6, total: 100e6 });
    if (task === "automatic-speech-recognition") return mock.fn(async () => ({ text }));
    return mock.fn(async () => ({ audio, sampling_rate: 24000 }));
  });
  return { lib: { env, pipeline }, env, calls, pipeline };
}

/** The browser's cache with a list of files that can be changed. */
function fakeCaches(urls = []) {
  return {
    urls,
    open: async (name) => {
      assert.equal(name, MODEL_CACHE);
      return {
        keys: async () => urls.map((url) => ({ url })),
        match: async (url) => (urls.includes(url) ? new Response(new Float32Array([1, 2]).buffer) : undefined),
        put: async (url) => void urls.push(url),
        delete: async ({ url }) => Boolean(urls.splice(urls.indexOf(url), 1).length),
      };
    },
  };
}
const fetchImpl = () => mock.fn(async () => new Response(new Float32Array([1, 2]).buffer));

test("audio helpers: int16 to float, up and down to 24 kHz int16, clipping", () => {
  assert.deepEqual(Array.from(int16ToFloat32(new Int16Array([0, 16384, -32768]))), [0, 0.5, -1]);
  const up = toPcm24(new Float32Array([0, 0.75, 0, -0.75]), 16000);
  assert.ok(up instanceof Int16Array);
  assert.deepEqual(Array.from(up), [0, 16384, 16384, 0, -16384, -24576]);
  assert.deepEqual(Array.from(toPcm24(new Float32Array([2, -2]), 24000)), [32767, -32768]);
  assert.equal(toPcm24(new Float32Array(0), 16000).length, 0);

  // 44.1 kHz down: a tone that 24 kHz can hold stays, one it cannot hold is weakened, not folded back.
  const tone = (hertz) => Float32Array.from({ length: 4410 }, (_, i) => Math.sin((2 * Math.PI * hertz * i) / 44100));
  const loudness = (pcm) => Math.sqrt(pcm.reduce((sum, value) => sum + (value / 32768) ** 2, 0) / pcm.length);
  assert.equal(toPcm24(tone(440), 44100).length, 2400);
  assert.ok(loudness(toPcm24(tone(440), 44100)) > 0.68);
  assert.ok(loudness(toPcm24(tone(20000), 44100)) < 0.2);
});

test("transcripts drop Whisper's non-speech tags", () => {
  assert.equal(cleanTranscript(" [Music] Merhaba (alkış) dünya ♪♪ *gülüşmeler* "), "Merhaba dünya");
  assert.equal(cleanTranscript("[BLANK_AUDIO]"), "");
  assert.equal(cleanTranscript(undefined), "");
});

test("Whisper's invented subtitle lines are dropped only when they are the whole transcript", () => {
  for (const made of ["Altyazı M.K.", "İzlediğiniz için teşekkürler.", "Thanks for watching!", " Thank you for watching. ", "ご視聴ありがとうございました。", "Untertitel der Amara.org-Community"]) {
    assert.equal(cleanTranscript(made), "", made);
  }
  assert.equal(cleanTranscript("Toplantıyı izlediğiniz için teşekkürler, şimdi sorulara geçelim."),
    "Toplantıyı izlediğiniz için teşekkürler, şimdi sorulara geçelim.");
  assert.equal(cleanTranscript("Thank you."), "Thank you.");
});

test("long text is read in pieces that end where a speaker would breathe", () => {
  assert.deepEqual(speechChunks("  <b> Merhaba </b>  ", "tr"), ["b Merhaba /b"], "no language marks from the text");
  assert.deepEqual(speechChunks("   ", "tr"), []);
  const sentence = "Bugün satış rakamlarını konuşacağız. ";
  const pieces = speechChunks(sentence.repeat(12), "tr");
  assert.ok(pieces.length > 1);
  for (const piece of pieces) {
    assert.ok(piece.length <= 300);
    assert.match(piece, /\.$/);
  }
  assert.equal(pieces.join(" "), sentence.repeat(12).trim(), "no word is lost");
  assert.equal(speechChunks("ğ".repeat(700), "tr").join("").length, 600, "a monologue is cut at 600");
  for (const piece of speechChunks("今日は売上について話します。".repeat(20), "ja")) assert.ok(piece.length <= 120);
});

test("models are pinned to commits, and the package names the exact runtime", () => {
  for (const kind of Object.values(MODELS)) {
    for (const { revision, id } of Object.values(kind)) {
      assert.match(revision, /^[0-9a-f]{40}$/);
      assert.equal(/mms-tts/i.test(id), false, "that voice may not be used commercially");
    }
  }
  assert.equal(MODELS.asr.webgpu.id, "onnx-community/whisper-large-v3-turbo");
  assert.equal(totalMegabytes("webgpu"), 564 + 200);
  assert.equal(totalMegabytes("webgpu", false), 564);
  assert.equal(totalMegabytes("wasm"), 77 + 207);
  assert.notEqual(modelKey("asr", "webgpu"), modelKey("asr", "wasm"));
  assert.match(voiceUrl("male", "wasm"), /\/resolve\/[0-9a-f]{40}\/voices\/M1\.bin$/);
  assert.equal(otherVoice("male"), "female");
  assert.equal(otherVoice("female"), "male");
});

test("the runtime loads from the extension, not a CDN, and the local voice transcribes and speaks", async () => {
  const fake = fakeLib();
  const caches = fakeCaches();
  const fetching = fetchImpl();
  const voice = createLocalVoice({ lib: fake.lib, device: "webgpu", getURL: (p) => `chrome-extension://id/${p}`, caches, canDownload: true, fetchImpl: fetching });
  assert.equal(fake.env.allowLocalModels, false);
  assert.equal(fake.env.backends.onnx.wasm.wasmPaths, "chrome-extension://id/ort/");
  assert.equal(fake.env.backends.onnx.wasm.numThreads, 1);

  assert.equal(await voice.transcribe(new Int16Array(0), "tr"), "");
  assert.equal(fake.pipeline.mock.calls.length, 0, "no model load for empty audio");
  assert.equal(await voice.transcribe(new Int16Array([100, -100]), "tr"), "hello");
  const { id, options } = fake.calls[0];
  assert.deepEqual([id, options.revision, options.device, options.dtype],
    [MODELS.asr.webgpu.id, MODELS.asr.webgpu.revision, "webgpu", MODELS.asr.webgpu.dtype]);
  const recognizer = await fake.pipeline.mock.calls[0].result;
  assert.ok(recognizer.mock.calls[0].arguments[0] instanceof Float32Array);
  assert.deepEqual(recognizer.mock.calls[0].arguments[1], { task: "transcribe", language: "turkish" });

  const pcm = await voice.speech({ text: "IŞIK", language: "tr", voice: "male" });
  assert.ok(pcm instanceof Int16Array);
  assert.equal(pcm.length, 4);
  assert.equal(fake.calls[1].id, MODELS.tts.webgpu.id);
  const synth = await fake.pipeline.mock.calls[1].result;
  const [words, how] = synth.mock.calls[0].arguments;
  assert.equal(words, "<tr>IŞIK</tr>");
  assert.deepEqual([...how.speaker_embeddings], [1, 2]);
  assert.equal(fetching.mock.calls[0].arguments[0], voiceUrl("male", "webgpu"));
  await voice.speech({ text: "again", language: "tr", voice: "male" });
  assert.equal(fake.pipeline.mock.calls.length, 2, "each model loads once");
  assert.equal(fetching.mock.calls.length, 1, "the sound of a voice too");
  assert.equal((await voice.speech({ text: "a sentence, ".repeat(40), language: "en" })).length % 4, 0, "pieces are joined");
  assert.deepEqual(await voice.speech({ text: "   ", language: "en" }), { code: "empty" });
});

test("a voice that is already stored needs no network, and a failed one is retried", async () => {
  const stored = fetchImpl();
  await createLocalVoice({ lib: fakeLib().lib, caches: fakeCaches([voiceUrl("female", "wasm")]), fetchImpl: stored }).speech({ text: "hi" });
  assert.equal(stored.mock.calls.length, 0);
  let isDown = true;
  const voice = createLocalVoice({
    lib: fakeLib().lib,
    caches: fakeCaches(),
    canDownload: true,
    fetchImpl: async () => (isDown ? new Response("", { status: 503 }) : new Response(new Float32Array([1]).buffer)),
  });
  await assert.rejects(voice.speech({ text: "hi" }), /503/);
  isDown = false;
  assert.ok((await voice.speech({ text: "hi" })) instanceof Int16Array);
});

const HUB = "https://huggingface.co";

test("every address is pinned to our commit, also those the library asks for without one", async () => {
  const { id, revision } = MODELS.asr.webgpu;
  const fake = fakeLib();
  const fetching = fetchImpl();
  createLocalVoice({ lib: fake.lib, device: "webgpu", caches: fakeCaches(), canDownload: true, fetchImpl: fetching });
  const options = { headers: { Range: "bytes=0-0" } };
  await fake.env.fetch(`${HUB}/${id}/resolve/main/config.json`, options);
  assert.deepEqual(fetching.mock.calls[0].arguments, [`${HUB}/${id}/resolve/${revision}/config.json`, options]);
  assert.equal(pinnedUrl(`${HUB}/someone/else/resolve/main/config.json`, "webgpu"), null);
  assert.equal(pinnedUrl(voiceUrl("male", "wasm"), "wasm"), voiceUrl("male", "wasm"));
});

test("a call asks the network for nothing: files come from the cache, and what is not there is not there", async () => {
  const { id, revision } = MODELS.asr.wasm;
  const here = `${HUB}/${id}/resolve/${revision}/config.json`;
  const fetching = fetchImpl();
  const fake = fakeLib();
  createLocalVoice({ lib: fake.lib, device: "wasm", caches: fakeCaches([here]), getURL: (p) => `chrome-extension://id/${p}`, fetchImpl: fetching });
  assert.equal((await fake.env.fetch(`${HUB}/${id}/resolve/main/config.json`)).status, 200);
  assert.equal((await fake.env.fetch(`${HUB}/${id}/resolve/main/tokenizer_config.json`)).status, 404);
  assert.equal(fetching.mock.calls.length, 0);
  // The runtime inside the extension is not the network.
  await fake.env.fetch("chrome-extension://id/ort/runtime.wasm");
  assert.equal(fetching.mock.calls.length, 1);
  await assert.rejects(fake.env.fetch("https://example.com/file"), /not a file of MeetVoice/);
  assert.equal(fetching.mock.calls.length, 1);
});

test("missing model files are told apart from other failures", async () => {
  const { id } = MODELS.asr.wasm;
  const { env } = fakeLib().lib;
  const lib = {
    env,
    pipeline: async () => {
      const { status } = await env.fetch(`${HUB}/${id}/resolve/main/onnx/encoder_model.onnx`);
      throw new Error(`status ${status}`);
    },
  };
  await assert.rejects(createLocalVoice({ lib, device: "wasm", caches: fakeCaches() }).prepare(), { code: "modelsMissing" });
  const broken = { env, pipeline: async () => { throw new Error("no graphics memory"); } };
  await assert.rejects(createLocalVoice({ lib: broken, device: "wasm", caches: fakeCaches() }).prepare(), (error) => error.code === undefined);
  await assert.rejects(createLocalVoice({ lib: fakeLib().lib, caches: fakeCaches() }).prepare(), { code: "modelsMissing" }, "the sound of a voice counts too");
});

test("a voice that has fallen behind speaks faster", async () => {
  const fake = fakeLib();
  const voice = createLocalVoice({ lib: fake.lib, caches: fakeCaches([voiceUrl("female", "wasm")]) });
  await voice.speech({ text: "hi" });
  await voice.speech({ text: "hi", isHurried: true });
  const synth = await fake.pipeline.mock.calls[0].result;
  const [calm, hurried] = synth.mock.calls.map(({ arguments: [, { speed }] }) => speed);
  assert.ok(calm < hurried);
});

test("a failed model load is retried on the next use", async () => {
  const fake = fakeLib({ failFirst: true });
  const voice = createLocalVoice({ lib: fake.lib });
  await assert.rejects(voice.transcribe(new Int16Array([1]), "en"), /network/);
  assert.equal(await voice.transcribe(new Int16Array([1]), "en"), "hello");
  assert.equal(fake.pipeline.mock.calls.length, 2);
});

test("prepare loads and runs every needed model once with progress that ends at 100%", async () => {
  for (const withVoice of [true, false]) {
    const fake = fakeLib();
    const caches = fakeCaches();
    const voice = createLocalVoice({ lib: fake.lib, device: "wasm", caches, canDownload: true, fetchImpl: fetchImpl() });
    const seen = [];
    assert.deepEqual(await voice.prepare({ withVoice, onProgress: (fraction) => seen.push(fraction) }), { ok: true, device: "wasm" });
    assert.deepEqual(fake.calls.map(({ id }) => id), withVoice ? [MODELS.asr.wasm.id, MODELS.tts.wasm.id] : [MODELS.asr.wasm.id]);
    assert.equal(caches.urls.length, withVoice ? Object.keys(VOICES).length : 0, "every voice is stored with the models");
    for (let i = 1; i < seen.length; i += 1) assert.ok(seen[i] >= seen[i - 1], "progress never goes back");
    assert.equal(seen.at(-1), 1);
    assert.ok(seen.slice(0, -1).every((value) => value < 1));
  }
});

test("device: WebGPU only with a real adapter that has 16-bit shaders", async () => {
  assert.equal(await pickDevice(undefined), "wasm");
  assert.equal(await pickDevice({ requestAdapter: async () => null }), "wasm");
  assert.equal(await pickDevice({ requestAdapter: async () => { throw new Error("blocked"); } }), "wasm");
  assert.equal(await pickDevice({ requestAdapter: async () => ({ features: new Set() }) }), "wasm");
  assert.equal(await pickDevice({ requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) }), "webgpu");
});

function fakeStorage() {
  const data = {};
  return { data, get: async (key) => ({ [key]: data[key] }), set: async (items) => void Object.assign(data, items) };
}
const weights = (kind, device) => `https://huggingface.co/${MODELS[kind][device].id}/resolve/x/onnx/model.onnx`;

test("ready needs the finished download, the weights and the voices, still in the cache", async () => {
  const storage = fakeStorage();
  const caches = fakeCaches();
  const ready = (withVoice) => modelsReady({ storage, caches, withVoice }).then(({ ok }) => ok);
  assert.equal(await ready(true), false);
  await markModelsReady(storage, "webgpu", true);
  assert.equal(await ready(true), false, "a flag without files");
  caches.urls.push(weights("asr", "webgpu"));
  assert.equal(await ready(false), true, "captions need no voice");
  assert.equal(await ready(true), false);
  caches.urls.push(weights("tts", "webgpu"), voiceUrl("female", "webgpu"));
  assert.equal(await ready(true), false, "one voice is missing");
  caches.urls.push(voiceUrl("male", "webgpu"));
  assert.deepEqual(await modelsReady({ storage, caches }), { ok: true, device: "webgpu" });
  storage.data[MODELS_KEY].tts = "old model";
  assert.equal(await ready(true), false, "a changed model downloads again");
  assert.equal(await ready(false), true);
  assert.deepEqual(await modelsReady({}), { ok: false });
  assert.deepEqual(await modelsReady({ storage, caches: { open: async () => { throw new Error("blocked"); } } }), { ok: false });
});

test("a later download without the voice does not forget the voice", async () => {
  const storage = fakeStorage();
  await markModelsReady(storage, "wasm", true);
  await markModelsReady(storage, "wasm", false);
  assert.equal(storage.data[MODELS_KEY].tts, modelKey("tts", "wasm"));
  await markModelsReady(storage, "webgpu", false);
  assert.equal(storage.data[MODELS_KEY].tts, undefined, "another device needs its own files");
});

test("files of models that are no longer used give their space back", async () => {
  const old = "https://huggingface.co/Xenova/mms-tts-eng/resolve/abc/onnx/model.onnx";
  const caches = fakeCaches([old, weights("asr", "wasm"), weights("asr", "webgpu"), voiceUrl("male", "webgpu")]);
  assert.equal(await dropOldModels("webgpu", caches), 2);
  assert.deepEqual(caches.urls, [weights("asr", "webgpu"), voiceUrl("male", "webgpu")]);
});

test("weights the browser did not keep are noticed before the setup page says ready", async () => {
  const { id, revision } = MODELS.asr.wasm;
  const url = `${HUB}/${id}/resolve/${revision}/onnx/encoder_model_quantized.onnx`;
  for (const isKept of [true, false]) {
    const fake = fakeLib();
    const caches = fakeCaches();
    const voice = createLocalVoice({ lib: fake.lib, device: "wasm", caches, canDownload: true, fetchImpl: fetchImpl() });
    await fake.env.fetch(url);
    if (isKept) caches.urls.push(url);
    const prepared = voice.prepare({ withVoice: false });
    if (isKept) await prepared;
    else await assert.rejects(prepared, { problem: "noSpace" });
  }
});

test("a file that cannot be read is forgotten, the other model and a cut connection keep theirs", async () => {
  const asr = weights("asr", "wasm");
  const files = [asr, weights("tts", "wasm"), voiceUrl("female", "wasm"), voiceUrl("male", "wasm")];
  const broken = [new SyntaxError("Unexpected token '<'"), new Error("protobuf parsing failed"), new RangeError("byte length of Float32Array should be a multiple of 4")];
  for (const [task, error, left] of [
    ...broken.map((one) => ["text-to-speech", one, [asr]]),
    ["automatic-speech-recognition", broken[1], files.slice(1)],
    ["text-to-speech", new TypeError("network error"), files],
  ]) {
    const { lib } = fakeLib();
    const { pipeline } = lib;
    lib.pipeline = async (asked, ...rest) => {
      if (asked === task) throw error;
      return pipeline(asked, ...rest);
    };
    const caches = fakeCaches([...files]);
    await assert.rejects(createLocalVoice({ lib, device: "wasm", caches, canDownload: true }).prepare(), error);
    assert.deepEqual(caches.urls, left);
  }
});

test("the page of a network filter is never kept as a voice", async () => {
  const { lib } = fakeLib();
  const caches = fakeCaches([weights("asr", "wasm")]);
  const page = async () => new Response("<p>no</p>...", { headers: { "content-type": "text/html; charset=utf-8" } });
  await assert.rejects(createLocalVoice({ lib, device: "wasm", caches, canDownload: true, fetchImpl: page }).prepare(), /not a model file/);
  assert.deepEqual(caches.urls, [weights("asr", "wasm")]);
});
