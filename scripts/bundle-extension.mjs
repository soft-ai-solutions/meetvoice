// Bundle the extension so Chrome can load dist/ without files outside that folder.
// Every script and stylesheet is minified; module entries are bundled with their src/ imports.

import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.join(root, "extension");
const TARGET = "chrome138";

// Module entries pull in src/.
const ENTRIES = ["offscreen-entry.mjs", "popup-entry.mjs", "options-entry.mjs", "service-worker.js"];
// Classic content scripts and the worklet stay standalone; they are only minified.
const STANDALONE = ["page-hook-entry.mjs", "bridge.js", "capture-worklet-entry.mjs"];

function outputDir(argv) {
  let out = "dist";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") {
      out = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--out=")) out = arg.slice("--out=".length);
  }
  if (!out) throw new Error("--out needs a directory");
  return path.resolve(root, out);
}

// ONNX Runtime loads its WebAssembly from the extension itself (MV3: no remote code).
// transformers.js uses the WebGPU build, which loads the asyncify runtime for both GPU and CPU.
const ORT_FILES = ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"];

function ortDir() {
  for (const dir of [
    path.join(root, "node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist"),
    path.join(root, "node_modules/onnxruntime-web/dist"),
  ]) {
    if (ORT_FILES.every((file) => fs.existsSync(path.join(dir, file)))) return dir;
  }
  throw new Error("onnxruntime-web runtime files not found: run npm install");
}

// The translation engine of Firefox, as Mozilla builds it (MPL-2.0: the file keeps its notice).
const BERGAMOT = path.join(root, "vendor/bergamot");
const BERGAMOT_FILES = ["bergamot-translator.js", "bergamot-translator.wasm"];

function minifyJson(file) {
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8"))));
}

export async function bundleExtension(to, { minify = true } = {}) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, {
    recursive: true,
    filter: (source) => !["node_modules", ".DS_Store"].includes(path.basename(source)),
  });

  for (const entry of ENTRIES) {
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: [path.join(from, entry)],
      outfile: path.join(to, entry),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: TARGET,
      minify,
      // The model library's own notes do not belong in a user's console. Warnings and errors stay.
      pure: ["console.log", "console.info", "console.debug"],
      legalComments: "none",
      logLevel: "warning",
    });
  }

  fs.mkdirSync(path.join(to, "ort"), { recursive: true });
  for (const file of ORT_FILES) fs.copyFileSync(path.join(ortDir(), file), path.join(to, "ort", file));

  fs.mkdirSync(path.join(to, "bergamot"), { recursive: true });
  for (const file of BERGAMOT_FILES) fs.copyFileSync(path.join(BERGAMOT, file), path.join(to, "bergamot", file));

  for (const file of STANDALONE) {
    const source = fs.readFileSync(path.join(from, file), "utf8");
    const result = await esbuild.transform(source, { loader: "js", target: TARGET, minify, legalComments: "none" });
    fs.writeFileSync(path.join(to, file), result.code);
  }

  if (minify) {
    const css = await esbuild.transform(fs.readFileSync(path.join(from, "ui.css"), "utf8"), { loader: "css", minify: true });
    fs.writeFileSync(path.join(to, "ui.css"), css.code);
    minifyJson(path.join(to, "manifest.json"));
    for (const locale of fs.readdirSync(path.join(to, "_locales"))) {
      const file = path.join(to, "_locales", locale, "messages.json");
      if (fs.existsSync(file)) minifyJson(file);
    }
  }

  const leaked = fs.readFileSync(path.join(to, "offscreen-entry.mjs"), "utf8");
  if (leaked.includes("../src/")) throw new Error("bundle still imports files outside dist");
  return to;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  await bundleExtension(outputDir(argv), { minify: !argv.includes("--no-minify") });
}
