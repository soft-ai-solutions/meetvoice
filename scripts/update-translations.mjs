// Writes src/translate/pack-list.mjs: the translation files MeetVoice may download, each with its
// size and checksum, from the public list of Mozilla (the packs Firefox translates pages with).
// Run by hand when Mozilla has better packs: node scripts/update-translations.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LANGUAGES } from "../src/languages.mjs";

const LIST = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records";
const FOLDER = "main-workspace/translations-models/";
const PARTS = ["model", "lex", "vocab", "srcvocab", "trgvocab"];
const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/translate/pack-list.mjs");

const response = await fetch(LIST);
if (!response.ok) throw new Error(`the list answered ${response.status}`);
const { data } = await response.json();

/** The newest finished pack for computers: no test versions ("2.0a1"), none made for phones only. */
function newest(from, to) {
  const records = data.filter((record) => record.fromLang === from && record.toLang === to
    && /^\d+\.\d+$/.test(record.version) && !/OS == 'Android'/.test(record.filter_expression || ""));
  const [version] = [...new Set(records.map((record) => record.version))]
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const files = records.filter((record) => record.version === version);
  const has = (part) => files.some((record) => record.fileType === part);
  if (!has("model") || !has("lex") || !(has("vocab") || (has("srcvocab") && has("trgvocab")))) throw new Error(`${from}-${to}: incomplete`);
  return { version, files };
}

const lines = [];
for (const [from, to] of LANGUAGES.filter((code) => code !== "en").flatMap((code) => [[code, "en"], ["en", code]])) {
  const { version, files } = newest(from, to);
  lines.push(`  "${from}-${to}": {`, `    version: "${version}",`);
  for (const part of PARTS) {
    const record = files.find(({ fileType }) => fileType === part);
    if (!record) continue;
    // The engine is set up for this one kind of model.
    if (part === "model" && !record.name.endsWith(".intgemm.alphas.bin")) throw new Error(`${from}-${to}: ${record.name}`);
    const { location, size, hash } = record.attachment;
    if (!location.startsWith(FOLDER) || !/^[0-9a-f]{64}$/.test(hash)) throw new Error(`${from}-${to}: ${location}`);
    lines.push(`    ${part}: ["${location.slice(FOLDER.length)}", ${size}, "${hash}"],`);
  }
  lines.push("  },");
}

fs.writeFileSync(target, `// Written by scripts/update-translations.mjs. Do not edit by hand.
// Translation packs of Firefox (Mozilla, MPL-2.0). Each file: name, bytes, SHA-256.

export const PACK_SOURCE = "https://firefox-settings-attachments.cdn.mozilla.net/${FOLDER}";

export const PACKS = {
${lines.join("\n")}
};
`);
console.log(`${lines.filter((line) => line.endsWith(": {")).length} packs`);
