// Serves the model and translation files to the browser under test from a disk cache outside the repo,
// so each fresh e2e profile does not download ~450 MB again. The first run fills the cache from
// the network (the same pinned URLs the extension asks for). Delete the folder to start over:
//   rm -rf ~/Library/Caches/meetvoice-e2e-models   (or $XDG_CACHE_HOME/meetvoice-e2e-models)
// Big bodies never cross the Playwright channel: the route answers with a redirect to a small
// file server on 127.0.0.1 (ephemeral port) that also honours Range requests.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export function modelCacheDir() {
  if (process.env.MEETVOICE_MODEL_CACHE) return process.env.MEETVOICE_MODEL_CACHE;
  const base = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Caches")
    : process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(base, "meetvoice-e2e-models");
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-expose-headers": "content-length, content-range, accept-ranges, etag",
};

function keyOf(url) {
  return crypto.createHash("sha256").update(url).digest("hex");
}

function startFileServer(dir) {
  const server = http.createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    const key = String(req.url || "").replace(/^\//, "");
    const meta = path.join(dir, `${key}.json`);
    if (!/^[0-9a-f]{64}$/.test(key) || !fs.existsSync(meta)) {
      res.writeHead(404, CORS);
      res.end();
      return;
    }
    const info = JSON.parse(fs.readFileSync(meta, "utf8"));
    const file = path.join(dir, `${key}.bin`);
    const size = fs.statSync(file).size;
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ""));
    const headers = { ...CORS, "content-type": info.type, "accept-ranges": "bytes" };
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, "content-length": String(size) });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function download(url, dir, fetchImpl, range = "") {
  // Size probes ("Range: bytes=0-0") are cached as the few bytes they asked for, not the whole file.
  const key = keyOf(range ? `${url}\n${range}` : url);
  const meta = path.join(dir, `${key}.json`);
  if (fs.existsSync(meta)) return { key, info: JSON.parse(fs.readFileSync(meta, "utf8")), fresh: false };
  const response = await fetchImpl(url, { redirect: "follow", headers: range ? { range } : {} });
  const info = {
    status: response.status === 206 ? 200 : response.status,
    type: response.headers.get("content-type") || "application/octet-stream",
    url,
    range: range ? response.headers.get("content-range") : undefined,
  };
  if (response.ok) {
    const part = path.join(dir, `${key}.bin.part`);
    fs.writeFileSync(part, Buffer.from(await response.arrayBuffer()));
    fs.renameSync(part, path.join(dir, `${key}.bin`));
  }
  // Only stable answers are cached: files and real 404s, never server errors.
  if (response.ok || response.status === 404) fs.writeFileSync(meta, JSON.stringify(info));
  return { key, info, fresh: true };
}

const HOSTS = /^https:\/\/(huggingface\.co|firefox-settings-attachments\.cdn\.mozilla\.net)\//;

// Route the two hosts the setup page downloads from, for a Playwright BrowserContext. Returns counters and close().
export async function routeModels(context, { dir = modelCacheDir(), fetchImpl = globalThis.fetch } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const server = await startFileServer(dir);
  const base = `http://127.0.0.1:${server.address().port}`;
  const stats = { cached: 0, downloaded: 0, missing: 0 };
  const pending = new Map();
  await context.route(HOSTS, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = request.url().split("#")[0];
    const range = (await request.allHeaders()).range || "";
    const job = `${url}\n${range}`;
    if (!pending.has(job)) pending.set(job, download(url, dir, fetchImpl, range).finally(() => pending.delete(job)));
    const { key, info, fresh } = await pending.get(job);
    if (fresh) stats.downloaded += 1;
    else stats.cached += 1;
    if (info.status !== 200) {
      stats.missing += 1;
      return route.fulfill({ status: info.status, headers: CORS, body: "" });
    }
    if (info.range) {
      // Tiny partial answer: fulfilled directly with the original Content-Range.
      return route.fulfill({
        status: 206,
        headers: { ...CORS, "content-type": info.type, "content-range": info.range, "accept-ranges": "bytes" },
        body: fs.readFileSync(path.join(dir, `${key}.bin`)),
      });
    }
    return route.fulfill({ status: 302, headers: { ...CORS, location: `${base}/${key}` } });
  });
  return {
    stats,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
