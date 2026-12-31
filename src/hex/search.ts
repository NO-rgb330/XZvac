/**
 * Chunk-safe search for the Hex Analyser. Patterns are compiled into a byte
 * pattern + bit mask, then scanned in streaming chunks with an overlap of
 * (pattern length - 1) so a match across a boundary is found exactly once.
 *
 * Fixed patterns use Boyer-Moore-Horspool. Wildcard patterns search for the
 * longest fixed run (anchor) with BMH and validate the rest around each hit.
 */
import type { ByteSource } from './source';

export type TextEncoding = 'ascii' | 'utf8' | 'utf16le' | 'utf16be';
export type NumberEndian = 'le' | 'be';

export type HexSearchRequest =
  | { mode: 'hex'; pattern: string }
  | { mode: 'text'; pattern: string; encoding: TextEncoding; ignoreCase: boolean }
  | { mode: 'number'; value: string; size: 2 | 4 | 8; endian: NumberEndian };

export interface SearchOutcome {
  matches: number[];
  length: number;
  truncated: boolean;
  cancelled: boolean;
  scanned: number;
  total: number;
}

export interface SearchOptions {
  chunkSize?: number;
  limit?: number;
  onProgress?: (done: number, total: number, count: number) => void;
  cancelled?: () => boolean;
}

export type HexSearchResponse =
  | {
      ok: true;
      matches: number[];
      length: number;
      truncated: boolean;
      cancelled: boolean;
      scanned: number;
      total: number;
    }
  | { ok: false; error: string };

export interface CompiledSearch {
  bytes: Uint8Array;
  mask: Uint8Array;
  length: number;
  mode: 'hex' | 'text' | 'number';
  /** Byte folding needed while scanning. */
  fold: 'none' | 'ascii' | 'utf16le' | 'utf16be';
  /** Longest run of exact bytes; empty when every byte is a wildcard. */
  anchorOffset: number;
  anchorBytes: Uint8Array;
  exact: boolean;
}

const MAX_PATTERN_BYTES = 4096;
const MAX_VALUE_BITS = 64n;

function hexNibble(ch: string): number | undefined {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'a' && ch <= 'f') return ch.charCodeAt(0) - 87;
  if (ch >= 'A' && ch <= 'F') return ch.charCodeAt(0) - 55;
  return undefined;
}

export function parseHexPattern(input: string): { bytes: Uint8Array; mask: Uint8Array } {
  const clean = input.trim();
  if (!clean) throw new Error('Type a hex pattern, for example 48 8B ?? ??');
  const parts = clean.split(/[\s,]+/).filter(Boolean);
  const tokens: string[] = [];
  for (const part of parts) {
    const p = part.startsWith('0x') || part.startsWith('0X') ? part.slice(2) : part;
    if (!p) throw new Error(`'${part}' is not a hex byte.`);
    if (p.length <= 2) tokens.push(p);
    else if (p.length % 2 === 0) {
      for (let i = 0; i < p.length; i += 2) tokens.push(p.slice(i, i + 2));
    } else throw new Error(`'${part}' must have an even number of hex digits (or use ?? for any byte).`);
  }
  if (!tokens.length) throw new Error('Type a hex pattern, for example 48 8B ?? ??');
  if (tokens.length > MAX_PATTERN_BYTES) throw new Error(`Pattern is too long (max ${MAX_PATTERN_BYTES} bytes).`);
  const bytes = new Uint8Array(tokens.length);
  const mask = new Uint8Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    let token = tokens[i]!;
    if (token === '?') token = '??';
    if (token.length !== 2) throw new Error(`'${token}' is not a hex byte. Use two hex digits or ?.`);
    let value = 0;
    let m = 0;
    for (let nib = 0; nib < 2; nib++) {
      const ch = token[nib]!;
      const shift = nib === 0 ? 4 : 0;
      if (ch === '?') continue;
      const h = hexNibble(ch);
      if (h === undefined) throw new Error(`'${token}' is not a hex byte. Use 0-9, A-F or ?.`);
      value |= h << shift;
      m |= 0xf << shift;
    }
    bytes[i] = value;
    mask[i] = m;
  }
  if (!mask.some((m) => m !== 0)) {
    // All wildcards are valid (match anything of that length), keep them.
  }
  return { bytes, mask };
}

function lowerAscii(text: string): string {
  return text.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

function encodeText(text: string, encoding: TextEncoding): Uint8Array {
  if (encoding === 'ascii') {
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) > 0x7f) throw new Error('ASCII text can only use characters U+0000 to U+007F.');
    }
    return Uint8Array.from(text, (c) => c.charCodeAt(0));
  }
  if (encoding === 'utf8') return new TextEncoder().encode(text);
  const little = encoding === 'utf16le';
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const cu = text.charCodeAt(i);
    out[i * 2] = little ? cu & 0xff : cu >>> 8;
    out[i * 2 + 1] = little ? cu >>> 8 : cu & 0xff;
  }
  return out;
}

export function encodeNumber(value: string, size: 2 | 4 | 8, endian: NumberEndian): Uint8Array {
  const clean = value.trim();
  if (!/^(?:0[xX][0-9a-fA-F]+|\d+)$/.test(clean)) throw new Error('Number must be a non-negative decimal or 0x hex value.');
  let n: bigint;
  try {
    n = BigInt(clean);
  } catch {
    throw new Error('Number is not valid.');
  }
  if (n < 0n) throw new Error('Number must not be negative.');
  const bits = BigInt(size * 8);
  if (bits > MAX_VALUE_BITS || n >= 1n << bits) throw new Error(`Value does not fit in u${size * 8}.`);
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const shift = BigInt((endian === 'le' ? i : size - 1 - i) * 8);
    out[i] = Number((n >> shift) & 0xffn);
  }
  return out;
}

function longestAnchor(bytes: Uint8Array, mask: Uint8Array): { offset: number; bytes: Uint8Array } {
  let bestStart = 0;
  let bestLen = 0;
  let start = -1;
  for (let i = 0; i <= mask.length; i++) {
    const exact = i < mask.length && mask[i] === 0xff;
    if (exact) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      const len = i - start;
      if (len > bestLen) {
        bestLen = len;
        bestStart = start;
      }
      start = -1;
    }
  }
  return bestLen ? { offset: bestStart, bytes: bytes.slice(bestStart, bestStart + bestLen) } : { offset: 0, bytes: new Uint8Array(0) };
}

export function compileSearch(req: HexSearchRequest): CompiledSearch {
  let bytes: Uint8Array;
  let mask: Uint8Array;
  let fold: CompiledSearch['fold'] = 'none';
  if (req.mode === 'hex') {
    const parsed = parseHexPattern(req.pattern);
    bytes = parsed.bytes;
    mask = parsed.mask;
  } else if (req.mode === 'number') {
    bytes = encodeNumber(req.value, req.size, req.endian);
    mask = new Uint8Array(bytes.length).fill(0xff);
  } else {
    if (!req.pattern) throw new Error('Type text to find.');
    const text = req.ignoreCase ? lowerAscii(req.pattern) : req.pattern;
    if (req.encoding === 'ascii' && text.length > MAX_PATTERN_BYTES) throw new Error(`Pattern is too long (max ${MAX_PATTERN_BYTES} bytes).`);
    if ((req.encoding === 'utf16le' || req.encoding === 'utf16be') && text.length * 2 > MAX_PATTERN_BYTES) {
      throw new Error(`Pattern is too long (max ${MAX_PATTERN_BYTES} bytes).`);
    }
    if (req.encoding === 'utf8' && new TextEncoder().encode(text).length > MAX_PATTERN_BYTES) {
      throw new Error(`Pattern is too long (max ${MAX_PATTERN_BYTES} bytes).`);
    }
    bytes = encodeText(text, req.encoding);
    if (!bytes.length) throw new Error('Type text to find.');
    mask = new Uint8Array(bytes.length).fill(0xff);
    if (req.ignoreCase) fold = req.encoding === 'ascii' || req.encoding === 'utf8' ? 'ascii' : req.encoding;
  }
  if (!bytes.length) throw new Error('The pattern is empty.');
  if (bytes.length > MAX_PATTERN_BYTES) throw new Error(`Pattern is too long (max ${MAX_PATTERN_BYTES} bytes).`);
  const anchor = longestAnchor(bytes, mask);
  let exact = true;
  for (let i = 0; i < mask.length; i++) if (mask[i] !== 0xff) { exact = false; break; }
  return {
    bytes,
    mask,
    length: bytes.length,
    mode: req.mode,
    fold,
    anchorOffset: anchor.offset,
    anchorBytes: anchor.bytes,
    exact,
  };
}

function foldByte(b: number): number {
  return b >= 0x41 && b <= 0x5a ? b + 0x20 : b;
}

/** Boyer-Moore-Horspool over a single buffer; callback returns false to stop. */
function forEachExact(hay: Uint8Array, needle: Uint8Array, onHit: (at: number) => boolean): boolean {
  const n = needle.length;
  if (n === 0 || n > hay.length) return true;
  const skip = new Uint16Array(256);
  skip.fill(n);
  for (let i = 0; i < n - 1; i++) skip[needle[i]!] = n - 1 - i;
  const max = hay.length - n;
  let at = 0;
  while (at <= max) {
    let j = n - 1;
    while (j >= 0 && hay[at + j] === needle[j]) j--;
    if (j < 0) {
      if (onHit(at) === false) return false;
      at += 1;
    } else {
      at += skip[hay[at + n - 1]!]!;
    }
  }
  return true;
}

/** Boyer-Moore-Horspool with ASCII A-Z folding on both sides. */
function forEachFoldAscii(hay: Uint8Array, needleLower: Uint8Array, onHit: (at: number) => boolean): boolean {
  const n = needleLower.length;
  if (n === 0 || n > hay.length) return true;
  const skip = new Uint16Array(256);
  skip.fill(n);
  for (let i = 0; i < n - 1; i++) skip[needleLower[i]!] = n - 1 - i;
  const max = hay.length - n;
  let at = 0;
  while (at <= max) {
    let j = n - 1;
    while (j >= 0 && foldByte(hay[at + j]!) === needleLower[j]) j--;
    if (j < 0) {
      if (onHit(at) === false) return false;
      at += 1;
    } else {
      at += skip[foldByte(hay[at + n - 1]!)]!;
    }
  }
  return true;
}

/** Public helper matching the prompt's sample signature (fixed pattern, one buffer). */
export function findAll(hay: Uint8Array, needle: Uint8Array, limit = 10_000): number[] {
  const out: number[] = [];
  if (needle.length === 0 || hay.length < needle.length || limit <= 0) return out;
  forEachExact(hay, needle, (at) => {
    out.push(at);
    return out.length < limit;
  });
  return out;
}

function matchMasked(buf: Uint8Array, start: number, bytes: Uint8Array, mask: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const m = mask[i]!;
    if (m !== 0 && (buf[start + i]! & m) !== (bytes[i]! & m)) return false;
  }
  return true;
}

/** Search one buffer; onGrow returns false when the overall limit is reached. */
function scanBuffer(
  buf: Uint8Array,
  bufOffset: number,
  compiled: CompiledSearch,
  push: (globalOffset: number) => boolean,
): boolean {
  const m = compiled.length;
  const maxStart = buf.length - m;
  if (maxStart < 0) return true;
  const bytes = compiled.bytes;

  if (compiled.fold === 'ascii') {
    return forEachFoldAscii(buf, bytes, (at) => push(bufOffset + at));
  }

  if (compiled.fold === 'utf16le' || compiled.fold === 'utf16be') {
    const little = compiled.fold === 'utf16le';
    // Fold twice: pairs aligned to global even and global odd offsets.
    const hits: number[] = [];
    for (let parity = 0; parity < 2; parity++) {
      const folded = buf.slice();
      const q = parity ^ (bufOffset & 1);
      for (let i = q; i + 1 < folded.length; i += 2) {
        const cu = little ? folded[i]! | (folded[i + 1]! << 8) : (folded[i]! << 8) | folded[i + 1]!;
        if (cu >= 0x41 && cu <= 0x5a) {
          const low = cu + 0x20;
          if (little) {
            folded[i] = low & 0xff;
            folded[i + 1] = low >>> 8;
          } else {
            folded[i] = low >>> 8;
            folded[i + 1] = low & 0xff;
          }
        }
      }
      forEachExact(folded, bytes, (at) => {
        if (((bufOffset + at) & 1) === parity) hits.push(bufOffset + at);
        return true;
      });
    }
    hits.sort((a, b) => a - b);
    for (const h of hits) if (push(h) === false) return false;
    return true;
  }

  if (compiled.exact) {
    return forEachExact(buf, bytes, (at) => push(bufOffset + at));
  }

  const mask = compiled.mask;
  if (compiled.anchorBytes.length > 0) {
    const anchor = compiled.anchorBytes;
    const anchorOffset = compiled.anchorOffset;
    return forEachExact(buf, anchor, (at) => {
      const start = at - anchorOffset;
      if (start < 0 || start > maxStart) return true;
      return matchMasked(buf, start, bytes, mask) ? push(bufOffset + start) : true;
    });
  }
  for (let start = 0; start <= maxStart; start++) {
    if (matchMasked(buf, start, bytes, mask) && push(bufOffset + start) === false) return false;
  }
  return true;
}

/**
 * Stream a ByteSource with overlap = pattern length - 1. The overlap bytes at
 * the start of each next buffer are exactly the starts not yet searched, so
 * boundary matches are seen once and only once.
 */
export async function searchSource(source: ByteSource, request: HexSearchRequest, opts: SearchOptions = {}): Promise<SearchOutcome> {
  const compiled = compileSearch(request);
  const m = compiled.length;
  const limit = Math.max(1, Math.floor(opts.limit ?? 10_000));
  const chunkSize = Math.max(1, Math.floor(opts.chunkSize ?? 2 * 1024 * 1024));
  const total = source.length;
  const matches: number[] = [];
  let truncated = false;
  let cancelled = false;
  let scanned = 0;
  let offset = 0;
  let carry = new Uint8Array(0);

  while (offset < total) {
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const end = Math.min(total, offset + chunkSize);
    const chunk = await source.read(offset, end);
    if (!chunk.length) break;
    let buf: Uint8Array;
    if (carry.length) {
      buf = new Uint8Array(carry.length + chunk.length);
      buf.set(carry, 0);
      buf.set(chunk, carry.length);
    } else {
      buf = chunk;
    }
    const bufOffset = offset - carry.length;
    let stopped = false;
    scanBuffer(buf, bufOffset, compiled, (globalOffset) => {
      if (matches.length >= limit) {
        truncated = true;
        stopped = true;
        return false;
      }
      matches.push(globalOffset);
      if (matches.length >= limit) {
        truncated = true;
        stopped = true;
        return false;
      }
      return true;
    });
    scanned = end;
    offset = end;
    opts.onProgress?.(scanned, total, matches.length);
    if (stopped || opts.cancelled?.()) {
      if (opts.cancelled?.()) cancelled = true;
      break;
    }
    const keep = Math.min(m - 1, buf.length);
    carry = keep > 0 ? buf.slice(buf.length - keep) : new Uint8Array(0);
  }
  return { matches, length: m, truncated, cancelled, scanned, total };
}
