// One package for every Chromium browser: build, validate, zip.
// Output: release/meetvoice-<version>.zip (older zips in release/ are removed).
// The same zip goes to the Chrome Web Store, Edge Add-ons, Opera add-ons, or "Load unpacked" after extracting.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bundleExtension } from "./bundle-extension.mjs";
import { validateExtension } from "./lib/validate-extension.mjs";
import { createZip } from "./lib/zip.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push({ name: path.relative(base, full).split(path.sep).join("/"), data: fs.readFileSync(full) });
  }
  return out;
}

export async function packageExtension({ outDir = path.join(root, "release") } = {}) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "meetvoice-package-"));
  try {
    const built = await bundleExtension(path.join(stage, "extension"));
    const problems = validateExtension(built, { version });
    if (problems.length) throw new Error(`package check failed:\n- ${problems.join("\n- ")}`);
    const zip = createZip(listFiles(built));
    fs.mkdirSync(outDir, { recursive: true });
    const name = `meetvoice-${version}.zip`;
    // One current package only: older zips go away.
    for (const old of fs.readdirSync(outDir)) {
      if (/^meetvoice-.*\.zip$/.test(old) && old !== name) fs.rmSync(path.join(outDir, old));
    }
    const file = path.join(outDir, name);
    fs.writeFileSync(file, zip);
    return { file, bytes: zip.length, sha256: crypto.createHash("sha256").update(zip).digest("hex"), version };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outArg = process.argv.find((arg) => arg.startsWith("--out-dir="));
  const result = await packageExtension(outArg ? { outDir: path.resolve(root, outArg.slice("--out-dir=".length)) } : {});
  console.log(`${path.relative(root, result.file)}  ${(result.bytes / 1024).toFixed(1)} KB  sha256 ${result.sha256}`);
}
