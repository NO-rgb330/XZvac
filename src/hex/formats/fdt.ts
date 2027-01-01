/** Flattened Device Tree (DTB/FDT) parser: header, node tree and properties. */
import type { ByteSource } from '../source';
import { MAX_PARSE_ROWS, baseReport, cstr, hex, readAt, u32, u64, type BinaryReport, type InfoEntry, type InfoTable } from './core';

const FDT_MAGIC = 0xd00dfeed;
const FDT_BEGIN_NODE = 1;
const FDT_END_NODE = 2;
const FDT_PROP = 3;
const FDT_NOP = 4;
const FDT_END = 9;

function str(b: Uint8Array, at: number): string {
  if (at < 0 || at >= b.length) return '';
  let end = at;
  while (end < b.length && b[end] !== 0) end++;
  return cstr(b, at, Math.min(512, end - at + 1));
}

function propertyValue(data: Uint8Array): string {
  if (!data.length) return '(empty)';
  let allPrintable = data.length >= 2 && data[data.length - 1] === 0;
  if (allPrintable) {
    for (let i = 0; i < data.length; i++) {
      const c = data[i]!;
      if (c !== 0 && (c < 0x20 || c > 0x7e)) {
        allPrintable = false;
        break;
      }
    }
  }
  if (allPrintable) {
    const parts: string[] = [];
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] === 0) {
        if (i > start) parts.push(String.fromCharCode(...data.subarray(start, i)));
        start = i + 1;
      }
    }
    if (parts.length) return parts.join(', ').slice(0, 240);
  }
  if (data.length === 4) return `${hex(u32(data, 0, false), 8)} (${u32(data, 0, false)})`;
  if (data.length === 8) return `${u64(data, 0, false) !== undefined ? hex(u64(data, 0, false), 16) : '?'} (64-bit)`;
  const out: string[] = [];
  for (let i = 0; i < Math.min(data.length, 48); i += 4) {
    if (i + 4 <= data.length) out.push(hex(u32(data, i, false), 8));
    else out.push(data.subarray(i).toString());
  }
  return out.join(' ') + (data.length > 48 ? ` … (${data.length} bytes)` : '');
}

export async function parseFdtInfo(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length < 40) return undefined;
  const header = await readAt(source, 0, Math.min(40, source.length));
  if (header.length < 40 || u32(header, 0, false) !== FDT_MAGIC) return undefined;
  const totalsize = u32(header, 4, false);
  const offStruct = u32(header, 8, false);
  const offStrings = u32(header, 12, false);
  const offReserve = u32(header, 16, false);
  const version = u32(header, 20, false);
  const lastComp = u32(header, 24, false);
  const bootCpu = u32(header, 28, false);
  const sizeStrings = u32(header, 32, false);
  const sizeStruct = u32(header, 36, false);
  const report = baseReport('FDT', 'Flattened Device Tree');
  report.endian = 'big';
  report.summary.push(
    { name: 'Total size', value: `${totalsize.toLocaleString('en-US')} bytes` },
    { name: 'Version', value: `${version} (last compatible ${lastComp})` },
    { name: 'Boot CPU', value: String(bootCpu) },
    { name: 'Structure block', value: `${offStruct} + ${sizeStruct} bytes`, offset: offStruct, length: sizeStruct },
    { name: 'Strings block', value: `${offStrings} + ${sizeStrings} bytes`, offset: offStrings, length: sizeStrings },
    { name: 'Memory reserve map', value: `offset ${offReserve}` },
  );
  if (totalsize < 40 || totalsize > source.length) report.notes.push(`Header claims ${totalsize} bytes; file has ${source.length}.`);
  if (offStruct + sizeStruct > source.length || offStrings + sizeStrings > source.length) {
    report.notes.push('Structure or strings block lies outside the file.');
    return report;
  }
  const strings = await readAt(source, offStrings, Math.min(sizeStrings, 4 * 1024 * 1024));
  const struct = await readAt(source, offStruct, Math.min(sizeStruct, 16 * 1024 * 1024));
  const entries: InfoEntry[] = [];
  const propRows: InfoTable['rows'] = [];
  const pathStack: string[] = [];
  let p = 0;
  let truncated = false;
  let nodeCount = 0;
  let propCount = 0;
  while (p + 4 <= struct.length && entries.length < MAX_PARSE_ROWS) {
    const token = u32(struct, p, false);
    if (token === FDT_BEGIN_NODE) {
      const nameAt = p + 4;
      let end = nameAt;
      while (end < struct.length && struct[end] !== 0) end++;
      if (end >= struct.length) {
        truncated = true;
        break;
      }
      const name = cstr(struct, nameAt, Math.min(256, end - nameAt + 1)) || '/';
      p = (end + 1 + 3) & ~3;
      const parent = pathStack[pathStack.length - 1] ?? '';
      const path = parent === '' ? (name === '/' ? '/' : `/${name}`) : `${parent === '/' ? '' : parent}/${name}`;
      pathStack.push(path);
      nodeCount++;
      entries.push({ path, kind: 'node', offset: offStruct + p - 4, size: 0, details: `depth ${pathStack.length - 1}`, depth: Math.max(0, pathStack.length - 2) });
    } else if (token === FDT_END_NODE) {
      p += 4;
      pathStack.pop();
    } else if (token === FDT_PROP) {
      if (p + 12 > struct.length) {
        truncated = true;
        break;
      }
      const len = u32(struct, p + 4, false);
      const nameOff = u32(struct, p + 8, false);
      const dataAt = p + 12;
      if (dataAt + len > struct.length) {
        truncated = true;
        break;
      }
      const name = str(strings, nameOff) || `prop@${nameOff}`;
      const data = struct.subarray(dataAt, dataAt + len);
      const value = propertyValue(data);
      const current = pathStack[pathStack.length - 1] ?? '/';
      propCount++;
      entries.push({ path: `${current}:${name}`, kind: 'property', offset: offStruct + dataAt, size: len, details: value, depth: pathStack.length - 1 });
      if (propRows.length < MAX_PARSE_ROWS) propRows.push({ cells: [current, name, String(len), value], offset: offStruct + dataAt, length: len });
      p = (dataAt + len + 3) & ~3;
    } else if (token === FDT_NOP) {
      p += 4;
    } else if (token === FDT_END) {
      break;
    } else {
      truncated = true;
      break;
    }
  }
  if (truncated) report.notes.push('FDT structure block ended early or had an unknown token.');
  report.sections.push({ name: 'structure block', kind: 'fdt-struct', offset: offStruct, size: Math.min(sizeStruct, struct.length) });
  report.sections.push({ name: 'strings block', kind: 'fdt-strings', offset: offStrings, size: Math.min(sizeStrings, strings.length) });
  report.summary.push({ name: 'Nodes', value: String(nodeCount) }, { name: 'Properties', value: String(propCount) });
  report.entries = entries;
  if (propRows.length) report.tables.push({ title: `Properties (${propCount})`, columns: ['Node', 'Property', 'Length', 'Value'], rows: propRows });
  return report;
}
