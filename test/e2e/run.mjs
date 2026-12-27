// End-to-end: the packaged extension with on-device models in every Chromium-family browser here.
// MEETVOICE_BROWSERS=brave limits the run. See extension.mjs for the chain under test.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { packageExtension } from "../../scripts/package-extension.mjs";
import { findBrowsers } from "./browsers.mjs";
import { runExtensionE2e } from "./extension.mjs";

async function browserMatrix() {
  const release = fs.mkdtempSync(path.join(os.tmpdir(), "meetvoice-e2e-release-"));
  try {
    const pkg = await packageExtension({ outDir: release });
    console.log(`package: ${path.basename(pkg.file)} ${(pkg.bytes / 1024 / 1024).toFixed(1)} MB`);
    const results = [];
    for (const browser of findBrowsers()) {
      const started = Date.now();
      const result = await runExtensionE2e({ browser, zipFile: pkg.file });
      results.push(result);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (result.skipped) {
        console.log(`SKIP ${browser.name}: ${result.skipped}`);
        continue;
      }
      console.log(`ok   ${browser.name} ${result.version} (${result.device}): ${result.translation}`);
      console.log(`     caption "${result.caption}"`);
      if (result.myLine) console.log(`     my line "${result.myLine.said}" -> "${result.myLine.sent}" in ${result.myLine.seconds}s, held 15s+`);
      console.log(`     models ready in ${result.modelSeconds}s, loaded for the call in ${result.loadSeconds}s, first caption after ${result.firstCaptionSeconds}s, total ${seconds}s`);
    }
    assert.ok(results.some((result) => !result.skipped), "no browser ran the extension");
    return results;
  } finally {
    fs.rmSync(release, { recursive: true, force: true });
  }
}

browserMatrix()
  .then((results) => {
    const ran = results.filter((result) => !result.skipped).map((result) => result.browser).join(", ");
    console.log(`e2e ok: packaged extension with on-device speech in ${ran}`);
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
