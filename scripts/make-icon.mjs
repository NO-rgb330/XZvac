// Generates public/icons/xz-512.png from the splash art (original XZvac art).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const art = readFileSync('public/art/skull.txt', 'utf8').replace(/\r/g, '').split('\n');
while (art.length && art[art.length - 1] === '') art.pop();
const cols = Math.max(...art.map((r) => r.length));
const W = 512, H = 512;
const cellW = Math.floor(W / cols);
const cellH = 16;
const y0 = Math.floor((H - art.length * cellH) / 2);

const pixels = Buffer.alloc(W * H * 4);
for (let i = 0; i < W * H; i++) {
  pixels[i * 4] = 0x0c; pixels[i * 4 + 1] = 0x0c; pixels[i * 4 + 2] = 0x0c; pixels[i * 4 + 3] = 255;
}
const COLOR = { '#': [0x5a, 0x5a, 0x5a], $: [0xe8, 0xe8, 0xe8], S: [0xbd, 0xbd, 0xbd], I: [0x8a, 0x8a, 0x8a] };
const DEF = [0xcc, 0xcc, 0xcc];
art.forEach((row, ry) => {
  [...row].forEach((ch, rx) => {
    if (ch === ' ') return;
    const c = COLOR[ch] ?? DEF;
    for (let y = 0; y < cellH; y++) {
      for (let x = 0; x < cellW; x++) {
        const px = rx * cellW + x;
        const py = y0 + ry * cellH + y;
        const o = (py * W + px) * 4;
        pixels[o] = c[0]; pixels[o + 1] = c[1]; pixels[o + 2] = c[2]; pixels[o + 3] = 255;
      }
    }
  });
});

// CRC32 + PNG chunks
const table = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  pixels.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync('public/icons', { recursive: true });
writeFileSync('public/icons/xz-512.png', png);
console.log('wrote public/icons/xz-512.png', png.length, 'bytes');
