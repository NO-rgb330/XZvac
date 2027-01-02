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

const RESOURCE_TYPES: Record<number, string> = {
  1: 'cursor', 2: 'bitmap', 3: 'icon', 4: 'menu', 5: 'dialog', 6: 'string', 7: 'fontdir', 8: 'font',
  9: 'accelerators', 10: 'rcdata', 11: 'message-table', 12: 'group-cursor', 14: 'group-icon', 16: 'version',
  17: 'dlginclude', 19: 'plugplay', 20: 'vxd', 21: 'animated-cursor', 22: 'animated-icon', 23: 'html', 24: 'manifest',
};

interface ResourceLeaf {
  type: string;
  name: string;
  language: string;
  rva: number;
  size: number;
  codepage: number;
  offset?: number;
}

function utf16At(b: Uint8Array, at: number, max = 128): string {
  if (at < 0 || at >= b.length) return '';
  const len = u16(b, at, true);
  const cap = Math.min(len, max);
  let out = '';
  for (let i = 0; i < cap && at + 2 + i * 2 + 2 <= b.length; i++) {
    const c = u16(b, at + 2 + i * 2, true);
    if (c === 0) break;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return out;
}

function resourceName(b: Uint8Array, value: number, base: number): string {
  if ((value & 0x80000000) === 0) return `#${value}`;
  const off = base + (value & 0x7fffffff);
  if (off < 0 || off + 2 > b.length) return '#?';
  return utf16At(b, off, 128) || '#?';
}

function resourceTypeName(value: number): string {
  if (value & 0x80000000) return `named:${value & 0x7fffffff}`;
  return RESOURCE_TYPES[value] ?? `type ${value}`;
}

async function parsePeResources(
  source: ByteSource,
  sections: Sec[],
  resDir: { rva: number; size: number } | undefined,
): Promise<ResourceLeaf[]> {
  const leaves: ResourceLeaf[] = [];
  if (!resDir || !resDir.rva) return leaves;
  const rootOff = rvaToOffset(sections, resDir.rva);
  if (rootOff === undefined) return leaves;
  const raw = await readAt(source, rootOff, Math.min(2 * 1024 * 1024, Math.max(4096, resDir.size || 4096)));
  if (raw.length < 16) return leaves;
  const base = rootOff;
  const rel = (v: number): number => v & 0x7fffffff;
  const walk = (dirRel: number, path: string[], depth: number): void => {
    if (depth > 5 || leaves.length >= 500) return;
    const at = rel(dirRel);
    if (at < 0 || at + 16 > raw.length) return;
    const named = u16(raw, at + 12, true);
    const ids = u16(raw, at + 14, true);
    const count = Math.min(named + ids, 512);
    for (let i = 0; i < count && leaves.length < 500; i++) {
      const e = at + 16 + i * 8;
      if (e + 8 > raw.length) break;
      const nameVal = u32(raw, e, true);
      const dataVal = u32(raw, e + 4, true);
      const label = resourceName(raw, nameVal, base) ?? `#${i}`;
      const nextPath = path.concat(label);
      if (dataVal & 0x80000000) {
        walk(dataVal & 0x7fffffff, nextPath, depth + 1);
      } else {
        const d = rel(dataVal);
        if (d < 0 || d + 16 > raw.length) continue;
        const rva = u32(raw, d, true);
        const size = u32(raw, d + 4, true);
        if (size > 64 * 1024 * 1024) continue;
        const codepage = u32(raw, d + 8, true);
        const offset = rvaToOffset(sections, rva);
        const depthType = path[0] ?? 'resource';
        const typeLabel = /^#\d+$/.test(depthType) ? RESOURCE_TYPES[Number(depthType.slice(1))] ?? `type ${depthType.slice(1)}` : depthType.replace(/^named:/, '');
        const nameLabel = nextPath[1] ?? `#${i}`;
        const langLabel = nextPath[2] ?? '0';
        leaves.push({ type: typeLabel, name: nameLabel, language: langLabel, rva, size, codepage, ...(offset !== undefined ? { offset } : {}) });
      }
    }
  };
  walk(0, [], 0);
  return leaves;
}

function derRead(bytes: Uint8Array, at: number, end: number): { tag: number; contentStart: number; contentEnd: number; next: number } | undefined {
  if (at + 2 > end) return undefined;
  const tag = bytes[at]!;
  let p = at + 1;
  let len = bytes[p++]!;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || p + n > end) return undefined;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | bytes[p++]!;
  }
  if (!Number.isSafeInteger(len) || len < 0 || p + len > end) return undefined;
  return { tag, contentStart: p, contentEnd: p + len, next: p + len };
}

function derOidText(bytes: Uint8Array, start: number, end: number): string {
  if (start >= end) return '';
  const parts: number[] = [];
  const first = bytes[start]!;
  parts.push(Math.floor(first / 40), first % 40);
  let v = 0;
  for (let i = start + 1; i < end && i < start + 48; i++) {
    const b = bytes[i]!;
    v = (v << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join('.');
}

function derSummary(bytes: Uint8Array, max = 4000): { oids: string[]; texts: string[]; times: string[] } {
  const oids: string[] = [];
  const texts: string[] = [];
  const times: string[] = [];
  let visited = 0;
  const walk = (start: number, end: number, depth: number): void => {
    if (depth > 12 || visited > max) return;
    let p = start;
    while (p < end && visited++ < max) {
      const item = derRead(bytes, p, end);
      if (!item) break;
      visited++;
      const { tag, contentStart, contentEnd, next } = item;
      if (tag === 0x06) {
        const oid = derOidText(bytes, contentStart, contentEnd);
        if (oid && oids.length < 40 && !oids.includes(oid)) oids.push(oid);
      } else if (tag === 0x04 || tag === 0x13 || tag === 0x16 || tag === 0x0c || tag === 0x14 || tag === 0x1a) {
        const slice = bytes.subarray(contentStart, Math.min(contentEnd, contentStart + 300));
        const text = new TextDecoder('utf-8', { fatal: false }).decode(slice).replace(/[\u0000-\u001f\u007f]/g, '.').trim();
        if (text.length >= 2 && texts.length < 60 && !texts.includes(text)) texts.push(text);
      } else if (tag === 0x17 || tag === 0x18) {
        const text = new TextDecoder('ascii').decode(bytes.subarray(contentStart, Math.min(contentEnd, contentStart + 32))).trim();
        if (text && times.length < 20 && !times.includes(text)) times.push(text);
      } else if ((tag & 0x20) !== 0 || tag === 0x30 || tag === 0x31) {
        walk(contentStart, contentEnd, depth + 1);
      }
      p = next;
    }
  };
  walk(0, bytes.length, 0);
  return { oids, texts, times };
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

  // Resources: full directory tree, named resources, version/manifest preview and sections.
  const resDir = dirs[2];
  const resLeaves = await parsePeResources(source, sections, resDir);
  const resOffset = resDir?.rva ? rvaToOffset(sections, resDir.rva) : undefined;
  if (resDir?.rva && resOffset !== undefined) report.sections.push({ name: '.rsrc directory', kind: 'resource', offset: resOffset, size: Math.min(resDir.size, Math.max(0, source.length - resOffset)) });
  if (resLeaves.length) {
    const rows: InfoTable['rows'] = [];
    for (const r of resLeaves) {
      const detail: string[] = [];
      if ((r.type === 'manifest' || r.type === 'version' || r.type === 'rcdata') && r.offset !== undefined && r.size <= 256 * 1024) {
        const b = await readAt(source, r.offset, Math.min(r.size, 65536));
        if (r.type === 'manifest' && b.length) {
          const text = new TextDecoder('utf-8', { fatal: false }).decode(b).replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ' ').trim();
          detail.push(text.slice(0, 160));
        } else if (r.type === 'version' && b.length >= 4) {
          detail.push(`version resource ${r.size} bytes`);
        } else {
          detail.push(printable(b, 0, Math.min(32, b.length)));
        }
      }
      rows.push({
        cells: [r.type, r.name, r.language, hex(r.rva, 8), String(r.size), r.offset !== undefined ? hex(r.offset, 8) : 'unmapped', String(r.codepage), detail.join(' ').slice(0, 180)],
        ...(r.offset !== undefined ? { offset: r.offset, length: r.size } : {}),
      });
      const safeType = r.type.replace(/[^A-Za-z0-9._-]+/g, '_');
      const safeName = r.name.replace(/[^A-Za-z0-9._-]+/g, '_');
      if (r.offset !== undefined) {
        report.sections.push({
          name: `resource ${r.type}/${r.name}/${r.language}`,
          kind: 'resource',
          offset: r.offset,
          size: Math.min(r.size, Math.max(0, source.length - r.offset)),
          details: `${r.type} ${r.name} lang ${r.language} (${safeType}_${safeName}).bin`,
        });
      }
    }
    report.tables.push({ title: `Resources (${resLeaves.length})`, columns: ['Type', 'Name', 'Language', 'RVA', 'Size', 'Offset', 'Codepage', 'Preview'], rows });
    report.summary.push({ name: 'Resources', value: `${resLeaves.length} leaf resource(s)` });
    const manifest = resLeaves.find((r) => r.type === 'manifest');
    if (manifest?.offset !== undefined) {
      const m = await readAt(source, manifest.offset, Math.min(manifest.size, 4096));
      const text = new TextDecoder('utf-8', { fatal: false }).decode(m).replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
      if (text) report.notes.push(`Manifest: ${text.slice(0, 260)}`);
    }
    if (resLeaves.some((r) => r.type === 'icon' || r.type === 'group-icon')) report.notes.push('Icon resources are present; extract the resource bytes from Containers or Info -> Sections.');
    if (resLeaves.some((r) => r.type === 'version')) report.notes.push('Version resource present (VS_VERSIONINFO).');
  }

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
  if (certDir && certDir.rva) {
    report.summary.push({ name: 'Certificate table', value: `file offset ${hex(certDir.rva, 8)}, ${certDir.size} bytes`, offset: certDir.rva, length: certDir.size });
    const certRows: InfoTable['rows'] = [];
    let at = certDir.rva;
    const end = Math.min(source.length, certDir.rva + certDir.size);
    let index = 0;
    while (at + 8 <= end && index < 64) {
      const h = await readAt(source, at, 8);
      if (h.length < 8) break;
      const len = u32(h, 0, true);
      const rev = u16(h, 4, true);
      const ctype = u16(h, 6, true);
      if (len < 8 || at + len > end) {
        report.notes.push(`Certificate ${index + 1} has an invalid length (${len}).`);
        break;
      }
      const body = await readAt(source, at + 8, Math.min(len - 8, 1024 * 1024));
      const der = derSummary(body);
      const typeName = ctype === 1 ? 'X.509' : ctype === 2 ? 'PKCS#7 signed data' : ctype === 3 ? 'reserved' : ctype === 4 ? 'TS stack' : `type ${ctype}`;
      const text = `OIDs: ${der.oids.slice(0, 14).join(', ') || '(none)'}${der.texts.length ? ` | text: ${der.texts.slice(0, 8).join(' / ')}` : ''}${der.times.length ? ` | time: ${der.times.slice(0, 3).join(', ')}` : ''}`;
      certRows.push({ cells: [`#${index + 1}`, hex(at, 8), String(len), `${rev}.0`, typeName, text.slice(0, 220)], offset: at, length: len });
      report.sections.push({ name: `certificate #${index + 1} (${typeName})`, kind: 'certificate', offset: at, size: Math.min(len, Math.max(0, source.length - at)), details: `${typeName} ${len} bytes` });
      report.notes.push(`Certificate #${index + 1}: ${typeName}, ${len} bytes; ${der.oids.slice(0, 4).join(', ') || 'no OIDs decoded'}${der.texts.length ? `; ${der.texts.slice(0, 2).join(' / ')}` : ''}`);
      at += (len + 7) & ~7;
      index++;
    }
    if (certRows.length) report.tables.push({ title: `Certificates (${certRows.length})`, columns: ['#', 'Offset', 'Length', 'Revision', 'Type', 'DER summary'], rows: certRows });
  }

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
        if (net.entries?.length) report.entries = [...(report.entries ?? []), ...net.entries];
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
