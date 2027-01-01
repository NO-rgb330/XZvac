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

// Minimal SquashFS 4 archive with root dir, hello.txt, sub/nested.txt.
{
  const { deflateSync } = await import('node:zlib');
  function buildSquash(compress) {
    const inodeData = Buffer.alloc(128);
    const wInode = (at, type, mode, mtime, ino) => {
      inodeData.writeUInt16LE(type, at);
      inodeData.writeUInt16LE(mode, at + 2);
      inodeData.writeUInt16LE(0, at + 4);
      inodeData.writeUInt16LE(0, at + 6);
      inodeData.writeUInt32LE(mtime, at + 8);
      inodeData.writeUInt32LE(ino, at + 12);
    };
    // Root directory inode at 0 (basic dir, 32 bytes): dir block start, nlink, size, offset, parent.
    wInode(0, 1, 0o755, 1700000000, 1);
    inodeData.writeUInt32LE(0, 16);
    inodeData.writeUInt32LE(3, 20);
    inodeData.writeUInt16LE(40 + 3, 24);
    inodeData.writeUInt16LE(0, 26);
    inodeData.writeUInt32LE(1, 28);
    // hello.txt inode at 32 (basic file, 32 bytes).
    wInode(32, 2, 0o644, 1700000000, 2);
    inodeData.writeUInt32LE(0, 32 + 16);
    inodeData.writeUInt32LE(0xffffffff, 32 + 20);
    inodeData.writeUInt32LE(0, 32 + 24);
    inodeData.writeUInt32LE(5, 32 + 28);
    // sub directory inode at 64 (basic dir, 32 bytes).
    wInode(64, 1, 0o755, 1700000000, 3);
    inodeData.writeUInt32LE(0, 64 + 16);
    inodeData.writeUInt32LE(2, 64 + 20);
    inodeData.writeUInt16LE(30 + 3, 64 + 24);
    inodeData.writeUInt16LE(40, 64 + 26);
    inodeData.writeUInt32LE(1, 64 + 28);
    // nested.txt inode at 96 (basic file, 32 bytes).
    wInode(96, 2, 0o644, 1700000000, 4);
    inodeData.writeUInt32LE(0, 96 + 16);
    inodeData.writeUInt32LE(0xffffffff, 96 + 20);
    inodeData.writeUInt32LE(0, 96 + 24);
    inodeData.writeUInt32LE(7, 96 + 28);

    const dirData = Buffer.alloc(70);
    // root header: count=1, start=0, inode number base=1.
    dirData.writeUInt32LE(1, 0);
    dirData.writeUInt32LE(0, 4);
    dirData.writeUInt32LE(1, 8);
    // hello.txt entry offset=32, delta=1, type=2, name_size=8, name.
    dirData.writeUInt16LE(32, 12);
    dirData.writeInt16LE(1, 14);
    dirData.writeUInt16LE(2, 16);
    dirData.writeUInt16LE(8, 18);
    Buffer.from('hello.txt', 'ascii').copy(dirData, 20);
    // sub entry offset=64, delta=2, type=1, name_size=2, name.
    dirData.writeUInt16LE(64, 29);
    dirData.writeInt16LE(2, 31);
    dirData.writeUInt16LE(1, 33);
    dirData.writeUInt16LE(2, 35);
    Buffer.from('sub', 'ascii').copy(dirData, 37);
    // sub dir header at block offset 40: count=0, start=0, inode number base=3.
    dirData.writeUInt32LE(0, 40);
    dirData.writeUInt32LE(0, 44);
    dirData.writeUInt32LE(3, 48);
    dirData.writeUInt16LE(96, 52);
    dirData.writeInt16LE(1, 54);
    dirData.writeUInt16LE(2, 56);
    dirData.writeUInt16LE(9, 58);
    Buffer.from('nested.txt', 'ascii').copy(dirData, 60);

    const inodeBlock = compress ? deflateSync(inodeData) : inodeData;
    const dirBlock = compress ? deflateSync(dirData) : dirData;
    const sb = Buffer.alloc(96);
    Buffer.from('hsqs', 'ascii').copy(sb, 0);
    sb.writeUInt32LE(4, 4);
    sb.writeUInt32LE(1700000000, 8);
    sb.writeUInt32LE(4096, 12);
    sb.writeUInt32LE(0, 16);
    sb.writeUInt16LE(compress ? 1 : 1, 20);
    sb.writeUInt16LE(12, 22);
    sb.writeUInt16LE(0x0011, 24);
    sb.writeUInt16LE(0, 26);
    sb.writeUInt16LE(4, 28);
    sb.writeUInt16LE(0, 30);
    sb.writeBigUInt64LE(0n, 32);
    const inodeHeader = compress ? inodeBlock.length : 0x8000 | inodeBlock.length;
    const dirHeader = compress ? dirBlock.length : 0x8000 | dirBlock.length;
    const inodeMeta = Buffer.alloc(2 + inodeBlock.length);
    inodeMeta.writeUInt16LE(inodeHeader, 0);
    inodeBlock.copy(inodeMeta, 2);
    const dirMeta = Buffer.alloc(2 + dirBlock.length);
    dirMeta.writeUInt16LE(dirHeader, 0);
    dirBlock.copy(dirMeta, 2);
    const inodeStart = 96;
    const dirStart = inodeStart + inodeMeta.length;
    const total = dirStart + dirMeta.length;
    sb.writeBigUInt64LE(BigInt(total), 40);
    sb.writeBigUInt64LE(BigInt(total), 48);
    sb.writeBigUInt64LE(BigInt(total), 56);
    sb.writeBigUInt64LE(BigInt(inodeStart), 64);
    sb.writeBigUInt64LE(BigInt(dirStart), 72);
    sb.writeBigUInt64LE(BigInt(total), 80);
    sb.writeBigUInt64LE(BigInt(total), 88);
    return Buffer.concat([sb, inodeMeta, dirMeta]);
  }
  write('squashfs.sqfs', buildSquash(false));
  write('squashfs-gzip.sqfs', buildSquash(true));
}
