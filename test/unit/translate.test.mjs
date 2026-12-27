// Translation packs in the browser's cache, and the engine that runs them.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { mock, test } from "node:test";

import { LANGUAGES } from "../../src/languages.mjs";
import { createTranslator } from "../../src/translate/engine.mjs";
import { PACKS, PACK_SOURCE } from "../../src/translate/pack-list.mjs";
import { PACK_CACHE, downloadPacks, legsOf, missingFiles, missingPackMegabytes, packsReady, readPack } from "../../src/translate/packs.mjs";

const TO_ENGLISH = { sourceLanguage: "tr", targetLanguage: "en" };
const TO_TURKISH = { sourceLanguage: "en", targetLanguage: "tr" };
const TO_GERMAN = { sourceLanguage: "tr", targetLanguage: "de" };
const urlOf = (leg, part) => PACK_SOURCE + PACKS[leg][part][0];

/** The browser's cache with some files in it. */
function fakeCaches(urls = []) {
  const files = new Map(urls.map((url) => [url, new Uint8Array([1])]));
  const cache = {
    keys: async () => [...files.keys()].map((url) => ({ url })),
    match: async (url) => (files.has(url) ? new Response(files.get(url)) : undefined),
    put: async (url, response) => void files.set(url, new Uint8Array(await response.arrayBuffer())),
    delete: async ({ url }) => files.delete(url),
  };
  return { files, open: mock.fn(async () => cache) };
}

/** Small files in place of the real ones for one test, with checksums that fit. */
function smallPack(t, leg) {
  const real = PACKS[leg];
  t.after(() => { PACKS[leg] = real; });
  const bodies = new Map();
  PACKS[leg] = Object.fromEntries(["model", "lex", "vocab"].map((part, i) => {
    const body = Buffer.from(`${leg} ${part}`.repeat(i + 1));
    bodies.set(`${PACK_SOURCE}${leg}.${part}`, body);
    return [part, [`${leg}.${part}`, body.length, crypto.createHash("sha256").update(body).digest("hex")]];
  }));
  return bodies;
}

test("every language of MeetVoice has a pack in both directions, each file with a size and a checksum", () => {
  const legs = LANGUAGES.filter((code) => code !== "en").flatMap((code) => [`${code}-en`, `en-${code}`]);
  assert.deepEqual(Object.keys(PACKS).sort(), legs.sort());
  for (const [leg, { version, ...files }] of Object.entries(PACKS)) {
    assert.match(version, /^\d+\.\d+$/, leg);
    assert.ok(files.model && files.lex && (files.vocab || (files.srcvocab && files.trgvocab)), leg);
    for (const [name, bytes, sha256] of Object.values(files)) {
      assert.match(name, /^[\w-]+\.(bin|spm)$/, leg);
      assert.ok(bytes > 1e5 && bytes < 1e8, `${leg} ${name}`);
      assert.match(sha256, /^[0-9a-f]{64}$/, leg);
    }
  }
  assert.match(PACK_SOURCE, /^https:\/\/firefox-settings-attachments\.cdn\.mozilla\.net\//);
});

test("two languages without English go through English, and a shared pack counts once", async () => {
  assert.deepEqual(legsOf(TO_ENGLISH), ["tr-en"]);
  assert.deepEqual(legsOf(TO_TURKISH), ["en-tr"]);
  assert.deepEqual(legsOf(TO_GERMAN), ["tr-en", "en-de"]);
  const caches = fakeCaches();
  assert.equal(await missingPackMegabytes([TO_ENGLISH, TO_TURKISH], caches), 44);
  assert.equal((await missingFiles([TO_ENGLISH, TO_GERMAN], caches)).length, 6);
  assert.equal(caches.open.mock.calls[0].arguments[0], PACK_CACHE);
  assert.equal(await missingPackMegabytes([], caches), 0);
});

test("a pack is ready when every file of it is here", async () => {
  const all = ["model", "lex", "vocab"].map((part) => urlOf("tr-en", part));
  assert.equal(await packsReady([TO_ENGLISH], fakeCaches(all)), true);
  assert.equal(await packsReady([TO_ENGLISH], fakeCaches(all.slice(1))), false);
  assert.equal(await packsReady([TO_ENGLISH, TO_TURKISH], fakeCaches(all)), false);
  assert.equal(await packsReady([TO_ENGLISH], { open: async () => { throw new Error("no cache"); } }), false);
});

test("a download is checked, kept, and goes on where it stopped", async (t) => {
  const bodies = smallPack(t, "tr-en");
  const old = `${PACK_SOURCE}00000000-0000-0000-0000-000000000000.bin`;
  const caches = fakeCaches([old, urlOf("en-tr", "model")]);
  const progress = [];
  let isDown = true;
  const fetchImpl = mock.fn(async (url) => {
    if (isDown && url.endsWith(".vocab")) return new Response(null, { status: 503 });
    return new Response(bodies.get(url));
  });
  const run = () => downloadPacks([TO_ENGLISH], { caches, fetchImpl, onProgress: (value) => progress.push(value) });
  await assert.rejects(run(), /503/);
  assert.equal(await packsReady([TO_ENGLISH], caches), false);
  isDown = false;
  await run();
  assert.equal(await packsReady([TO_ENGLISH], caches), true);
  assert.deepEqual(fetchImpl.mock.calls.map(({ arguments: [url] }) => url.split(".").at(-1)), ["model", "lex", "vocab", "vocab"], "what is here is not asked for again");
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((value) => value > 0 && value <= 1));
  assert.deepEqual([caches.files.has(old), caches.files.has(urlOf("en-tr", "model"))], [false, true], "files of older packs are gone, other languages stay");
  const pack = await readPack("tr-en", caches);
  assert.equal(Buffer.from(pack.lex).toString(), "tr-en lextr-en lex");
});

test("a file that is not the right one is never kept", async (t) => {
  const bodies = smallPack(t, "tr-en");
  for (const change of [(body) => body.subarray(1), (body) => Buffer.concat([body, body]), (body) => Buffer.alloc(body.length)]) {
    const caches = fakeCaches();
    await assert.rejects(downloadPacks([TO_ENGLISH], { caches, fetchImpl: async (url) => new Response(change(bodies.get(url))) }));
    assert.equal(caches.files.size, 0);
  }
});

test("a pack that is not here is told apart from an engine that does not start", async () => {
  await assert.rejects(readPack("tr-en", fakeCaches()), { code: "packMissing" });
});

/** An engine that writes down what it was asked. */
function fakeEngine() {
  const seen = { models: [], used: [], freed: 0, starts: 0 };
  class Vector {
    items = [];
    push_back(item) { this.items.push(item); }
    get(index) { return this.items[index]; }
    delete() { seen.freed += 1; }
  }
  const answer = (name, texts) => {
    if (texts.get(0) === "break") throw new Error("engine");
    seen.used.push(name);
    const answers = new Vector();
    answers.push_back({ getTranslatedText: () => ` ${name}: ${texts.get(0)} ` });
    return answers;
  };
  const engine = {
    AlignedMemory: class {
      constructor(size, alignment) { Object.assign(this, { alignment, data: new Uint8Array(size) }); }
      getByteArrayView() { return this.data; }
    },
    AlignedMemoryList: Vector,
    VectorString: Vector,
    VectorResponseOptions: Vector,
    TranslationModel: class {
      constructor(from, to, options, model, lex, words, quality) {
        this.name = `${from}-${to}`;
        seen.models.push({ name: this.name, options, model, lex, words: words.items.length, quality });
      }
    },
    BlockingService: class {
      translate(model, texts) { return answer(model.name, texts); }
      translateViaPivoting(first, second, texts) { return answer(`${first.name}+${second.name}`, texts); }
    },
  };
  const loadBergamot = (options) => {
    seen.starts += 1;
    setImmediate(options.onRuntimeInitialized);
    return engine;
  };
  return { seen, loadBergamot };
}

test("the engine starts once, loads each pack once and frees what a sentence used", async () => {
  const { seen, loadBergamot } = fakeEngine();
  const bytes = (...values) => new Uint8Array(values).buffer;
  const readPack = mock.fn(async (leg) => (leg === "en-ja" ? { model: bytes(1), lex: bytes(2), srcvocab: bytes(3), trgvocab: bytes(4) } : { model: bytes(1, 2), lex: bytes(3), vocab: bytes(4) }));
  const translator = createTranslator({ loadBergamot, readEngine: async () => bytes(0), readPack });
  const [english, german, japanese] = await Promise.all([TO_ENGLISH, TO_GERMAN, { sourceLanguage: "en", targetLanguage: "ja" }].map(translator.create));
  assert.equal(seen.starts, 1);
  assert.deepEqual(readPack.mock.calls.map(({ arguments: [leg] }) => leg), ["tr-en", "en-de", "en-ja"]);
  assert.equal(english.translate("  Merhaba \n dünya "), "tr-en: Merhaba dünya");
  assert.equal(german.translate("Merhaba"), "tr-en+en-de: Merhaba");
  assert.equal(japanese.translate("Hello"), "en-ja: Hello");
  assert.equal(english.translate("   "), "");
  assert.equal(seen.freed, 9);
  assert.throws(() => english.translate("break"), /engine/);
  assert.equal(seen.freed, 11, "also after a failure");
  const [first] = seen.models;
  assert.deepEqual([first.model.alignment, first.lex.alignment, [...first.model.data], first.quality], [256, 64, [1, 2], null]);
  assert.match(first.options, /^beam-size: 1\n.*gemm-precision: int8shiftAlphaAll\n/s);
  assert.deepEqual(seen.models.map(({ words }) => words), [1, 1, 2]);
});

test("a pack that was missing can be used once it is here", async () => {
  const { loadBergamot } = fakeEngine();
  let isHere = false;
  const readPack = async () => {
    if (!isHere) throw Object.assign(new Error("missing"), { code: "packMissing" });
    return { model: new ArrayBuffer(1), lex: new ArrayBuffer(1), vocab: new ArrayBuffer(1) };
  };
  const translator = createTranslator({ loadBergamot, readEngine: async () => new ArrayBuffer(1), readPack });
  await assert.rejects(translator.create(TO_ENGLISH), { code: "packMissing" });
  isHere = true;
  assert.equal((await translator.create(TO_ENGLISH)).translate("a"), "tr-en: a");
});

test("the engine in the package is the one Mozilla publishes, and it starts", async () => {
  const folder = new URL("../../vendor/bergamot/", import.meta.url);
  const wasm = fs.readFileSync(new URL("bergamot-translator.wasm", folder));
  assert.equal(crypto.createHash("sha256").update(wasm).digest("hex"), "a3a89d9ad0a4ed8f27bf3e403701b23f5709816f6376438503f2fa5b0182c2dc");
  const code = fs.readFileSync(new URL("bergamot-translator.js", folder), "utf8");
  assert.match(code, /Mozilla Public/, "the file keeps its licence notice");
  const loadBergamot = new Function("require", "__dirname", `${code}\nreturn loadBergamot;`)(createRequire(import.meta.url), "");
  const engine = await new Promise((resolve, reject) => {
    const module = loadBergamot({ wasmBinary: wasm, print() {}, onAbort: reject, onRuntimeInitialized: () => setImmediate(() => resolve(module)) });
  });
  for (const name of ["BlockingService", "TranslationModel", "AlignedMemory", "AlignedMemoryList", "VectorString", "VectorResponseOptions"]) {
    assert.equal(typeof engine[name], "function", name);
  }
});
