// Checks a built extension folder before it is zipped. Returns a list of problems (empty = ship it).
// Store reviewers reject remote code, missing files, wrong icon sizes, and broken locale keys;
// every one of those is caught here instead.

import fs from "node:fs";
import path from "node:path";

const ALLOWED = new Set([".json", ".js", ".mjs", ".html", ".css", ".png", ".wasm"]);
// The ONNX runtime (~27 MB WebAssembly) and the translation engine (5 MB) are the bulk; models are
// downloaded, never packaged.
export const SIZE_BUDGET = 40 * 1024 * 1024;
// Vendored Emscripten glue of ONNX Runtime and Bergamot: checked for presence, not for its internal
// style. The embind "new Function" path of ONNX Runtime is never reached by the inference used here.
const VENDOR = /^(ort|bergamot)\//;

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function referencedFiles(manifest) {
  const refs = [];
  if (manifest.background && manifest.background.service_worker) refs.push(manifest.background.service_worker);
  if (manifest.action && manifest.action.default_popup) refs.push(manifest.action.default_popup);
  if (manifest.options_ui && manifest.options_ui.page) refs.push(manifest.options_ui.page);
  for (const script of manifest.content_scripts || []) refs.push(...(script.js || []), ...(script.css || []));
  return refs;
}

function iconEntries(manifest) {
  const entries = Object.entries(manifest.icons || {});
  if (manifest.action && manifest.action.default_icon) entries.push(...Object.entries(manifest.action.default_icon));
  return entries;
}

// eval / new Function outside the one known Emscripten embind method caller that ONNX Runtime
// bundles. That path is unreachable here, and the extension CSP (no 'unsafe-eval') blocks it anyway.
function dynamicCode(code) {
  for (const match of code.matchAll(/\beval\s*\(|\bnew\s+Function\s*\(/g)) {
    const around = code.slice(Math.max(0, match.index - 200), match.index + 80);
    if (!(around.includes("destructorsRef") && around.includes("methodName"))) return true;
  }
  return false;
}

export function validateExtension(dir, { version } = {}) {
  const problems = [];
  const has = (file) => fs.existsSync(path.join(dir, file));
  const read = (file) => fs.readFileSync(path.join(dir, file));
  if (!has("manifest.json")) return ["manifest.json is missing"];

  let manifest;
  try {
    manifest = JSON.parse(read("manifest.json").toString("utf8"));
  } catch (error) {
    return [`manifest.json is not JSON: ${error.message}`];
  }
  if (manifest.manifest_version !== 3) problems.push("manifest_version must be 3");
  if (!/^\d+(\.\d+){0,3}$/.test(String(manifest.version))) problems.push(`bad version ${manifest.version}`);
  if (version && manifest.version !== version) problems.push(`manifest version ${manifest.version} != package ${version}`);

  // Locales: the default exists, every locale has the same keys, every __MSG_x__ resolves.
  const locales = has("_locales") ? fs.readdirSync(path.join(dir, "_locales")).filter((name) => !name.startsWith(".")) : [];
  const catalogs = {};
  for (const locale of locales) {
    const file = `_locales/${locale}/messages.json`;
    try {
      catalogs[locale] = JSON.parse(read(file).toString("utf8"));
    } catch (error) {
      problems.push(`${file}: ${error.message}`);
    }
  }
  if (!catalogs[manifest.default_locale]) problems.push(`default_locale ${manifest.default_locale} has no messages.json`);
  const keySets = Object.entries(catalogs).map(([locale, catalog]) => [locale, Object.keys(catalog).sort().join(",")]);
  for (const [locale, keys] of keySets) {
    if (keys !== keySets[0][1]) problems.push(`locale ${locale} keys differ from ${keySets[0][0]}`);
  }
  for (const [locale, catalog] of Object.entries(catalogs)) {
    for (const [key, entry] of Object.entries(catalog)) {
      if (!entry || typeof entry.message !== "string" || !entry.message.trim()) problems.push(`${locale}.${key} has no message`);
      else if (entry.message.includes("—")) problems.push(`${locale}.${key} uses an em dash`);
    }
  }
  for (const match of JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)) {
    for (const [locale, catalog] of Object.entries(catalogs)) {
      if (!catalog[match[1]]) problems.push(`manifest uses __MSG_${match[1]}__ missing in ${locale}`);
    }
  }
  const name = String(manifest.name || "");
  if (!name || (!name.startsWith("__MSG_") && name.length > 75)) problems.push("name missing or longer than 75");

  // Every file the manifest names exists; icons are real PNGs of the declared size.
  for (const file of referencedFiles(manifest)) if (!has(file)) problems.push(`missing ${file}`);
  if (!manifest.icons || !manifest.icons["128"]) problems.push("a 128 px icon is required by the stores");
  for (const [size, file] of iconEntries(manifest)) {
    if (!has(file)) {
      problems.push(`missing icon ${file}`);
      continue;
    }
    const dims = pngSize(read(file));
    if (!dims || dims.width !== Number(size) || dims.height !== Number(size)) problems.push(`${file} is not ${size}x${size} PNG`);
  }

  // Pages: local scripts and styles only (MV3 forbids remote code).
  const files = walk(dir);
  for (const file of files.filter((f) => f.endsWith(".html"))) {
    const html = read(file).toString("utf8");
    for (const match of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
      const ref = match[1];
      if (/^[a-z]+:/i.test(ref) || ref.startsWith("//")) problems.push(`${file} loads remote ${ref}`);
      else if (!has(path.posix.join(path.posix.dirname(file), ref))) problems.push(`${file} references missing ${ref}`);
    }
    if (/<script(?![^>]*\bsrc=)[^>]*>\s*\S/.test(html)) problems.push(`${file} has an inline script (blocked by MV3 CSP)`);
  }

  // Code: self-contained, no eval, no source maps, no leftovers from the source tree.
  for (const file of files.filter((f) => (f.endsWith(".js") || f.endsWith(".mjs")) && !VENDOR.test(f))) {
    const code = read(file).toString("utf8");
    if (code.includes("../src/")) problems.push(`${file} still imports ../src/`);
    if (/\bimport\s*(?:[\w{}*\s,]+from\s*)?["'](?![./])[^"']+["']/.test(code)) problems.push(`${file} has a bare import`);
    if (dynamicCode(code)) problems.push(`${file} uses eval or new Function`);
    if (code.includes("sourceMappingURL")) problems.push(`${file} carries a source map reference`);
    for (const match of code.matchAll(/getURL\(\s*["']([^"']+)["']\s*\)/g)) {
      if (!has(match[1])) problems.push(`${file} asks for missing ${match[1]}`);
    }
  }

  let total = 0;
  for (const file of files) {
    total += fs.statSync(path.join(dir, file)).size;
    if (!ALLOWED.has(path.extname(file))) problems.push(`unexpected file ${file}`);
  }
  for (const vendor of ["ort/ort-wasm-simd-threaded.asyncify.mjs", "ort/ort-wasm-simd-threaded.asyncify.wasm"]) {
    if (!has(vendor)) problems.push(`missing ${vendor}`);
  }
  const csp = (manifest.content_security_policy || {}).extension_pages || "";
  if (/unsafe-eval'|https?:/.test(csp.replace("'wasm-unsafe-eval'", ""))) problems.push("extension CSP allows eval or remote code");
  if (total > SIZE_BUDGET) problems.push(`package is ${total} bytes, budget ${SIZE_BUDGET}`);
  return problems;
}
