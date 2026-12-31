/** Shared types, helpers and parsing utilities for binary signatures. */
import type { ByteSource } from '../source';

export type Confidence = 'high' | 'medium' | 'low';

export interface FieldRange {
  name: string;
  offset: number;
  size: number;
}

export interface Finding {
  offset: number;
  /** Length in bytes when the format declares it; absent when unknown. */
  length?: number;
  type: string;
  confidence: Confidence;
  reasons: string[];
  meta: Record<string, string | number>;
  /** UI extension: named header fields relative to the structure start. */
  fields?: FieldRange[];
  /** UI extension: bytes of header to shade when the finding is selected. */
  headerLength?: number;
}

export interface VerifyContext {
  cancelled?: () => boolean;
}

export interface Signature {
  id: string;
  magic: Uint8Array;
  /** Offset of `magic` from the start of the structure. */
  magicOffset: number;
  /** Bytes of header handed to `validate`. */
  headerBytes: number;
  validate(header: Uint8Array, offset: number, fileLength: number): Finding | null;
  /** Optional named fields for the inspector/field hover overlay. */
  fields?(header: Uint8Array): FieldRange[];
  /** Optional async full-data verification (checksums, end records, END lines). */
  verifyData?(source: ByteSource, finding: Finding, header: Uint8Array, ctx?: VerifyContext): Promise<Finding | null>;
}

export function makeFinding(
  offset: number,
  type: string,
  confidence: Confidence,
  reasons: string[],
  meta: Record<string, string | number>,
  length?: number,
): Finding {
  const finding: Finding = { offset, type, confidence, reasons, meta };
  if (length !== undefined) finding.length = length;
  return finding;
}

export function u16be(b: Uint8Array, o: number): number {
  return ((b[o]! << 8) | b[o + 1]!) >>> 0;
}
export function u16le(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8)) >>> 0;
}
export function u32be(b: Uint8Array, o: number): number {
  return ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
}
export function u32le(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}
export function u64be(b: Uint8Array, o: number): bigint {
  return (BigInt(u32be(b, o)) << 32n) | BigInt(u32be(b, o + 4));
}
export function u64le(b: Uint8Array, o: number): bigint {
  return BigInt(u32le(b, o)) | (BigInt(u32le(b, o + 4)) << 32n);
}
export function bytesEqual(a: Uint8Array, b: ArrayLike<number>, offset = 0): boolean {
  if (a.length < offset + b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[offset + i] !== b[i]) return false;
  return true;
}
export function ascii(b: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end && i < b.length; i++) {
    const c = b[i]!;
    if (c >= 0x20 && c <= 0x7e) s += String.fromCharCode(c);
    else if (c === 0) break;
    else s += '?';
  }
  return s;
}
export function hex32(n: number): string {
  return '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
export function metaNumber(v: bigint): string | number {
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
}
