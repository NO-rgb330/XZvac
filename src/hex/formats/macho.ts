/** Structured Mach-O 32/64 and universal (fat) inspector. */
import type { ByteSource } from '../source';
import {
  MAX_PARSE_ROWS,
  baseReport,
  cstr,
  hex,
  hx64,
  printable,
  readAt,
  u16,
  u32,
  u64,
  type BinaryReport,
  type InfoTable,
} from './core';

const MAGIC_32 = 0xfeedface;
const MAGIC_64 = 0xfeedfacf;
const CIGAM_32 = 0xcefaedfe;
const CIGAM_64 = 0xcffaedfe;
const FAT_MAGIC = 0xcafebabe;
const FAT_CIGAM = 0xbebafeca;
const FAT_MAGIC_64 = 0xcafebabf;
const FAT_CIGAM_64 = 0xbfbafeca;

const CPU: Record<number, string> = { 7: 'x86', 0x01000007: 'x86-64', 12: 'ARM', 0x0100000c: 'AArch64', 0x0200000c: 'AArch64-32', 18: 'PowerPC', 0x01000012: 'PowerPC64' };
const FILETYPES: Record<number, string> = { 1: 'OBJECT', 2: 'EXECUTE', 3: 'FVMLIB', 4: 'CORE', 5: 'PRELOAD', 6: 'DYLIB', 7: 'DYLINKER', 8: 'BUNDLE', 9: 'DYLIB_STUB', 10: 'DSYM', 11: 'KEXT', 12: 'FILESET' };
const LC: Record<number, string> = {
  0x1: 'SEGMENT', 0x19: 'SEGMENT_64', 0x2: 'SYMTAB', 0xb: 'DYSYMTAB', 0xc: 'LOAD_DYLIB', 0xd: 'ID_DYLIB',
  0xe: 'LOAD_DYLINKER', 0x1c: 'RPATH', 0x1d: 'CODE_SIGNATURE', 0x1e: 'SEGMENT_SPLIT_INFO',
  0x21: 'DYLD_INFO', 0x22: 'DYLD_INFO_ONLY', 0x26: 'FUNCTION_STARTS', 0x29: 'DATA_IN_CODE',
  0x2a: 'SOURCE_VERSION', 0x2b: 'DYLIB_CODE_SIGN_DRS', 0x2c: 'LINKER_OPTION', 0x2d: 'LINKER_OPTIMIZATION_HINT',
  0x2e: 'VERSION_MIN_MACOSX', 0x2f: 'VERSION_MIN_IPHONEOS', 0x32: 'BUILD_VERSION', 0x33: 'DYLD_EXPORTS_TRIE',
  0x34: 'DYLD_CHAINED_FIXUPS', 0x80000022: 'DYLD_INFO_ONLY', 0x80000028: 'MAIN', 0x80000033: 'UNIXTHREAD',
};
const SYM_TYPES: Record<number, string> = { 0: 'UNDF', 1: 'ABS', 2: 'SECT', 0xa: 'INDR', 0xc: 'PBUD', 0xe: 'SECT' };

interface MachSlice {
  offset: number;
  size: number;
  cpu: number;
  sub: number;
}

function fixedName(b: Uint8Array, at: number, len: number): string {
  const raw = b.subarray(at, at + len);
  let end = raw.indexOf(0);
  if (end < 0) end = raw.length;
  return printable(raw, 0, end);
}

function version(v: number): string {
  if (!v) return '0.0.0';
  return `${(v >>> 16) & 0xffff}.${(v >>> 8) & 0xff}.${v & 0xff}`;
}

async function parseSlice(source: ByteSource, slice: MachSlice, report: BinaryReport, label: string): Promise<void> {
  const h = await readAt(source, slice.offset, Math.min(32, slice.size));
  if (h.length < 28) {
    report.notes.push(`${label}: truncated Mach-O header.`);
    return;
  }
  const rawMagic = new DataView(h.buffer, h.byteOffset, 4).getUint32(0, true);
  const le = rawMagic === MAGIC_32 || rawMagic === MAGIC_64;
  const is64 = rawMagic === MAGIC_64 || rawMagic === CIGAM_64;
  if (rawMagic !== MAGIC_32 && rawMagic !== MAGIC_64 && rawMagic !== CIGAM_32 && rawMagic !== CIGAM_64) {
    report.notes.push(`${label}: unsupported Mach-O magic ${hex(rawMagic, 8)}.`);
    return;
  }
  const cpu = u32(h, 4, le);
  const sub = u32(h, 8, le);
  const filetype = u32(h, 12, le);
  const ncmds = u32(h, 16, le);
  const sizeofcmds = u32(h, 20, le);
  const flags = u32(h, 24, le);
  const hdrSize = is64 ? 32 : 28;
  const arch = CPU[cpu] ?? `cpu ${hex(cpu, 8)}`;
  if (!report.arch) report.arch = arch;
  report.endian = le ? 'little' : 'big';
  if (label) report.summary.push({ name: `${label} slice`, value: `offset ${hex(slice.offset)} size ${hex(slice.size)} cpu ${arch}` });
  report.summary.push(
    { name: `${label} magic`, value: is64 ? 'MH_MAGIC_64' : 'MH_MAGIC' },
    { name: `${label} architecture`, value: `${arch} (${hex(cpu, 8)}/${hex(sub, 8)})` },
    { name: `${label} file type`, value: `${FILETYPES[filetype] ?? 'unknown'} (${filetype})` },
    { name: `${label} load commands`, value: `${ncmds} (${sizeofcmds} bytes)` },
    { name: `${label} flags`, value: hex(flags, 8) },
  );
  if (is64 && h.length >= 32) report.summary.push({ name: `${label} reserved`, value: hex(u32(h, 28, le), 8) });
  if (ncmds > 100000 || sizeofcmds > 64 * 1024 * 1024) {
    report.notes.push(`${label}: load command count/size is implausible; skipped.`);
    return;
  }
  const cmds = await readAt(source, slice.offset + hdrSize, Math.min(sizeofcmds, slice.size - hdrSize));
  const secRows: InfoTable['rows'] = [];
  const segRows: InfoTable['rows'] = [];
  const libRows: InfoTable['rows'] = [];
  let p = 0;
  let symtabOff = 0;
  let symtabCount = 0;
  let strtabOff = 0;
  let strtabSize = 0;
  let entry = 0;
  const sections: Array<{ addr: number; size: number; offset: number; name: string; seg: string }> = [];
  for (let i = 0; i < ncmds; i++) {
    if (p + 8 > cmds.length) break;
    const cmd = u32(cmds, p, le);
    const cmdSize = u32(cmds, p + 4, le);
    if (cmdSize < 8 || p + cmdSize > cmds.length) break;
    const name = LC[cmd] ?? `CMD_${hex(cmd, 8)}`;
    if (cmd === 0x19 || cmd === 0x1) {
      const isSeg64 = cmd === 0x19;
      const segName = fixedName(cmds, p + 8, 16);
      const vmaddr = isSeg64 ? (u64(cmds, p + 24, le) ?? 0) : u32(cmds, p + 24, le);
      const vmsize = isSeg64 ? (u64(cmds, p + 32, le) ?? 0) : u32(cmds, p + 28, le);
      const fileoff = isSeg64 ? (u64(cmds, p + 40, le) ?? 0) : u32(cmds, p + 32, le);
      const filesize = isSeg64 ? (u64(cmds, p + 48, le) ?? 0) : u32(cmds, p + 36, le);
      const nsects = u32(cmds, p + (isSeg64 ? 64 : 48), le);
      let q = p + (isSeg64 ? 72 : 56);
      if (segRows.length < MAX_PARSE_ROWS) segRows.push({ cells: [segName, hex(vmaddr), hex(vmsize), hex(fileoff), hex(filesize), String(nsects)], offset: slice.offset + fileoff, length: Math.min(filesize, Math.max(0, source.length - slice.offset - fileoff)) });
      if (fileoff > 0 && filesize > 0) {
        report.sections.push({ name: segName || `segment_${i}`, kind: 'segment', offset: slice.offset + fileoff, size: filesize, address: vmaddr });
      }
      const maxSecs = Math.min(nsects, 512);
      for (let s = 0; s < maxSecs && q + (isSeg64 ? 80 : 68) <= p + cmdSize; s++) {
        const sectName = fixedName(cmds, q, 16);
        const sSeg = fixedName(cmds, q + 16, 16);
        const addr = isSeg64 ? (u64(cmds, q + 32, le) ?? 0) : u32(cmds, q + 32, le);
        const size = isSeg64 ? (u64(cmds, q + 40, le) ?? 0) : u32(cmds, q + 36, le);
        const offset = u32(cmds, q + (isSeg64 ? 48 : 40), le);
        const flagsS = u32(cmds, q + (isSeg64 ? 64 : 56), le);
        sections.push({ addr, size, offset, name: sectName, seg: sSeg });
        if (secRows.length < MAX_PARSE_ROWS) secRows.push({ cells: [`${sSeg}.${sectName}`, hex(addr), hex(size), hex(offset), hex(flagsS, 8)], ...(offset && size ? { offset: slice.offset + offset, length: Math.min(size, Math.max(0, source.length - slice.offset - offset)) } : {}) });
        if (offset > 0 && size > 0) report.sections.push({ name: `${sSeg}.${sectName}`, kind: 'section', offset: slice.offset + offset, size, address: addr });
        q += isSeg64 ? 80 : 68;
      }
    } else if (cmd === 0x2) {
      // struct symtab_command: symoff, nsyms, stroff, strsize at p+8
      symtabOff = u32(cmds, p + 8, le);
      symtabCount = Math.min(u32(cmds, p + 12, le), 200000);
      strtabOff = u32(cmds, p + 16, le);
      strtabSize = u32(cmds, p + 20, le);
    } else if (cmd === 0xc || cmd === 0xd || cmd === 0xe || cmd === 0x1c) {
      const strOff = u32(cmds, p + 8, le);
      const nameStr = strOff >= 12 && p + strOff < p + cmdSize ? cstr(cmds.subarray(p), strOff, 256) : '';
      if (libRows.length < 5000) libRows.push({ cells: [name, nameStr, hex(u32(cmds, p + 16, le), 8)] });
    } else if (cmd === 0x80000028) {
      const entryOff = u64(cmds, p + 8, le) ?? 0;
      const stack = u64(cmds, p + 16, le) ?? 0;
      entry = entryOff;
      report.summary.push({ name: `${label} LC_MAIN`, value: `entry offset ${hex(entryOff)}, stack ${hex(stack)}` });
    } else if (cmd === 0x8000001c) {
      report.notes.push(`${label}: LC_RPATH present.`);
    }
    p += cmdSize;
  }
  if (segRows.length) report.tables.push({ title: `${label ? label + ' ' : ''}Segments (${segRows.length})`, columns: ['Name', 'VMAddr', 'VMSize', 'FileOff', 'FileSize', 'Sects'], rows: segRows });
  if (secRows.length) report.tables.push({ title: `${label ? label + ' ' : ''}Sections (${secRows.length})`, columns: ['Name', 'Addr', 'Size', 'Offset', 'Flags'], rows: secRows });
  if (libRows.length) report.tables.push({ title: `${label ? label + ' ' : ''}Libraries / linker (${libRows.length})`, columns: ['Command', 'Name', 'Value'], rows: libRows });
  if (entry) report.entry = slice.offset + entry;

  // Symbol table.
  if (symtabCount && symtabOff + symtabCount * (is64 ? 16 : 12) <= slice.size) {
    const n = Math.min(symtabCount, MAX_PARSE_ROWS);
    const symRaw = await readAt(source, slice.offset + symtabOff, n * (is64 ? 16 : 12));
    const strRaw = strtabSize > 0 && strtabSize <= 8 * 1024 * 1024 ? await readAt(source, slice.offset + strtabOff, strtabSize) : new Uint8Array(0);
    const rows: InfoTable['rows'] = [];
    const imports: InfoTable['rows'] = [];
    const exports: InfoTable['rows'] = [];
    const entSize = is64 ? 16 : 12;
    for (let i = 0; i < n; i++) {
      const at = i * entSize;
      const strx = u32(symRaw, at, le);
      const nType = symRaw[at + 4] ?? 0;
      const nSect = symRaw[at + 5] ?? 0;
      const nDesc = u16(symRaw, at + 6, le);
      const nValue = is64 ? (u64(symRaw, at + 8, le) ?? 0) : u32(symRaw, at + 8, le);
      const type = nType & 0x0e;
      const ext = (nType & 1) !== 0;
      const name = strx < strRaw.length ? cstr(strRaw, strx, 512) : '';
      if (!name) continue;
      const kind = SYM_TYPES[type] ?? `TYPE_${type}`;
      const sectName = nSect > 0 && nSect <= sections.length ? `${sections[nSect - 1]!.seg}.${sections[nSect - 1]!.name}` : nSect === 0 ? 'UND' : String(nSect);
      const row = { cells: [name, kind, ext ? 'EXT' : 'LOCAL', sectName, hex(nValue, 8), hex(nDesc, 4)], ...(type === 2 && nSect > 0 ? { offset: slice.offset + sections[nSect - 1]!.offset + Math.max(0, nValue - sections[nSect - 1]!.addr) } : {}) };
      if (rows.length < MAX_PARSE_ROWS) rows.push(row);
      if (type === 0 && ext) imports.push(row);
      else if (ext && (type === 2 || type === 0)) exports.push(row);
    }
    if (rows.length) report.tables.push({ title: `${label ? label + ' ' : ''}Symbols (${rows.length})`, columns: ['Name', 'Type', 'Binding', 'Section', 'Value', 'Desc'], rows });
    if (imports.length) report.tables.push({ title: `${label ? label + ' ' : ''}Imports (${imports.length})`, columns: ['Name', 'Type', 'Binding', 'Section', 'Value', 'Desc'], rows: imports.slice(0, 5000) });
    if (exports.length) report.tables.push({ title: `${label ? label + ' ' : ''}Exports (${exports.length})`, columns: ['Name', 'Type', 'Binding', 'Section', 'Value', 'Desc'], rows: exports.slice(0, 5000) });
  }
}

export async function parseMachOInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 28) return undefined;
  const head = await readAt(source, 0, 32);
  if (head.length < 4) return undefined;
  const magicBE = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, false);
  const magicLE = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true);
  const report = baseReport('Mach-O', 'Mach-O');
  let slices: MachSlice[] = [];
  const isFat = magicBE === FAT_MAGIC || magicBE === FAT_CIGAM || magicBE === FAT_MAGIC_64 || magicBE === FAT_CIGAM_64;
  if (isFat) {
    const fat64 = magicBE === FAT_MAGIC_64 || magicBE === FAT_CIGAM_64;
    const le = magicBE === FAT_CIGAM || magicBE === FAT_CIGAM_64;
    const n = u32(head, 4, le);
    if (n > 64) {
      report.notes.push('Fat Mach-O claims more than 64 slices; skipped.');
      return report;
    }
    report.format = 'Mach-O universal';
    report.title = `Mach-O universal (${n} slices)`;
    const count = Math.min(n, 64);
    const raw = await readAt(source, 8, count * (fat64 ? 32 : 20));
    for (let i = 0; i < count; i++) {
      const at = i * (fat64 ? 32 : 20);
      const cpu = u32(raw, at, le);
      const sub = u32(raw, at + 4, le);
      const off = fat64 ? (u64(raw, at + 8, le) ?? 0) : u32(raw, at + 8, le);
      const size = fat64 ? (u64(raw, at + 16, le) ?? 0) : u32(raw, at + 12, le);
      if (off + size <= source.length) slices.push({ offset: off, size, cpu, sub });
    }
  } else if (magicBE === MAGIC_32 || magicBE === MAGIC_64 || magicBE === CIGAM_32 || magicBE === CIGAM_64) {
    slices = [{ offset: 0, size: source.length, cpu: u32(head, 4, magicLE === MAGIC_32 || magicLE === MAGIC_64), sub: 0 }];
  } else {
    return undefined;
  }
  if (!slices.length) {
    report.notes.push('No readable Mach-O slice found.');
    return report;
  }
  for (let i = 0; i < slices.length; i++) {
    const label = slices.length > 1 ? `#${i}` : '';
    await parseSlice(source, slices[i]!, report, label);
  }
  if (report.summary.length === 0) report.title = 'Mach-O';
  report.sections.sort((a, b) => a.offset - b.offset);
  return report;
}
