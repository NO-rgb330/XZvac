/** Intel HEX and Motorola S-record text image parsers plus memory assembly. */
import type { ByteSource } from '../source';
import { baseReport, hex, type BinaryReport, type InfoTable } from './core';

export interface MemorySegment {
  address: number;
  bytes: Uint8Array;
  line?: number;
}

export interface TextImageResult {
  format: 'Intel HEX' | 'Motorola S-record';
  segments: MemorySegment[];
  startAddress?: number;
  records: number;
  dataRecords: number;
  errors: string[];
  truncated: boolean;
  totalBytes: number;
}

export const MAX_TEXT_IMAGE_BYTES = 64 * 1024 * 1024;

function parseHex(text: string): TextImageResult {
  const res: TextImageResult = { format: 'Intel HEX', segments: [], records: 0, dataRecords: 0, errors: [], truncated: false, totalBytes: 0 };
  const chunks: Array<{ address: number; bytes: Uint8Array; line: number }> = [];
  let base = 0;
  let eof = false;
  let total = 0;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!.trim();
    if (!line) continue;
    if (!line.startsWith(':')) {
      if (line.startsWith(';') || line.startsWith('#')) continue;
      res.errors.push(`line ${li + 1}: record does not start with ':'`);
      if (res.errors.length > 50) break;
      continue;
    }
    res.records++;
    const body = line.slice(1);
    if (body.length < 10 || body.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(body)) {
      res.errors.push(`line ${li + 1}: invalid hex record`);
      continue;
    }
    const raw = new Uint8Array(body.length / 2);
    for (let i = 0; i < raw.length; i++) raw[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
    const count = raw[0]!;
    if (raw.length !== count + 5) {
      res.errors.push(`line ${li + 1}: length byte ${count} does not match record length`);
      continue;
    }
    let sum = 0;
    for (const b of raw) sum = (sum + b) & 0xff;
    if (sum !== 0) {
      res.errors.push(`line ${li + 1}: checksum mismatch`);
      continue;
    }
    const addr = (raw[1]! << 8) | raw[2]!;
    const type = raw[3]!;
    const data = raw.subarray(4, 4 + count);
    if (type === 0) {
      if (total + count > MAX_TEXT_IMAGE_BYTES) {
        res.errors.push(`line ${li + 1}: image exceeds ${MAX_TEXT_IMAGE_BYTES} bytes`);
        res.truncated = true;
        break;
      }
      const full = base + addr;
      chunks.push({ address: full, bytes: data.slice(), line: li + 1 });
      res.dataRecords++;
      total += count;
    } else if (type === 1) {
      eof = true;
      break;
    } else if (type === 2 && count === 2) {
      base = ((data[0]! << 8) | data[1]!) << 4;
    } else if (type === 4 && count === 2) {
      base = ((data[0]! << 8) | data[1]!) * 0x10000;
    } else if (type === 3 && count === 4) {
      const cs = (data[0]! << 8) | data[1]!;
      const ip = (data[2]! << 8) | data[3]!;
      res.startAddress = ((cs << 4) + ip) >>> 0;
    } else if (type === 5 && count === 4) {
      res.startAddress = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0;
    }
  }
  if (!eof && res.records > 0) res.errors.push('missing end-of-file record (type 01)');
  res.segments = mergeChunks(chunks);
  res.totalBytes = res.segments.reduce((n, s) => n + s.bytes.length, 0);
  return res;
}

function parseSrec(text: string): TextImageResult {
  const res: TextImageResult = { format: 'Motorola S-record', segments: [], records: 0, dataRecords: 0, errors: [], truncated: false, totalBytes: 0 };
  const chunks: Array<{ address: number; bytes: Uint8Array; line: number }> = [];
  let total = 0;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!.trim();
    if (!line) continue;
    if (!/^S[0-9]/.test(line)) {
      if (line.startsWith(';') || line.startsWith('#')) continue;
      res.errors.push(`line ${li + 1}: not an S-record`);
      continue;
    }
    res.records++;
    const type = Number(line[1]);
    const rest = line.slice(2);
    if (rest.length < 4 || rest.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(rest)) {
      res.errors.push(`line ${li + 1}: invalid S-record hex`);
      continue;
    }
    const raw = new Uint8Array(rest.length / 2);
    for (let i = 0; i < raw.length; i++) raw[i] = parseInt(rest.slice(i * 2, i * 2 + 2), 16);
    const count = raw[0]!;
    if (raw.length !== count + 1) {
      res.errors.push(`line ${li + 1}: byte count ${count} mismatch`);
      continue;
    }
    let sum = 0;
    for (const b of raw) sum = (sum + b) & 0xff;
    if (sum !== 0xff) {
      res.errors.push(`line ${li + 1}: checksum mismatch`);
      continue;
    }
    const addrLen = type === 0 || type === 1 || type === 5 || type === 9 ? 2 : type === 2 || type === 6 || type === 8 ? 3 : type === 3 || type === 7 ? 4 : 2;
    if (raw.length < 1 + addrLen + 1) {
      res.errors.push(`line ${li + 1}: address field truncated`);
      continue;
    }
    let addr = 0;
    for (let i = 0; i < addrLen; i++) addr = (addr * 256 + raw[1 + i]!) >>> 0;
    const data = raw.subarray(1 + addrLen, raw.length - 1);
    if (type === 1 || type === 2 || type === 3) {
      if (total + data.length > MAX_TEXT_IMAGE_BYTES) {
        res.errors.push(`line ${li + 1}: image exceeds ${MAX_TEXT_IMAGE_BYTES} bytes`);
        res.truncated = true;
        break;
      }
      chunks.push({ address: addr, bytes: data.slice(), line: li + 1 });
      res.dataRecords++;
      total += data.length;
    } else if (type === 7 || type === 8 || type === 9) {
      res.startAddress = addr;
    }
  }
  res.segments = mergeChunks(chunks);
  res.totalBytes = res.segments.reduce((n, s) => n + s.bytes.length, 0);
  return res;
}

function mergeChunks(chunks: Array<{ address: number; bytes: Uint8Array; line: number }>): MemorySegment[] {
  const sorted = [...chunks].sort((a, b) => a.address - b.address || a.line - b.line);
  const out: MemorySegment[] = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.address <= last.address + last.bytes.length) {
      const end = Math.max(last.address + last.bytes.length, c.address + c.bytes.length);
      const merged = new Uint8Array(end - last.address);
      merged.set(last.bytes, 0);
      merged.set(c.bytes, c.address - last.address);
      last.bytes = merged;
      if (merged.length > MAX_TEXT_IMAGE_BYTES) break;
    } else {
      out.push({ address: c.address, bytes: c.bytes, line: c.line });
    }
  }
  return out;
}

async function readText(source: ByteSource): Promise<string> {
  const bytes = await source.read(0, Math.min(source.length, MAX_TEXT_IMAGE_BYTES));
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

export function detectTextImageKind(bytes: Uint8Array): 'Intel HEX' | 'Motorola S-record' | undefined {
  let s = '';
  for (let i = 0; i < Math.min(bytes.length, 512); i++) {
    const c = bytes[i]!;
    if (c === 0) return undefined;
    s += c >= 0x09 && c < 0x7f ? String.fromCharCode(c) : ' ';
  }
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.some((l) => l.startsWith(':')) && lines.length > 0 && (lines[0]!.startsWith(':') || lines.slice(0, 3).some((l) => l.startsWith(':')))) return 'Intel HEX';
  if (lines.some((l) => /^S[0-9]/.test(l))) return 'Motorola S-record';
  return undefined;
}

export async function parseTextImage(source: ByteSource): Promise<TextImageResult | undefined> {
  if (source.length < 12 || source.length > MAX_TEXT_IMAGE_BYTES) return undefined;
  const head = await source.read(0, Math.min(source.length, 512));
  const kind = detectTextImageKind(head);
  if (!kind) return undefined;
  const text = await readText(source);
  return kind === 'Intel HEX' ? parseHex(text) : parseSrec(text);
}

export function textImageReport(img: TextImageResult): BinaryReport {
  const report = baseReport(img.format, `${img.format} image`);
  report.summary.push(
    { name: 'Format', value: img.format },
    { name: 'Records', value: `${img.records} (${img.dataRecords} data)` },
    { name: 'Data bytes', value: img.totalBytes.toLocaleString('en-US') },
    { name: 'Segments', value: String(img.segments.length) },
    ...(img.startAddress !== undefined ? [{ name: 'Start address', value: hex(img.startAddress, 8) }] : []),
    ...(img.errors.length ? [{ name: 'Errors', value: String(img.errors.length) }] : []),
  );
  const rows: InfoTable['rows'] = [];
  for (const s of img.segments.slice(0, 2000)) {
    rows.push({ cells: [hex(s.address, 8), hex(s.address + s.bytes.length, 8), String(s.bytes.length), s.line ? `line ${s.line}` : ''] });
    report.sections.push({ name: `data @ ${hex(s.address, 8)}`, kind: 'memory', offset: s.line ? 0 : s.address, size: s.bytes.length, address: s.address, details: `${s.bytes.length} bytes` });
  }
  if (rows.length) report.tables.push({ title: `Memory segments (${img.segments.length})`, columns: ['Start', 'End', 'Bytes', 'Source'], rows });
  if (img.errors.length) {
    report.notes.push(...img.errors.slice(0, 20));
    report.tables.push({ title: `Errors (${img.errors.length})`, columns: ['Message'], rows: img.errors.slice(0, 200).map((e) => ({ cells: [e] })) });
  }
  if (img.truncated) report.notes.push('Parsing stopped at the size cap.');
  return report;
}

/** Assemble parsed segments into a flat raw image (gaps filled with 0x00). */
export function assembleTextImage(img: TextImageResult, maxBytes = 64 * 1024 * 1024): { bytes: Uint8Array; baseAddress: number } | { error: string } {
  if (!img.segments.length) return { error: 'The image has no data segments.' };
  let base = img.segments[0]!.address;
  let end = base;
  for (const s of img.segments) {
    base = Math.min(base, s.address);
    end = Math.max(end, s.address + s.bytes.length);
  }
  const size = end - base;
  if (size > maxBytes) return { error: `Assembled image would be ${size} bytes (limit ${maxBytes}).` };
  const out = new Uint8Array(size);
  for (const s of img.segments) out.set(s.bytes, s.address - base);
  return { bytes: out, baseAddress: base };
}
