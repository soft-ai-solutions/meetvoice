// The translation packs on this computer. There is one pack for each direction to and from
// English; other pairs go through English. Files are downloaded on the setup page only, checked
// against the checksum in pack-list.mjs and kept in the browser's cache: what is there is whole.

import { PACKS, PACK_SOURCE } from "./pack-list.mjs";

export const PACK_CACHE = "meetvoice-translations";

/** The packs one direction needs: ["tr-en"] or ["tr-en", "en-de"]. */
export function legsOf({ sourceLanguage, targetLanguage }) {
  if (sourceLanguage === "en" || targetLanguage === "en") return [`${sourceLanguage}-${targetLanguage}`];
  return [`${sourceLanguage}-en`, `en-${targetLanguage}`];
}

const filesOf = (leg) => Object.entries(PACKS[leg])
  .filter(([, file]) => Array.isArray(file))
  .map(([part, [name, bytes, sha256]]) => ({ part, url: PACK_SOURCE + name, bytes, sha256 }));

export async function missingFiles(directions, caches = globalThis.caches) {
  const cache = await caches.open(PACK_CACHE);
  const here = new Set((await cache.keys()).map(({ url }) => url));
  const legs = new Set(directions.flatMap(legsOf));
  return [...legs].flatMap(filesOf).filter(({ url }) => !here.has(url));
}

const bytesOf = (files) => files.reduce((sum, { bytes }) => sum + bytes, 0);

export const missingPackMegabytes = async (directions, caches) => Math.ceil(bytesOf(await missingFiles(directions, caches)) / 1e6);

export async function packsReady(directions, caches) {
  try {
    return (await missingFiles(directions, caches)).length === 0;
  } catch {
    return false; // no cache in this browser window
  }
}

async function read(response, bytes, onBytes) {
  const data = new Uint8Array(bytes);
  let at = 0;
  for await (const chunk of response.body) {
    if (at + chunk.length > bytes) break;
    data.set(chunk, at);
    at += chunk.length;
    onBytes(chunk.length);
  }
  if (at !== bytes) throw new Error(`${at} of ${bytes} bytes`);
  return data;
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Downloads what is missing. A download that stops goes on with the next missing file later. */
export async function downloadPacks(directions, {
  onProgress = () => {},
  caches = globalThis.caches,
  fetchImpl = (url, options) => globalThis.fetch(url, options),
  subtle = globalThis.crypto.subtle,
} = {}) {
  const files = await missingFiles(directions, caches);
  const cache = await caches.open(PACK_CACHE);
  const total = bytesOf(files);
  let loaded = 0;
  for (const { url, bytes, sha256 } of files) {
    const response = await fetchImpl(url, { credentials: "omit" });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const data = await read(response, bytes, (count) => {
      loaded += count;
      onProgress(loaded / total);
    });
    if (hex(await subtle.digest("SHA-256", data)) !== sha256) throw new Error(`${url}: not the file it should be`);
    await cache.put(url, new Response(data));
  }
  await dropOldPacks(cache);
}

/** Files of older packs give their space back. */
async function dropOldPacks(cache) {
  const current = new Set(Object.keys(PACKS).flatMap(filesOf).map(({ url }) => url));
  for (const request of await cache.keys()) {
    if (!current.has(request.url)) await cache.delete(request);
  }
}

/** { model, lex, vocab } or { model, lex, srcvocab, trgvocab }, each a buffer. Never asks the network. */
export async function readPack(leg, caches = globalThis.caches) {
  const cache = await caches.open(PACK_CACHE);
  const pack = {};
  for (const { part, url } of filesOf(leg)) {
    const stored = await cache.match(url);
    if (!stored) throw Object.assign(new Error(`translation ${leg} is not on this computer`), { code: "packMissing" });
    pack[part] = await stored.arrayBuffer();
  }
  return pack;
}
