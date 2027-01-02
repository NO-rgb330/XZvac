/** Firmware, archive and filesystem container browser (read-only with bounded extraction). */
import type { ByteSource } from './source';
import { crc32 } from '../lib/crc32';
import { readZipDirectory, readZipEntry, type ZipEntry } from '../lib/zip';
import type { InfoField } from './formats/core';
import { readAt, hex, u16, u32, u64 } from './formats/core';
import { extractSquashFile, listSquashFs } from './squashfs';
import { parseFdtInfo } from './formats/fdt';
import { parsePartitionsInfo } from './formats/partitions';
import { assembleTextImage, parseTextImage } from './formats/intelhex';
import { parsePeInfo } from './formats/pe';

export interface ContainerEntry {
  index: number;
  path: string;
  kind: 'file' | 'dir' | 'volume' | 'node' | 'partition' | 'section' | 'memory' | 'region' | 'node-tree';
  size: number;
  offset: number;
  compressedSize?: number;
  details?: string;
  extractable: boolean;
  depth?: number;
}

export interface ContainerListing {
  kind: string;
  label: string;
  summary: InfoField[];
  entries: ContainerEntry[];
  notes: string[];
  truncated: boolean;
}

export interface ExtractOptions {
  maxBytes?: number;
  cancelled?: () => boolean;
}

const MAX_COMPRESSED_READ = 128 * 1024 * 1024;
const MAX_ENTRIES = 20000;
const textDec = new TextDecoder('utf-8', { fatal: false });

class MemorySource implements ByteSource {
  readonly length: number;
  constructor(private readonly data: Uint8Array) {
    this.length = data.length;
  }
  async read(start: number, end: number): Promise<Uint8Array> {
    const a = Math.max(0, Math.min(start, this.length));
    const b = Math.max(a, Math.min(end, this.length));
    return this.data.slice(a, b);
  }
}

function u32be(b: Uint8Array, at: number): number {
  return (((b[at] ?? 0) << 24) | ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0)) >>> 0;
}
function u64be(b: Uint8Array, at: number): number | undefined {
  if (at < 0 || at + 8 > b.length) return undefined;
  const v = new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, false);
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : undefined;
}
function cstring(b: Uint8Array, at: number, max = 256): string {
  let out = '';
  for (let i = at; i < b.length && i < at + max; i++) {
    const c = b[i]!;
    if (!c) break;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return out.trim();
}
function safePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\/+/, '').replace(/^\.\//, '').slice(0, 512) || 'entry';
}
function align4(n: number): number {
  return (n + 3) & ~3;
}

async function decompressLimited(data: Uint8Array, format: string, maxBytes: number, cancelled?: () => boolean): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser has no DecompressionStream.');
  let stream: ReadableStream<Uint8Array>;
  try {
    stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream(format as CompressionFormat));
  } catch {
    throw new Error(`This browser does not support ${format} decompression.`);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (cancelled?.()) throw new Error('Extraction cancelled.');
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Decompressed output exceeds the ${maxBytes.toLocaleString('en-US')} byte limit.`);
      }
      chunks.push(value);
    }
  } catch (e) {
    const msg = String((e as Error)?.message ?? '');
    if (msg.includes('limit') || msg.includes('cancelled')) throw e;
    throw new Error(`${format} decompression failed: ${msg || 'corrupt stream'}`);
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function lz4BlockDecompress(src: Uint8Array, maxBytes: number): Uint8Array {
  const out = new Uint8Array(Math.min(maxBytes, 64 * 1024 * 1024));
  let ip = 0;
  let op = 0;
  while (ip < src.length) {
    const token = src[ip++]!;
    let litLen = token >> 4;
    if (litLen === 15) {
      for (;;) {
        if (ip >= src.length) throw new Error('LZ4 literal length is truncated.');
        const b = src[ip++]!;
        litLen += b;
        if (b !== 255) break;
      }
    }
    if (ip + litLen > src.length) throw new Error('LZ4 literals are truncated.');
    if (op + litLen > out.length) throw new Error('LZ4 block exceeds the output limit.');
    out.set(src.subarray(ip, ip + litLen), op);
    ip += litLen;
    op += litLen;
    if (ip >= src.length) break;
    if (ip + 2 > src.length) throw new Error('LZ4 match offset is truncated.');
    const offset = src[ip]! | (src[ip + 1]! << 8);
    ip += 2;
    if (offset === 0 || offset > op) throw new Error('LZ4 match offset is invalid.');
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      for (;;) {
        if (ip >= src.length) throw new Error('LZ4 match length is truncated.');
        const b = src[ip++]!;
        matchLen += b;
        if (b !== 255) break;
      }
    }
    if (op + matchLen > out.length) throw new Error('LZ4 match exceeds the output limit.');
    for (let i = 0; i < matchLen; i++) {
      out[op] = out[op - offset]!;
      op++;
    }
  }
  return out.slice(0, op);
}

function lz4FrameDecompress(src: Uint8Array, maxBytes: number): Uint8Array {
  if (src.length < 7 || src[0] !== 0x04 || src[1] !== 0x22 || src[2] !== 0x4d || src[3] !== 0x18) throw new Error('Not an LZ4 frame.');
  let p = 4;
  const flg = src[p++]!;
  const version = flg >> 6;
  if (version !== 1) throw new Error(`Unsupported LZ4 frame version ${version}.`);
  const blockIndep = (flg & 0x20) !== 0;
  const blockChecksum = (flg & 0x10) !== 0;
  const contentSizeFlag = (flg & 0x08) !== 0;
  const contentChecksum = (flg & 0x04) !== 0;
  const dictIdFlag = (flg & 0x01) !== 0;
  p++;
  let contentSize: number | undefined;
  if (contentSizeFlag) {
    const v = u64(src, p, true);
    if (v === undefined) throw new Error('LZ4 content size is invalid.');
    contentSize = v;
    p += 8;
  }
  if (dictIdFlag) p += 4;
  p++;
  if (contentSize !== undefined && contentSize > maxBytes) throw new Error(`LZ4 content is ${contentSize} bytes (limit ${maxBytes}).`);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (p + 4 > src.length) throw new Error('LZ4 frame is truncated.');
    const word = u32(src, p, true);
    p += 4;
    if (word === 0) break;
    const uncompressed = (word & 0x80000000) !== 0;
    const blockSize = word & 0x7fffffff;
    if (p + blockSize > src.length) throw new Error('LZ4 block is truncated.');
    const block = src.subarray(p, p + blockSize);
    p += blockSize;
    if (blockChecksum) p += 4;
    let out: Uint8Array;
    if (uncompressed) out = block.slice();
    else out = lz4BlockDecompress(block, Math.max(1, maxBytes - total));
    if (!blockIndep) throw new Error('Linked LZ4 blocks are not supported.');
    total += out.length;
    if (total > maxBytes) throw new Error(`LZ4 output exceeds ${maxBytes} bytes.`);
    chunks.push(out);
  }
  if (contentChecksum) p += 4;
  if (contentSize !== undefined && total !== contentSize) throw new Error(`LZ4 content size mismatch (${total} vs ${contentSize}).`);
  const result = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    result.set(c, at);
    at += c.length;
  }
  return result;
}

function asBlob(source: ByteSource): Blob {
  return {
    get size() {
      return source.length;
    },
    slice(start = 0, end = source.length) {
      const a = Math.max(0, Math.min(start, source.length));
      const b = Math.max(a, Math.min(end, source.length));
      return {
        size: b - a,
        async arrayBuffer(): Promise<ArrayBuffer> {
          const bytes = await source.read(a, b);
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        },
        stream(): ReadableStream<Uint8Array> {
          let pos = a;
          return new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (pos >= b) {
                controller.close();
                return;
              }
              const next = Math.min(b, pos + 256 * 1024);
              try {
                const bytes = await source.read(pos, next);
                pos = next;
                if (bytes.length) controller.enqueue(bytes);
                if (pos >= b) controller.close();
              } catch (e) {
                controller.error(e);
              }
            },
          });
        },
      };
    },
  } as unknown as Blob;
}

// ------------------------------------------------------------------ ZIP

async function zipListing(source: ByteSource): Promise<ContainerListing> {
  const blob = asBlob(source);
  const entries = await readZipDirectory(blob);
  const listing: ContainerListing = { kind: 'zip', label: 'ZIP archive', summary: [], entries: [], notes: [], truncated: false };
  let total = 0;
  let files = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (listing.entries.length >= MAX_ENTRIES) {
      listing.truncated = true;
      break;
    }
    total += e.uncompressedSize;
    if (!e.isDir) files++;
    listing.entries.push({
      index: i,
      path: safePath(e.name),
      kind: e.isDir ? 'dir' : 'file',
      size: e.uncompressedSize,
      offset: e.localOffset,
      compressedSize: e.compressedSize,
      details: e.method === 0 ? 'stored' : e.method === 8 ? 'deflate' : `method ${e.method}`,
      extractable: !e.isDir,
    });
  }
  listing.summary.push(
    { name: 'Format', value: 'ZIP' },
    { name: 'Entries', value: `${entries.length} (${files} files)` },
    { name: 'Uncompressed total', value: `${total.toLocaleString('en-US')} bytes` },
  );
  if (listing.truncated) listing.notes.push(`Showing the first ${MAX_ENTRIES} entries.`);
  return listing;
}

async function extractZip(source: ByteSource, entry: ContainerEntry, maxBytes: number): Promise<Uint8Array> {
  const blob = asBlob(source);
  const entries = await readZipDirectory(blob);
  const ze: ZipEntry | undefined = entries[entry.index];
  if (!ze || ze.isDir) throw new Error('ZIP entry is not a file.');
  return readZipEntry(blob, ze, maxBytes);
}

// ------------------------------------------------------------------ TAR

interface TarEntry {
  name: string;
  isDir: boolean;
  size: number;
  dataOffset: number;
  mode: number;
  mtime: number;
  type: string;
}

function octal(b: Uint8Array, at: number, len: number): number {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = b[at + i]!;
    if (c === 0 || c === 32) continue;
    s += String.fromCharCode(c);
  }
  s = s.trim();
  if (!s) return 0;
  const v = parseInt(s, 8);
  return Number.isFinite(v) ? v : 0;
}

function tarHeader(b: Uint8Array): { ok: boolean; name: string; size: number; type: string; mode: number; mtime: number; link: string } {
  if (b.length < 512) return { ok: false, name: '', size: 0, type: '', mode: 0, mtime: 0, link: '' };
  let allZero = true;
  for (let i = 0; i < 512; i++) if (b[i] !== 0) { allZero = false; break; }
  if (allZero) return { ok: false, name: '', size: 0, type: '', mode: 0, mtime: 0, link: '' };
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : b[i]!;
  if (octal(b, 148, 8) !== sum) return { ok: false, name: '', size: 0, type: '', mode: 0, mtime: 0, link: '' };
  const name = cstring(b, 0, 100);
  const prefix = b.length >= 345 ? cstring(b, 345, 155) : '';
  const full = prefix ? `${prefix}/${name}` : name;
  return {
    ok: true, name: full, size: octal(b, 124, 12), type: String.fromCharCode(b[156] || 48),
    mode: octal(b, 100, 8), mtime: octal(b, 136, 12), link: cstring(b, 157, 100),
  };
}

async function parseTar(source: ByteSource, start = 0, end = source.length): Promise<{ entries: TarEntry[]; notes: string[]; truncated: boolean }> {
  const entries: TarEntry[] = [];
  const notes: string[] = [];
  let pos = start;
  let truncated = false;
  let nextLongName = '';
  let guard = 0;
  while (pos + 512 <= end && guard++ < MAX_ENTRIES * 2) {
    const hb = await readAt(source, pos, 512);
    if (hb.length < 512) break;
    let allZero = true;
    for (let i = 0; i < 512; i++) if (hb[i] !== 0) { allZero = false; break; }
    if (allZero) break;
    const h = tarHeader(hb);
    if (!h.ok) {
      notes.push(`Tar header at offset ${hex(pos)} is invalid; stopped.`);
      break;
    }
    const dataPos = pos + 512;
    if (dataPos + h.size > end) {
      notes.push(`Tar entry '${h.name}' is truncated.`);
      truncated = true;
      break;
    }
    if (h.type === 'L' || h.type === 'K') {
      const longData = await readAt(source, dataPos, Math.min(h.size, 4096));
      if (h.type === 'L') nextLongName = cstring(longData, 0, 4096);
      pos = dataPos + Math.ceil(h.size / 512) * 512;
      continue;
    }
    if (h.type === 'x' || h.type === 'g') {
      const pax = await readAt(source, dataPos, Math.min(h.size, 8192));
      const text = textDec.decode(pax);
      const m = /(?:^|\n)\d+ path=([^\n]+)/.exec(text);
      if (m) nextLongName = m[1]!;
      pos = dataPos + Math.ceil(h.size / 512) * 512;
      continue;
    }
    if (entries.length >= MAX_ENTRIES) {
      truncated = true;
      break;
    }
    const name = safePath(nextLongName || h.name);
    nextLongName = '';
    const isDir = h.type === '5' || name.endsWith('/');
    entries.push({ name: name.replace(/\/+$/, '') || name, isDir, size: h.size, dataOffset: dataPos, mode: h.mode, mtime: h.mtime, type: h.type });
    pos = dataPos + Math.ceil(h.size / 512) * 512;
  }
  return { entries, notes, truncated };
}

function tarListing(entries: TarEntry[], notes: string[], truncated: boolean, label = 'TAR archive'): ContainerListing {
  const listing: ContainerListing = {
    kind: 'tar', label, summary: [{ name: 'Format', value: label }, { name: 'Entries', value: String(entries.length) }],
    entries: [], notes: [...notes], truncated,
  };
  let files = 0;
  let total = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (!e.isDir) { files++; total += e.size; }
    listing.entries.push({
      index: i, path: e.name, kind: e.isDir ? 'dir' : 'file', size: e.size, offset: e.dataOffset,
      details: e.isDir ? 'directory' : `type ${e.type} mode ${e.mode.toString(8)}`, extractable: !e.isDir,
    });
  }
  listing.summary.push({ name: 'Files', value: String(files) }, { name: 'Uncompressed total', value: `${total.toLocaleString('en-US')} bytes` });
  return listing;
}

async function extractTar(source: ByteSource, entry: ContainerEntry, maxBytes: number): Promise<Uint8Array> {
  const parsed = await parseTar(source);
  const te = parsed.entries[entry.index];
  if (!te || te.isDir) throw new Error('TAR entry is not a file.');
  if (te.size > maxBytes) throw new Error(`Entry is ${te.size} bytes (limit ${maxBytes}).`);
  const bytes = await readAt(source, te.dataOffset, te.size);
  if (bytes.length !== te.size) throw new Error('TAR entry is truncated.');
  return bytes;
}

// ------------------------------------------------------------------ gzip / xz / bzip2 / zstd / lz4

function gzipHeaderInfo(b: Uint8Array): { name: string; comment: string; mtime: number; flags: number; os: number; headerLen: number } {
  const flg = b[3] ?? 0;
  const mtime = u32(b, 4, true);
  const os = b[9] ?? 255;
  let p = 10;
  let name = '';
  let comment = '';
  if (flg & 4) {
    const xlen = b[p]! | (b[p + 1]! << 8);
    p += 2 + xlen;
  }
  if (flg & 8) {
    const start = p;
    while (p < b.length && b[p] !== 0) p++;
    name = cstring(b, start, 256);
    p++;
  }
  if (flg & 16) {
    const start = p;
    while (p < b.length && b[p] !== 0) p++;
    comment = cstring(b, start, 256);
    p++;
  }
  if (flg & 2) p += 2;
  return { name, comment, mtime, flags: flg, os, headerLen: p };
}

function streamListing(kind: string, label: string, name: string, size: number, details: string, extraSummary: InfoField[] = []): ContainerListing {
  return {
    kind, label,
    summary: [{ name: 'Format', value: label }, ...extraSummary],
    entries: [{ index: 0, path: name, kind: 'region', size, offset: 0, details, extractable: true }],
    notes: [], truncated: false,
  };
}

async function decompressWhole(source: ByteSource, format: string, maxBytes: number, cancelled?: () => boolean): Promise<Uint8Array> {
  if (source.length > MAX_COMPRESSED_READ) throw new Error(`Compressed stream is larger than ${MAX_COMPRESSED_READ.toLocaleString('en-US')} bytes; extract a slice first.`);
  const data = await source.read(0, source.length);
  if (format === 'lz4') return lz4FrameDecompress(data, maxBytes);
  return decompressLimited(data, format, maxBytes, cancelled);
}

// ------------------------------------------------------------------ CramFS / UBI / UBIFS / JFFS2

interface CramInode {
  mode: number;
  uid: number;
  size: number;
  gid: number;
  namelen: number;
  offset: number;
}

function cramInode(b: Uint8Array, at: number, be: boolean): CramInode | undefined {
  if (at + 12 > b.length) return undefined;
  if (!be) {
    const w0 = u32(b, at, true);
    const w1 = u32(b, at + 4, true);
    const w2 = u32(b, at + 8, true);
    return { mode: w0 & 0xffff, uid: w0 >>> 16, size: w1 & 0xffffff, gid: w1 >>> 24, namelen: w2 & 0x3f, offset: w2 >>> 6 };
  }
  const w0 = u32(b, at, false);
  const w1 = u32(b, at + 4, false);
  const w2 = u32(b, at + 8, false);
  return { mode: w0 >>> 16, uid: w0 & 0xffff, size: w1 >>> 8, gid: w1 & 0xff, namelen: w2 >>> 26, offset: w2 & 0x3ffffff };
}

async function cramfsListing(source: ByteSource): Promise<ContainerListing | undefined> {
  const head = await readAt(source, 0, Math.min(76, source.length));
  if (head.length < 64) return undefined;
  const magicLe = u32(head, 0, true) === 0x28cd3d45;
  const magicBe = u32(head, 0, false) === 0x28cd3d45;
  if (!magicLe && !magicBe) return undefined;
  const be = magicBe;
  const rd32 = (at: number): number => u32(head, at, !be);
  const size = rd32(4);
  const files = rd32(44);
  const name = cstring(head, 48, 16);
  const listing: ContainerListing = {
    kind: 'cramfs', label: be ? 'CramFS (big-endian)' : 'CramFS',
    summary: [{ name: 'Format', value: be ? 'CramFS big-endian' : 'CramFS little-endian' }, { name: 'Declared size', value: `${size.toLocaleString('en-US')} bytes` }, { name: 'Files', value: String(files) }, { name: 'Volume name', value: name || '(none)' }],
    entries: [], notes: [], truncated: false,
  };
  const root = head.length >= 76 ? cramInode(head, 64, be) : undefined;
  if (!root || (root.mode & 0xf000) !== 0x4000) {
    listing.notes.push('CramFS root inode is missing or invalid; directory listing unavailable.');
    return listing;
  }
  const visited = new Set<number>();
  const queue: Array<{ inode: CramInode; path: string; depth: number }> = [{ inode: root, path: '/', depth: 0 }];
  while (queue.length && listing.entries.length < MAX_ENTRIES) {
    const next = queue.shift()!;
    if (visited.has(next.inode.offset) || next.depth > 32) continue;
    visited.add(next.inode.offset);
    const data = await readAt(source, next.inode.offset * 4, Math.min(next.inode.size, 4 * 1024 * 1024));
    let p = 0;
    let guard = 0;
    while (p + 12 <= data.length && guard++ < 5000) {
      const child = cramInode(data, p, be);
      if (!child || child.mode === 0 || child.namelen === 0 || p + 12 + child.namelen > data.length) break;
      const rawName = cstring(data, p + 12, child.namelen);
      p += align4(12 + child.namelen);
      if (!rawName || rawName === '.' || rawName === '..') continue;
      const path = next.path === '/' ? `/${rawName}` : `${next.path}/${rawName}`;
      const kindBits = child.mode & 0xf000;
      const isDir = kindBits === 0x4000;
      const isRegular = kindBits === 0x8000;
      listing.entries.push({
        index: listing.entries.length, path, kind: isDir ? 'dir' : 'file', size: isDir ? 0 : child.size,
        offset: child.offset * 4, details: isDir ? 'directory' : (kindBits === 0xa000 ? 'symlink' : `mode ${child.mode.toString(8)}`), extractable: isRegular,
        depth: next.depth,
      });
      if (isDir) queue.push({ inode: child, path, depth: next.depth + 1 });
      if (listing.entries.length >= MAX_ENTRIES) {
        listing.truncated = true;
        break;
      }
    }
  }
  listing.notes.push('CramFS regular files can be extracted (stored or zlib-compressed blocks, bounded); directories and symlinks are listed only.');
  return listing;
}

async function inflateZlibLimited(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser has no DecompressionStream.');
  const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`CramFS block expands past the ${maxBytes.toLocaleString('en-US')} byte limit.`);
      }
      chunks.push(value);
    }
  } catch (e) {
    const msg = String((e as Error)?.message ?? '');
    if (msg.includes('limit')) throw e;
    throw new Error(`CramFS zlib block could not be decompressed: ${msg || 'corrupt stream'}`);
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function extractCramFile(source: ByteSource, entry: ContainerEntry, maxBytes: number): Promise<Uint8Array> {
  if (entry.kind !== 'file') throw new Error(`'${entry.path}' is not a regular file.`);
  if (entry.size > maxBytes) throw new Error(`Entry is ${entry.size} bytes (limit ${maxBytes}).`);
  const head = await readAt(source, 0, 76);
  if (head.length < 76) throw new Error('CramFS superblock is truncated.');
  const be = u32(head, 0, false) === 0x28cd3d45;
  if (!be && u32(head, 0, true) !== 0x28cd3d45) throw new Error('Not a CramFS image.');
  if (entry.size === 0) return new Uint8Array(0);
  const blockSize = 4096;
  const blocks = Math.ceil(entry.size / blockSize);
  if (blocks > 4096) throw new Error('CramFS file has too many blocks (limit 4096).');
  if (entry.offset < 0 || entry.offset + (blocks + 1) * 4 > source.length) throw new Error('CramFS block pointer table is outside the file.');
  const table = await readAt(source, entry.offset, (blocks + 1) * 4);
  if (table.length < (blocks + 1) * 4) throw new Error('CramFS block pointer table is truncated.');
  const out = new Uint8Array(entry.size);
  let outAt = 0;
  for (let i = 0; i < blocks; i++) {
    const raw = u32(table, i * 4, !be);
    const nextRaw = u32(table, (i + 1) * 4, !be);
    const flags = raw & 0xc0000000;
    const start = (raw & 0x3fffffff) << 2;
    const nextStart = (nextRaw & 0x3fffffff) << 2;
    const end = nextStart > start ? Math.min(source.length, nextStart) : source.length;
    if (start >= source.length || end <= start) throw new Error(`CramFS data block ${i} is outside the file.`);
    const stored = await readAt(source, start, end - start);
    const want = Math.min(blockSize, entry.size - outAt);
    let block: Uint8Array;
    if (flags & 0x80000000) {
      block = stored.subarray(0, Math.min(stored.length, want));
    } else {
      if (stored.length > 1024 * 1024) throw new Error(`CramFS compressed block ${i} is too large.`);
      block = await inflateZlibLimited(stored, blockSize);
    }
    if (block.length < want) throw new Error(`CramFS block ${i} expanded to ${block.length} bytes, expected ${want}.`);
    out.set(block.subarray(0, want), outAt);
    outAt += want;
  }
  return out;
}

function findMagicOffsets(data: Uint8Array, magic: number[], limit = 5000): number[] {
  const out: number[] = [];
  for (let i = 0; i + magic.length <= data.length && out.length < limit; i++) {
    let ok = true;
    for (let j = 0; j < magic.length; j++) if (data[i + j] !== magic[j]) { ok = false; break; }
    if (ok) {
      out.push(i);
      i += magic.length - 1;
    }
  }
  return out;
}

async function embeddedStructuresListing(source: ByteSource, kind: string): Promise<ContainerListing> {
  const limit = Math.min(source.length, 32 * 1024 * 1024);
  const data = await readAt(source, 0, limit);
  const listing: ContainerListing = { kind, label: kind.toUpperCase(), summary: [{ name: 'Scan window', value: `${limit.toLocaleString('en-US')} bytes` }], entries: [], notes: [], truncated: source.length > limit };
  const add = (path: string, dataKind: ContainerEntry['kind'], offset: number, size: number, details: string): void => {
    if (listing.entries.length >= MAX_ENTRIES) {
      listing.truncated = true;
      return;
    }
    if (!listing.entries.some((e) => e.offset === offset && e.path === path)) {
      const boundedSize = Math.max(0, Math.min(size, source.length - offset));
      const extractable = boundedSize > 0 && offset + boundedSize <= source.length;
      listing.entries.push({ index: listing.entries.length, path, kind: dataKind, size: extractable ? boundedSize : size, offset, details, extractable });
    }
  };
  if (kind === 'ubi') {
    for (const off of findMagicOffsets(data, [0x55, 0x42, 0x49, 0x23])) {
      const h = data.subarray(off, off + 64);
      if (h.length < 64) continue;
      add(`EC@${hex(off)} erase-counter=${u64be(h, 8) ?? '?'}`, 'node', off, 64, `VID header offset ${u32be(h, 16)}, data offset ${u32be(h, 20)}`);
    }
    for (const off of findMagicOffsets(data, [0x55, 0x42, 0x49, 0x21])) {
      const h = data.subarray(off, off + 64);
      if (h.length < 64) continue;
      const declared = u32be(h, 20);
      const raw = declared > 0 && off + declared <= data.length ? declared : Math.min(64, data.length - off);
      add(`volume ${u32be(h, 8)} LEB ${u32be(h, 12)}`, 'volume', off, raw, `volume type ${h[5]}, data size ${declared}`);
    }
  } else if (kind === 'ubifs') {
    for (const off of findMagicOffsets(data, [0x31, 0x18, 0x10, 0x06])) {
      const h = data.subarray(off, off + 32);
      if (h.length < 24) continue;
      const raw = u32(h, 16, true);
      add(`UBIFS node type ${h[20]} @${hex(off)}`, 'node', off, raw > 0 ? raw : 24, `length ${raw}`);
    }
  } else if (kind === 'jffs2') {
    for (const off of findMagicOffsets(data, [0x19, 0x85])) {
      const h = data.subarray(off, off + 40);
      if (h.length < 12) continue;
      const type = u16(h, 2, false);
      const len = u32(h, 4, false);
      if (len < 12) continue;
      let name = '';
      if (type === 0xe001 && h.length >= 40) name = cstring(data, off + 40, Math.min(u32(h, 28, false), 256));
      add(`${type === 0xe001 ? 'dirent' : type === 0xe002 ? 'inode' : `node 0x${type.toString(16)}`}${name ? ` ${name}` : ''}`, 'node', off, len, name || `total length ${len}`);
    }
  }
  listing.summary.push({ name: 'Structures found', value: String(listing.entries.length) });
  listing.notes.push('Entries are recovery-style scan results; Extract / Extract all saves bounded raw headers or node/volume data slices.');
  return listing;
}

// ------------------------------------------------------------------ uImage, Android boot, FDT, partitions, text image

async function peListing(source: ByteSource): Promise<ContainerListing | undefined> {
  const report = await parsePeInfo(source);
  if (!report) return undefined;
  const entries: ContainerEntry[] = [];
  for (const s of report.sections.slice(0, MAX_ENTRIES)) {
    if (s.kind !== 'section' && s.kind !== 'resource' && s.kind !== 'certificate') continue;
    const extractable = s.offset >= 0 && s.size > 0 && s.offset + s.size <= source.length;
    entries.push({
      index: entries.length,
      path: s.name,
      kind: s.kind === 'section' ? 'section' : 'file',
      size: s.size,
      offset: s.offset,
      details: s.details ?? (s.kind === 'section' ? `${s.kind}${s.address !== undefined ? ` @ ${hex(s.address, 8)}` : ''}` : s.kind),
      extractable,
    });
  }
  return {
    kind: 'pe',
    label: report.format === 'PE / .NET' ? 'PE / .NET sections, resources and certificates' : 'PE sections, resources and certificates',
    summary: report.summary.slice(0, 24),
    entries,
    notes: report.notes.slice(0, 20),
    truncated: report.sections.length > MAX_ENTRIES,
  };
}

async function uImageListing(source: ByteSource): Promise<ContainerListing | undefined> {
  const h = await readAt(source, 0, 64);
  if (h.length < 64 || u32be(h, 0) !== 0x270519bf) return undefined;
  const hcrc = u32be(h, 4);
  const time = u32be(h, 8);
  const size = u32be(h, 12);
  const load = u32be(h, 16);
  const ep = u32be(h, 20);
  const dcrc = u32be(h, 24);
  const name = cstring(h, 32, 32);
  const copy = h.slice();
  copy[4] = copy[5] = copy[6] = copy[7] = 0;
  const calcHeader = crc32(copy) >>> 0;
  const listing: ContainerListing = {
    kind: 'uimage', label: 'U-Boot uImage',
    summary: [
      { name: 'Header CRC', value: `${hex(hcrc, 8)}${calcHeader === hcrc ? ' (valid)' : ` (computed ${hex(calcHeader, 8)})`}` },
      { name: 'Data CRC', value: hex(dcrc, 8) },
      { name: 'Timestamp', value: time ? new Date(time * 1000).toISOString() : '0' },
      { name: 'Payload size', value: `${size.toLocaleString('en-US')} bytes` },
      { name: 'Load / entry', value: `${hex(load, 8)} / ${hex(ep, 8)}` },
      { name: 'OS / arch / type / comp', value: `${h[28]} / ${h[29]} / ${h[30]} / ${h[31]}` },
      { name: 'Name', value: name || '(unnamed)' },
    ],
    entries: [{ index: 0, path: name || 'payload', kind: 'section', size, offset: 64, details: 'uImage payload', extractable: 64 + size <= source.length }],
    notes: [], truncated: false,
  };
  if (64 + size > source.length) listing.notes.push('Payload extends past the end of the file.');
  return listing;
}

async function androidBootListing(source: ByteSource): Promise<ContainerListing | undefined> {
  const head = await readAt(source, 0, 4096);
  if (head.length < 48 || new TextDecoder().decode(head.subarray(0, 8)) !== 'ANDROID!') return undefined;
  const version = u32(head, 40, true);
  let cmdline = '';
  let pageSize: number;
  let kernelSize: number;
  let ramdiskSize: number;
  let secondSize = 0;
  let headerVersion = version;
  const entries: ContainerEntry[] = [];
  if (version >= 3) {
    kernelSize = u32(head, 8, true);
    ramdiskSize = u32(head, 12, true);
    pageSize = 4096;
    cmdline = cstring(head, 44, 1536);
  } else {
    kernelSize = u32(head, 8, true);
    ramdiskSize = u32(head, 16, true);
    secondSize = u32(head, 24, true);
    pageSize = u32(head, 36, true) || 2048;
    if (version >= 2) headerVersion = u32(head, 40, true);
    cmdline = cstring(head, 64, 512);
    if (headerVersion >= 1) {
      const extra = cstring(head, 608, 1024);
      if (extra) cmdline += extra;
    }
  }
  if (![2048, 4096, 8192, 16384].includes(pageSize)) pageSize = 4096;
  const pageAlign = (n: number): number => Math.ceil(n / pageSize) * pageSize;
  let off = pageSize;
  entries.push({ index: 0, path: 'kernel', kind: 'section', size: kernelSize, offset: off, details: `kernel (${kernelSize} bytes)`, extractable: off + kernelSize <= source.length });
  off += pageAlign(kernelSize);
  entries.push({ index: 1, path: 'ramdisk', kind: 'section', size: ramdiskSize, offset: off, details: `ramdisk (${ramdiskSize} bytes)`, extractable: off + ramdiskSize <= source.length });
  off += pageAlign(ramdiskSize);
  if (secondSize > 0) {
    entries.push({ index: 2, path: 'second', kind: 'section', size: secondSize, offset: off, details: 'second stage', extractable: off + secondSize <= source.length });
    off += pageAlign(secondSize);
  }
  let dtbSize = 0;
  if (version >= 2) {
    dtbSize = u32(head, 1632, true);
    if (dtbSize > 0) entries.push({ index: 3, path: 'dtb', kind: 'section', size: dtbSize, offset: off, details: 'device tree blob', extractable: off + dtbSize <= source.length });
  }
  return {
    kind: 'androidboot', label: 'Android boot image',
    summary: [
      { name: 'Header version', value: String(version) },
      { name: 'Page size', value: String(pageSize) },
      { name: 'Kernel', value: `${kernelSize.toLocaleString('en-US')} bytes` },
      { name: 'Ramdisk', value: `${ramdiskSize.toLocaleString('en-US')} bytes` },
      { name: 'Second stage', value: `${secondSize.toLocaleString('en-US')} bytes` },
      ...(dtbSize ? [{ name: 'DTB', value: `${dtbSize.toLocaleString('en-US')} bytes` }] : []),
      { name: 'Command line', value: cmdline.slice(0, 240) || '(none)' },
    ],
    entries, notes: [], truncated: false,
  };
}

async function fdtListing(source: ByteSource): Promise<ContainerListing | undefined> {
  const report = await parseFdtInfo(source);
  if (!report) return undefined;
  const entries: ContainerEntry[] = [];
  for (const e of report.entries ?? []) {
    if (entries.length >= MAX_ENTRIES) break;
    entries.push({ index: entries.length, path: e.path, kind: e.kind === 'property' ? 'region' : 'node-tree', size: e.size, offset: e.offset, ...(e.details !== undefined ? { details: e.details } : {}), extractable: false, ...(e.depth !== undefined ? { depth: e.depth } : {}) });
  }
  return { kind: 'fdt', label: 'Flattened Device Tree', summary: report.summary, entries, notes: report.notes, truncated: entries.length >= MAX_ENTRIES };
}

async function partitionsListing(source: ByteSource): Promise<ContainerListing | undefined> {
  const report = await parsePartitionsInfo(source);
  if (!report) return undefined;
  const entries: ContainerEntry[] = [];
  for (let i = 0; i < report.sections.length; i++) {
    const s = report.sections[i]!;
    entries.push({ index: i, path: s.name, kind: 'partition', size: s.size, offset: s.offset, ...(s.details !== undefined ? { details: s.details } : {}), extractable: s.size > 0 && s.offset + s.size <= source.length });
  }
  return { kind: report.format === 'GPT' ? 'gpt' : 'mbr', label: report.title, summary: report.summary, entries, notes: report.notes, truncated: false };
}

// ------------------------------------------------------------------ public detection / listing / extraction

export async function listContainer(source: ByteSource): Promise<ContainerListing | undefined> {
  if (source.length === 0) return undefined;
  const head = await readAt(source, 0, Math.min(source.length, 4096));
  const trySafe = async (fn: () => Promise<ContainerListing | undefined>): Promise<ContainerListing | undefined> => {
    try {
      return await fn();
    } catch (e) {
      return { kind: 'error', label: 'Container parse error', summary: [], entries: [], notes: [(e as Error)?.message ?? String(e)], truncated: false };
    }
  };
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07)) return await trySafe(() => zipListing(source));
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) {
    const pe = await trySafe(() => peListing(source));
    if (pe && pe.kind !== 'error') return pe;
  }
  if (head.length >= 4 && head[0] === 0x68 && head[1] === 0x73 && head[2] === 0x71 && head[3] === 0x73) {
    return await trySafe(async () => {
      const l = await listSquashFs(source, { maxEntries: MAX_ENTRIES });
      return {
        kind: 'squashfs', label: 'SquashFS 4 image',
        summary: [{ name: 'Compressor', value: l.compressor }, { name: 'Version', value: l.version }, { name: 'Block size', value: String(l.blockSize) }, { name: 'Inodes', value: String(l.inodeCount) }, { name: 'Entries', value: String(l.entries.length) }],
        entries: l.entries.map((e, i) => ({ index: i, path: e.path, kind: e.type === 'dir' ? 'dir' as const : e.type === 'file' ? 'file' as const : 'node' as const, size: e.size, offset: 0, details: e.target ? `${e.typeName} -> ${e.target}` : e.typeName, extractable: e.type === 'file' })),
        notes: l.truncated ? ['Listing stopped at the entry cap.'] : [], truncated: l.truncated,
      };
    });
  }
  if (head.length >= 10 && head[0] === 0x1f && head[1] === 0x8b) {
    return await trySafe(async () => {
      const info = gzipHeaderInfo(head);
      let tarBytes: Uint8Array | undefined;
      if (source.length <= 32 * 1024 * 1024) {
        try {
          const dec = await decompressLimited(await source.read(0, source.length), 'gzip', 64 * 1024 * 1024);
          if (dec.length >= 512 && (dec[257] === 0x75 && dec[258] === 0x73 && dec[259] === 0x74 && dec[260] === 0x61 && dec[261] === 0x72 || tarHeader(dec).ok || tarHeader(dec.subarray(0, 512)).ok)) tarBytes = dec;
        } catch {
          /* single stream fallback */
        }
      }
      if (tarBytes) {
        const parsed = await parseTar(new MemorySource(tarBytes));
        const listing = tarListing(parsed.entries, parsed.notes, parsed.truncated, 'TAR archive (gzip)');
        listing.kind = 'targz';
        listing.summary.unshift({ name: 'Gzip name', value: info.name || '(none)' }, { name: 'Gzip mtime', value: info.mtime ? new Date(info.mtime * 1000).toISOString() : '0' });
        listing.entries = listing.entries.map((e) => ({ ...e, offset: 0 }));
        return listing;
      }
      const uncompressed = source.length >= 4 ? u32(await readAt(source, source.length - 4, 4), 0, true) : 0;
      return {
        ...streamListing('gzip', 'gzip stream', info.name || 'gzip stream', uncompressed, info.name ? `original name: ${info.name}` : 'gzip stream', [
          { name: 'Original name', value: info.name || '(none)' },
          { name: 'Comment', value: info.comment || '(none)' },
          { name: 'Modified', value: info.mtime ? new Date(info.mtime * 1000).toISOString() : '0' },
          { name: 'Flags', value: hex(info.flags, 4) },
          { name: 'ISIZE', value: `${uncompressed.toLocaleString('en-US')} bytes` },
        ]),
        notes: ['The last 4 bytes store the uncompressed size modulo 4 GB.'],
      };
    });
  }
  if (head.length >= 6 && head[0] === 0xfd && head[1] === 0x37 && head[2] === 0x7a && head[3] === 0x58 && head[4] === 0x5a && head[5] === 0x00) return streamListing('xz', 'XZ stream', 'xz stream', 0, 'XZ compressed stream', [{ name: 'Format', value: 'XZ' }]);
  if (head.length >= 4 && head[0] === 0x42 && head[1] === 0x5a && head[2] === 0x68 && head[3]! >= 0x31 && head[3]! <= 0x39) {
    return streamListing('bzip2', 'bzip2 stream', 'bzip2 stream', 0, `bzip2 level ${head[3]! - 0x30}`, [{ name: 'Block size', value: `${(head[3]! - 0x30) * 100} KB` }]);
  }
  if (head.length >= 4 && head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd) return streamListing('zstd', 'Zstandard frame', 'zstd stream', 0, 'Zstandard frame', [{ name: 'Format', value: 'Zstandard' }]);
  if (head.length >= 4 && head[0] === 0x04 && head[1] === 0x22 && head[2] === 0x4d && head[3] === 0x18) return streamListing('lz4', 'LZ4 frame', 'lz4 stream', 0, 'LZ4 frame (independent blocks)', [{ name: 'Format', value: 'LZ4 frame' }]);
  const uimg = await trySafe(() => uImageListing(source));
  if (uimg) return uimg;
  const aboot = await trySafe(() => androidBootListing(source));
  if (aboot) return aboot;
  if (head.length >= 512 && tarHeader(head).ok) {
    return await trySafe(async () => {
      const parsed = await parseTar(source);
      return tarListing(parsed.entries, parsed.notes, parsed.truncated);
    });
  }
  if (head.length >= 4 && ((head[0] === 0x45 && head[1] === 0x3d && head[2] === 0xcd && head[3] === 0x28) || (head[0] === 0x28 && head[1] === 0xcd && head[2] === 0x3d && head[3] === 0x45))) return await trySafe(() => cramfsListing(source));
  if (head.length >= 4 && head[0] === 0x55 && head[1] === 0x42 && head[2] === 0x49 && (head[3] === 0x23 || head[3] === 0x21)) return await trySafe(() => embeddedStructuresListing(source, 'ubi'));
  if (head.length >= 4 && head[0] === 0x31 && head[1] === 0x18 && head[2] === 0x10 && head[3] === 0x06) return await trySafe(() => embeddedStructuresListing(source, 'ubifs'));
  if (head.length >= 2 && head[0] === 0x19 && head[1] === 0x85) return await trySafe(() => embeddedStructuresListing(source, 'jffs2'));
  if (head.length >= 4 && u32be(head, 0) === 0xd00dfeed) {
    const fdt = await trySafe(() => fdtListing(source));
    if (fdt) return fdt;
  }
  const pt = await trySafe(() => partitionsListing(source));
  if (pt) return pt;
  const ti = await parseTextImage(source);
  if (ti) {
    const assembled = assembleTextImage(ti, 64 * 1024 * 1024);
    const entries: ContainerEntry[] = ti.segments.slice(0, MAX_ENTRIES).map((seg, i) => ({
      index: i, path: `segment ${i + 1} @ ${hex(seg.address)}`, kind: 'memory', size: seg.bytes.length, offset: 0, details: `${seg.bytes.length} bytes at ${hex(seg.address)}`, extractable: false,
    }));
    if (ti.segments.length) entries.unshift({ index: 0, path: 'assembled raw image', kind: 'region', size: 'error' in assembled ? 0 : assembled.bytes.length, offset: 0, details: 'error' in assembled ? assembled.error : `base ${hex(assembled.baseAddress)}`, extractable: !('error' in assembled) });
    return {
      kind: 'textimage', label: `${ti.format} image`,
      summary: [{ name: 'Format', value: ti.format }, { name: 'Records', value: String(ti.records) }, { name: 'Data bytes', value: String(ti.totalBytes) }, { name: 'Segments', value: String(ti.segments.length) }, ...(ti.errors.length ? [{ name: 'Errors', value: String(ti.errors.length) }] : [])],
      entries, notes: ti.errors.slice(0, 20), truncated: ti.truncated,
    };
  }
  return undefined;
}

export async function extractContainerEntry(source: ByteSource, listing: ContainerListing, entry: ContainerEntry, opts: ExtractOptions = {}): Promise<Uint8Array> {
  const maxBytes = Math.max(1, Math.min(opts.maxBytes ?? 16 * 1024 * 1024, 128 * 1024 * 1024));
  if (opts.cancelled?.()) throw new Error('Extraction cancelled.');
  if (entry.size > maxBytes && listing.kind !== 'textimage') throw new Error(`Entry is ${entry.size} bytes (limit ${maxBytes}).`);
  switch (listing.kind) {
    case 'zip':
      return extractZip(source, entry, maxBytes);
    case 'tar':
      return extractTar(source, entry, maxBytes);
    case 'targz': {
      const dec = await decompressLimited(await source.read(0, source.length), 'gzip', 64 * 1024 * 1024, opts.cancelled);
      return extractTar(new MemorySource(dec), entry, maxBytes);
    }
    case 'gzip':
      return decompressWhole(source, 'gzip', maxBytes, opts.cancelled);
    case 'xz':
      return decompressWhole(source, 'xz', maxBytes, opts.cancelled);
    case 'bzip2':
      return decompressWhole(source, 'bzip2', maxBytes, opts.cancelled);
    case 'zstd':
      return decompressWhole(source, 'zstd', maxBytes, opts.cancelled);
    case 'lz4':
      return decompressWhole(source, 'lz4', maxBytes, opts.cancelled);
    case 'squashfs':
      return extractSquashFile(source, entry.path, { maxBytes, ...(opts.cancelled ? { cancelled: opts.cancelled } : {}) });
    case 'cramfs':
      return extractCramFile(source, entry, maxBytes);
    case 'ubi':
    case 'ubifs':
    case 'jffs2': {
      if (!entry.extractable) throw new Error(`Entry '${entry.path}' is not extractable.`);
      if (entry.offset + entry.size > source.length) throw new Error('Region extends past the end of the file.');
      if (entry.size > maxBytes) throw new Error(`Entry is ${entry.size} bytes (limit ${maxBytes}).`);
      return source.read(entry.offset, entry.offset + entry.size);
    }
    case 'pe':
    case 'uimage':
    case 'androidboot':
    case 'mbr':
    case 'gpt': {
      if (entry.offset + entry.size > source.length) throw new Error('Region extends past the end of the file.');
      return source.read(entry.offset, entry.offset + entry.size);
    }
    case 'textimage': {
      const img = await parseTextImage(source);
      if (!img) throw new Error('The text image could not be parsed.');
      if (entry.path === 'assembled raw image') {
        const asm = assembleTextImage(img, maxBytes);
        if ('error' in asm) throw new Error(asm.error);
        return asm.bytes;
      }
      const seg = img.segments[entry.index];
      if (!seg) throw new Error('Segment not found.');
      return seg.bytes;
    }
    default:
      throw new Error(`Extraction is not supported for ${listing.label} entries.`);
  }
}

export function containerEntryFileName(entry: ContainerEntry): string {
  const base = (entry.path.split('/').filter(Boolean).pop() ?? 'extract').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_').replace(/^\.+/, '_') || 'extract';
  return base.slice(0, 120);
}
