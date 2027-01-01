/** Shared bounded readers and result types for binary structure parsers. */
import type { ByteSource } from '../source';

export interface InfoField {
  name: string;
  value: string;
  offset?: number;
  length?: number;
}

export interface InfoSection {
  name: string;
  kind: string;
  offset: number;
  size: number;
  address?: number;
  details?: string;
}

export interface InfoTable {
  title: string;
  columns: string[];
  rows: Array<{ cells: string[]; offset?: number; length?: number }>;
  note?: string;
}

export interface InfoEntry {
  path: string;
  kind: 'node' | 'property' | 'entry' | 'partition' | 'region' | 'section' | 'symbol';
  offset: number;
  size: number;
  details?: string;
  depth?: number;
}

export interface BinaryReport {
  format: string;
  title: string;
  endian?: 'little' | 'big';
  arch?: string;
  entry?: number;
  summary: InfoField[];
  sections: InfoSection[];
  tables: InfoTable[];
  entries?: InfoEntry[];
  notes: string[];
  hints?: string[];
  diagnostics?: Array<{ severity: 'info' | 'warn' | 'error'; message: string }>;
}

export const MAX_PARSE_TABLE = 4096;
export const MAX_PARSE_ROWS = 20000;
export const MAX_NAME = 256;
export const MAX_DATA = 64 * 1024 * 1024;

export async function readAt(source: ByteSource, offset: number, length: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(offset) || offset < 0 || length <= 0 || offset >= source.length) return new Uint8Array(0);
  try {
    return await source.read(offset, Math.min(source.length, offset + length));
  } catch {
    return new Uint8Array(0);
  }
}

export function u8(b: Uint8Array, at: number): number {
  return at >= 0 && at < b.length ? b[at]! : 0;
}

export function u16(b: Uint8Array, at: number, le = true): number {
  if (at < 0 || at + 2 > b.length) return 0;
  return le ? b[at]! | (b[at + 1]! << 8) : (b[at]! << 8) | b[at + 1]!;
}

export function u32(b: Uint8Array, at: number, le = true): number {
  if (at < 0 || at + 4 > b.length) return 0;
  if (le) return (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
  return ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
}

export function u64(b: Uint8Array, at: number, le = true): number | undefined {
  if (at < 0 || at + 8 > b.length) return undefined;
  const v = new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, le);
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : undefined;
}

export function u64big(b: Uint8Array, at: number, le = true): bigint {
  if (at < 0 || at + 8 > b.length) return 0n;
  return new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, le);
}

export function hex(n: number | undefined, width = 8): string {
  if (n === undefined || !Number.isFinite(n)) return '?';
  return '0x' + Math.trunc(n >>> 0).toString(16).toUpperCase().padStart(width, '0');
}

export function hx64(n: bigint | number): string {
  return '0x' + BigInt(n).toString(16).toUpperCase().padStart(16, '0');
}

export function printable(b: Uint8Array, start = 0, end = b.length): string {
  let out = '';
  for (let i = start; i < end && i < b.length; i++) {
    const c = b[i]!;
    if (c === 0) break;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return out.trim();
}

export function cstr(b: Uint8Array, start: number, max = MAX_NAME): string {
  if (start < 0 || start >= b.length) return '';
  let out = '';
  for (let i = start; i < b.length && i < start + max; i++) {
    const c = b[i]!;
    if (c === 0) break;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return out.trim();
}

/** Extract readable printable runs separated by spaces (used for section comments/strings). */
export function readable(b: Uint8Array, max = 240): string {
  let out = '';
  let run = '';
  for (let i = 0; i < b.length; i++) {
    const c = b[i]!;
    if (c >= 0x20 && c < 0x7f) run += String.fromCharCode(c);
    else if (run) {
      if (out) out += ' ';
      out += run;
      run = '';
      if (out.length >= max) break;
    }
  }
  if (run && out.length < max) out += (out ? ' ' : '') + run;
  return out.slice(0, max);
}

export function utf8(b: Uint8Array, start = 0, end = b.length): string {
  const slice = b.subarray(Math.max(0, start), Math.min(b.length, end));
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(slice);
  } catch {
    return printable(slice);
  }
}

export function safeName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 240) || 'entry';
}

export function align(n: number, a: number): number {
  if (a <= 1) return n;
  return Math.ceil(n / a) * a;
}

export function baseReport(format: string, title = format): BinaryReport {
  return { format, title, summary: [], sections: [], tables: [], notes: [] };
}

export function emptyReport(): BinaryReport {
  return baseReport('Unknown', 'Unknown format');
}
