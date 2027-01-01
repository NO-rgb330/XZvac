/** ELF and PE symbol table reader (read-only, bounds-checked). */
import type { ByteSource } from './source';

export type BinarySymbolKind = 'function' | 'object' | 'other';

export interface BinarySymbol {
  name: string;
  address: number;
  size?: number;
  kind: BinarySymbolKind;
  source: 'elf' | 'pe';
}

const MAX_SYMBOLS = 20000;
const MAX_SYM_BYTES = 2 * 1024 * 1024;
const MAX_NAME = 96;

function u16(b: Uint8Array, at: number, le: boolean): number | undefined {
  if (at < 0 || at + 2 > b.length) return undefined;
  return new DataView(b.buffer, b.byteOffset + at, 2).getUint16(0, le);
}
function u32(b: Uint8Array, at: number, le: boolean): number | undefined {
  if (at < 0 || at + 4 > b.length) return undefined;
  return new DataView(b.buffer, b.byteOffset + at, 4).getUint32(0, le);
}
function u64(b: Uint8Array, at: number, le: boolean): number | undefined {
  if (at < 0 || at + 8 > b.length) return undefined;
  const v = new DataView(b.buffer, b.byteOffset + at, 8).getBigUint64(0, le);
  return v > BigInt(Number.MAX_SAFE_INTEGER) ? undefined : Number(v);
}

async function readAt(source: ByteSource, offset: number, length: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(offset) || offset < 0 || length <= 0 || offset >= source.length) return new Uint8Array(0);
  try {
    return await source.read(offset, Math.min(source.length, offset + length));
  } catch {
    return new Uint8Array(0);
  }
}

function cleanSymbolName(raw: Uint8Array): string | undefined {
  let end = 0;
  while (end < raw.length && raw[end] !== 0) end++;
  let out = '';
  for (let i = 0; i < end; i++) {
    const c = raw[i]!;
    if (c < 0x20 || c >= 0x7f) return undefined;
    out += String.fromCharCode(c);
  }
  out = out.trim();
  return out ? out.slice(0, MAX_NAME) : undefined;
}

async function readCString(source: ByteSource, offset: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= source.length) return undefined;
  const raw = await readAt(source, offset, MAX_NAME);
  return cleanSymbolName(raw);
}

function pushSymbol(out: BinarySymbol[], seen: Set<string>, sym: BinarySymbol, replace = false): void {
  if (out.length >= MAX_SYMBOLS) return;
  if (!sym.name || !Number.isSafeInteger(sym.address) || sym.address < 0) return;
  const key = `${sym.address}:${sym.name}`;
  if (seen.has(key)) return;
  if (replace) {
    const at = out.findIndex((s) => s.address === sym.address && s.name === sym.name);
    if (at >= 0) {
      out[at] = sym;
      seen.add(key);
      return;
    }
  }
  seen.add(key);
  out.push(sym);
}

async function readElfSymbols(source: ByteSource, head: Uint8Array): Promise<BinarySymbol[]> {
  if (head.length < 52 || head[0] !== 0x7f || head[1] !== 0x45 || head[2] !== 0x4c || head[3] !== 0x46) return [];
  const klass = head[4];
  const data = head[5];
  if ((klass !== 1 && klass !== 2) || (data !== 1 && data !== 2)) return [];
  if (klass === 2 && head.length < 64) return [];
  const is64 = klass === 2;
  const le = data === 1;
  const shoff = is64 ? u64(head, 40, le) : u32(head, 32, le);
  const shentsize = u16(head, is64 ? 58 : 46, le) ?? 0;
  const shnum = u16(head, is64 ? 60 : 48, le) ?? 0;
  const minEnt = is64 ? 64 : 40;
  if (shoff === undefined || shnum === 0 || shnum > 4096 || shentsize < minEnt) return [];
  const table = await readAt(source, shoff, Math.min(shnum * shentsize, MAX_SYM_BYTES));
  const count = Math.min(shnum, Math.floor(table.length / shentsize));
  interface Sec {
    type: number; offset: number; size: number; link: number; entsize: number;
  }
  const sections: Sec[] = [];
  for (let i = 0; i < count; i++) {
    const at = i * shentsize;
    const type = u32(table, at + 4, le) ?? 0;
    const offset = is64 ? u64(table, at + 24, le) : u32(table, at + 16, le);
    const size = is64 ? u64(table, at + 32, le) : u32(table, at + 20, le);
    const link = u32(table, is64 ? at + 40 : at + 24, le) ?? 0;
    const entsize = is64 ? u64(table, at + 56, le) : u32(table, at + 36, le);
    if (offset === undefined || size === undefined || entsize === undefined) continue;
    sections.push({ type, offset, size, link, entsize });
  }
  const out: BinarySymbol[] = [];
  const seen = new Set<string>();
  for (const sec of sections) {
    if (sec.type !== 2 && sec.type !== 11) continue;
    const strSec = sections[sec.link];
    if (!strSec || sec.entsize < (is64 ? 24 : 16)) continue;
    const raw = await readAt(source, sec.offset, Math.min(sec.size, MAX_SYM_BYTES));
    const n = Math.min(Math.floor(raw.length / sec.entsize), MAX_SYMBOLS);
    for (let i = 0; i < n; i++) {
      const at = i * sec.entsize;
      const nameOff = u32(raw, at, le);
      if (!nameOff) continue;
      const name = await readCString(source, strSec.offset + nameOff);
      if (!name) continue;
      let value: number | undefined;
      let size: number | undefined;
      let info: number;
      let shndx: number;
      if (is64) {
        info = raw[at + 4] ?? 0;
        shndx = u16(raw, at + 6, le) ?? 0;
        value = u64(raw, at + 8, le);
        size = u64(raw, at + 16, le);
      } else {
        value = u32(raw, at + 4, le);
        size = u32(raw, at + 8, le);
        info = raw[at + 12] ?? 0;
        shndx = u16(raw, at + 14, le) ?? 0;
      }
      if (value === undefined || value === 0 || shndx === 0) continue;
      const type = info & 0xf;
      if (type !== 0 && type !== 1 && type !== 2) continue;
      const bind = info >> 4;
      if (bind > 2) continue; // local, global and weak bindings are meaningful names
      const kind: BinarySymbolKind = type === 2 ? 'function' : type === 1 ? 'object' : 'other';
      pushSymbol(out, seen, { name, address: value, kind, source: 'elf', ...(size ? { size } : {}) });
    }
  }
  return out;
}

async function readPeSymbols(source: ByteSource, head: Uint8Array): Promise<BinarySymbol[]> {
  if (head.length < 64 || head[0] !== 0x4d || head[1] !== 0x5a) return [];
  const peOff = u32(head, 0x3c, true);
  if (peOff === undefined || peOff + 24 > source.length) return [];
  const pe = await readAt(source, peOff, 24 + 4096);
  if (pe.length < 24 || pe[0] !== 0x50 || pe[1] !== 0x45 || pe[2] !== 0 || pe[3] !== 0) return [];
  const sectionCount = u16(pe, 6, true) ?? 0;
  const symPtr = u32(pe, 12, true) ?? 0;
  const symCount = u32(pe, 16, true) ?? 0;
  const optSize = u16(pe, 20, true) ?? 0;
  if (!symPtr || !symCount || sectionCount === 0 || sectionCount > 96 || optSize < 2 || optSize > 4096) return [];
  const optAt = 24;
  const magic = u16(pe, optAt, true);
  let imageBase: number | undefined;
  if (magic === 0x10b) imageBase = u32(pe, optAt + 28, true);
  else if (magic === 0x20b) imageBase = u64(pe, optAt + 24, true);
  if (imageBase === undefined) return [];
  const sections: Array<{ address: number }> = [];
  const secTable = await readAt(source, peOff + optAt + optSize, sectionCount * 40);
  for (let i = 0; i < sectionCount; i++) {
    const at = i * 40;
    if (at + 40 > secTable.length) break;
    const va = u32(secTable, at + 12, true) ?? 0;
    const rawSize = u32(secTable, at + 16, true) ?? 0;
    const rawPtr = u32(secTable, at + 20, true) ?? 0;
    const address = imageBase + va;
    if (rawPtr === 0 || rawSize === 0 || !Number.isSafeInteger(address)) sections.push({ address: -1 });
    else sections.push({ address });
  }
  const limit = Math.min(symCount, 50000);
  const raw = await readAt(source, symPtr, Math.min(limit * 18, MAX_SYM_BYTES));
  const strBase = symPtr + limit * 18;
  const out: BinarySymbol[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.floor(raw.length / 18); i++) {
    const at = i * 18;
    const zeroes = u32(raw, at, true) ?? 1;
    let name: string | undefined;
    if (zeroes === 0) {
      const off = u32(raw, at + 4, true) ?? 0;
      if (off >= 4) name = await readCString(source, strBase + off);
    } else {
      name = cleanSymbolName(raw.subarray(at, at + 8));
    }
    const value = u32(raw, at + 8, true) ?? 0;
    const sectionNumber = new DataView(raw.buffer, raw.byteOffset + at + 12, 2).getInt16(0, true);
    const type = u16(raw, at + 14, true) ?? 0;
    const storage = raw[at + 16] ?? 0;
    const aux = raw[at + 17] ?? 0;
    i += Math.min(aux, 32);
    if (!name || sectionNumber <= 0 || sectionNumber > sections.length) continue;
    const sec = sections[sectionNumber - 1];
    if (!sec || sec.address < 0) continue;
    const address = sec.address + value;
    if (!Number.isSafeInteger(address)) continue;
    if (storage !== 1 && storage !== 2 && storage !== 3 && storage !== 105) continue; // external/static/weak
    const kind: BinarySymbolKind = (type & 0x20) !== 0 || storage === 2 ? 'function' : 'other';
    pushSymbol(out, seen, { name, address, kind, source: 'pe' });
  }
  return out;
}

/** Read named symbols from an ELF or PE image; returns [] for anything else. */
export async function readSymbols(source: ByteSource): Promise<BinarySymbol[]> {
  try {
    if (source.length < 16) return [];
    const head = await readAt(source, 0, 4096);
    if (head.length < 4) return [];
    if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
      return await readElfSymbols(source, head);
    }
    if (head[0] === 0x4d && head[1] === 0x5a) return await readPeSymbols(source, head);
    return [];
  } catch {
    return [];
  }
}

/** Map addresses to the best (function-first) symbol names for listing labels. */
export async function readSymbolLabels(source: ByteSource): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const symbols = await readSymbols(source);
  const ranked = [...symbols].sort((a, b) => {
    const rank = (s: BinarySymbol) => (s.kind === 'function' ? 0 : s.kind === 'other' ? 1 : 2);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
  for (const s of ranked) {
    if (!out.has(s.address)) out.set(s.address, s.name);
  }
  return out;
}

export function formatSymbolLine(s: BinarySymbol): string {
  const size = s.size ? ` size=${s.size}` : '';
  return `0x${s.address.toString(16).toUpperCase().padStart(8, '0')} ${s.kind.padEnd(8)} ${s.name}${size} [${s.source}]`;
}

/** Read the ELF/PE entry point address (virtual address), or undefined when unavailable. */
export async function readEntryPoint(source: ByteSource): Promise<number | undefined> {
  try {
    if (source.length < 32) return undefined;
    const h = await readAt(source, 0, 4096);
    if (h.length >= 4 && h[0] === 0x7f && h[1] === 0x45 && h[2] === 0x4c && h[3] === 0x46) {
      const cls = h[4];
      const data = h[5];
      if ((cls !== 1 && cls !== 2) || (data !== 1 && data !== 2)) return undefined;
      const le = data === 1;
      const is64 = cls === 2;
      if (is64) return u64(h, 24, le);
      return u32(h, 24, le);
    }
    if (h.length >= 64 && h[0] === 0x4d && h[1] === 0x5a) {
      const peOff = u32(h, 0x3c, true);
      if (peOff === undefined || peOff + 24 > h.length) return undefined;
      if (h[peOff] !== 0x50 || h[peOff + 1] !== 0x45) return undefined;
      const optSize = u16(h, peOff + 20, true) ?? 0;
      const opt = peOff + 24;
      if (opt + 2 > h.length || optSize < 2) return undefined;
      const magic = u16(h, opt, true);
      const rva = u32(h, opt + 16, true);
      if (rva === undefined || rva === 0) return undefined;
      if (magic === 0x10b) {
        const base = u32(h, opt + 28, true);
        return base === undefined ? undefined : base + rva;
      }
      if (magic === 0x20b) {
        const base = u64(h, opt + 24, true);
        return base === undefined ? undefined : base + rva;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}
