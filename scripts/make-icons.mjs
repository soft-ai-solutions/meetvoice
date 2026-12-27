// Draw the extension icons (16, 32, 48, 128 px) as PNG without image dependencies.
// Two overlapping speech bubbles on a teal tile, 4x4 supersampled for clean edges.
// Run: node scripts/make-icons.mjs  (writes extension/icons/icon-<size>.png)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ICON_SIZES = [16, 32, 48, 128];

function roundedRect(x, y, box) {
  const { x0, y0, x1, y1, r } = box;
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function triangle(x, y, [a, b, c]) {
  const side = (p, q) => (x - q[0]) * (p[1] - q[1]) - (p[0] - q[0]) * (y - q[1]);
  const d1 = side(a, b);
  const d2 = side(b, c);
  const d3 = side(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

const TILE = { x0: 0.02, y0: 0.02, x1: 0.98, y1: 0.98, r: 0.22 };
const BACK = { x0: 0.40, y0: 0.18, x1: 0.86, y1: 0.54, r: 0.11 };
const BACK_TAIL = [[0.70, 0.50], [0.82, 0.50], [0.80, 0.66]];
const FRONT = { x0: 0.14, y0: 0.36, x1: 0.64, y1: 0.76, r: 0.12 };
const FRONT_TAIL = [[0.22, 0.70], [0.36, 0.70], [0.20, 0.88]];

// Colour of one point, front to back. null is transparent.
function paint(x, y) {
  if (roundedRect(x, y, FRONT) || triangle(x, y, FRONT_TAIL)) return [255, 255, 255];
  if (roundedRect(x, y, BACK) || triangle(x, y, BACK_TAIL)) return [153, 246, 228];
  if (roundedRect(x, y, TILE)) {
    const t = y;
    return [Math.round(13 + t * 2), Math.round(148 - t * 30), Math.round(136 - t * 18)];
  }
  return null;
}

export function drawIcon(size) {
  const n = 4;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < n; sy += 1) {
        for (let sx = 0; sx < n; sx += 1) {
          const colour = paint((px + (sx + 0.5) / n) / size, (py + (sy + 0.5) / n) / size);
          if (!colour) continue;
          r += colour[0];
          g += colour[1];
          b += colour[2];
          a += 1;
        }
      }
      const at = (py * size + px) * 4;
      if (a) {
        rgba[at] = Math.round(r / a);
        rgba[at + 1] = Math.round(g / a);
        rgba[at + 2] = Math.round(b / a);
      }
      rgba[at + 3] = Math.round((a / (n * n)) * 255);
    }
  }
  return encodePng(size, size, rgba);
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

export function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rows[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.join(root, "extension/icons");
  fs.mkdirSync(dir, { recursive: true });
  for (const size of ICON_SIZES) fs.writeFileSync(path.join(dir, `icon-${size}.png`), drawIcon(size));
  console.log(`icons written to ${path.relative(root, dir)}`);
}
