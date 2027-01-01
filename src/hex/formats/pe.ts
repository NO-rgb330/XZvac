/** Structured PE/COFF inspector: headers, sections, directories, imports, exports, resources, TLS and overlay. */
import type { ByteSource } from '../source';
import {
  MAX_NAME,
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
  u64big,
  type BinaryReport,
  type InfoTable,
} from './core';
import { parseDotNetMetadata } from './dotnet';

const MACHINES: Record<number, string> = {
  0x14c: 'x86', 0x1c0: 'ARM', 0x1c2: 'ARM Thumb-2', 0x1c4: 'ARM Thumb-2', 0x8664: 'x86-64',
  0xaa64: 'AArch64', 0x5032: 'RISC-V 32', 0x5064: 'RISC-V 64', 0x5128: 'RISC-V 64',
};
const DIRS = [
  'Export', 'Import', 'Resource', 'Exception', 'Certificate', 'Base relocation', 'Debug', 'Architecture',
  'Global ptr', 'TLS', 'Load config', 'Bound import', 'IAT', 'Delay import', 'CLR/.NET', 'Reserved',
];
const SECTIONS = ['#', 'Name', 'VAddr', 'VSize', 'RawPtr', 'RawSize', 'Chars', 'Entropy hint'];

interface Sec {
  name: string;
  vaddr: number;
  vsize: number;
  rawPtr: number;
  rawSize: number;
  chars: number;
}

function sectionAt(sections: Sec[], rva: number): Sec | undefined {
  for (const s of sections) {
    const span = Math.max(s.vsize, s.rawSize);
    if (rva >= s.vaddr && rva < s.vaddr + span) return s;
  }
  return undefined;
}

function rvaToOffset(sections: Sec[], rva: number): number | undefined {
  const s = sectionAt(sections, rva);
  if (!s) return undefined;
  const delta = rva - s.vaddr;
  return delta < s.rawSize ? s.rawPtr + delta : undefined;
}

async function readCStringAt(source: ByteSource, sections: Sec[], rva: number): Promise<string> {
  const off = rvaToOffset(sections, rva);
  if (off === undefined) return '';
  const b = await readAt(source, off, MAX_NAME);
  return cstr(b, 0, MAX_NAME);
}

function istring(b: Uint8Array, at: number): string {
  let out = '';
  for (let i = 0; i < b.length; i += 2) {
    const c = b[at + i] ?? 0;
    if (!c) break;
    out += String.fromCharCode(c);
  }
  return out;
}

export async function parsePeInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 64) return undefined;
  const head = await readAt(source, 0, 0x1000);
  if (head.length < 64 || head[0] !== 0x4d || head[1] !== 0x5a) return undefined;
  const peOff = u32(head, 0x3c, true);
  if (!peOff || peOff + 24 > source.length) return undefined;
  const pe = peOff + 24 > head.length ? await readAt(source, peOff, 4096) : head.subarray(peOff);
  if (pe.length < 24 || pe[0] !== 0x50 || pe[1] !== 0x45 || pe[2] !== 0 || pe[3] !== 0) return undefined;
  const machine = u16(pe, 4, true);
  const numSections = u16(pe, 6, true);
  const timestamp = u32(pe, 8, true);
  const symPtr = u32(pe, 12, true);
  const symCount = u32(pe, 16, true);
  const optSize = u16(pe, 20, true);
  const characteristics = u16(pe, 22, true);
  if (numSections === 0 || numSections > 96 || optSize < 2 || optSize > 4096 || 24 + optSize > pe.length) return undefined;
  const optAt = 24;
  const magic = u16(pe, optAt, true);
  const is64 = magic === 0x20b;
  if (!is64 && magic !== 0x10b) return undefined;
  const imageBase = is64 ? (u64(pe, optAt + 24, true) ?? 0) : u32(pe, optAt + 28, true);
  const entryRva = u32(pe, optAt + 16, true);
  const sizeOfImage = u32(pe, optAt + 56, true);
  const headersSize = u32(pe, optAt + 60, true);
  const subsystem = u16(pe, optAt + 68, true);
  const dirCountAt = optAt + (is64 ? 108 : 92);
  const dirCount = Math.min(u32(pe, dirCountAt, true), 16);
  const dirsAt = dirCountAt + 4;
  const report = baseReport('PE', `PE32${is64 ? '+' : ''} ${MACHINES[machine] ?? `machine ${hex(machine, 4)}`}`);
  report.endian = 'little';
  report.arch = MACHINES[machine] ?? `machine ${hex(machine, 4)}`;

  // Sections table.
  const secTableAt = peOff + optAt + optSize;
  const secRaw = await readAt(source, secTableAt, numSections * 40);
  const sections: Sec[] = [];
  for (let i = 0; i < numSections; i++) {
    const at = i * 40;
    if (at + 40 > secRaw.length) break;
    sections.push({
      name: printable(secRaw, at, at + 8) || `.sec${i}`,
      vsize: u32(secRaw, at + 8, true),
      vaddr: u32(secRaw, at + 12, true),
      rawSize: u32(secRaw, at + 16, true),
      rawPtr: u32(secRaw, at + 20, true),
      chars: u32(secRaw, at + 36, true),
    });
  }
  const entryOffset = rvaToOffset(sections, entryRva);
  report.entry = entryRva;
  if (entryOffset !== undefined) report.entry = entryOffset;
  report.summary.push(
    { name: 'Machine', value: `${MACHINES[machine] ?? 'unknown'} (${hex(machine, 4)})` },
    { name: 'Optional header', value: `PE32${is64 ? '+' : ''} (magic ${hex(magic, 4)})` },
    { name: 'Characteristics', value: hex(characteristics, 4) },
    { name: 'Timestamp', value: `${timestamp ? new Date(timestamp * 1000).toISOString() : '0'} (${hex(timestamp, 8)})` },
    { name: 'Image base', value: is64 ? hx64(BigInt(imageBase)) : hex(imageBase, 8) },
    { name: 'Entry RVA', value: hex(entryRva, 8), ...(entryOffset !== undefined ? { offset: entryOffset } : {}) },
    { name: 'Image size', value: hex(sizeOfImage, 8) },
    { name: 'Headers size', value: hex(headersSize, 8) },
    { name: 'Subsystem', value: String(subsystem) },
    { name: 'Sections', value: String(sections.length) },
    { name: 'COFF symbols', value: `${symCount} at ${hex(symPtr, 8)}` },
  );
  if (timestamp > 0 && timestamp < 4102444800) {
    report.summary.push({ name: 'Link time', value: new Date(timestamp * 1000).toISOString() });
  }

  // Sections list.
  const secRows: InfoTable['rows'] = [];
  let overlayStart = headersSize;
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]!;
    const end = s.rawPtr + s.rawSize;
    if (end > overlayStart) overlayStart = end;
    secRows.push({
      cells: [`#${i}`, s.name, hex(s.vaddr), hex(s.vsize), hex(s.rawPtr), hex(s.rawSize), hex(s.chars, 8), ''],
      offset: s.rawPtr,
      length: s.rawSize,
    });
    report.sections.push({
      name: s.name, kind: 'section', offset: s.rawPtr, size: Math.min(s.rawSize, Math.max(0, source.length - s.rawPtr)),
      address: imageBase + s.vaddr, details: `RVA ${hex(s.vaddr)} VS ${hex(s.vsize)}`,
    });
  }
  report.tables.push({ title: `Sections (${sections.length})`, columns: SECTIONS, rows: secRows });

  // Data directories.
  const dirs: Array<{ rva: number; size: number }> = [];
  const dirRows: InfoTable['rows'] = [];
  for (let i = 0; i < dirCount; i++) {
    const rva = u32(pe, dirsAt + i * 8, true);
    const size = u32(pe, dirsAt + i * 8 + 4, true);
    dirs.push({ rva, size });
    if (rva && size) {
      const dirOff = rvaToOffset(sections, rva);
      dirRows.push({ cells: [String(i), DIRS[i] ?? `Dir ${i}`, hex(rva), hex(size)], ...(dirOff !== undefined ? { offset: dirOff } : {}) });
    }
  }
  if (dirRows.length) report.tables.push({ title: 'Data directories', columns: ['#', 'Directory', 'RVA', 'Size'], rows: dirRows });

  // Imports.
  const imports: InfoTable['rows'] = [];
  const impDir = dirs[1];
  if (impDir && impDir.rva) {
    const baseOff = rvaToOffset(sections, impDir.rva);
    if (baseOff !== undefined) {
      const raw = await readAt(source, baseOff, Math.min(64 * 1024, Math.max(impDir.size, 20) + 4096));
      for (let i = 0; i < 2000; i++) {
        const at = i * 20;
        if (at + 20 > raw.length) break;
        const oft = u32(raw, at, true);
        const nameRva = u32(raw, at + 12, true);
        const ft = u32(raw, at + 16, true);
        if (!oft && !nameRva && !ft) break;
        const dll = await readCStringAt(source, sections, nameRva);
        const thunkRva = oft || ft;
        if (!thunkRva) continue;
        let thunkOff = rvaToOffset(sections, thunkRva);
        if (thunkOff === undefined) continue;
        for (let j = 0; j < 200 && imports.length < MAX_PARSE_ROWS; j++) {
          const entrySize = is64 ? 8 : 4;
          const tb = await readAt(source, thunkOff + j * entrySize, entrySize);
          if (tb.length < entrySize) break;
          const val = is64 ? (u64(tb, 0, true) ?? 0) : u32(tb, 0, true);
          if (!val) break;
          if (is64 ? (u64big(tb, 0, true) & (1n << 63n)) !== 0n : (val & 0x80000000) !== 0) continue;
          const hintName = await readAt(source, rvaToOffset(sections, val & (is64 ? 0x7fffffff : 0xffffffff)) ?? -1, 256);
          const hint = hintName.length >= 2 ? u16(hintName, 0, true) : 0;
          const name = hintName.length > 2 ? cstr(hintName, 2, 200) : '';
          imports.push({ cells: [dll || '?', name || hex(val), String(hint)], offset: thunkOff + j * entrySize, length: entrySize });
        }
      }
    }
  }
  if (imports.length) report.tables.push({ title: `Imports (${imports.length})`, columns: ['DLL', 'Symbol', 'Hint'], rows: imports });
  else report.tables.push({ title: 'Imports (0)', columns: ['DLL', 'Symbol', 'Hint'], rows: [] });

  // Exports.
  const exportsRows: InfoTable['rows'] = [];
  const expDir = dirs[0];
  if (expDir && expDir.rva) {
    const off = rvaToOffset(sections, expDir.rva);
    if (off !== undefined) {
      const e = await readAt(source, off, 40);
      if (e.length >= 40) {
        const base = u32(e, 16, true);
        const nFuncs = Math.min(u32(e, 20, true), 10000);
        const nNames = Math.min(u32(e, 24, true), 10000);
        const funcsRva = u32(e, 28, true);
        const namesRva = u32(e, 32, true);
        const ordsRva = u32(e, 36, true);
        const funcsOff = rvaToOffset(sections, funcsRva) ?? 0;
        const namesOff = rvaToOffset(sections, namesRva) ?? 0;
        const ordsOff = rvaToOffset(sections, ordsRva) ?? 0;
        const funcs = await readAt(source, funcsOff, nFuncs * 4);
        const ords = await readAt(source, ordsOff, nNames * 2);
        const names = await readAt(source, namesOff, nNames * 4);
        for (let i = 0; i < nNames && exportsRows.length < 5000; i++) {
          const nameRva = u32(names, i * 4, true);
          const ord = u16(ords, i * 2, true);
          const funcRva = ord < nFuncs ? u32(funcs, ord * 4, true) : 0;
          const name = await readCStringAt(source, sections, nameRva);
          const expOff = funcRva ? rvaToOffset(sections, funcRva) : undefined;
          exportsRows.push({ cells: [name || '?', String(base + ord), hex(funcRva), String(ord)], ...(expOff !== undefined ? { offset: expOff } : {}) });
        }
        report.summary.push({ name: 'Export name', value: await readCStringAt(source, sections, u32(e, 12, true)) });
      }
    }
  }
  if (exportsRows.length) report.tables.push({ title: `Exports (${exportsRows.length})`, columns: ['Name', 'Ordinal', 'RVA', 'Index'], rows: exportsRows });

  // Resources summary.
  const resDir = dirs[2];
  const resTypes: InfoTable['rows'] = [];
  if (resDir && resDir.rva) {
    const off = rvaToOffset(sections, resDir.rva);
    if (off !== undefined) {
      const r = await readAt(source, off, 4096);
      const nNamed = u16(r, 12, true);
      const nId = u16(r, 14, true);
      for (let i = 0; i < Math.min(nNamed + nId, 64); i++) {
        const at = 16 + i * 8;
        if (at + 8 > r.length) break;
        const id = u32(r, at, true);
        const target = u32(r, at + 4, true);
        const label = id & 0x80000000 ? `name ${id & 0x7fffffff}` : String(id);
        resTypes.push({ cells: [label, hex(target, 8)] });
      }
    }
  }
  if (resTypes.length) report.tables.push({ title: `Resource types (${resTypes.length})`, columns: ['Type', 'Subdir'], rows: resTypes });
  const resOffset = resDir?.rva ? rvaToOffset(sections, resDir.rva) : undefined;
  if (resDir?.rva && resOffset !== undefined) report.sections.push({ name: '.rsrc directory', kind: 'resource', offset: resOffset, size: Math.min(resDir.size, Math.max(0, source.length - resOffset)) });

  // TLS, relocations, certificate table.
  const tlsDir = dirs[9];
  if (tlsDir && tlsDir.rva) {
    const off = rvaToOffset(sections, tlsDir.rva);
    if (off !== undefined) {
      const t = await readAt(source, off, is64 ? 40 : 24);
      const callbacks = is64 ? (u64(t, 24, true) ?? 0) : u32(t, 12, true);
      const rawStart = is64 ? (u64(t, 16, true) ?? 0) : u32(t, 8, true);
      report.summary.push({ name: 'TLS', value: `callbacks ${hex(callbacks, 8)}, raw data ${hex(rawStart, 8)}` });
    }
  }
  const relDir = dirs[5];
  if (relDir && relDir.size) report.summary.push({ name: 'Base relocations', value: `${Math.floor(relDir.size / 8)} blocks/entries, ${hex(relDir.size, 8)} bytes` });
  const certDir = dirs[4];
  if (certDir && certDir.rva) report.summary.push({ name: 'Certificate table', value: `file offset ${hex(certDir.rva, 8)}, ${certDir.size} bytes`, offset: certDir.rva, length: certDir.size });

  // Overlay and Rich header.
  const overlayOffset = Math.min(source.length, overlayStart);
  const overlaySize = Math.max(0, source.length - overlayOffset);
  report.summary.push({ name: 'Overlay', value: overlaySize ? `${overlaySize} bytes at ${hex(overlayOffset, 8)}` : 'none', ...(overlaySize ? { offset: overlayOffset, length: overlaySize } : {}) });
  let richAt = -1;
  for (let i = 0; i + 4 <= head.length; i++) if (head[i] === 0x52 && head[i + 1] === 0x69 && head[i + 2] === 0x63 && head[i + 3] === 0x68) { richAt = i; break; }
  if (richAt > 0) report.summary.push({ name: 'Rich header', value: `present near ${hex(richAt, 8)}` });
  const clr = dirs[14];
  if (clr && clr.rva && clr.size) {
    report.format = 'PE / .NET';
    report.tables.push({ title: '.NET CLR header', columns: ['Field', 'Value'], rows: [{ cells: ['CLR directory RVA', hex(clr.rva)] }, { cells: ['CLR directory size', hex(clr.size)] }] });
    try {
      const net = await parseDotNetMetadata(source, sections, clr.rva, clr.size, imageBase);
      if (net) {
        report.summary.push(...net.summary);
        report.sections.push(...net.sections);
        report.tables.push(...net.tables);
        report.notes.push(...net.notes);
        if (net.entryRva !== undefined) {
          const off = rvaToOffset(sections, net.entryRva);
          if (off !== undefined) report.entry = off;
        }
      } else {
        report.notes.push('.NET CLR directory is present but its metadata header could not be decoded.');
      }
    } catch (e) {
      report.notes.push(`.NET metadata decoding stopped: ${(e as Error)?.message ?? String(e)}`);
    }
  }
  if (symPtr && symCount) report.notes.push(`COFF symbol table: ${symCount} entries at ${hex(symPtr, 8)} (parsed in the Disasm symbols view).`);
  return report;
}
