/** Data-inspector decoders for bytes at the cursor (pure, bounds-checked). */

export interface DecodedValue<T = string> {
  value: T;
  /** Text copied when the inspector value is clicked. */
  text: string;
}

function dv(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function readU8(b: Uint8Array, o = 0): number | undefined {
  return o >= 0 && o < b.length ? b[o]! : undefined;
}
export function readI8(b: Uint8Array, o = 0): number | undefined {
  const v = readU8(b, o);
  return v === undefined ? undefined : v > 127 ? v - 256 : v;
}
export function readU16(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 2 > b.length) return undefined;
  return dv(b).getUint16(o, little);
}
export function readI16(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 2 > b.length) return undefined;
  return dv(b).getInt16(o, little);
}
export function readU24(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 3 > b.length) return undefined;
  const a = b[o]!, c = b[o + 1]!, d = b[o + 2]!;
  return little ? (a | (c << 8) | (d << 16)) >>> 0 : ((a << 16) | (c << 8) | d) >>> 0;
}
export function readI24(b: Uint8Array, o: number, little: boolean): number | undefined {
  const v = readU24(b, o, little);
  return v === undefined ? undefined : v >= 0x800000 ? v - 0x1000000 : v;
}
export function readU32(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 4 > b.length) return undefined;
  return dv(b).getUint32(o, little);
}
export function readI32(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 4 > b.length) return undefined;
  return dv(b).getInt32(o, little);
}
export function readU64(b: Uint8Array, o: number, little: boolean): bigint | undefined {
  if (o < 0 || o + 8 > b.length) return undefined;
  return dv(b).getBigUint64(o, little);
}
export function readI64(b: Uint8Array, o: number, little: boolean): bigint | undefined {
  if (o < 0 || o + 8 > b.length) return undefined;
  return dv(b).getBigInt64(o, little);
}
export function readF16(b: Uint8Array, o: number, little: boolean): number | undefined {
  const raw = readU16(b, o, little);
  if (raw === undefined) return undefined;
  const sign = (raw >>> 15) & 1;
  const exp = (raw >>> 10) & 0x1f;
  const frac = raw & 0x3ff;
  let value: number;
  if (exp === 0) value = frac === 0 ? 0 : frac * 2 ** -24;
  else if (exp === 0x1f) value = frac === 0 ? Infinity : NaN;
  else value = (1 + frac / 1024) * 2 ** (exp - 15);
  return sign ? -value : value;
}
export function readF32(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 4 > b.length) return undefined;
  return dv(b).getFloat32(o, little);
}
export function readF64(b: Uint8Array, o: number, little: boolean): number | undefined {
  if (o < 0 || o + 8 > b.length) return undefined;
  return dv(b).getFloat64(o, little);
}

export function formatFloat(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '-Infinity';
  if (Object.is(v, -0)) return '-0';
  return String(v);
}

export function formatHex(n: number | bigint): string {
  return '0x' + n.toString(16).toUpperCase();
}

export function formatInt(n: number | bigint): string {
  return n.toString();
}

/** Bits of one byte, most significant first. */
export function bitsOf(byte: number): string {
  return byte.toString(2).padStart(8, '0');
}

const MAX_PLAUSIBLE_UNIX = 7_258_118_400n; // 2200-01-01T00:00:00Z
const FILETIME_EPOCH_MS = 11_644_473_600_000n;
const MAX_FILETIME = (Date.UTC(2200, 0, 1) + Number(FILETIME_EPOCH_MS)) * 10_000;

export function unix32Iso(raw: number): string | undefined {
  if (!Number.isFinite(raw) || raw < 0 || BigInt(Math.trunc(raw)) > MAX_PLAUSIBLE_UNIX) return undefined;
  const d = new Date(raw * 1000);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().replace('.000Z', 'Z');
}

export function unix64Iso(raw: bigint): string | undefined {
  if (raw < 0n || raw > MAX_PLAUSIBLE_UNIX) return undefined;
  const d = new Date(Number(raw) * 1000);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().replace('.000Z', 'Z');
}

export function filetimeIso(raw: bigint): string | undefined {
  if (raw < 0n || raw > BigInt(MAX_FILETIME)) return undefined;
  const ms = raw / 10_000n - FILETIME_EPOCH_MS;
  if (ms < -11_644_473_600_000n || ms > 7_258_118_400_000n) return undefined;
  const d = new Date(Number(ms));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().replace('.000Z', 'Z');
}

/** FAT/DOS packed date (year since 1980, month, day) and time (h, m, 2s). */
export function decodeDosDateTime(time: number, date: number): string | undefined {
  const year = 1980 + ((date >>> 9) & 0x7f);
  const month = (date >>> 5) & 0x0f;
  const day = date & 0x1f;
  const hour = (time >>> 11) & 0x1f;
  const minute = (time >>> 5) & 0x3f;
  const second = (time & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 58) return undefined;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

export function previewUtf8(bytes: Uint8Array, max = 8): string {
  return new TextDecoder('utf-8').decode(bytes.subarray(0, max));
}

export function previewUtf16(bytes: Uint8Array, little: boolean, max = 8): string | undefined {
  const n = Math.min(bytes.length, max) & ~1;
  if (n < 2) return undefined;
  return new TextDecoder(little ? 'utf-16le' : 'utf-16be').decode(bytes.subarray(0, n));
}

/** Show control characters as \xNN so previews stay single-line and readable. */
export function escapePreview(text: string): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || cp === 0x7f) out += `\\x${cp.toString(16).toUpperCase().padStart(2, '0')}`;
    else out += ch;
  }
  return out;
}

export function formatIpv4(bytes: Uint8Array): string | undefined {
  if (bytes.length < 4) return undefined;
  return `${bytes[0]}.${bytes[1]}.${bytes[2]}.${bytes[3]}`;
}

export function formatMac(bytes: Uint8Array): string | undefined {
  if (bytes.length < 6) return undefined;
  return Array.from(bytes.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join(':');
}

export function decodeUleb128(bytes: Uint8Array, maxBytes = 10): { value: bigint; bytes: number } | undefined {
  let value = 0n;
  const max = Math.min(bytes.length, maxBytes);
  for (let i = 0; i < max; i++) {
    const b = bytes[i]!;
    const shift = BigInt(i * 7);
    const part = BigInt(b & 0x7f);
    if (shift >= 64n && part !== 0n) return undefined;
    value |= part << shift;
    if ((b & 0x80) === 0) return { value, bytes: i + 1 };
    if (i === max - 1) return undefined;
  }
  return undefined;
}

export function decodeSleb128(bytes: Uint8Array, maxBytes = 10): { value: bigint; bytes: number } | undefined {
  let value = 0n;
  const max = Math.min(bytes.length, maxBytes);
  for (let i = 0; i < max; i++) {
    const b = bytes[i]!;
    const shift = BigInt(i * 7);
    const part = BigInt(b & 0x7f);
    if (shift >= 64n && part !== 0n && part !== 0x7fn) return undefined;
    value |= part << shift;
    if ((b & 0x80) === 0) {
      const used = shift + 7n;
      if (used < 64n && (b & 0x40) !== 0) value |= -(1n << used);
      return { value, bytes: i + 1 };
    }
    if (i === max - 1) return undefined;
  }
  return undefined;
}
