/** Selection analysis helpers: histogram, digraph counts, pointer finder and checksums. */
import { crc32 } from '../lib/crc32';
import { offsetOf, type AddressMap } from './address';
import type { ByteSource } from './source';

export function byteHistogram(bytes: Uint8Array): Uint32Array {
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) counts[bytes[i]!]!++;
  return counts;
}

export function digraphCounts(bytes: Uint8Array): Uint32Array {
  const counts = new Uint32Array(65536);
  for (let i = 1; i < bytes.length; i++) {
    const key = (bytes[i - 1]! << 8) | bytes[i]!;
    counts[key] = Math.min(0xffffffff, counts[key]! + 1);
  }
  return counts;
}

export function topDigraphs(counts: Uint32Array, limit = 12): Array<{ a: number; b: number; count: number }> {
  const out: Array<{ a: number; b: number; count: number }> = [];
  for (let key = 0; key < counts.length; key++) {
    const count = counts[key]!;
    if (!count) continue;
    out.push({ a: key >> 8, b: key & 0xff, count });
  }
  out.sort((x, y) => y.count - x.count || x.a - y.a || x.b - y.b);
  return out.slice(0, limit);
}

export interface PointerHit {
  offset: number;
  value: number;
  endian: 'le' | 'be';
  targetOffset: number;
  targetAddress: number;
  width: 4 | 8;
}

export interface PointerScanOptions {
  start?: number;
  length?: number;
  /** Byte step; default 4 (aligned words). */
  stride?: number;
  /** Pointer width in bytes: 4 (default) or 8. */
  width?: 4 | 8;
  max?: number;
  onProgress?: (done: number, total: number, hits: number) => void;
  cancelled?: () => boolean;
}

export interface PointerScanOutcome {
  hits: PointerHit[];
  truncated: boolean;
  cancelled: boolean;
  scanned: number;
  total: number;
}

/** Find 4- or 8-byte little- and big-endian values that resolve into mapped segments. */
export async function findPointers(
  source: ByteSource,
  map: AddressMap | undefined,
  opts: PointerScanOptions = {},
): Promise<PointerScanOutcome> {
  const hits: PointerHit[] = [];
  const total = source.length;
  const start = Math.max(0, Math.min(opts.start ?? 0, total));
  const length = Math.max(0, Math.min(opts.length ?? total - start, total - start));
  const end = start + length;
  const stride = Math.max(1, Math.floor(opts.stride ?? 4));
  const max = Math.max(1, Math.min(10000, Math.floor(opts.max ?? 2000)));
  const width: 4 | 8 = opts.width === 8 ? 8 : 4;
  if (!map || map.segments.length === 0 || length < width) {
    return { hits, truncated: false, cancelled: false, scanned: 0, total: length };
  }
  const chunkSize = 1024 * 1024;
  let pos = start;
  let lastProgress = 0;
  let truncated = false;
  let cancelled = false;
  outer: while (pos < end) {
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const chunkEnd = Math.min(end, pos + chunkSize);
    const chunk = await source.read(pos, chunkEnd);
    if (chunk.length < width) break;
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    // Keep alignment relative to the file start.
    let rel = (stride - (pos % stride)) % stride;
    for (; rel + width <= chunk.length; rel += stride) {
      const abs = pos + rel;
      let le: number;
      let be: number;
      if (width === 8) {
        const le8 = view.getBigUint64(rel, true);
        const be8 = view.getBigUint64(rel, false);
        if (le8 > BigInt(Number.MAX_SAFE_INTEGER) && be8 > BigInt(Number.MAX_SAFE_INTEGER)) continue;
        le = le8 <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(le8) : -1;
        be = be8 <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(be8) : -1;
      } else {
        le = view.getUint32(rel, true);
        be = view.getUint32(rel, false);
      }
      for (const [value, endian] of [[le, 'le'], [be, 'be']] as const) {
        if (value <= 0) continue;
        const targetOffset = offsetOf(map, value);
        if (targetOffset === undefined || targetOffset >= total) continue;
        hits.push({ offset: abs, value, endian, targetOffset, targetAddress: value, width });
        if (hits.length >= max) {
          truncated = true;
          break outer;
        }
        if (le === be) break;
      }
    }
    pos = chunkEnd;
    const now = Date.now();
    if (opts.onProgress && (pos >= end || now - lastProgress >= 100)) {
      lastProgress = now;
      opts.onProgress(pos - start, length, hits.length);
    }
  }
  return { hits, truncated, cancelled, scanned: pos - start, total: length };
}

export interface ChecksumValue {
  id: string;
  label: string;
  bits: number;
  value: number;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function fnv1a32(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function sum8(bytes: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < bytes.length; i++) s = (s + bytes[i]!) & 0xff;
  return s;
}

function sum16(bytes: Uint8Array, le: boolean): number {
  let s = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (le) s = (s + b * (i & 1 ? 256 : 1)) & 0xffff;
    else s = (s + b * ((bytes.length - 1 - i) & 1 ? 256 : 1)) & 0xffff;
  }
  return s;
}

function sum32(bytes: Uint8Array, le: boolean): number {
  let s = 0;
  for (let i = 0; i < bytes.length; i++) {
    const shift = (le ? i & 3 : 3 - (i & 3)) * 8;
    s = (s + bytes[i]! * 2 ** shift) >>> 0;
  }
  return s >>> 0;
}

function crc16ccitt(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]! << 8;
    for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc & 0xffff;
}

/** Common checksums/sums over a byte range, with unsigned numeric values. */
export function checksumValues(bytes: Uint8Array): ChecksumValue[] {
  return [
    { id: 'crc32', label: 'CRC-32 (IEEE)', bits: 32, value: crc32(bytes) >>> 0 },
    { id: 'adler32', label: 'Adler-32', bits: 32, value: adler32(bytes) },
    { id: 'fnv1a32', label: 'FNV-1a 32', bits: 32, value: fnv1a32(bytes) },
    { id: 'sum32le', label: 'Sum32 (little-endian words)', bits: 32, value: sum32(bytes, true) },
    { id: 'sum32be', label: 'Sum32 (big-endian words)', bits: 32, value: sum32(bytes, false) },
    { id: 'crc16ccitt', label: 'CRC-16/CCITT-FALSE', bits: 16, value: crc16ccitt(bytes) },
    { id: 'sum16le', label: 'Sum16 (little-endian words)', bits: 16, value: sum16(bytes, true) },
    { id: 'sum16be', label: 'Sum16 (big-endian words)', bits: 16, value: sum16(bytes, false) },
    { id: 'sum8', label: 'Sum8', bits: 8, value: sum8(bytes) },
  ];
}

export function valueBytes(value: number, bytes: number, endian: 'le' | 'be'): Uint8Array {
  const out = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) {
    const shift = (endian === 'le' ? i : bytes - 1 - i) * 8;
    out[i] = Number((BigInt(value) >> BigInt(shift)) & 0xffn);
  }
  return out;
}
