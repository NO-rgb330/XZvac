/** Structured ELF 32/64 inspector (headers, segments, sections, symbols, relocations). */
import type { ByteSource } from '../source';
import {
  MAX_NAME,
  MAX_PARSE_ROWS,
  MAX_PARSE_TABLE,
  baseReport,
  cstr,
  hex,
  readable,
  readAt,
  u16,
  u32,
  u64,
  type BinaryReport,
  type InfoSection,
  type InfoTable,
} from './core';

const MACHINES: Record<number, string> = {
  3: 'x86', 8: 'MIPS', 20: 'PowerPC', 21: 'PowerPC64', 40: 'ARM', 43: 'SPARC', 50: 'IA-64',
  62: 'x86-64', 183: 'AArch64', 243: 'RISC-V', 247: 'BPF',
};
const TYPES: Record<number, string> = { 1: 'relocatable', 2: 'executable', 3: 'shared object', 4: 'core' };
const SH_TYPES: Record<number, string> = {
  0: 'NULL', 1: 'PROGBITS', 2: 'SYMTAB', 3: 'STRTAB', 4: 'RELA', 5: 'HASH', 6: 'DYNAMIC', 7: 'NOTE',
  8: 'NOBITS', 9: 'REL', 11: 'DYNSYM', 14: 'INIT_ARRAY', 15: 'FINI_ARRAY', 16: 'PREINIT_ARRAY',
  17: 'GROUP', 18: 'SYMTAB_SHNDX', 0x6ffffff6: 'GNU_HASH', 0x6ffffffe: 'VERNEED', 0x6fffffff: 'VERSYM',
};
const PH_TYPES: Record<number, string> = {
  0: 'NULL', 1: 'LOAD', 2: 'DYNAMIC', 3: 'INTERP', 4: 'NOTE', 5: 'SHLIB', 6: 'PHDR', 7: 'TLS',
  0x6474e550: 'GNU_EH_FRAME', 0x6474e551: 'GNU_STACK', 0x6474e552: 'GNU_RELRO',
};
const SYM_TYPES: Record<number, string> = { 0: 'NOTYPE', 1: 'OBJECT', 2: 'FUNC', 3: 'SECTION', 4: 'FILE', 5: 'COMMON', 6: 'TLS' };
const SYM_BINDS: Record<number, string> = { 0: 'LOCAL', 1: 'GLOBAL', 2: 'WEAK', 10: 'LOOS' };

interface Sec {
  nameOff: number;
  name: string;
  type: number;
  flags: number;
  addr: number;
  offset: number;
  size: number;
  link: number;
  info: number;
  entsize: number;
}

export async function parseElfInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 52) return undefined;
  const h = await readAt(source, 0, Math.min(64, source.length));
  if (h.length < 52 || h[0] !== 0x7f || h[1] !== 0x45 || h[2] !== 0x4c || h[3] !== 0x46) return undefined;
  const cls = h[4];
  const data = h[5];
  if ((cls !== 1 && cls !== 2) || (data !== 1 && data !== 2)) return undefined;
  const is64 = cls === 2;
  const le = data === 1;
  if (is64 && h.length < 64) return undefined;
  const report = baseReport('ELF', `ELF ${is64 ? '64-bit' : '32-bit'} ${le ? 'little' : 'big'}-endian`);
  report.endian = le ? 'little' : 'big';
  const machine = u16(h, 18, le);
  report.arch = MACHINES[machine] ?? `machine ${machine}`;
  const type = u16(h, 16, le);
  const entry = is64 ? u64(h, 24, le) : u32(h, 24, le);
  if (entry !== undefined) report.entry = entry;
  const phoff = is64 ? u64(h, 32, le) : u32(h, 28, le);
  const shoff = is64 ? u64(h, 40, le) : u32(h, 32, le);
  const flags = is64 ? u32(h, 48, le) : u32(h, 36, le);
  const ehsize = u16(h, is64 ? 52 : 40, le);
  const phentsize = u16(h, is64 ? 54 : 42, le);
  const phnum = u16(h, is64 ? 56 : 44, le);
  const shentsize = u16(h, is64 ? 58 : 46, le);
  const shnum = u16(h, is64 ? 60 : 48, le);
  const shstrndx = u16(h, is64 ? 62 : 50, le);
  report.summary.push(
    { name: 'Class', value: is64 ? 'ELF64' : 'ELF32' },
    { name: 'Data / endian', value: `${le ? 'little' : 'big'}-endian` },
    { name: 'Type', value: `${TYPES[type] ?? 'unknown'} (${type})` },
    { name: 'Machine', value: `${report.arch} (${machine})` },
    { name: 'Entry point', value: hex(entry, 8) },
    { name: 'Flags', value: hex(flags, 8) },
    { name: 'ELF header size', value: `${ehsize} bytes` },
    { name: 'Program headers', value: `${phnum} x ${phentsize} bytes at ${hex(phoff)}`, ...(phoff !== undefined ? { offset: phoff } : {}) },
    { name: 'Section headers', value: `${shnum} x ${shentsize} bytes at ${hex(shoff)}`, ...(shoff !== undefined ? { offset: shoff } : {}) },
  );

  // Program headers.
  const phMin = is64 ? 56 : 32;
  if (phoff !== undefined && phnum > 0 && phentsize >= phMin && phoff < source.length) {
    const table = await readAt(source, phoff, Math.min(phnum * phentsize, MAX_PARSE_TABLE * 64));
    const count = Math.min(phnum, Math.floor(table.length / phentsize), MAX_PARSE_TABLE);
    const rows: InfoTable['rows'] = [];
    let loadCount = 0;
    for (let i = 0; i < count; i++) {
      const at = i * phentsize;
      const ptype = u32(table, at, le);
      const pflags = is64 ? u32(table, at + 4, le) : u32(table, at + 24, le);
      const offset = is64 ? u64(table, at + 8, le) : u32(table, at + 4, le);
      const vaddr = is64 ? u64(table, at + 16, le) : u32(table, at + 8, le);
      const filesz = is64 ? u64(table, at + 32, le) : u32(table, at + 16, le);
      const memsz = is64 ? u64(table, at + 40, le) : u32(table, at + 20, le);
      const alignV = is64 ? u64(table, at + 48, le) : u32(table, at + 28, le);
      if (ptype === 1) loadCount++;
      if (rows.length < MAX_PARSE_ROWS) {
        rows.push({
          cells: [
            `#${i}`, PH_TYPES[ptype] ?? hex(ptype), hex(pflags, 8), hex(offset), hex(vaddr), hex(filesz), hex(memsz), hex(alignV),
          ],
          ...(offset !== undefined ? { offset, length: filesz ?? 0 } : {}),
        });
      }
      if (ptype === 1 && offset !== undefined && filesz !== undefined) {
        report.sections.push({ name: `PT_LOAD #${i}`, kind: 'segment', offset, size: filesz, ...(vaddr !== undefined ? { address: vaddr } : {}) });
      }
    }
    if (rows.length) {
      report.tables.push({ title: `Program headers (${loadCount} LOAD)`, columns: ['#', 'Type', 'Flags', 'Offset', 'VAddr', 'FileSz', 'MemSz', 'Align'], rows });
    }
  }

  // Section headers and names.
  const sections: Sec[] = [];
  const shMin = is64 ? 64 : 40;
  let shstr: Sec | undefined;
  if (shoff !== undefined && shnum > 0 && shentsize >= shMin && shoff < source.length) {
    const raw = await readAt(source, shoff, Math.min(shnum * shentsize, MAX_PARSE_TABLE * 64));
    const count = Math.min(shnum, Math.floor(raw.length / shentsize), MAX_PARSE_TABLE);
    for (let i = 0; i < count; i++) {
      const at = i * shentsize;
      const nameOff = u32(raw, at, le);
      const stype = u32(raw, at + 4, le);
      const sflags = is64 ? (u64(raw, at + 8, le) ?? 0) : u32(raw, at + 8, le);
      const addr = is64 ? (u64(raw, at + 16, le) ?? 0) : u32(raw, at + 12, le);
      const offset = is64 ? (u64(raw, at + 24, le) ?? 0) : u32(raw, at + 16, le);
      const size = is64 ? (u64(raw, at + 32, le) ?? 0) : u32(raw, at + 20, le);
      const link = u32(raw, is64 ? at + 40 : at + 24, le);
      const info = u32(raw, is64 ? at + 44 : at + 28, le);
      const entsize = is64 ? (u64(raw, at + 56, le) ?? 0) : u32(raw, at + 36, le);
      sections.push({ nameOff, name: '', type: stype, flags: sflags, addr, offset, size, link, info, entsize });
    }
    const si = shstrndx > 0 && shstrndx < sections.length ? sections[shstrndx] : undefined;
    if (si && si.size > 0 && si.size <= 4 * 1024 * 1024) {
      shstr = si;
      const names = await readAt(source, si.offset, si.size);
      for (const s of sections) s.name = s.nameOff < names.length ? cstr(names, s.nameOff, MAX_NAME) : '';
    }
    const secRows: InfoTable['rows'] = [];
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i]!;
      const name = s.name || `section_${i}`;
      if (secRows.length < MAX_PARSE_ROWS) {
        secRows.push({
          cells: [`#${i}`, name, SH_TYPES[s.type] ?? hex(s.type), hex(s.flags, 8), hex(s.addr), hex(s.offset), hex(s.size), `link ${s.link}`],
          offset: s.offset,
          length: s.size,
        });
      }
      if (s.type !== 0 && s.type !== 8 && s.size > 0 && s.offset < source.length) {
        const seg: InfoSection = { name, kind: SH_TYPES[s.type] ?? 'section', offset: s.offset, size: s.size };
        if (s.addr !== 0) seg.address = s.addr;
        report.sections.push(seg);
      }
    }
    report.tables.push({ title: `Sections (${sections.length})`, columns: ['#', 'Name', 'Type', 'Flags', 'Addr', 'Offset', 'Size', 'Link'], rows: secRows });
    const shstrSec = sections[shstrndx];
    if (shstrSec) report.summary.push({ name: 'Section names', value: `.shstrtab at ${hex(shstrSec.offset)} (${shstrSec.size} bytes)`, offset: shstrSec.offset, length: shstrSec.size });
    void shstr;
  }

  // Symbols + imports/exports from SYMTAB (2) / DYNSYM (11).
  const symRows: InfoTable['rows'] = [];
  const imports: InfoTable['rows'] = [];
  const exports: InfoTable['rows'] = [];
  let relocCount = 0;
  let debugSections = 0;
  let comment = '';
  let buildId = '';
  for (const s of sections) {
    if (s.type === 4 || s.type === 9) relocCount += s.entsize > 0 ? Math.floor(s.size / s.entsize) : 0;
    if (s.name.startsWith('.debug')) debugSections++;
    if (s.name === '.comment' && s.size > 0 && s.size <= 64 * 1024) {
      const b = await readAt(source, s.offset, s.size);
      const text = readable(b);
      if (text) comment = text;
    }
    if (s.name === '.note.gnu.build-id' && s.size > 0 && s.size <= 4096) {
      const b = await readAt(source, s.offset, s.size);
      const nameSz = u32(b, 0, le);
      const descSz = u32(b, 4, le);
      const descAt = 12 + ((nameSz + 3) & ~3);
      if (descAt + descSz <= b.length && descSz <= 64) {
        buildId = Array.from(b.subarray(descAt, descAt + descSz), (x) => x.toString(16).padStart(2, '0')).join('');
      }
    }
  }
  const strSecCache = new Map<number, Uint8Array>();
  for (const s of sections) {
    if (s.type !== 2 && s.type !== 11) continue;
    const strSec = sections[s.link];
    if (!strSec || s.entsize < (is64 ? 24 : 16)) continue;
    let strBytes = strSecCache.get(s.link);
    if (!strBytes && strSec.size <= 8 * 1024 * 1024) {
      strBytes = await readAt(source, strSec.offset, strSec.size);
      strSecCache.set(s.link, strBytes);
    }
    const raw = await readAt(source, s.offset, Math.min(s.size, 8 * 1024 * 1024));
    const n = Math.min(Math.floor(raw.length / s.entsize), MAX_PARSE_ROWS);
    for (let i = 0; i < n; i++) {
      const at = i * s.entsize;
      const nameOff = u32(raw, at, le);
      const name = strBytes && nameOff < strBytes.length ? cstr(strBytes, nameOff, MAX_NAME) : '';
      if (!name) continue;
      let info: number;
      let shndx: number;
      let value = 0;
      let size = 0;
      if (is64) {
        info = raw[at + 4] ?? 0;
        shndx = u16(raw, at + 6, le);
        value = u64(raw, at + 8, le) ?? 0;
        size = u64(raw, at + 16, le) ?? 0;
      } else {
        value = u32(raw, at + 4, le);
        size = u32(raw, at + 8, le);
        info = raw[at + 12] ?? 0;
        shndx = u16(raw, at + 14, le);
      }
      const stype = SYM_TYPES[info & 0xf] ?? `TYPE_${info & 0xf}`;
      const bind = SYM_BINDS[info >> 4] ?? `BIND_${info >> 4}`;
      const secName = shndx === 0 ? 'UND' : sections[shndx]?.name || String(shndx);
      const cell = [name, stype, bind, secName, hex(value), String(size)];
      if (symRows.length < MAX_PARSE_ROWS) symRows.push({ cells: cell });
      if (shndx === 0 && bind !== 'LOCAL') imports.push({ cells: cell });
      else if (shndx !== 0 && bind !== 'LOCAL' && (stype === 'FUNC' || stype === 'OBJECT')) exports.push({ cells: cell });
    }
  }
  if (symRows.length) {
    report.tables.push({ title: `Symbols (${symRows.length})`, columns: ['Name', 'Type', 'Bind', 'Section', 'Value', 'Size'], rows: symRows });
  }
  if (imports.length) report.tables.push({ title: `Imports (${imports.length})`, columns: ['Name', 'Type', 'Bind', 'Section', 'Value', 'Size'], rows: imports.slice(0, 2000) });
  if (exports.length) report.tables.push({ title: `Exports (${exports.length})`, columns: ['Name', 'Type', 'Bind', 'Section', 'Value', 'Size'], rows: exports.slice(0, 2000) });

  report.summary.push(
    { name: 'Sections', value: `${sections.length} (${debugSections} debug)` },
    { name: 'Relocations', value: String(relocCount) },
    { name: 'Dynamic', value: sections.some((s) => s.type === 6) ? 'yes (.dynamic present)' : 'no' },
    { name: 'Stripped', value: sections.some((s) => s.type === 2) ? 'no (.symtab present)' : 'yes / no .symtab' },
  );
  if (buildId) report.summary.push({ name: 'GNU build-id', value: buildId });
  if (comment) report.summary.push({ name: '.comment', value: comment.slice(0, 240) });
  if (debugSections) report.notes.push(`Contains ${debugSections} debug section(s).`);
  return report;
}
