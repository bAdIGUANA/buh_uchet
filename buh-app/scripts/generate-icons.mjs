// Генерация простых PNG-иконок PWA без внешних зависимостей: node scripts/generate-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const BLUE = hex('#2563eb');
const LIGHT = hex('#bfdbfe');
const WHITE = hex('#ffffff');
const YELLOW = hex('#fbbf24');
const DEEP = hex('#1d4ed8');

// Фигуры в долях от размера: [x0, y0, x1, y1, radius] или круг [cx, cy, r].
const roundedRect = (x0, y0, x1, y1, r) => (x, y) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const dx = Math.min(x - x0, x1 - x);
  const dy = Math.min(y - y0, y1 - y);
  if (dx >= r || dy >= r) return true;
  return (r - dx) ** 2 + (r - dy) ** 2 <= r * r;
};
const circle = (cx, cy, r) => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const layers = [
  [BLUE, roundedRect(0, 0, 1, 1, 0.22)],
  [LIGHT, roundedRect(0.22, 0.25, 0.72, 0.42, 0.06)],
  [WHITE, roundedRect(0.2, 0.32, 0.8, 0.73, 0.075)],
  [YELLOW, roundedRect(0.6, 0.465, 0.8, 0.585, 0.06)],
  [DEEP, circle(0.685, 0.525, 0.023)],
];

function render(size) {
  const ss = 4;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          for (const [color, test] of layers) {
            if (test(x, y)) {
              r = color[0]; g = color[1]; b = color[2]; a = 255;
            }
          }
        }
      }
      // при усреднении цвет уже взвешен покрытием: для краёв кладём цвет последнего слоя
      const i = (py * size + px) * 4;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
      if (a === 0) { out[i] = BLUE[0]; out[i + 1] = BLUE[1]; out[i + 2] = BLUE[2]; }
    }
  }
  // Простое сглаживание: усреднение 2x2 (иконка непрозрачная, фон синий).
  const final = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(size - 1, Math.max(0, x + dx));
          const yy = Math.min(size - 1, Math.max(0, y + dy));
          const j = (yy * size + xx) * 4;
          r += out[j]; g += out[j + 1]; b += out[j + 2]; n++;
        }
      }
      const i = (y * size + x) * 4;
      final[i] = Math.round(r / n); final[i + 1] = Math.round(g / n); final[i + 2] = Math.round(b / n); final[i + 3] = 255;
    }
  }
  return encodePng(size, size, final);
}

for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  writeFileSync(join(outDir, name), render(size));
  console.log('written', name, size);
}
