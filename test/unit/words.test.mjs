// A browser that has lost the words of the extension answers every question with "" (src/ui/i18n.mjs says when).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { afterEach } from "node:test";
import { LOCALES } from "../../src/ui/i18n.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FOLDERS = fs.readdirSync(path.join(ROOT, "extension/_locales")).filter((name) => !name.startsWith(".")).sort();
const catalogOf = (locale) => JSON.parse(fs.readFileSync(path.join(ROOT, `extension/_locales/${locale}/messages.json`), "utf8"));
const before = { chrome: globalThis.chrome, fetch: globalThis.fetch };
let asked = [];

async function freshWords(language, table = {}) {
  asked = [];
  globalThis.chrome = {
    i18n: { getUILanguage: () => language, getMessage: (key) => table[key] ?? "" },
    runtime: { getURL: (address) => path.join(ROOT, "extension", address) },
  };
  globalThis.fetch = async (file) => {
    asked.push(path.basename(path.dirname(file)));
    return new Response(fs.readFileSync(file, "utf8"));
  };
  return import(`../../src/ui/i18n.mjs?case=${Math.random()}`);
}

afterEach(() => Object.assign(globalThis, before));

test("the list of languages is the one of the package", () => assert.deepEqual(LOCALES, FOLDERS));

for (const locale of FOLDERS) {
  test(`${locale}: every text is read from the package, with its value in it`, async () => {
    const words = await freshWords(locale.replace("_", "-"));
    await words.loadWords();
    for (const [key, { message }] of Object.entries(catalogOf(locale))) {
      assert.equal(words.t(key, 42), message.replace(/\$VALUE\$/i, "42"), key);
      assert.doesNotMatch(words.t(key, 42), /\$/, key);
    }
    assert.equal(words.t("@@bidi_dir"), locale === "ar" ? "rtl" : "ltr");
  });
}

test("nothing is read while the browser knows the words, and an unknown key is never shown", async () => {
  const words = await freshWords("tr", { "@@extension_id": "abc", running: "Çalışıyor" });
  await words.loadWords();
  assert.equal(words.t("running"), "Çalışıyor");
  assert.equal(words.t("noSuchKey"), "");
  assert.deepEqual(asked, []);
});

test("a caption for the call comes from the package too", async () => {
  await freshWords("de");
  const { relayToMeet } = await import("../../extension/service-worker.js");
  const { SESSION_KEY } = await import("../../src/session/keys.mjs");
  const sent = [];
  const key = Object.keys(catalogOf("de")).find((name) => name.startsWith("problem"));
  await relayToMeet({ tabId: 7, payload: { type: "caption", key } }, {
    ...globalThis.chrome,
    storage: { session: { get: async () => ({ [SESSION_KEY]: { tabId: 7 } }) } },
    tabs: { sendMessage: async (_tab, message) => sent.push(message) },
  });
  assert.deepEqual(sent, [{ type: "caption", text: catalogOf("de")[key].message }]);
});
