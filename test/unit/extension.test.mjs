// What the package may do and say.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { page, read, root } from "./helpers.mjs";

const list = (dir) => fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
const LOCALES = fs.readdirSync(path.join(root, "extension/_locales")).filter((name) => !name.startsWith("."));
const catalog = (locale) => JSON.parse(read(`extension/_locales/${locale}/messages.json`));
const english = catalog("en");
const manifest = JSON.parse(read("extension/manifest.json"));

test("no cloud speech service, no markup from text, no old voice", () => {
  for (const file of [...list("extension"), ...list("src")].filter((name) => /\.(m?js|html|json)$/.test(name))) {
    const code = read(file);
    for (const word of ["elevenlabs", "xi-api-key", "innerHTML", "insertAdjacentHTML", ":3900", "Xenova/mms-tts", "storage.sync"]) {
      assert.equal(code.includes(word), false, `${file}: ${word}`);
    }
  }
});

test("the manifest asks for tab capture, an offscreen document, storage and Meet, nothing else", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, "138");
  assert.equal(manifest.default_locale, "en");
  assert.deepEqual(manifest.permissions, ["tabCapture", "offscreen", "storage"]);
  assert.deepEqual(manifest.host_permissions, ["https://meet.google.com/*"]);
  assert.equal(manifest.optional_permissions, undefined);
  assert.equal(manifest.externally_connectable, undefined);
  // WebAssembly for the models, nothing else: no eval, no remote scripts.
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'");
  const [hook, bridge] = manifest.content_scripts;
  assert.deepEqual([hook.js, hook.world, hook.run_at], [["page-hook-entry.js"], "MAIN", "document_start"]);
  // The Edge store refuses a content script whose name does not end in .js.
  for (const { js } of manifest.content_scripts) for (const file of js) assert.match(file, /\.js$/);
  assert.deepEqual([bridge.js, bridge.world, bridge.run_at], [["bridge.js"], "ISOLATED", "document_start"]);
  for (const { matches } of [hook, bridge]) assert.deepEqual(matches, ["https://meet.google.com/*"]);
  assert.equal(manifest.background.service_worker, "service-worker.js");
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.commands._execute_action.suggested_key.default, "Alt+Shift+M");
  assert.match(read("extension/offscreen.html"), /offscreen-entry\.mjs/);
  assert.match(read("extension/capture-worklet-entry.mjs"), /registerProcessor/);
});

test("the version is the same everywhere", () => {
  const { version } = JSON.parse(read("package.json"));
  assert.equal(manifest.version, version);
  assert.equal(JSON.parse(read("package-lock.json")).version, version);
});

test("every language has every sentence, with the same number in it", () => {
  assert.equal(LOCALES.length, 12);
  for (const locale of LOCALES) {
    const words = catalog(locale);
    assert.deepEqual(Object.keys(words), Object.keys(english), locale);
    for (const [key, { message, placeholders }] of Object.entries(words)) {
      assert.ok(message.trim(), `${locale}.${key}`);
      assert.equal(message.includes("\u2014"), false, `${locale}.${key} has an em dash`);
      assert.equal(message.includes("$VALUE$"), english[key].message.includes("$VALUE$"), `${locale}.${key}`);
      assert.deepEqual(placeholders, english[key].placeholders, `${locale}.${key}`);
    }
    assert.ok(words.extName.message.length <= 45, locale);
    assert.ok(words.extDescription.message.length <= 132, locale);
  }
});

test("every sentence is used, and every sentence that is asked for exists", () => {
  const code = [...list("src"), ...list("extension").filter((file) => !file.includes("_locales") && /\.(m?js|html|json)$/.test(file))].map(read).join("\n");
  for (const key of Object.keys(english)) assert.ok(code.includes(`"${key}"`) || code.includes(`__MSG_${key}__`), `${key} is never used`);
  for (const [, key] of code.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) assert.ok(english[key], key);
  for (const [, key] of code.matchAll(/\bt\("([^"]+)"/g)) assert.ok(english[key] || key === "@@bidi_dir", key);
});

test("the pages use our own controls and give every button a name", () => {
  for (const file of ["extension/popup.html", "extension/options.html"]) {
    const doc = page(file);
    for (const node of doc.all()) {
      assert.equal(["select", "input", "dialog", "details"].includes(node.tag), false, `${file}: ${node.tag}`);
      if (node.tag !== "button") continue;
      assert.equal(node.type, "button");
      const named = [node, ...node.all()].some((part) => part.matches("[data-i18n],[data-i18n-aria-label]"));
      assert.ok(named || ["main"].includes(node.id), `${file}: ${node.id || node.className}`);
    }
    const ids = [...doc.all()].map((node) => node.id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, `${file} has an id twice`);
  }
});

test("no text is smaller than 13 px and both colour schemes are designed", () => {
  const css = read("extension/ui.css");
  for (const [, size] of css.matchAll(/font(?:-size)?:[^;]*?([\d.]+)px/g)) assert.ok(Number(size) >= 13, size);
  assert.match(css, /prefers-color-scheme: dark/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});
