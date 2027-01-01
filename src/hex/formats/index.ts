/** Detects and parses structured binary formats for the Hex Info tab. */
import type { ByteSource } from '../source';
import type { BinaryReport } from './core';
import { readAt } from './core';
import { parseElfInfo } from './elf';
import { parsePeInfo } from './pe';
import { parseMachOInfo } from './macho';
import { parseDexInfo, parseJavaClassInfo, parseWasmInfo } from './packs';
import { parseFdtInfo } from './fdt';
import { parsePartitionsInfo } from './partitions';
import { parseTextImage, textImageReport } from './intelhex';

export type { BinaryReport, InfoField, InfoSection, InfoTable, InfoEntry } from './core';
export type { MemorySegment } from './intelhex';

function looksLikeFatMachO(head: Uint8Array): boolean {
  if (head.length < 8) return false;
  const magic = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, false);
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return false;
  const count = new DataView(head.buffer, head.byteOffset + 4, 4).getUint32(0, false);
  // Java class files use the next 4 bytes for minor/major (major >= 45); fat Mach-O uses a small slice count.
  return count > 0 && count <= 32;
}

function scanStrings(hay: Uint8Array, needles: string[]): string[] {
  const out: string[] = [];
  if (!hay.length) return out;
  let text = '';
  for (let i = 0; i < Math.min(hay.length, 65536); i++) {
    const c = hay[i]!;
    text += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '\0';
  }
  for (const n of needles) if (text.includes(n)) out.push(n);
  return out;
}

function entropyOf(bytes: Uint8Array): number {
  if (!bytes.length) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) counts[bytes[i]!]!++;
  let h = 0;
  const total = bytes.length;
  for (const c of counts) {
    if (!c) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return h;
}

async function addHints(report: BinaryReport, source: ByteSource, head: Uint8Array): Promise<void> {
  const hints: string[] = [...(report.hints ?? [])];
  const lower = report.format.toLowerCase();
  if (lower.includes('pe') || lower.includes('elf') || lower.includes('mach')) {
    // Inspect the first 64 KB and each section up to 256 KB for packer/toolchain markers.
    const sample = await readAt(source, 0, Math.min(source.length, 65536));
    const markers = scanStrings(sample, [
      'UPX!', 'UPX0', 'UPX1', 'UPX2', '.aspack', '.adata', 'MPRESS', 'PECompact', 'Themida', '.vmp0', '.vmp1',
      '.enigma', 'Go build ID', 'go1.', 'rustc', '.rustc', 'GCC:', 'clang version', 'Microsoft Visual C++', 'MSVC',
      'PyInstaller', '.pyi', 'AutoIt', 'Electron', '.NET', 'BSJB',
    ]);
    for (const m of markers) if (!hints.some((h) => h.includes(m))) hints.push(`marker: ${m}`);
    for (const sec of report.sections) {
      if (sec.kind !== 'section' || sec.size < 64 || sec.size > 512 * 1024) continue;
      const name = sec.name.toLowerCase();
      if (name.includes('upx') || name.includes('aspack') || name.includes('mpress') || name.includes('vmp') || name.includes('enigma')) {
        hints.push(`packer-like section name ${sec.name}`);
      }
    }
    // Entropy of executable/code-like and packed-name sections.
    for (const sec of report.sections) {
      if (sec.kind !== 'section' || sec.size < 256 || sec.size > 512 * 1024) continue;
      const name = sec.name.toLowerCase();
      if (/(text|code|upx|pack|vmp|adata|rsrc|data)/.test(name)) {
        const bytes = await readAt(source, sec.offset, Math.min(sec.size, 128 * 1024));
        const h = entropyOf(bytes);
        if (h >= 7.2 && bytes.length > 1024) hints.push(`section ${sec.name} entropy ${h.toFixed(2)} bits/byte (compressed/encrypted or packed)`);
      }
    }
    if (lower.includes('pe')) {
      const sections = report.sections.filter((s) => s.kind === 'section');
      if (sections.length === 0) hints.push('no sections parsed');
      for (const s of sections) if (s.name === '.rsrc') hints.push('resources present');
      if (report.tables.some((t) => t.title.startsWith('Imports') && t.rows.length === 0)) hints.push('no imported symbols');
      if (report.tables.some((t) => t.title.startsWith('Exports') && t.rows.length > 0)) hints.push('DLL-style export table present');
    }
    if (lower.includes('elf')) {
      if (report.tables.some((t) => t.title.startsWith('Imports') && t.rows.length)) hints.push('dynamic imports present');
      if (report.notes.some((n) => n.includes('debug'))) hints.push('debug info present');
    }
  }
  if (lower.includes('fdt')) hints.push('device tree image (embedded firmware)');
  if (report.format === 'Partition table' || report.format === 'GPT') hints.push('disk/firmware image partition table');
  report.hints = [...new Set(hints)];
  void head;
}

export async function inspectBinary(source: ByteSource): Promise<BinaryReport | undefined> {
  if (source.length === 0) return undefined;
  const head = await readAt(source, 0, Math.min(source.length, 4096));
  let report: BinaryReport | undefined;
  try {
    if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) report = await parseElfInfo(source);
    else if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) report = await parsePeInfo(source);
    else if (head.length >= 4) {
      const be = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, false);
      if (be === 0xfeedface || be === 0xfeedfacf || be === 0xcefaedfe || be === 0xcffaedfe || ((be === 0xcafebabe || be === 0xcafebabf) && looksLikeFatMachO(head))) {
        report = await parseMachOInfo(source);
      } else if (be === 0xcafebabe) report = await parseJavaClassInfo(source);
      else if (head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d) report = await parseWasmInfo(source);
      else if (head[0] === 0x64 && head[1] === 0x65 && head[2] === 0x78 && head[3] === 0x0a) report = await parseDexInfo(source);
      else if (be === 0xd00dfeed) report = await parseFdtInfo(source);
    }
    if (!report) {
      const img = await parseTextImage(source);
      if (img) report = textImageReport(img);
    }
    if (!report) report = await parsePartitionsInfo(source);
  } catch (e) {
    return {
      format: 'Error', title: 'Parse error', summary: [], sections: [], tables: [], notes: [`The structure parser failed: ${(e as Error)?.message ?? String(e)}`],
    };
  }
  if (report) await addHints(report, source, head);
  return report;
}

export * from './fdt';
export * from './intelhex';
export * from './partitions';
export { parseElfInfo } from './elf';
export { parsePeInfo } from './pe';
export { parseMachOInfo } from './macho';
export { parseDexInfo, parseJavaClassInfo, parseWasmInfo } from './packs';
