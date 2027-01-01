/** Editable user signature file (`hex-signatures.json`): v1 magic + bounds, v2 masks/patterns/checks. */
import { crc32 } from '../../lib/crc32';
import type { ByteSource } from '../source';
import type { Confidence, FieldRange, Finding, Signature } from './types';
import { makeFinding } from './types';

export const CUSTOM_SIGNATURE_FORMAT = 'xzvac-hex-signatures';
export const CUSTOM_SIGNATURES_FILE = 'hex-signatures.json';
export const MAX_CUSTOM_SIGNATURES = 100;
export const MAX_CUSTOM_MAGIC_BYTES = 64;
export const MAX_CUSTOM_HEADER = 4096;
export const MAX_CUSTOM_PATTERNS = 16;
export const MAX_CUSTOM_VALUES = 16;
export const MAX_CUSTOM_STRINGS = 16;
export const MAX_CUSTOM_CHECKSUM_LENGTH = 16 * 1024 * 1024;

export type CustomChecksumType = 'crc32' | 'adler32' | 'fnv1a32' | 'sum8' | 'sum16le' | 'sum16be';

export interface CustomPatternSpec {
  offset: number;
  magic: string;
}

export interface CustomValueSpec {
  offset: number;
  size: 1 | 2 | 4 | 8;
  endian?: 'le' | 'be';
  value: number;
}

export interface CustomStringSpec {
  offset: number;
  text: string;
  encoding?: 'ascii' | 'utf-8' | 'utf-16le' | 'utf-16be';
}

export interface CustomChecksumSpec {
  type: CustomChecksumType;
  offset: number;
  length: number;
  valueOffset: number;
  size?: 1 | 2 | 4;
  endian?: 'le' | 'be';
}

export interface CustomSignatureSpec {
  name: string;
  /** Hex magic bytes; v2 accepts ?? wildcard bytes and nibbles such as 4?. */
  magic: string;
  magicOffset?: number;
  headerBytes?: number;
  confidence?: Confidence;
  minFileSize?: number;
  maxFileSize?: number;
  mask?: string;
  alignment?: number;
  additional?: CustomPatternSpec[];
  values?: CustomValueSpec[];
  strings?: CustomStringSpec[];
  checksum?: CustomChecksumSpec;
}

export interface CustomSignatureFile {
  format: typeof CUSTOM_SIGNATURE_FORMAT;
  version: 1 | 2;
  signatures: CustomSignatureSpec[];
}

export type CustomParseResult =
  | { ok: true; specs: CustomSignatureSpec[]; signatures: Signature[] }
  | { ok: false; error: string };

export const CUSTOM_SIGNATURE_TEMPLATE = `${JSON.stringify(
  {
    format: CUSTOM_SIGNATURE_FORMAT,
    version: 2,
    signatures: [
      {
        name: 'My format',
        magic: 'DE AD BE EF',
        magicOffset: 0,
        confidence: 'medium',
        minFileSize: 8,
      },
    ],
  },
  null,
  2,
)}\n`;

interface CompiledPattern {
  bytes: Uint8Array;
  mask: Uint8Array;
  /** Concrete leading prefix used by the streaming scanner. */
  prefix: Uint8Array;
}

function compilePattern(text: string, label: string, allowWildcards: boolean): CompiledPattern | string {
  const clean = text.replace(/[\s,:_-]+/g, '');
  if (!clean) return `${label} must not be empty.`;
  if (clean.length % 2 !== 0) return `${label} must have an even number of hex digits or ?? wildcards.`;
  if (clean.length / 2 > MAX_CUSTOM_MAGIC_BYTES) return `${label} must be at most ${MAX_CUSTOM_MAGIC_BYTES} bytes.`;
  const bytes = new Uint8Array(clean.length / 2);
  const mask = new Uint8Array(clean.length / 2);
  let prefixLen = 0;
  let prefixOpen = true;
  for (let i = 0; i < clean.length; i += 2) {
    const pair = clean.slice(i, i + 2);
    let value = 0;
    let mv = 0;
    for (let k = 0; k < 2; k++) {
      const c = pair[k]!;
      if (c === '?') {
        if (!allowWildcards) return `${label} contains a wildcard; use hex digits here.`;
      } else if (/[0-9a-f]/i.test(c)) {
        value |= parseInt(c, 16) << ((1 - k) * 4);
        mv |= 0xf0 >> (k * 4);
      } else {
        return `${label} must contain only hex digits${allowWildcards ? ' or ? wildcards' : ''}.`;
      }
    }
    bytes[i / 2] = value;
    mask[i / 2] = mv;
    if (prefixOpen && mv === 0xff) prefixLen++;
    else prefixOpen = false;
  }
  if (prefixLen === 0) return `${label} must start with at least one fully fixed byte so it can be searched.`;
  return { bytes, mask, prefix: bytes.slice(0, prefixLen) };
}

/** Parse a v2 `mask` field: explicit hex bytes, ANDed bitwise into the magic mask. */
function parseMaskBytes(text: string, label: string): Uint8Array | string {
  const clean = text.replace(/[\s,:_-]+/g, '');
  if (!clean) return `${label} must not be empty.`;
  if (clean.length % 2 !== 0) return `${label} must have an even number of hex digits.`;
  if (clean.length / 2 > MAX_CUSTOM_MAGIC_BYTES) return `${label} must be at most ${MAX_CUSTOM_MAGIC_BYTES} bytes.`;
  if (!/^[0-9a-f]+$/i.test(clean)) return `${label} must contain only hex digits (a byte mask, for example FF F0 00 FF).`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hexPattern(bytes: Uint8Array, mask: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    if (mask[i] === 0xff) parts.push(bytes[i]!.toString(16).padStart(2, '0').toUpperCase());
    else if (mask[i] === 0) parts.push('??');
    else {
      const hi = mask[i]! & 0xf0 ? (bytes[i]! >> 4).toString(16).toUpperCase() : '?';
      const lo = mask[i]! & 0x0f ? (bytes[i]! & 0x0f).toString(16).toUpperCase() : '?';
      parts.push(hi + lo);
    }
  }
  return parts.join(' ');
}

function fail(error: string): CustomParseResult {
  return { ok: false, error };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validName(v: unknown, max = 60): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) return undefined;
  return s;
}

function parseNonNegInt(v: unknown, max: number): number | undefined {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max ? v : undefined;
}

function checksumOf(type: CustomChecksumType, bytes: Uint8Array): number {
  if (type === 'crc32') return crc32(bytes) >>> 0;
  if (type === 'adler32') {
    let a = 1;
    let b = 0;
    for (let i = 0; i < bytes.length; i++) {
      a = (a + bytes[i]!) % 65521;
      b = (b + a) % 65521;
    }
    return ((b << 16) | a) >>> 0;
  }
  if (type === 'fnv1a32') {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i]!;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  if (type === 'sum8') {
    let s = 0;
    for (let i = 0; i < bytes.length; i++) s = (s + bytes[i]!) & 0xff;
    return s;
  }
  if (type === 'sum16le' || type === 'sum16be') {
    let s = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      const a = bytes[i]!;
      const b = bytes[i + 1] ?? 0;
      const word = type === 'sum16le' ? a | (b << 8) : (a << 8) | b;
      s = (s + word) & 0xffff;
    }
    return s;
  }
  return 0;
}

function matchAt(data: Uint8Array, at: number, bytes: Uint8Array, mask: Uint8Array): boolean {
  if (at < 0 || at + bytes.length > data.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if ((data[at + i]! & mask[i]!) !== (bytes[i]! & mask[i]!)) return false;
  }
  return true;
}

function readUintAt(data: Uint8Array, at: number, size: number, endian: 'le' | 'be'): number | undefined {
  if (at < 0 || at + size > data.length) return undefined;
  const v = new DataView(data.buffer, data.byteOffset + at, size);
  if (size === 1) return v.getUint8(0);
  if (size === 2) return v.getUint16(0, endian === 'le');
  if (size === 4) return v.getUint32(0, endian === 'le');
  try {
    const big = v.getBigUint64(0, endian === 'le');
    return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : undefined;
  } catch {
    return undefined;
  }
}

function encodeString(text: string, encoding: NonNullable<CustomStringSpec['encoding']>): Uint8Array {
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    const out = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (encoding === 'utf-16le') {
        out[i * 2] = c & 0xff;
        out[i * 2 + 1] = c >> 8;
      } else {
        out[i * 2] = c >> 8;
        out[i * 2 + 1] = c & 0xff;
      }
    }
    return out;
  }
  if (encoding === 'utf-8') return new TextEncoder().encode(text);
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7f) return new Uint8Array(0);
    out.push(c);
  }
  return Uint8Array.from(out);
}

interface ParsedSpec {
  spec: CustomSignatureSpec;
  pattern: CompiledPattern;
  extraPatterns: Array<{ offset: number; pattern: CompiledPattern }>;
  checksumBytes?: Uint8Array;
}

/** Validate and compile custom signatures; all keys are checked strictly. */
export function parseCustomSignatureText(text: string): CustomParseResult {
  if (text.length > 256 * 1024) return fail('Signature file is too large (limit 256 KB).');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return fail(`Signature file is not valid JSON (${(e as Error)?.message ?? 'parse error'}).`);
  }
  if (!isPlainObject(value)) return fail('Signature file must be a JSON object.');
  const rootKeys = Object.keys(value);
  if (rootKeys.some((k) => k !== 'format' && k !== 'version' && k !== 'signatures')) return fail('Signature file has an unknown top-level key.');
  if (value.format !== CUSTOM_SIGNATURE_FORMAT) return fail(`format must be "${CUSTOM_SIGNATURE_FORMAT}".`);
  if (value.version !== 1 && value.version !== 2) return fail('version must be 1 or 2.');
  const version = value.version;
  if (!Array.isArray(value.signatures)) return fail('signatures must be an array.');
  if (value.signatures.length > MAX_CUSTOM_SIGNATURES) return fail(`Too many signatures (limit ${MAX_CUSTOM_SIGNATURES}).`);
  const specs: CustomSignatureSpec[] = [];
  const signatures: Signature[] = [];
  const names = new Set<string>();
  for (let index = 0; index < value.signatures.length; index++) {
    const raw = value.signatures[index];
    if (!isPlainObject(raw)) return fail(`signature #${index + 1} must be an object.`);
    const allowed = new Set(['name', 'magic', 'magicOffset', 'headerBytes', 'confidence', 'minFileSize', 'maxFileSize']);
    if (version === 2) for (const k of ['mask', 'alignment', 'additional', 'values', 'strings', 'checksum']) allowed.add(k);
    for (const k of Object.keys(raw)) if (!allowed.has(k)) return fail(`signature #${index + 1}: unknown key "${k}".`);
    const name = validName(raw.name);
    if (!name) return fail(`signature #${index + 1}: name must be 1-60 printable characters.`);
    if (names.has(name)) return fail(`Duplicate signature name "${name}".`);
    names.add(name);
    if (typeof raw.magic !== 'string') return fail(`signature "${name}": magic must be a hex pattern.`);
    const magicOffset = raw.magicOffset === undefined ? 0 : parseNonNegInt(raw.magicOffset, 65535);
    if (magicOffset === undefined) return fail(`signature "${name}": magicOffset must be a whole number 0-65535.`);
    const pattern = compilePattern(raw.magic, `signature "${name}": magic`, version === 2);
    if (typeof pattern === 'string') return fail(pattern);
    if (magicOffset + pattern.bytes.length > MAX_CUSTOM_HEADER) return fail(`signature "${name}": magic offset + length exceeds header limit ${MAX_CUSTOM_HEADER}.`);

    let maskText: string | undefined;
    if (raw.mask !== undefined) {
      if (version !== 2) return fail(`signature "${name}": mask requires version 2.`);
      if (typeof raw.mask !== 'string') return fail(`signature "${name}": mask must be a hex mask string.`);
      const maskBytes = parseMaskBytes(raw.mask, `signature "${name}": mask`);
      if (typeof maskBytes === 'string') return fail(maskBytes);
      if (maskBytes.length !== pattern.bytes.length) return fail(`signature "${name}": mask length must equal magic length.`);
      for (let i = 0; i < maskBytes.length; i++) pattern.mask[i] = pattern.mask[i]! & maskBytes[i]!;
      let prefixLen = 0;
      while (prefixLen < pattern.mask.length && pattern.mask[prefixLen] === 0xff) prefixLen++;
      if (prefixLen < 1) return fail(`signature "${name}": mask must keep the first magic byte fully fixed so the scanner can search for it.`);
      pattern.prefix = pattern.bytes.slice(0, prefixLen);
      maskText = Array.from(pattern.mask, (m) => m.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    }

    const extraPatterns: Array<{ offset: number; pattern: CompiledPattern }> = [];
    const additionalOut: CustomPatternSpec[] = [];
    if (raw.additional !== undefined) {
      if (version !== 2) return fail(`signature "${name}": additional requires version 2.`);
      if (!Array.isArray(raw.additional) || raw.additional.length > MAX_CUSTOM_PATTERNS) return fail(`signature "${name}": additional must be a list of at most ${MAX_CUSTOM_PATTERNS} patterns.`);
      for (let i = 0; i < raw.additional.length; i++) {
        const a = raw.additional[i];
        if (!isPlainObject(a) || Object.keys(a).some((k) => k !== 'offset' && k !== 'magic')) return fail(`signature "${name}": additional[${i}] must have only offset and magic.`);
        const off = parseNonNegInt(a.offset, 65535);
        if (off === undefined || off + 1 > MAX_CUSTOM_HEADER) return fail(`signature "${name}": additional[${i}].offset is invalid.`);
        if (typeof a.magic !== 'string') return fail(`signature "${name}": additional[${i}].magic must be a hex pattern.`);
        const p = compilePattern(a.magic, `signature "${name}": additional[${i}].magic`, true);
        if (typeof p === 'string') return fail(p);
        if (off + p.bytes.length > MAX_CUSTOM_HEADER) return fail(`signature "${name}": additional[${i}] extends past the header limit.`);
        extraPatterns.push({ offset: off, pattern: p });
        additionalOut.push({ offset: off, magic: hexPattern(p.bytes, p.mask) });
      }
    }

    const valuesOut: CustomValueSpec[] = [];
    if (raw.values !== undefined) {
      if (version !== 2) return fail(`signature "${name}": values requires version 2.`);
      if (!Array.isArray(raw.values) || raw.values.length > MAX_CUSTOM_VALUES) return fail(`signature "${name}": values must be a list of at most ${MAX_CUSTOM_VALUES} checks.`);
      for (let i = 0; i < raw.values.length; i++) {
        const v = raw.values[i];
        if (!isPlainObject(v) || Object.keys(v).some((k) => !['offset', 'size', 'endian', 'value'].includes(k))) return fail(`signature "${name}": values[${i}] has unknown keys.`);
        const off = parseNonNegInt(v.offset, 65535);
        if (off === undefined || off + 1 > MAX_CUSTOM_HEADER) return fail(`signature "${name}": values[${i}].offset is invalid.`);
        if (v.size !== 1 && v.size !== 2 && v.size !== 4 && v.size !== 8) return fail(`signature "${name}": values[${i}].size must be 1, 2, 4 or 8.`);
        if (v.endian !== undefined && v.endian !== 'le' && v.endian !== 'be') return fail(`signature "${name}": values[${i}].endian must be le or be.`);
        if (typeof v.value !== 'number' || !Number.isSafeInteger(v.value) || v.value < 0) return fail(`signature "${name}": values[${i}].value must be a non-negative safe integer.`);
        if (off + (v.size as number) > MAX_CUSTOM_HEADER) return fail(`signature "${name}": values[${i}] extends past the header limit.`);
        const spec: CustomValueSpec = { offset: off, size: v.size as 1 | 2 | 4 | 8, value: v.value };
        if (v.endian !== undefined) spec.endian = v.endian;
        valuesOut.push(spec);
      }
    }

    const stringsOut: CustomStringSpec[] = [];
    if (raw.strings !== undefined) {
      if (version !== 2) return fail(`signature "${name}": strings requires version 2.`);
      if (!Array.isArray(raw.strings) || raw.strings.length > MAX_CUSTOM_STRINGS) return fail(`signature "${name}": strings must be a list of at most ${MAX_CUSTOM_STRINGS} checks.`);
      for (let i = 0; i < raw.strings.length; i++) {
        const s = raw.strings[i];
        if (!isPlainObject(s) || Object.keys(s).some((k) => !['offset', 'text', 'encoding'].includes(k))) return fail(`signature "${name}": strings[${i}] has unknown keys.`);
        const off = parseNonNegInt(s.offset, 65535);
        if (off === undefined || off > MAX_CUSTOM_HEADER) return fail(`signature "${name}": strings[${i}].offset is invalid.`);
        if (typeof s.text !== 'string' || !s.text || s.text.length > 256 || /[\u0000-\u001f\u007f]/.test(s.text)) return fail(`signature "${name}": strings[${i}].text must be 1-256 printable characters.`);
        const enc = s.encoding === undefined ? 'ascii' : s.encoding;
        if (enc !== 'ascii' && enc !== 'utf-8' && enc !== 'utf-16le' && enc !== 'utf-16be') return fail(`signature "${name}": strings[${i}].encoding is invalid.`);
        if (enc === 'ascii' && /[^\u0000-\u007f]/.test(s.text)) return fail(`signature "${name}": strings[${i}].text has characters that ascii cannot encode.`);
        const out: CustomStringSpec = { offset: off, text: s.text };
        if (s.encoding !== undefined) out.encoding = enc as 'ascii' | 'utf-8' | 'utf-16le' | 'utf-16be';
        stringsOut.push(out);
      }
    }

    let checksumSpec: CustomChecksumSpec | undefined;
    if (raw.checksum !== undefined) {
      if (version !== 2) return fail(`signature "${name}": checksum requires version 2.`);
      if (!isPlainObject(raw.checksum) || Object.keys(raw.checksum).some((k) => !['type', 'offset', 'length', 'valueOffset', 'size', 'endian'].includes(k))) return fail(`signature "${name}": checksum has unknown keys.`);
      const c = raw.checksum;
      const types: CustomChecksumType[] = ['crc32', 'adler32', 'fnv1a32', 'sum8', 'sum16le', 'sum16be'];
      if (typeof c.type !== 'string' || !types.includes(c.type as CustomChecksumType)) return fail(`signature "${name}": checksum.type must be one of ${types.join(', ')}.`);
      const offset = parseNonNegInt(c.offset, 0x7fffffff);
      const length = parseNonNegInt(c.length, MAX_CUSTOM_CHECKSUM_LENGTH);
      const valueOffset = parseNonNegInt(c.valueOffset, 0x7fffffff);
      if (offset === undefined || length === undefined || length < 1 || valueOffset === undefined) return fail(`signature "${name}": checksum offset/length/valueOffset are invalid.`);
      const size = c.size === undefined ? 4 : c.size;
      if (size !== 1 && size !== 2 && size !== 4) return fail(`signature "${name}": checksum.size must be 1, 2 or 4.`);
      if (c.endian !== undefined && c.endian !== 'le' && c.endian !== 'be') return fail(`signature "${name}": checksum.endian must be le or be.`);
      checksumSpec = { type: c.type as CustomChecksumType, offset, length, valueOffset, size, ...(c.endian ? { endian: c.endian as 'le' | 'be' } : {}) };
    }

    const requiredHeader = Math.max(
      magicOffset + pattern.bytes.length,
      ...extraPatterns.map((e) => e.offset + e.pattern.bytes.length),
      ...valuesOut.map((v) => v.offset + v.size),
    );
    let headerBytes = raw.headerBytes === undefined ? Math.min(MAX_CUSTOM_HEADER, Math.max(1, requiredHeader)) : parseNonNegInt(raw.headerBytes, MAX_CUSTOM_HEADER);
    if (headerBytes === undefined || headerBytes === null) return fail(`signature "${name}": headerBytes must be a whole number 1-${MAX_CUSTOM_HEADER}.`);
    if (raw.headerBytes !== undefined && (headerBytes as number) < 1) return fail(`signature "${name}": headerBytes must be 1-${MAX_CUSTOM_HEADER}.`);
    if (requiredHeader > MAX_CUSTOM_HEADER) return fail(`signature "${name}": header fields exceed the ${MAX_CUSTOM_HEADER}-byte header limit.`);
    headerBytes = Math.max(headerBytes as number, requiredHeader);
    let confidence: Confidence = 'low';
    if (raw.confidence !== undefined) {
      if (raw.confidence !== 'low' && raw.confidence !== 'medium' && raw.confidence !== 'high') return fail(`signature "${name}": confidence must be low, medium or high.`);
      confidence = raw.confidence;
    }
    let minFileSize: number | undefined;
    let maxFileSize: number | undefined;
    for (const key of ['minFileSize', 'maxFileSize'] as const) {
      const val = raw[key];
      if (val === undefined) continue;
      if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) return fail(`signature "${name}": ${key} must be a non-negative whole number.`);
      if (key === 'minFileSize') minFileSize = val;
      else maxFileSize = val;
    }
    if (minFileSize !== undefined && maxFileSize !== undefined && minFileSize > maxFileSize) return fail(`signature "${name}": minFileSize cannot be larger than maxFileSize.`);
    let alignment: number | undefined;
    if (raw.alignment !== undefined) {
      if (typeof raw.alignment !== 'number' || !Number.isSafeInteger(raw.alignment) || raw.alignment < 1 || raw.alignment > 4096) return fail(`signature "${name}": alignment must be 1-4096.`);
      alignment = raw.alignment;
    }
    const spec: CustomSignatureSpec = {
      name, magic: hexPattern(pattern.bytes, pattern.mask), magicOffset, headerBytes, confidence,
      ...(maskText ? { mask: maskText } : {}),
      ...(alignment !== undefined ? { alignment } : {}),
      ...(minFileSize !== undefined ? { minFileSize } : {}),
      ...(maxFileSize !== undefined ? { maxFileSize } : {}),
      ...(additionalOut.length ? { additional: additionalOut } : {}),
      ...(valuesOut.length ? { values: valuesOut } : {}),
      ...(stringsOut.length ? { strings: stringsOut } : {}),
      ...(checksumSpec ? { checksum: checksumSpec } : {}),
    };
    specs.push(spec);
    const compiled: ParsedSpec = { spec, pattern, extraPatterns };

    const fields = (): FieldRange[] => {
      const out: FieldRange[] = [{ name: 'magic', offset: magicOffset, size: pattern.bytes.length }];
      for (let i = 0; i < extraPatterns.length; i++) out.push({ name: `pattern ${i + 1}`, offset: extraPatterns[i]!.offset, size: extraPatterns[i]!.pattern.bytes.length });
      for (let i = 0; i < valuesOut.length; i++) out.push({ name: `value ${i + 1}`, offset: valuesOut[i]!.offset, size: valuesOut[i]!.size });
      for (let i = 0; i < stringsOut.length; i++) out.push({ name: `string ${i + 1}`, offset: stringsOut[i]!.offset, size: encodeString(stringsOut[i]!.text, stringsOut[i]!.encoding ?? 'ascii').length });
      if (checksumSpec) {
        out.push({ name: 'checksum value', offset: checksumSpec.valueOffset, size: checksumSpec.size ?? 4 });
      }
      return out;
    };
    const validateHeader = (header: Uint8Array, offset: number, fileLength: number): Finding | null => {
      if (!matchAt(header, magicOffset, pattern.bytes, pattern.mask)) return null;
      if (alignment && offset % alignment !== 0) return null;
      for (const e of extraPatterns) if (!matchAt(header, e.offset, e.pattern.bytes, e.pattern.mask)) return null;
      const remain = fileLength - offset;
      if (minFileSize !== undefined && remain < minFileSize) return null;
      if (maxFileSize !== undefined && remain > maxFileSize) return null;
      // Header-contained value/string checks.
      for (const v of valuesOut) {
        if (v.offset + v.size > header.length) continue; // verifyData will check once source is available
        const got = readUintAt(header, v.offset, v.size, v.endian ?? 'le');
        if (got !== v.value) return null;
      }
      for (const s of stringsOut) {
        const encoded = encodeString(s.text, s.encoding ?? 'ascii');
        if (!encoded.length) return null;
        if (s.offset + encoded.length > header.length) continue;
        let ok = true;
        for (let i = 0; i < encoded.length; i++) if (header[s.offset + i] !== encoded[i]) { ok = false; break; }
        if (!ok) return null;
      }
      return makeFinding(
        offset,
        name,
        confidence,
        [
          `custom signature: magic pattern matched${extraPatterns.length ? ` and ${extraPatterns.length} extra pattern(s)` : ''}`,
          ...(version === 2 ? ['declarative v2 checks passed'] : []),
        ],
        { source: 'custom', version, magicOffset, magicBytes: pattern.bytes.length },
        checksumSpec ? undefined : spec.maxFileSize,
      );
    };

    const sig: Signature = {
      id: `custom-${index}`,
      magic: pattern.prefix,
      magicOffset,
      headerBytes,
      fields,
      validate: validateHeader,
    };
    if (checksumSpec || stringsOut.length || valuesOut.length) {
      const cs = checksumSpec;
      sig.verifyData = async (source: ByteSource, finding: Finding, header: Uint8Array, ctx?: { cancelled?: () => boolean }): Promise<Finding | null> => {
        const base = finding.offset;
        const fileLength = fileLengthSafe(source);
        const hardEnd = Math.min(fileLength, base + 64 * 1024 * 1024);
        for (const v of valuesOut) {
          if (v.offset + v.size <= header.length) continue;
          if (base + v.offset + v.size > hardEnd) return null;
          const b = await source.read(base + v.offset, base + v.offset + v.size);
          const got = readUintAt(b, 0, v.size, v.endian ?? 'le');
          if (got !== v.value) return null;
        }
        for (const s of stringsOut) {
          const encoded = encodeString(s.text, s.encoding ?? 'ascii');
          if (!encoded.length) return null;
          if (s.offset + encoded.length <= header.length) continue;
          if (base + s.offset + encoded.length > hardEnd) return null;
          const b = await source.read(base + s.offset, base + s.offset + encoded.length);
          if (b.length < encoded.length) return null;
          for (let i = 0; i < encoded.length; i++) if (b[i] !== encoded[i]) return null;
        }
        if (cs) {
          if (ctx?.cancelled?.()) return null;
          if (base + cs.offset + cs.length > source.length || base + cs.valueOffset + (cs.size ?? 4) > source.length) return null;
          const data = await source.read(base + cs.offset, base + cs.offset + cs.length);
          if (data.length !== cs.length) return null;
          const expected = checksumOf(cs.type, data);
          const storedBytes = await source.read(base + cs.valueOffset, base + cs.valueOffset + (cs.size ?? 4));
          const stored = readUintAt(storedBytes, 0, cs.size ?? 4, cs.endian ?? 'le');
          if (stored !== expected) return null;
        }
        const reasons = [...finding.reasons];
        if (cs) reasons.push(`custom checksum ${cs.type} verified`);
        return { ...finding, reasons, meta: { ...finding.meta, ...(cs ? { checksum: cs.type } : {}) } };
      };
    }
    signatures.push(sig);
  }
  return { ok: true, specs, signatures };
}

function fileLengthSafe(source: ByteSource): number {
  return Number.isFinite(source.length) && source.length >= 0 ? source.length : 0;
}

/** Build only the scanner signatures from already validated specs (used by the worker). */
export function buildCustomSignatures(specs: readonly CustomSignatureSpec[]): Signature[] {
  const file: CustomSignatureFile = { format: CUSTOM_SIGNATURE_FORMAT, version: 2, signatures: [...specs] };
  const parsed = parseCustomSignatureText(JSON.stringify(file));
  return parsed.ok ? parsed.signatures : [];
}
