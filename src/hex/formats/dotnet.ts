/** Optional bounded .NET (CLI) metadata reader: CLR header, BSJB root, streams and common tables. */
import type { ByteSource } from '../source';
import { hex, u16, u32, u64, type InfoEntry, type InfoField, type InfoSection, type InfoTable } from './core';
import { readAt } from './core';

export interface DotNetSection {
  name: string;
  vaddr: number;
  vsize: number;
  rawPtr: number;
  rawSize: number;
}

export interface DotNetResult {
  format: string;
  summary: InfoField[];
  sections: InfoSection[];
  tables: InfoTable[];
  entries?: InfoEntry[];
  notes: string[];
  entryToken?: number;
  entryRva?: number;
  metadataOffset?: number;
  metadataSize?: number;
}

const MAX_METADATA = 16 * 1024 * 1024;
const MAX_TYPES = 600;
const MAX_METHODS = 1200;
const MAX_REFS = 300;
const MAX_RESOURCES = 300;

const COR_FLAGS: Array<[number, string]> = [
  [0x0001, 'ILONLY'], [0x0002, '32BITREQUIRED'], [0x0004, 'IL_LIBRARY'],
  [0x0008, 'STRONGNAMESIGNED'], [0x0010, 'NATIVE_ENTRYPOINT'], [0x10000, 'TRACKDEBUGDATA'],
];

function rvaToOff(sections: readonly DotNetSection[], rva: number): number | undefined {
  for (const s of sections) {
    const span = Math.max(s.vsize, s.rawSize);
    if (rva >= s.vaddr && rva < s.vaddr + span) {
      const delta = rva - s.vaddr;
      return delta < s.rawSize ? s.rawPtr + delta : undefined;
    }
  }
  return undefined;
}

function flagsText(value: number, defs: Array<[number, string]>): string {
  const names: string[] = [];
  for (const [bit, name] of defs) if (value & bit) names.push(name);
  return names.length ? names.join(' | ') : '0';
}

function readCompressed(data: Uint8Array, at: number): { value: number; next: number } | undefined {
  if (at < 0 || at >= data.length) return undefined;
  const b0 = data[at]!;
  if ((b0 & 0x80) === 0) return { value: b0, next: at + 1 };
  if ((b0 & 0xc0) === 0x80) {
    if (at + 2 > data.length) return undefined;
    return { value: ((b0 & 0x3f) << 8) | data[at + 1]!, next: at + 2 };
  }
  if ((b0 & 0xe0) === 0xc0) {
    if (at + 4 > data.length) return undefined;
    return {
      value: (((b0 & 0x1f) << 24) | (data[at + 1]! << 16) | (data[at + 2]! << 8) | data[at + 3]!) >>> 0,
      next: at + 4,
    };
  }
  return undefined;
}

function readCString(heap: Uint8Array, index: number): string {
  if (index <= 0 || index >= heap.length) return '';
  let end = index;
  while (end < heap.length && heap[end] !== 0 && end - index < 512) end++;
  const body = heap.subarray(index, Math.min(end, heap.length));
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    out += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return out;
}

function readBlob(heap: Uint8Array, index: number): Uint8Array {
  if (index <= 0 || index >= heap.length) return new Uint8Array(0);
  const len = readCompressed(heap, index);
  if (!len) return new Uint8Array(0);
  return heap.subarray(len.next, Math.min(heap.length, len.next + len.value));
}

function guidAt(heap: Uint8Array, index: number): string {
  if (index <= 0) return '';
  const at = (index - 1) * 16;
  if (at < 0 || at + 16 > heap.length) return '';
  const d = heap.subarray(at, at + 16);
  const part = (start: number, len: number): string => {
    let out = '';
    for (let i = 0; i < len; i++) out += d[start + i]!.toString(16).padStart(2, '0');
    return out;
  };
  return `${part(3, 1)}${part(2, 1)}${part(1, 1)}${part(0, 1)}-${part(5, 1)}${part(4, 1)}-${part(7, 1)}${part(6, 1)}-${part(8, 1)}${part(9, 1)}-${part(10, 6)}`;
}

function blobHex(bytes: Uint8Array, max = 48): string {
  if (!bytes.length) return '(empty)';
  const n = Math.min(bytes.length, max);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) parts.push(bytes[i]!.toString(16).toUpperCase().padStart(2, '0'));
  return parts.join(' ') + (bytes.length > max ? ` ... (${bytes.length} bytes)` : '');
}

export async function parseDotNetMetadata(
  source: ByteSource,
  sections: readonly DotNetSection[],
  clrRva: number,
  clrSize: number,
  imageBase: number,
): Promise<DotNetResult | undefined> {
  const clrOff = rvaToOff(sections, clrRva);
  if (clrOff === undefined) return undefined;
  const clr = await readAt(source, clrOff, Math.min(256, Math.max(72, clrSize)));
  if (clr.length < 72) return undefined;
  const cb = u32(clr, 0, true);
  const runtime = `${u16(clr, 4, true)}.${u16(clr, 6, true)}`;
  const metaRva = u32(clr, 8, true);
  const metaSize = u32(clr, 12, true);
  const clrFlags = u32(clr, 16, true);
  const entryToken = u32(clr, 20, true);
  const resourcesRva = u32(clr, 24, true);
  const resourcesSize = u32(clr, 28, true);
  const strongRva = u32(clr, 32, true);
  const strongSize = u32(clr, 36, true);
  const metaOff = rvaToOff(sections, metaRva);
  const summary: InfoField[] = [
    { name: 'CLR header', value: `${cb} bytes at file ${hex(clrOff)}` },
    { name: 'Runtime version', value: runtime },
    { name: 'CLR flags', value: `${flagsText(clrFlags, COR_FLAGS)} (${hex(clrFlags, 8)})` },
    { name: 'Metadata RVA', value: `${hex(metaRva)} size ${metaSize}` },
  ];
  if (entryToken) summary.push({ name: 'EntryPoint token', value: hex(entryToken, 8) });
  if (resourcesRva && resourcesSize) summary.push({ name: 'Managed resources', value: `${hex(resourcesRva)} size ${resourcesSize}` });
  if (strongRva && strongSize) summary.push({ name: 'Strong-name signature', value: `${hex(strongRva)} size ${strongSize}` });

  const notes: string[] = [];
  const tables: InfoTable[] = [];
  const outSections: InfoSection[] = [];
  if (metaOff === undefined || metaSize < 16) {
    notes.push('.NET metadata directory is present but the metadata RVA is not mapped to a raw section.');
    return { format: 'PE / .NET', summary, sections: outSections, tables, notes, entryToken };
  }
  const meta = await readAt(source, metaOff, Math.min(metaSize, MAX_METADATA));
  if (meta.length < 20 || meta[0] !== 0x42 || meta[1] !== 0x53 || meta[2] !== 0x4a || meta[3] !== 0x42) {
    notes.push('.NET metadata signature BSJB was not found at the CLR metadata RVA.');
    return { format: 'PE / .NET', summary, sections: outSections, tables, notes, entryToken };
  }
  const metaMajor = u16(meta, 4, true);
  const metaMinor = u16(meta, 6, true);
  const versionLen = u32(meta, 12, true);
  if (versionLen > 255 || 16 + versionLen > meta.length) {
    notes.push('.NET metadata version string length is invalid.');
    return { format: 'PE / .NET', summary, sections: outSections, tables, notes, entryToken };
  }
  let version = '';
  for (let i = 0; i < versionLen; i++) {
    const c = meta[16 + i]!;
    if (c === 0) break;
    version += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  let p = 16 + versionLen;
  if (p + 4 > meta.length) {
    notes.push('.NET metadata header is truncated.');
    return { format: 'PE / .NET', summary, sections: outSections, tables, notes, entryToken };
  }
  const streamCount = u16(meta, p + 2, true);
  p += 4;
  if (streamCount > 32) {
    notes.push(`.NET metadata declares an unusual stream count (${streamCount}); stream parsing skipped.`);
    return { format: 'PE / .NET', summary, sections: outSections, tables, notes, entryToken };
  }
  outSections.push({ name: '.NET metadata', kind: 'metadata', offset: metaOff, size: Math.min(metaSize, meta.length), details: `CLI metadata v${version.trim() || '?'}` });
  summary.push(
    { name: 'Metadata version', value: version.trim() || '?' },
    { name: 'Metadata root', value: `BSJB v${metaMajor}.${metaMinor}` },
    { name: 'Metadata file offset', value: hex(metaOff), offset: metaOff, length: Math.min(metaSize, meta.length) },
    { name: 'Streams', value: String(streamCount) },
  );

  interface StreamInfo { name: string; offset: number; size: number; data: Uint8Array; }
  const streams: StreamInfo[] = [];
  const streamRows: InfoTable['rows'] = [];
  for (let i = 0; i < streamCount; i++) {
    if (p + 8 > meta.length) break;
    const off = u32(meta, p, true);
    const size = u32(meta, p + 4, true);
    p += 8;
    let name = '';
    while (p < meta.length && meta[p] !== 0 && name.length < 32) {
      const c = meta[p++]!;
      name += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
    }
    while (p < meta.length && meta[p] !== 0) p++;
    if (p < meta.length) p++;
    while (p % 4 !== 0 && p < meta.length) p++;
    const start = Math.min(meta.length, off);
    const end = Math.min(meta.length, off + Math.min(size, MAX_METADATA));
    const data = start <= end ? meta.subarray(start, end) : new Uint8Array(0);
    streams.push({ name, offset: off, size, data });
    streamRows.push({ cells: [name || '?', hex(off, 4), String(size), String(end - start)], offset: metaOff + start, length: Math.max(0, end - start) });
  }
  if (streamRows.length) tables.push({ title: `.NET metadata streams (${streamRows.length})`, columns: ['Stream', 'Offset', 'Size', 'Read'], rows: streamRows });

  const stream = (name: string): StreamInfo | undefined => streams.find((s) => s.name === name);
  const tableStream = stream('#~') ?? stream('#-');
  const strHeap = stream('#Strings')?.data ?? new Uint8Array(0);
  const blobHeap = stream('#Blob')?.data ?? new Uint8Array(0);
  const guidHeap = stream('#GUID')?.data ?? new Uint8Array(0);

  const dotnet: DotNetResult = { format: 'PE / .NET', summary, sections: outSections, tables, notes, entryToken };

  if (!tableStream || tableStream.data.length < 24) {
    notes.push('No #~ or #- metadata table stream was found; only streams and header were decoded.');
    return dotnet;
  }
  const ts = tableStream.data;
  const heapSizes = ts[6]!;
  const valid = u64(ts, 8, true) ?? 0;
  if (valid === 0) {
    notes.push('Metadata table stream declares no tables.');
    return dotnet;
  }
  const stringSize = heapSizes & 0x01 ? 4 : 2;
  const guidSize = heapSizes & 0x02 ? 4 : 2;
  const blobSize = heapSizes & 0x04 ? 4 : 2;
  const rowCounts: number[] = new Array(64).fill(0);
  let at = 24;
  for (let t = 0; t < 64; t++) {
    if ((BigInt(valid) & (1n << BigInt(t))) === 0n) continue;
    if (at + 4 > ts.length) {
      notes.push('Metadata table row counts are truncated.');
      return dotnet;
    }
    rowCounts[t] = u32(ts, at, true);
    at += 4;
  }
  const idx = (table: number): number => (rowCounts[table]! < 65536 ? 2 : 4);
  const coded = (bits: number, targets: number[]): number => {
    let max = 0;
    for (const t of targets) if (rowCounts[t]! > max) max = rowCounts[t]!;
    return max < (1 << (16 - bits)) ? 2 : 4;
  };
  const ctor = () => coded(2, [2, 1, 27]);
  const resolution = () => coded(2, [0, 26, 35, 1]);
  const hasConstant = () => coded(2, [4, 8, 23]);
  const hasCustomAttr = () => coded(5, [6, 4, 1, 2, 8, 9, 10, 0, 14, 23, 20, 17, 26, 27, 32, 35, 38, 39, 40, 42, 44, 43]);
  const hasFieldMarshal = () => coded(1, [4, 8]);
  const hasDeclSecurity = () => coded(2, [2, 6, 32]);
  const memberRefParent = () => coded(3, [2, 1, 26, 6, 27]);
  const hasSemantics = () => coded(1, [20, 23]);
  const methodDefOrRef = () => coded(1, [6, 10]);
  const memberForwarded = () => coded(1, [4, 6]);
  const implementation = () => coded(2, [38, 35, 39]);
  const customAttrType = () => coded(3, [6, 10]);
  const typeOrMethodDef = () => coded(1, [2, 6]);
  const idx2 = () => idx(2);
  const mdp = () => idx(6);
  const idx4 = () => idx(4);
  const idx6 = () => idx(6);
  const idx8 = () => idx(8);
  const idx20 = () => idx(20);
  const idx23 = () => idx(23);
  const idx26 = () => idx(26);
  const idx35 = () => idx(35);
  const idx42 = () => idx(42);
  const s = stringSize;
  const g = guidSize;
  const b = blobSize;

  // Row sizes per ECMA-335 table schema (tables 0..44).
  const sizes: number[] = new Array(64).fill(0);
  sizes[0] = 2 + s + 3 * g;
  sizes[1] = resolution() + 2 * s;
  sizes[2] = 4 + 2 * s + ctor() + idx4() + mdp();
  sizes[3] = idx4();
  sizes[4] = 2 + s + b;
  sizes[5] = mdp();
  sizes[6] = 8 + s + b + idx8();
  sizes[7] = idx8();
  sizes[8] = 4 + s;
  sizes[9] = idx2() + ctor();
  sizes[10] = memberRefParent() + s + b;
  sizes[11] = 2 + hasConstant() + b;
  sizes[12] = hasCustomAttr() + customAttrType() + b;
  sizes[13] = hasFieldMarshal() + b;
  sizes[14] = 2 + hasDeclSecurity() + b;
  sizes[15] = 8;
  sizes[16] = 8;
  sizes[17] = b;
  sizes[18] = idx2() + idx20();
  sizes[19] = idx20();
  sizes[20] = 2 + s + ctor();
  sizes[21] = idx2() + idx23();
  sizes[22] = idx23();
  sizes[23] = 2 + s + b;
  sizes[24] = 2 + idx6() + hasSemantics();
  sizes[25] = idx2() + 2 * methodDefOrRef();
  sizes[26] = s;
  sizes[27] = b;
  sizes[28] = 2 + memberForwarded() + s + idx26();
  sizes[29] = 4 + idx4();
  sizes[30] = 8;
  sizes[31] = 4;
  sizes[32] = 16 + b + 2 * s;
  sizes[33] = 4;
  sizes[34] = 12;
  sizes[35] = 12 + 2 * b + 2 * s;
  sizes[36] = 4 + idx35();
  sizes[37] = 12 + idx35();
  sizes[38] = 4 + s + b;
  sizes[39] = 8 + 2 * s + implementation();
  sizes[40] = 8 + s + implementation();
  sizes[41] = 2 * idx2();
  sizes[42] = 4 + typeOrMethodDef() + s;
  sizes[43] = methodDefOrRef() + b;
  sizes[44] = idx42() + ctor();
  for (let t = 45; t < 64; t++) sizes[t] = 0;

  const tableOffsets: number[] = new Array(64).fill(-1);
  let tableAt = at;
  for (let t = 0; t < 64; t++) {
    if (!rowCounts[t]) continue;
    tableOffsets[t] = tableAt;
    const rowSize = sizes[t]!;
    if (rowSize <= 0) {
      notes.push(`Table ${t} (${rowCounts[t]} rows) is outside the supported metadata range; later tables were not decoded.`);
      break;
    }
    const total = rowSize * rowCounts[t]!;
    if (!Number.isSafeInteger(total) || total < 0 || tableAt + total > ts.length) {
      notes.push(`Metadata table ${t} extends past the end of the stream; later tables were not decoded.`);
      break;
    }
    tableAt += total;
  }
  const rowReader = (t: number): { data: Uint8Array; size: number; row: (i: number) => DataView } | undefined => {
    const off = tableOffsets[t] ?? -1;
    const size = sizes[t]!;
    const count = rowCounts[t]!;
    if (off < 0 || size <= 0 || count === 0) return undefined;
    const data = ts.subarray(off, Math.min(ts.length, off + size * Math.min(count, 65536)));
    return {
      data,
      size,
      row: (i: number) => new DataView(ts.buffer, ts.byteOffset + off + i * size, size),
    };
  };
  const readIdx = (v: DataView, pos: number, size: number): number => (size === 2 ? v.getUint16(pos, true) : v.getUint32(pos, true));
  const readHeap = (v: DataView, pos: number, size: number): number => readIdx(v, pos, size);
  const countsRows: InfoTable['rows'] = [];
  for (let t = 0; t <= 44; t++) {
    if (rowCounts[t]) countsRows.push({ cells: [String(t), hex(t, 2), String(rowCounts[t])] });
  }
  tables.push({ title: `Metadata tables (${countsRows.length} non-empty)`, columns: ['Table', 'Id', 'Rows'], rows: countsRows });

  // Assembly identity.
  const asm = rowReader(32);
  if (asm && rowCounts[32]! > 0) {
    const v = asm.row(0);
    const name = readCString(strHeap, readHeap(v, 16 + b, s));
    const culture = readCString(strHeap, readHeap(v, 16 + b + s, s));
    const hashAlg = v.getUint32(0, true);
    const major = v.getUint16(4, true);
    const minor = v.getUint16(6, true);
    const build = v.getUint16(8, true);
    const rev = v.getUint16(10, true);
    const flags = v.getUint32(12, true);
    const key = readBlob(blobHeap, readHeap(v, 16, b));
    dotnet.summary.push(
      { name: 'Assembly', value: name || '?' },
      { name: 'Assembly version', value: `${major}.${minor}.${build}.${rev}` },
      { name: 'Assembly flags', value: hex(flags, 8) },
      { name: 'Assembly hash algorithm', value: hex(hashAlg, 8) },
      { name: 'Public key', value: key.length ? blobHex(key, 24) : 'none' },
    );
    if (culture) dotnet.summary.push({ name: 'Assembly culture', value: culture });
    notes.push(`.NET assembly: ${name || '?'} ${major}.${minor}.${build}.${rev}.`);
  }

  // Module.
  const mod = rowReader(0);
  if (mod && rowCounts[0]! > 0) {
    const v = mod.row(0);
    const modName = readCString(strHeap, readHeap(v, 2, s));
    const mvid = guidAt(guidHeap, readHeap(v, 2 + s, g));
    if (modName) dotnet.summary.push({ name: 'Module', value: modName });
    if (mvid) dotnet.summary.push({ name: 'MVID', value: mvid });
  }

  // Assembly references.
  const asmRef = rowReader(35);
  if (asmRef) {
    const rows: InfoTable['rows'] = [];
    for (let i = 0; i < rowCounts[35]! && rows.length < MAX_REFS; i++) {
      const v = asmRef.row(i);
      const name = readCString(strHeap, readHeap(v, 12 + b, s));
      const major = v.getUint16(0, true);
      const minor = v.getUint16(2, true);
      const build = v.getUint16(4, true);
      const rev = v.getUint16(6, true);
      const token = readBlob(blobHeap, readHeap(v, 12, b));
      rows.push({
        cells: [name || '?', `${major}.${minor}.${build}.${rev}`, hex(v.getUint32(8, true), 8), token.length ? blobHex(token, 12) : ''],
        offset: metaOff + (tableStream.offset + tableOffsets[35]! + i * asmRef.size),
        length: asmRef.size,
      });
    }
    if (rows.length) tables.push({ title: `Assembly references (${rows.length})`, columns: ['Name', 'Version', 'Flags', 'Public key token'], rows });
  }

  // TypeRef with resolution scope.
  const tr = rowReader(1);
  const typeRefRows: InfoTable['rows'] = [];
  if (tr) {
    const rsSize = resolution();
    for (let i = 0; i < rowCounts[1]! && typeRefRows.length < MAX_TYPES; i++) {
      const v = tr.row(i);
      const scope = readIdx(v, 0, rsSize);
      const name = readCString(strHeap, readHeap(v, rsSize, s));
      const ns = readCString(strHeap, readHeap(v, rsSize + s, s));
      const scopeText = scope === 0 ? '' : `${['Module', 'ModuleRef', 'AssemblyRef', 'TypeRef'][scope & 3] ?? 'scope'} ${scope >>> 2}`;
      typeRefRows.push({ cells: [ns ? `${ns}.${name}` : name, scopeText] });
    }
  }
  if (typeRefRows.length) tables.push({ title: `Type references (${typeRefRows.length})`, columns: ['Type', 'Scope'], rows: typeRefRows });

  // TypeDefs and MethodDefs.
  const td = rowReader(2);
  const md = rowReader(6);
  const tdRows: InfoTable['rows'] = [];
  const methodRows: InfoTable['rows'] = [];
  const treeEntries: InfoEntry[] = [];
  const methodDefs: Array<{ owner: string; name: string; rva: number; offset: number; token: number; metaOffset: number }> = [];
  const tdSize = sizes[2]!;
  const tdPosName = 4;
  const tdPosNs = 4 + s;
  const tdPosExtends = 4 + 2 * s;
  const tdPosMethodList = tdPosExtends + ctor() + idx4();
  const typeNames = new Map<number, string>();
  if (td) {
    const listStart = (i: number): number => readIdx(td.row(i), tdPosMethodList, mdp());
    const totalTd = rowCounts[2]!;
    for (let i = 0; i < totalTd && i < MAX_TYPES; i++) {
      const v = td.row(i);
      const name = readCString(strHeap, readHeap(v, tdPosName, s));
      const ns = readCString(strHeap, readHeap(v, tdPosNs, s));
      const flags = v.getUint32(0, true);
      const extendsTok = readIdx(v, tdPosExtends, ctor());
      typeNames.set(i + 1, ns ? `${ns}.${name}` : name);
      const start = listStart(i);
      const end = i + 1 < totalTd ? listStart(i + 1) : rowCounts[6]! + 1;
      const mCount = Math.max(0, Math.min(end, rowCounts[6]! + 1) - start);
      const modifiers = flags & 0x7 ? ['NotPublic', 'Public', 'NestedPublic', 'NestedPrivate', 'NestedFamily', 'NestedAssembly', 'NestedFamANDAssem', 'NestedFamORAssem'][flags & 0x7]! : '';
      const owner = ns ? `${ns}.${name}` : name;
      const typeMetaOff = metaOff + (tableStream.offset + tableOffsets[2]! + i * tdSize);
      tdRows.push({
        cells: [owner, modifiers, hex(flags, 8), String(mCount)],
        offset: typeMetaOff,
        length: tdSize,
      });
      treeEntries.push({ path: owner, kind: 'node', offset: typeMetaOff, size: tdSize, details: `${modifiers || 'type'} - ${mCount} method(s)`, depth: 0 });
      if (md && mCount > 0) {
        for (let m = start; m < Math.min(end, rowCounts[6]! + 1) && methodRows.length < MAX_METHODS; m++) {
          const mv = md.row(m - 1);
          const mname = readCString(strHeap, readHeap(mv, 8, s));
          const rva = mv.getUint32(0, true);
          const mflags = mv.getUint16(6, true);
          const impl = mv.getUint16(4, true);
          const memberAccess = ['CompilerControlled', 'Private', 'FamANDAssem', 'Assembly', 'Family', 'FamORAssem', 'Public'][mflags & 0x7] ?? '?';
          const staticBit = mflags & 0x10 ? ' static' : '';
          const absBit = mflags & 0x400 ? ' abstract' : '';
          const vbit = mflags & 0x40 ? ' virtual' : '';
          const code = impl & 0x3 ? ' [native/runtime]' : '';
          const moff = rva ? rvaToOff(sections, rva) : undefined;
          const methodMetaOff = metaOff + (tableStream.offset + tableOffsets[6]! + (m - 1) * sizes[6]!);
          methodRows.push({
            cells: [`${owner}::${mname}`, hex(rva, 8), `${memberAccess}${staticBit}${vbit}${absBit}${code}`, hex(mflags, 4)],
            ...(moff !== undefined ? { offset: moff, length: 1 } : {}),
          });
          treeEntries.push({
            path: `${owner}::${mname}`,
            kind: 'symbol',
            offset: moff ?? methodMetaOff,
            size: 1,
            details: `method token 0x${(0x06000000 + m - 1).toString(16).toUpperCase().padStart(8, '0')} RVA ${hex(rva, 8)} ${memberAccess}${staticBit}${vbit}${absBit}${code}`,
            depth: 1,
          });
          if (moff !== undefined && methodDefs.length < 300) {
            methodDefs.push({ owner, name: mname, rva, offset: moff, token: 0x06000000 + m - 1, metaOffset: methodMetaOff });
          }
        }
      }
    }
  }
  if (tdRows.length) {
    tables.push({
      title: `Type definitions (${rowCounts[2]}${rowCounts[2]! > MAX_TYPES ? `, first ${MAX_TYPES}` : ''})`,
      columns: ['Type', 'Visibility', 'Flags', 'Methods'],
      rows: tdRows,
    });
  }
  if (methodRows.length) {
    tables.push({
      title: `Method definitions (${rowCounts[6]}${rowCounts[6]! > MAX_METHODS ? `, first ${MAX_METHODS}` : ''})`,
      columns: ['Method', 'RVA', 'Attributes', 'Flags'],
      rows: methodRows,
    });
  }

  // Lightweight IL disassembly for methods with a mapped RVA (decoder loaded on demand).
  const ilRows: InfoTable['rows'] = [];
  const { decodeIlMethod } = methodDefs.length ? await import('./il') : { decodeIlMethod: undefined };
  let ilMethods = 0;
  if (decodeIlMethod) for (const def of methodDefs) {
    if (ilRows.length >= 4000 || ilMethods >= 200) break;
    try {
      const il = await decodeIlMethod(source, def.offset, 160);
      if (!il?.instructions.length) continue;
      ilMethods++;
      for (const ins of il.instructions) {
        if (ilRows.length >= 4000) break;
        ilRows.push({
          cells: [`${def.owner}::${def.name}`, hex(ins.fileOffset, 8), `IL_${ins.offset.toString(16).toUpperCase().padStart(4, '0')}  ${ins.name}${ins.operand ? ` ${ins.operand}` : ''}`],
          offset: ins.fileOffset,
          length: ins.size,
        });
      }
    } catch {
      /* malformed method body: skip */
    }
  }
  if (ilRows.length) {
    tables.push({ title: `IL disassembly (${ilRows.length} instructions from ${ilMethods} method(s))`, columns: ['Method', 'File offset', 'IL'], rows: ilRows });
    notes.push(`Decoded IL for ${ilMethods} method(s) (first ${ilRows.length} instructions shown).`);
  }
  if (treeEntries.length) dotnet.entries = treeEntries;

  // Manifest resources.
  const res = rowReader(40);
  if (res) {
    const implSize = implementation();
    const rows: InfoTable['rows'] = [];
    const resBase = resourcesRva ? rvaToOff(sections, resourcesRva) : undefined;
    for (let i = 0; i < rowCounts[40]! && rows.length < MAX_RESOURCES; i++) {
      const v = res.row(i);
      const roff = v.getUint32(0, true);
      const rflags = v.getUint32(4, true);
      const name = readCString(strHeap, readHeap(v, 8, s));
      const impl = readIdx(v, 8 + s, implSize);
      const fileOff = impl === 0 && resBase !== undefined ? resBase + roff : undefined;
      rows.push({
        cells: [name || '?', hex(roff, 8), hex(rflags, 8), impl ? `implementation ${impl >>> 2} (${impl & 3})` : 'embedded', fileOff !== undefined ? hex(fileOff) : ''],
        ...(fileOff !== undefined ? { offset: fileOff } : {}),
      });
    }
    if (rows.length) tables.push({ title: `Manifest resources (${rows.length})`, columns: ['Name', 'Offset', 'Flags', 'Kind', 'File offset'], rows });
  }

  // Resolve entry point token text.
  if (entryToken) {
    if ((entryToken >>> 24) === 0x06) {
      const row = (entryToken & 0xffffff) - 1;
      if (md && row >= 0 && row < rowCounts[6]!) {
        const mv = md.row(row);
        const rva = mv.getUint32(0, true);
        dotnet.entryRva = rva;
        const name = readCString(strHeap, readHeap(mv, 8, s));
        let owner = '';
        if (td) {
          let best = -1;
          for (let i = 0; i < rowCounts[2]!; i++) {
            const start = readIdx(td.row(i), tdPosMethodList, mdp());
            if (start <= row + 1) best = i;
            else break;
          }
          if (best >= 0) owner = typeNames.get(best + 1) ?? '';
        }
        if (owner) notes.push(`Managed entry point: ${owner}::${name} (token ${hex(entryToken, 8)}, RVA ${hex(rva)}).`);
        else notes.push(`Managed entry point token ${hex(entryToken, 8)} resolves to method ${name || '?'} at RVA ${hex(rva)}.`);
      }
    } else {
      notes.push(`EntryPoint token ${hex(entryToken, 8)} points to metadata table 0x${(entryToken >>> 24).toString(16).toUpperCase()}.`);
    }
  }
  if (dotnet.entryRva) {
    const off = rvaToOff(sections, dotnet.entryRva);
    if (off !== undefined) {
      dotnet.summary.push({ name: 'Managed entry RVA', value: hex(dotnet.entryRva, 8), offset: off });
      dotnet.sections.push({ name: '.NET entry', kind: 'code', offset: off, size: Math.min(64, Math.max(0, source.length - off)), details: `RVA ${hex(dotnet.entryRva)}` });
    }
  }
  dotnet.metadataOffset = metaOff;
  dotnet.metadataSize = metaSize;
  return dotnet;
}
