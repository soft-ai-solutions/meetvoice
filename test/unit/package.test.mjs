// The single store package: zip format, the pre-zip checks, and the real build passing them.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import zlib from "node:zlib";

import { drawIcon, encodePng, ICON_SIZES } from "../../scripts/make-icons.mjs";
import { bundleExtension } from "../../scripts/bundle-extension.mjs";
import { packageExtension } from "../../scripts/package-extension.mjs";
import { SIZE_BUDGET, validateExtension } from "../../scripts/lib/validate-extension.mjs";
import { createZip, readZip } from "../../scripts/lib/zip.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

describe("zip", () => {
  test("round trip keeps bytes, UTF-8 names, and order-independent output", () => {
    const files = [
      { name: "b/ç.txt", data: Buffer.from("çeviri ".repeat(200)) },
      { name: "a.bin", data: Buffer.from([0, 1, 2, 255]) },
      { name: "empty.json", data: Buffer.alloc(0) },
    ];
    const zip = createZip(files);
    const back = readZip(zip);
    assert.deepEqual(back.map((f) => f.name), ["a.bin", "b/ç.txt", "empty.json"]);
    for (const file of files) assert.deepEqual(back.find((f) => f.name === file.name).data, file.data);
    assert.deepEqual(createZip([...files].reverse()), zip, "same input, same bytes");
    assert.ok(zip.length < 400, "repetitive text is deflated");
  });

  test("unsafe names are refused and a corrupted entry is detected", () => {
    for (const name of ["../evil.js", "/abs.js", "a/../../x", ""]) {
      assert.throws(() => createZip([{ name, data: Buffer.from("x") }]), /unsafe/);
    }
    const zip = createZip([{ name: "a.txt", data: Buffer.from("hello hello hello hello") }]);
    const broken = Buffer.from(zip);
    broken[30 + "a.txt".length] ^= 0xff;
    assert.throws(() => readZip(broken));
    assert.throws(() => readZip(Buffer.from("not a zip at all, definitely not")), /not a zip/);
  });
});

describe("icons", () => {
  // The picture inside the file: two computers pack the same points into different bytes.
  const pointsOf = (png) => {
    const idat = png.indexOf("IDAT") + 4;
    return zlib.inflateSync(png.subarray(idat, idat + png.readUInt32BE(idat - 8)));
  };

  test("every declared size is a valid RGBA PNG with transparent corners", () => {
    for (const size of ICON_SIZES) {
      const png = drawIcon(size);
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
      const rows = pointsOf(png);
      const committed = fs.readFileSync(path.join(root, `extension/icons/icon-${size}.png`));
      assert.deepEqual(committed.subarray(0, 33), png.subarray(0, 33), "same size and kind");
      assert.ok(pointsOf(committed).equals(rows), `committed icon ${size} is current`);
      assert.equal(rows[1 + 3], 0, "top-left pixel is transparent");
      const centre = (Math.floor(size / 2) * (size * 4 + 1)) + 1 + Math.floor(size / 2) * 4;
      assert.equal(rows[centre + 3], 255, "centre pixel is opaque");
    }
    assert.equal(encodePng(1, 1, Buffer.from([1, 2, 3, 4])).subarray(1, 4).toString(), "PNG");
  });
});

describe("package checks", () => {
  let dir;
  before(async () => {
    dir = await bundleExtension(fs.mkdtempSync(path.join(os.tmpdir(), "meetvoice-check-")) + "/ext");
  });
  after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

  function mutate(fn) {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "meetvoice-mut-"));
    fs.cpSync(dir, copy, { recursive: true });
    try {
      fn(copy);
      return validateExtension(copy, { version });
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }

  test("the real build passes, is minified, and stays well under budget", () => {
    assert.deepEqual(validateExtension(dir, { version }), []);
    for (const file of ["offscreen-entry.mjs", "page-hook-entry.mjs", "service-worker.js"]) {
      const code = fs.readFileSync(path.join(dir, file), "utf8");
      assert.equal(code.includes("\n//"), false, `${file} keeps comments`);
    }
    let total = 0;
    let own = 0;
    for (const file of fs.readdirSync(dir, { recursive: true })) {
      const full = path.join(dir, file);
      if (!fs.statSync(full).isFile()) continue;
      total += fs.statSync(full).size;
      if (!/^(ort|bergamot)/.test(file)) own += fs.statSync(full).size;
    }
    assert.ok(total < SIZE_BUDGET, `build is ${total} bytes`);
    // Models are downloaded at run time, never packaged: everything but the two engines stays small.
    assert.ok(own < 2 * 1024 * 1024, `extension code is ${own} bytes`);
    assert.equal(fs.readdirSync(dir, { recursive: true }).some((file) => String(file).endsWith(".onnx")), false);
  });

  test("each store rejection reason is caught before zipping", () => {
    const manifest = (d) => JSON.parse(fs.readFileSync(path.join(d, "manifest.json"), "utf8"));
    const writeManifest = (d, m) => fs.writeFileSync(path.join(d, "manifest.json"), JSON.stringify(m));
    const cases = [
      [(d) => fs.rmSync(path.join(d, "icons/icon-128.png")), /missing icon icons\/icon-128.png/],
      [(d) => fs.copyFileSync(path.join(d, "icons/icon-16.png"), path.join(d, "icons/icon-48.png")), /icon-48.png is not 48x48/],
      [(d) => fs.rmSync(path.join(d, "service-worker.js")), /missing service-worker.js/],
      [(d) => fs.appendFileSync(path.join(d, "popup.html"), '<script src="https://cdn.example/x.js"></script>'), /loads remote/],
      [(d) => fs.appendFileSync(path.join(d, "options.html"), "<script>alert(1)</script>"), /inline script/],
      [(d) => fs.appendFileSync(path.join(d, "bridge.js"), ";eval('1')"), /eval/],
      [(d) => fs.appendFileSync(path.join(d, "bridge.js"), "\n//# sourceMappingURL=x.map"), /source map/],
      [(d) => fs.appendFileSync(path.join(d, "bridge.js"), '\nimport x from "lodash";'), /bare import/],
      [(d) => fs.writeFileSync(path.join(d, "notes.txt"), "x"), /unexpected file notes.txt/],
      [(d) => writeManifest(d, { ...manifest(d), version: "9.9.9" }), /manifest version 9.9.9 != package/],
      [(d) => writeManifest(d, { ...manifest(d), manifest_version: 2 }), /manifest_version must be 3/],
      [(d) => writeManifest(d, { ...manifest(d), description: "__MSG_nope__" }), /__MSG_nope__ missing/],
      [(d) => {
        const file = path.join(d, "_locales/en/messages.json");
        const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
        delete catalog.stop;
        fs.writeFileSync(file, JSON.stringify(catalog));
      }, /locale \w+ keys differ/],
      [(d) => fs.writeFileSync(path.join(d, "big.js"), "x".repeat(SIZE_BUDGET)), /budget/],
    ];
    for (const [change, expected] of cases) {
      const problems = mutate(change);
      assert.ok(problems.some((p) => expected.test(p)), `${expected} not in ${JSON.stringify(problems)}`);
    }
  });

  test("packageExtension writes one zip per version and removes older ones", async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "meetvoice-release-"));
    try {
      fs.writeFileSync(path.join(out, "meetvoice-0.0.1.zip"), "old");
      fs.writeFileSync(path.join(out, "keep.txt"), "not ours");
      const result = await packageExtension({ outDir: out });
      assert.deepEqual(fs.readdirSync(out).sort(), ["keep.txt", `meetvoice-${version}.zip`]);
      assert.match(result.sha256, /^[0-9a-f]{64}$/);
      const names = readZip(fs.readFileSync(result.file)).map((f) => f.name);
      for (const required of ["manifest.json", "service-worker.js", "offscreen.html", "capture-worklet-entry.mjs",
        "bergamot/bergamot-translator.js", "bergamot/bergamot-translator.wasm", "icons/icon-128.png", "_locales/tr/messages.json", "_locales/en/messages.json"]) {
        assert.ok(names.includes(required), required);
      }
      assert.equal(names.some((name) => name.startsWith("src/") || name.includes("test")), false);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
