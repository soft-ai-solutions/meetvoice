// Translation on this computer with Bergamot, the engine behind the page translation of Firefox.
// A sentence takes a few hundredths of a second, so it runs where it is called, without a worker.
// loadBergamot comes from vendor/bergamot/bergamot-translator.js, readEngine() gives its WebAssembly.

import { legsOf } from "./packs.mjs";

// Where the engine wants each file to begin in memory.
const ALIGNMENT = { model: 256, lex: 64, vocab: 64, srcvocab: 64, trgvocab: 64 };
// The settings Firefox uses for the same packs (toolkit/components/translations).
const OPTIONS = Object.entries({
  "beam-size": 1,
  normalize: 1.0,
  "word-penalty": 0,
  "max-length-break": 128,
  "mini-batch-words": 1024,
  workspace: 128,
  "max-length-factor": 2.0,
  "skip-cost": true,
  "cpu-threads": 0,
  quiet: true,
  "quiet-translation": true,
  "gemm-precision": "int8shiftAlphaAll",
  alignment: "soft",
}).map(([name, value]) => `${name}: ${value}\n`).join("");

function startEngine(loadBergamot, wasmBinary) {
  return new Promise((resolve, reject) => {
    const engine = loadBergamot({
      INITIAL_MEMORY: 41_943_040,
      wasmBinary,
      print() {},
      onAbort: (reason) => reject(new Error(`translation engine: ${reason}`)),
      // The engine is complete one step after it says so.
      onRuntimeInitialized: () => void Promise.resolve().then(() => resolve(engine)),
    });
  });
}

export function createTranslator({ loadBergamot, readEngine, readPack }) {
  let started = null;
  const models = new Map();

  // A failed start may be tried again.
  const start = () => (started ??= (async () => {
    const engine = await startEngine(loadBergamot, await readEngine());
    return { engine, service: new engine.BlockingService({ cacheSize: 0 }) };
  })().catch((error) => {
    started = null;
    throw error;
  }));

  async function load(leg) {
    const pack = await readPack(leg);
    const { engine } = await start();
    const place = (part) => {
      const memory = new engine.AlignedMemory(pack[part].byteLength, ALIGNMENT[part]);
      memory.getByteArrayView().set(new Uint8Array(pack[part]));
      return memory;
    };
    const words = new engine.AlignedMemoryList();
    for (const part of pack.vocab ? ["vocab"] : ["srcvocab", "trgvocab"]) words.push_back(place(part));
    const [from, to] = leg.split("-");
    return new engine.TranslationModel(from, to, OPTIONS, place("model"), place("lex"), words, null);
  }

  function modelOf(leg) {
    if (!models.has(leg)) {
      const model = load(leg);
      model.catch(() => models.delete(leg));
      models.set(leg, model);
    }
    return models.get(leg);
  }

  return {
    /** Loads what one direction needs. Fails with code "packMissing" when it was never downloaded. */
    async create(direction) {
      const [first, second] = await Promise.all(legsOf(direction).map(modelOf));
      const { engine, service } = await start();
      return {
        translate(text) {
          const plain = String(text).replace(/\s+/g, " ").trim();
          if (!plain) return "";
          const texts = new engine.VectorString();
          const options = new engine.VectorResponseOptions();
          let answers = null;
          try {
            texts.push_back(plain);
            options.push_back({ qualityScores: false, alignment: false, html: false });
            answers = second
              ? service.translateViaPivoting(first, second, texts, options)
              : service.translate(first, texts, options);
            return answers.get(0).getTranslatedText().trim();
          } finally {
            for (const used of [texts, options, answers]) used?.delete();
          }
        },
      };
    },
  };
}
