// Generates deterministic synthetic Tier 2 fixtures for tests.
// No real vendor firmware is used or committed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const OUT = fileURLToPath(new URL('../tests/fixtures/hex/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf, seed = 0) {
  let c = ~seed >>> 0;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
function fillPattern(buf, start, len, seed = 1) {
  let s = seed >>> 0 || 1;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[start + i] = (s >>> 24) & 0xff;
  }
}
function write(name, buf) {
  writeFileSync(join(OUT, name), buf);
  console.log(`${name}: ${buf.length} bytes`);
}

// JFFS2 dirent node: 12-byte header + 20 bytes node data.
{
  const b = Buffer.alloc(32);
  Buffer.from([0x19, 0x85]).copy(b, 0);
  b.writeUInt16BE(0xe001, 2);
  b.writeUInt32BE(b.length, 4);
  b.writeUInt32BE(crc32(b.subarray(0, 8)), 8);
  fillPattern(b, 12, 20, 7);
  write('jffs2.bin', b);
}

// CramFS little and big endian superblocks.
for (const [name, be] of [
  ['cramfs-le.bin', false],
  ['cramfs-be.bin', true],
]) {
  const b = Buffer.alloc(128);
  const w32 = be ? (v, o) => b.writeUInt32BE(v >>> 0, o) : (v, o) => b.writeUInt32LE(v >>> 0, o);
  be ? Buffer.from([0x28, 0xcd, 0x3d, 0x45]).copy(b, 0) : Buffer.from([0x45, 0x3d, 0xcd, 0x28]).copy(b, 0);
  w32(b.length, 4);
  w32(0, 8);
  Buffer.from('Compressed ROMFS', 'ascii').copy(b, 16);
  w32(0x12345678, 32);
  w32(1, 36);
  w32(1, 40);
  w32(2, 44);
  Buffer.from('test-cramfs', 'ascii').copy(b, 48);
  fillPattern(b, 76, 52, 11);
  write(name, b);
}

// UBI erase-counter header (big endian fields, CRC of first 60 bytes).
{
  const b = Buffer.alloc(64);
  Buffer.from('UBI#', 'ascii').copy(b, 0);
  b[4] = 1;
  b.writeBigUInt64BE(5n, 8);
  b.writeUInt32BE(64, 16);
  b.writeUInt32BE(128, 20);
  b.writeUInt32BE(1, 24);
  b.writeUInt32BE(crc32(b.subarray(0, 60)), 60);
  write('ubi-ec.bin', b);
}

// UBI volume-ID header.
{
  const b = Buffer.alloc(64);
  Buffer.from('UBI!', 'ascii').copy(b, 0);
  b[4] = 1;
  b[5] = 1;
  b[6] = 0;
  b[7] = 0;
  b.writeUInt32BE(0, 8);
  b.writeUInt32BE(1, 12);
  b.writeUInt32BE(16, 20);
  b.writeUInt32BE(1, 24);
  b.writeUInt32BE(0, 28);
  b.writeUInt32BE(crc32(Buffer.from('0123456789abcdef', 'ascii')), 32);
  b.writeBigUInt64BE(3n, 40);
  b.writeUInt32BE(crc32(b.subarray(0, 60)), 60);
  write('ubi-vid.bin', b);
}

// UBIFS superblock node (512 bytes; CRC over bytes 8..end).
{
  const b = Buffer.alloc(512);
  Buffer.from([0x31, 0x18, 0x10, 0x06]).copy(b, 0);
  b.writeBigUInt64LE(1n, 8);
  b.writeUInt32LE(b.length, 16);
  b[20] = 6; // superblock node
  b[21] = 0;
  b[24] = 1; // key hash
  b[25] = 0;
  b.writeUInt32LE(0, 26);
  b.writeUInt32LE(2048, 30);
  b.writeUInt32LE(1, 34);
  b.writeUInt32LE(126976, 38);
  b.writeUInt32LE(1, 42);
  b.writeBigUInt64LE(8388608n, 46);
  b.writeUInt32LE(4, 78);
  b.writeUInt16LE(0, 82);
  fillPattern(b, 106, 32, 21);
  b.writeUInt32LE(crc32(b.subarray(8)), 4);
  write('ubifs.bin', b);
}

// Zstandard frame header: magic + single-segment descriptor + 1-byte content size.
{
  const b = Buffer.alloc(20);
  Buffer.from([0x28, 0xb5, 0x2f, 0xfd]).copy(b, 0);
  b[4] = 0x20;
  b[5] = 5;
  fillPattern(b, 6, 14, 31);
  write('zstd.bin', b);
}

// LZ4 frame header.
{
  const b = Buffer.alloc(16);
  Buffer.from([0x04, 0x22, 0x4d, 0x18]).copy(b, 0);
  b[4] = 0x40; // version 01, no extra fields
  b[5] = 0x40; // 64 KB max block size
  b[6] = 0x00; // header checksum placeholder
  fillPattern(b, 7, 9, 41);
  write('lz4.bin', b);
}

// bzip2 stream header.
{
  const b = Buffer.alloc(24);
  Buffer.from('BZh9', 'ascii').copy(b, 0);
  Buffer.from([0x31, 0x41, 0x59, 0x26, 0x53, 0x59]).copy(b, 4);
  fillPattern(b, 10, 14, 51);
  write('bzip2.bin', b);
}

// LZMA alone header with standard properties 0x5D and unknown size.
{
  const b = Buffer.alloc(32);
  b[0] = 0x5d;
  b.writeUInt32LE(0x00800000, 1);
  b.writeBigUInt64LE(0xffffffffffffffffn, 5);
  fillPattern(b, 13, 19, 61);
  write('lzma.bin', b);
}

// TRX firmware header + payload, CRC over bytes 12..end.
{
  const b = Buffer.alloc(64);
  Buffer.from('HDR0', 'ascii').copy(b, 0);
  b.writeUInt32LE(b.length, 4);
  b.writeUInt32LE(0x00010000, 12);
  b.writeUInt32LE(28, 16);
  fillPattern(b, 28, 36, 71);
  b.writeUInt32LE(crc32(b.subarray(12)), 8);
  write('trx.bin', b);
}

// Android boot image v0: 2048-byte page, 256-byte kernel, 128-byte ramdisk.
{
  const page = 2048;
  const b = Buffer.alloc(page * 3);
  Buffer.from('ANDROID!', 'ascii').copy(b, 0);
  b.writeUInt32LE(256, 8);
  b.writeUInt32LE(0x10008000, 12);
  b.writeUInt32LE(128, 16);
  b.writeUInt32LE(0x11000000, 20);
  b.writeUInt32LE(0, 24);
  b.writeUInt32LE(0x10000100, 32);
  b.writeUInt32LE(page, 36);
  b.writeUInt32LE(0, 40);
  b.writeUInt32LE(0x12345678, 44);
  Buffer.from('test-boot', 'ascii').copy(b, 48);
  Buffer.from('console=ttyS0', 'ascii').copy(b, 64);
  fillPattern(b, page, 256, 81);
  fillPattern(b, page * 2, 128, 82);
  write('android.bin', b);
}

function xorData(data) {
  let x = 0xef;
  for (const v of data) x ^= v;
  return x & 0xff;
}

// ESP32 image: 24-byte header, one 16-byte segment, checksum byte.
{
  const data = Buffer.alloc(16);
  fillPattern(data, 0, data.length, 91);
  const b = Buffer.alloc(24 + 8 + data.length + 1);
  b[0] = 0xe9;
  b[1] = 1;
  b[2] = 2;
  b[3] = 0x20;
  b.writeUInt32LE(0x40100000, 4);
  b[8] = 0xee;
  b[12] = 0x00;
  b[13] = 0x00;
  b.writeUInt32LE(0x3ffb0000, 24);
  b.writeUInt32LE(data.length, 28);
  data.copy(b, 32);
  b[32 + data.length] = xorData(data);
  write('esp32.bin', b);
}

// ESP8266 image: 8-byte header, one 8-byte segment, checksum byte.
{
  const data = Buffer.alloc(8);
  fillPattern(data, 0, data.length, 92);
  const b = Buffer.alloc(8 + 8 + data.length + 1);
  b[0] = 0xe9;
  b[1] = 1;
  b[2] = 0;
  b[3] = 0x40;
  b.writeUInt32LE(0x40100000, 4);
  b.writeUInt32LE(0x3ffe8000, 8);
  b.writeUInt32LE(data.length, 12);
  data.copy(b, 16);
  b[16 + data.length] = xorData(data);
  write('esp8266.bin', b);
}

// PNG 1x1 RGB with IHDR and IEND chunks.
{
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    Buffer.from(type, 'ascii').copy(b, 4);
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  write('png.bin', Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))]));
}

// JPEG JFIF header.
{
  const b = Buffer.alloc(24);
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
    0x01, 0x00, 0x00, 0xff, 0xd9,
  ]).copy(b, 0);
  fillPattern(b, 22, 2, 101);
  write('jpeg.bin', b);
}

// Minimal PDF with %%EOF.
{
  const text = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n';
  write('pdf.bin', Buffer.from(text, 'ascii'));
}

// SQLite database header, one 512-byte page.
{
  const b = Buffer.alloc(512);
  Buffer.from('SQLite format 3\0', 'ascii').copy(b, 0);
  b.writeUInt16BE(512, 16);
  b[18] = 1;
  b[19] = 1;
  b[20] = 0;
  b.writeUInt32BE(1, 28);
  b.writeUInt32BE(1, 40);
  b.writeUInt32BE(1, 56);
  b.writeUInt32BE(0, 68);
  b.writeUInt32BE(1, 92);
  write('sqlite.bin', b);
}

// DER certificate-like SEQUENCE containing an X.509 RSA OID.
{
  const oid = Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]);
  const body = Buffer.concat([Buffer.from([0x30, 0x0b, 0x02, 0x01, 0x02]), oid, Buffer.alloc(28, 0xaa)]);
  const b = Buffer.alloc(4 + body.length);
  b[0] = 0x30;
  b[1] = 0x82;
  b.writeUInt16BE(body.length, 2);
  body.copy(b, 4);
  write('der.bin', b);
}

// tar archive with one 512-byte header and one data block.
{
  const b = Buffer.alloc(1024);
  Buffer.from('hello.txt', 'ascii').copy(b, 0);
  Buffer.from('0000644\0', 'ascii').copy(b, 100);
  Buffer.from('0000000\0', 'ascii').copy(b, 108);
  Buffer.from('0000000\0', 'ascii').copy(b, 116);
  Buffer.from('00000000003\0', 'ascii').copy(b, 124);
  Buffer.from('00000000000\0', 'ascii').copy(b, 136);
  b.fill(0x20, 148, 156);
  b[156] = 0x30;
  Buffer.from('ustar\0', 'ascii').copy(b, 257);
  Buffer.from('00', 'ascii').copy(b, 263);
  Buffer.from('user', 'ascii').copy(b, 265);
  Buffer.from('group', 'ascii').copy(b, 297);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += b[i];
  const chk = sum.toString(8).padStart(6, '0') + '\0 ';
  Buffer.from(chk, 'ascii').copy(b, 148);
  Buffer.from('hi\n', 'ascii').copy(b, 512);
  write('tar.bin', b);
}
