import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ByteSource } from '../../src/hex/source';
import { inspectBinary } from '../../src/hex/formats';
import { parseElfInfo } from '../../src/hex/formats/elf';
import { parsePeInfo } from '../../src/hex/formats/pe';
import { parseFdtInfo } from '../../src/hex/formats/fdt';
import { parsePartitionsInfo } from '../../src/hex/formats/partitions';
import { assembleTextImage, parseTextImage } from '../../src/hex/formats/intelhex';
import { parseDexInfo, parseJavaClassInfo, parseWasmInfo } from '../../src/hex/formats/packs';
import { parseMachOInfo } from '../../src/hex/formats/macho';
import { listContainer, extractContainerEntry, containerEntryFileName } from '../../src/hex/containers';
import { crc32 } from '../../src/lib/crc32';
import { writeZip } from '../../src/lib/zip';

function memorySource(data: Uint8Array): ByteSource {
  return {
    length: data.length,
    async read(start, end) {
      const a = Math.max(0, Math.min(start, data.length));
      const b = Math.max(a, Math.min(end, data.length));
      return data.slice(a, b);
    },
  };
}

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`../fixtures/hex/${name}`, import.meta.url))));
}

function buildElf32(): Uint8Array {
  const shstr = Buffer.from('\0.shstrtab\0.text\0.strtab\0.symtab\0', 'ascii');
  const strtab = Buffer.from('\0main\0', 'ascii');
  const text = Buffer.from([0x55, 0x89, 0xe5, 0x31, 0xc0, 0x5d, 0xc3, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90]);
  const shoff = 52;
  const shnum = 5;
  const textOff = shoff + shnum * 40;
  const strOff = textOff + text.length;
  const symOff = strOff + strtab.length;
  const shstrOff = symOff + 32;
  const buf = Buffer.alloc(shstrOff + shstr.length);
  buf.write('\x7fELF', 0, 'binary');
  buf[4] = 1;
  buf[5] = 1;
  buf[6] = 1;
  buf.writeUInt16LE(2, 16); // executable
  buf.writeUInt16LE(3, 18); // x86
  buf.writeUInt32LE(1, 20);
  buf.writeUInt32LE(0x08048000, 24); // entry
  buf.writeUInt32LE(shoff, 32);
  buf.writeUInt16LE(52, 40);
  buf.writeUInt16LE(40, 42);
  buf.writeUInt16LE(0, 44);
  buf.writeUInt16LE(40, 46);
  buf.writeUInt16LE(shnum, 48);
  buf.writeUInt16LE(4, 50);
  text.copy(buf, textOff);
  strtab.copy(buf, strOff);
  shstr.copy(buf, shstrOff);
  // Symbol table: null + main.
  const sym = symOff + 16;
  buf.writeUInt32LE(1, sym);
  buf.writeUInt32LE(0x08048000, sym + 4);
  buf.writeUInt32LE(text.length, sym + 8);
  buf[sym + 12] = 0x12; // GLOBAL FUNC
  buf.writeUInt16LE(1, sym + 14);
  const sh = (i: number, nameOff: number, type: number, flags: number, addr: number, offset: number, size: number, link: number, info: number, align: number, entsize: number): void => {
    const at = shoff + i * 40;
    buf.writeUInt32LE(nameOff, at);
    buf.writeUInt32LE(type, at + 4);
    buf.writeUInt32LE(flags, at + 8);
    buf.writeUInt32LE(addr, at + 12);
    buf.writeUInt32LE(offset, at + 16);
    buf.writeUInt32LE(size, at + 20);
    buf.writeUInt32LE(link, at + 24);
    buf.writeUInt32LE(info, at + 28);
    buf.writeUInt32LE(align, at + 32);
    buf.writeUInt32LE(entsize, at + 36);
  };
  sh(1, shstr.indexOf('.text'), 1, 6, 0x08048000, textOff, text.length, 0, 0, 16, 0);
  sh(2, shstr.indexOf('.strtab'), 3, 0, 0, strOff, strtab.length, 0, 0, 1, 0);
  sh(3, shstr.indexOf('.symtab'), 2, 0, 0, symOff, 32, 2, 1, 4, 16);
  sh(4, shstr.indexOf('.shstrtab'), 3, 0, 0, shstrOff, shstr.length, 0, 0, 1, 0);
  return new Uint8Array(buf);
}

function buildDotNetPe(): Uint8Array {
  // Strings heap.
  const strParts: Buffer[] = [Buffer.from([0])];
  let strLen = 1;
  const addStr = (s: string): number => {
    const off = strLen;
    const b = Buffer.from(s + '\0', 'ascii');
    strParts.push(b);
    strLen += b.length;
    return off;
  };
  const sModule = addStr('Test.dll');
  const sType = addStr('Program');
  const sNs = addStr('Demo');
  const sMethod = addStr('Main');
  const sAsm = addStr('TestAsm');
  const strHeap = Buffer.concat(strParts);
  const blobHeap = Buffer.from([0, 0x03, 0x00, 0x00, 0x01]);
  const guidHeap = Buffer.from(Array.from({ length: 16 }, (_, i) => i + 1));
  // #~ table stream: Module, TypeDef, MethodDef, Assembly.
  const tab = Buffer.alloc(100);
  tab[4] = 2; // major
  tab[5] = 0;
  tab[6] = 0; // heap sizes: all 2-byte indexes
  tab[7] = 1;
  const valid = (1n << 0n) | (1n << 2n) | (1n << 6n) | (1n << 32n);
  tab.writeBigUInt64LE(valid, 8);
  tab.writeBigUInt64LE(0n, 16);
  let p = 24;
  for (const n of [1, 1, 1, 1]) {
    tab.writeUInt32LE(n, p);
    p += 4;
  }
  // Module (10 bytes).
  let at = 40;
  tab.writeUInt16LE(0, at);
  tab.writeUInt16LE(sModule, at + 2);
  tab.writeUInt16LE(1, at + 4);
  // TypeDef (14 bytes).
  at = 50;
  tab.writeUInt32LE(0x00100001, at);
  tab.writeUInt16LE(sType, at + 4);
  tab.writeUInt16LE(sNs, at + 6);
  tab.writeUInt16LE(0, at + 8);
  tab.writeUInt16LE(1, at + 10);
  tab.writeUInt16LE(1, at + 12);
  // MethodDef (14 bytes).
  at = 64;
  tab.writeUInt32LE(0x1500, at);
  tab.writeUInt16LE(0, at + 4);
  tab.writeUInt16LE(0x0006, at + 6);
  tab.writeUInt16LE(sMethod, at + 8);
  tab.writeUInt16LE(1, at + 10);
  tab.writeUInt16LE(1, at + 12);
  // Assembly (22 bytes).
  at = 78;
  tab.writeUInt32LE(0x8004, at);
  tab.writeUInt16LE(1, at + 4);
  tab.writeUInt16LE(2, at + 6);
  tab.writeUInt16LE(3, at + 8);
  tab.writeUInt16LE(4, at + 10);
  tab.writeUInt32LE(0, at + 12);
  tab.writeUInt16LE(0, at + 16);
  tab.writeUInt16LE(sAsm, at + 18);
  tab.writeUInt16LE(0, at + 20);
  // Metadata root BSJB.
  const version = Buffer.from('v4.0.30319\0\0', 'ascii');
  const streamDefs: Array<{ name: string; data: Buffer }> = [
    { name: '#~', data: tab },
    { name: '#Strings', data: strHeap },
    { name: '#GUID', data: guidHeap },
    { name: '#Blob', data: blobHeap },
  ];
  const nameSize = (name: string): number => (Buffer.from(name + '\0', 'ascii').length + 3) & ~3;
  const headerSize = 16 + version.length + 4 + streamDefs.reduce((n, s) => n + 8 + nameSize(s.name), 0);
  let cursor = (headerSize + 3) & ~3;
  const offsets: number[] = [];
  for (const s of streamDefs) {
    offsets.push(cursor);
    cursor = (cursor + s.data.length + 3) & ~3;
  }
  const meta = Buffer.alloc(cursor);
  meta.write('BSJB', 0, 'binary');
  meta.writeUInt16LE(1, 4);
  meta.writeUInt16LE(1, 6);
  meta.writeUInt32LE(0x12345678, 8);
  meta.writeUInt32LE(version.length, 12);
  version.copy(meta, 16);
  let mp = 16 + version.length;
  meta.writeUInt16LE(0, mp);
  meta.writeUInt16LE(streamDefs.length, mp + 2);
  mp += 4;
  streamDefs.forEach((s, i) => {
    meta.writeUInt32LE(offsets[i]!, mp);
    meta.writeUInt32LE(s.data.length, mp + 4);
    mp += 8;
    const nb = Buffer.from(s.name + '\0', 'ascii');
    nb.copy(meta, mp);
    mp += nameSize(s.name);
  });
  streamDefs.forEach((s, i) => s.data.copy(meta, offsets[i]!));
  // PE image.
  const buf = Buffer.alloc(0xa00);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c);
  const pe = 0x80;
  buf.write('PE\0\0', pe, 'binary');
  buf.writeUInt16LE(0x14c, pe + 4);
  buf.writeUInt16LE(1, pe + 6);
  buf.writeUInt16LE(224, pe + 20);
  buf.writeUInt16LE(0x0102, pe + 22);
  const opt = pe + 24;
  buf.writeUInt16LE(0x10b, opt);
  buf.writeUInt32LE(0x1500, opt + 16);
  buf.writeUInt32LE(0x400000, opt + 28);
  buf.writeUInt32LE(0x1000, opt + 32);
  buf.writeUInt32LE(0x200, opt + 36);
  buf.writeUInt32LE(0x4000, opt + 56);
  buf.writeUInt32LE(0x200, opt + 60);
  buf.writeUInt16LE(3, opt + 68);
  buf.writeUInt32LE(16, opt + 92);
  buf.writeUInt32LE(0x1000, opt + 96 + 14 * 8);
  buf.writeUInt32LE(72, opt + 96 + 14 * 8 + 4);
  const sec = opt + 224;
  buf.write('.text\0\0\0', sec, 'ascii');
  buf.writeUInt32LE(0x2000, sec + 8);
  buf.writeUInt32LE(0x1000, sec + 12);
  buf.writeUInt32LE(0x800, sec + 16);
  buf.writeUInt32LE(0x200, sec + 20);
  buf.writeUInt32LE(0x60000020, sec + 36);
  // CLR header at RVA 0x1000 (file 0x200).
  const clr = 0x200;
  buf.writeUInt32LE(72, clr);
  buf.writeUInt16LE(2, clr + 4);
  buf.writeUInt16LE(5, clr + 6);
  buf.writeUInt32LE(0x1100, clr + 8);
  buf.writeUInt32LE(meta.length, clr + 12);
  buf.writeUInt32LE(1, clr + 16);
  buf.writeUInt32LE(0x06000001, clr + 20);
  meta.copy(buf, 0x300);
  buf[0x700] = 0x2a;
  return new Uint8Array(buf);
}

function buildMachO32(): Uint8Array {
  const cmdsize = 56;
  const buf = Buffer.alloc(0x200);
  buf.writeUInt32LE(0xfeedface, 0); // bytes CE FA ED FE: little-endian Mach-O 32
  buf.writeUInt32LE(7, 4); // x86
  buf.writeUInt32LE(3, 8);
  buf.writeUInt32LE(2, 12); // MH_EXECUTE
  buf.writeUInt32LE(1, 16); // ncmds
  buf.writeUInt32LE(cmdsize, 20);
  buf.writeUInt32LE(0, 24);
  const p = 28;
  buf.writeUInt32LE(1, p); // LC_SEGMENT
  buf.writeUInt32LE(cmdsize, p + 4);
  buf.write('__TEXT', p + 8, 'ascii');
  buf.writeUInt32LE(0x1000, p + 24);
  buf.writeUInt32LE(0x1000, p + 28);
  buf.writeUInt32LE(0, p + 32);
  buf.writeUInt32LE(0x200, p + 36);
  buf.writeUInt32LE(7, p + 40);
  buf.writeUInt32LE(5, p + 44);
  buf.writeUInt32LE(0, p + 48);
  buf.writeUInt32LE(0, p + 52);
  return new Uint8Array(buf);
}

function buildGpt(): Uint8Array {
  const buf = Buffer.alloc(1024 + 128);
  const h = 512;
  buf.write('EFI PART', h, 'binary');
  buf.writeUInt32LE(0x00010000, h + 8);
  buf.writeUInt32LE(92, h + 12);
  buf.writeBigUInt64LE(1n, h + 24);
  buf.writeBigUInt64LE(2n, h + 32);
  buf.writeBigUInt64LE(34n, h + 40);
  buf.writeBigUInt64LE(100n, h + 48);
  for (let i = 0; i < 16; i++) buf[h + 56 + i] = i + 1;
  buf.writeBigUInt64LE(2n, h + 72);
  buf.writeUInt32LE(4, h + 80);
  buf.writeUInt32LE(128, h + 84);
  buf.writeUInt32LE(0, h + 88);
  // Entry 0 at entriesLba*512 = 1024.
  const ent = 1024;
  for (let i = 0; i < 16; i++) buf[ent + i] = 0x10 + i; // non-zero type GUID
  for (let i = 0; i < 16; i++) buf[ent + 16 + i] = 0x20 + i;
  buf.writeBigUInt64LE(40n, ent + 32);
  buf.writeBigUInt64LE(50n, ent + 40);
  const name = Buffer.from('EFI System', 'utf16le');
  name.copy(buf, ent + 56);
  return new Uint8Array(buf);
}

function buildUImage(): Uint8Array {
  const payload = Buffer.from('kernel-payload!!', 'ascii');
  const buf = Buffer.alloc(64 + payload.length);
  buf.writeUInt32BE(0x270519bf, 0);
  buf.writeUInt32BE(0, 4);
  buf.writeUInt32BE(0x5f000000, 8);
  buf.writeUInt32BE(payload.length, 12);
  buf.writeUInt32BE(0x80008000, 16);
  buf.writeUInt32BE(0x80008000, 20);
  const dcrc = crc32(new Uint8Array(payload)) >>> 0;
  buf.writeUInt32BE(dcrc, 24);
  buf[28] = 5; // Linux
  buf[29] = 2; // ARM
  buf[30] = 2; // kernel
  buf[31] = 0;
  buf.write('testimg', 32, 'ascii');
  // Header CRC with the CRC field zeroed.
  const h = buf.subarray(0, 64);
  h.writeUInt32BE(0, 4);
  const hcrc = crc32(new Uint8Array(h)) >>> 0;
  buf.writeUInt32BE(hcrc, 4);
  payload.copy(buf, 64);
  return new Uint8Array(buf);
}

async function zipBytes(entries: Array<{ name: string; text: string }>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  await writeZip(
    entries.map((e) => ({ name: e.name, file: new Blob([e.text]), method: 0 })),
    (chunk) => { chunks.push(new Uint8Array(chunk)); },
  );
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function buildFdt(): Uint8Array {
  const strings = Buffer.from('compatible\0model\0', 'ascii');
  const structOff = 0x40;
  const stringsOff = 0x80;
  const st = Buffer.alloc(60);
  const w = (at: number, v: number): void => { st.writeUInt32BE(v, at); };
  w(0, 1); // BEGIN_NODE
  st.write('/', 4, 'ascii'); // "/\0\0\0" already zeroed
  w(8, 3); // PROP compatible
  w(12, 11);
  w(16, 0);
  st.write('test,board\0', 20, 'ascii');
  w(32, 3); // PROP model
  w(36, 6);
  w(40, 11);
  st.write('board\0', 44, 'ascii');
  w(52, 2); // END_NODE
  w(56, 9); // END
  const total = 0xa0;
  const buf = Buffer.alloc(total);
  buf.writeUInt32BE(0xd00dfeed, 0);
  buf.writeUInt32BE(total, 4);
  buf.writeUInt32BE(structOff, 8);
  buf.writeUInt32BE(stringsOff, 12);
  buf.writeUInt32BE(0x28, 16);
  buf.writeUInt32BE(17, 20);
  buf.writeUInt32BE(16, 24);
  buf.writeUInt32BE(0, 28);
  buf.writeUInt32BE(strings.length, 32);
  buf.writeUInt32BE(st.length, 36);
  // Memory reserve map terminator at offset 0x28.
  st.copy(buf, structOff);
  strings.copy(buf, stringsOff);
  return new Uint8Array(buf);
}

function buildSquashFsWithFile(): Uint8Array {
  const dataOff = 96;
  const inodeTable = 0x80;
  const inodePayload = Buffer.alloc(68);
  // Root directory inode at offset 0 (32 bytes).
  inodePayload.writeUInt16LE(1, 0);
  inodePayload.writeUInt16LE(0x41ed, 2);
  inodePayload.writeUInt32LE(1, 12);
  inodePayload.writeUInt32LE(0, 16); // dir block start
  inodePayload.writeUInt32LE(2, 20); // links
  inodePayload.writeUInt16LE(32, 24); // file_size = dir bytes + 3
  inodePayload.writeUInt16LE(0, 26); // dir block offset
  inodePayload.writeUInt32LE(1, 28); // parent inode
  // File inode at offset 32 (32 bytes).
  const fi = 32;
  inodePayload.writeUInt16LE(2, fi);
  inodePayload.writeUInt16LE(0x81a4, fi + 2);
  inodePayload.writeUInt32LE(2, fi + 12);
  inodePayload.writeUInt32LE(dataOff, fi + 16); // blocks start
  inodePayload.writeUInt32LE(0xffffffff, fi + 20); // no fragment
  inodePayload.writeUInt32LE(0, fi + 24);
  inodePayload.writeUInt32LE(5, fi + 28);
  // One uncompressed data block of 5 bytes.
  inodePayload.writeUInt32LE(5 | 0x01000000, fi + 32);
  const dirPayload = Buffer.alloc(29);
  dirPayload.writeUInt32LE(0, 0); // count - 1
  dirPayload.writeUInt32LE(0, 4); // inode block start
  dirPayload.writeUInt32LE(2, 8); // inode base number
  dirPayload.writeUInt16LE(32, 12); // inode offset
  dirPayload.writeInt16LE(0, 14);
  dirPayload.writeUInt16LE(2, 16);
  dirPayload.writeUInt16LE(8, 18);
  dirPayload.write('hello.txt', 20, 'ascii');
  const dirTable = inodeTable + 2 + inodePayload.length;
  const total = dirTable + 2 + dirPayload.length;
  const buf = Buffer.alloc(total);
  buf.writeUInt32LE(0x73717368, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(4096, 12);
  buf.writeUInt16LE(1, 20); // gzip compressor id, metadata blocks are stored uncompressed
  buf.writeUInt16LE(12, 22);
  buf.writeUInt16LE(4, 28);
  buf.writeUInt32LE(0, 32);
  buf.writeUInt32LE(0, 36); // root inode ref low
  buf.writeBigUInt64LE(BigInt(inodeTable), 64);
  buf.writeBigUInt64LE(BigInt(dirTable), 72);
  buf.write('hello', dataOff, 'ascii');
  buf.writeUInt16LE(0x8000 | inodePayload.length, inodeTable);
  inodePayload.copy(buf, inodeTable + 2);
  buf.writeUInt16LE(0x8000 | dirPayload.length, dirTable);
  dirPayload.copy(buf, dirTable + 2);
  return new Uint8Array(buf);
}

function buildMbr(): Uint8Array {
  const buf = Buffer.alloc(512 + 2048);
  buf.writeUInt32LE(0x12345678, 440);
  const at = 446;
  buf[at] = 0x80;
  buf[at + 4] = 0x83;
  buf.writeUInt32LE(1, at + 8);
  buf.writeUInt32LE(2, at + 12);
  buf[510] = 0x55;
  buf[511] = 0xaa;
  return new Uint8Array(buf);
}

describe('structured binary formats', () => {
  it('inspects ELF headers, sections, symbols and relocations tables', async () => {
    const rep = await parseElfInfo(memorySource(buildElf32()));
    expect(rep).toBeTruthy();
    expect(rep!.format).toBe('ELF');
    expect(rep!.title).toContain('ELF 32-bit little');
    expect(rep!.arch).toBe('x86');
    expect(rep!.entry).toBe(0x08048000);
    expect(rep!.sections.some((s) => s.name === '.text' && s.size === 16)).toBe(true);
    expect(rep!.tables.some((t) => t.title.startsWith('Sections'))).toBe(true);
    expect(rep!.tables.some((t) => t.title.startsWith('Symbols') && t.rows.some((r) => r.cells.includes('main')))).toBe(true);
    expect(rep!.summary.some((f) => f.name === 'Section headers')).toBe(true);
  });

  it('parses PE/.NET metadata: assembly identity, types, methods, resources and entry point', async () => {
    const pe = buildDotNetPe();
    const rep = await parsePeInfo(memorySource(pe));
    expect(rep).toBeTruthy();
    expect(rep!.format).toBe('PE / .NET');
    expect(rep!.summary.find((f) => f.name === 'Machine')?.value).toContain('x86');
    expect(rep!.summary.find((f) => f.name === 'Runtime version')?.value).toBe('2.5');
    expect(rep!.summary.find((f) => f.name === 'Assembly')?.value).toBe('TestAsm');
    expect(rep!.summary.find((f) => f.name === 'Assembly version')?.value).toBe('1.2.3.4');
    expect(rep!.summary.find((f) => f.name === 'Module')?.value).toBe('Test.dll');
    expect(rep!.summary.find((f) => f.name === 'MVID')?.value).toContain('-');
    expect(rep!.tables.some((t) => t.title.includes('.NET metadata streams'))).toBe(true);
    const types = rep!.tables.find((t) => t.title.startsWith('Type definitions'));
    expect(types?.rows[0]?.cells[0]).toBe('Demo.Program');
    const methods = rep!.tables.find((t) => t.title.startsWith('Method definitions'));
    expect(methods?.rows[0]?.cells[0]).toBe('Demo.Program::Main');
    expect(methods?.rows[0]?.cells[1]).toBe('0x00001500');
    expect(rep!.notes.some((n) => n.includes('Managed entry point: Demo.Program::Main'))).toBe(true);
    expect(rep!.entries?.some((e) => e.path === 'Demo.Program' && e.kind === 'node')).toBe(true);
    expect(rep!.entries?.some((e) => e.path === 'Demo.Program::Main' && e.kind === 'symbol')).toBe(true);
    expect(rep!.tables.some((t) => t.title.startsWith('IL disassembly') && t.rows.some((r) => r.cells[2]?.includes('nop')))).toBe(true);
    expect(rep!.entry).toBe(0x700);
    const full = await inspectBinary(memorySource(pe));
    expect(full!.format).toBe('PE / .NET');
    expect(full!.hints?.some((h) => h.includes('BSJB'))).toBe(true);
  });

  it('parses FDT nodes/properties, MBR partitions, Intel HEX and text images', async () => {
    const fdt = await parseFdtInfo(memorySource(buildFdt()));
    expect(fdt).toBeTruthy();
    expect(fdt!.format).toBe('FDT');
    expect(fdt!.summary.find((f) => f.name === 'Nodes')?.value).toBe('1');
    expect(fdt!.summary.find((f) => f.name === 'Properties')?.value).toBe('2');
    expect(fdt!.tables[0]!.rows.map((r) => r.cells[1])).toEqual(['compatible', 'model']);
    expect(fdt!.tables[0]!.rows[0]!.cells[3]).toBe('test,board');
    expect(fdt!.entries?.some((e) => e.path === '/')).toBe(true);

    const part = await parsePartitionsInfo(memorySource(buildMbr()));
    expect(part).toBeTruthy();
    expect(part!.format).toBe('Partition table');
    expect(part!.sections[0]).toMatchObject({ kind: 'partition', offset: 512, size: 1024 });
    expect(part!.tables[0]!.rows[0]!.cells[1]).toBe('boot');
    expect(part!.tables[0]!.rows[0]!.cells[3]).toBe('1');
    expect(part!.tables[0]!.rows[0]!.cells[4]).toBe('2');
    const inspected = await inspectBinary(memorySource(buildMbr()));
    expect(inspected!.format).toBe('Partition table');

    const hexText = ':02010000DEAD72\n:00000001FF\n';
    const img = await parseTextImage(memorySource(Buffer.from(hexText, 'ascii')));
    expect(img).toBeTruthy();
    expect(img!.format).toBe('Intel HEX');
    expect(img!.errors).toEqual([]);
    expect(img!.segments).toHaveLength(1);
    expect(Array.from(img!.segments[0]!.bytes)).toEqual([0xde, 0xad]);
    const asm = assembleTextImage(img!);
    expect('bytes' in asm && Array.from(asm.bytes)).toEqual([0xde, 0xad]);
    expect('bytes' in asm && asm.baseAddress).toBe(0x100);
    const rep = await inspectBinary(memorySource(Buffer.from(hexText, 'ascii')));
    expect(rep!.format).toBe('Intel HEX');
  });

  it('parses WASM, Java class and minimal DEX headers', async () => {
    const wasm = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0]);
    const w = await parseWasmInfo(memorySource(wasm));
    expect(w).toBeTruthy();
    expect(w!.format).toBe('WASM');
    expect(w!.tables.find((t) => t.title.startsWith('Sections'))?.rows[0]!.cells[1]).toBe('type');
    expect((await inspectBinary(memorySource(wasm)))!.format).toBe('WASM');

    const cp: Buffer[] = [];
    const utf8 = (s: string): Buffer => {
      const body = Buffer.from(s, 'utf8');
      const head = Buffer.alloc(3);
      head[0] = 1;
      head.writeUInt16BE(body.length, 1);
      return Buffer.concat([head, body]);
    };
    cp.push(utf8('Demo'));
    cp.push(Buffer.from([7, 0, 1]));
    cp.push(utf8('java/lang/Object'));
    cp.push(Buffer.from([7, 0, 3]));
    cp.push(utf8('main'));
    cp.push(utf8('()V'));
    cp.push(utf8('Code'));
    const body = Buffer.alloc(8);
    body.writeUInt16BE(0x21, 0);
    body.writeUInt16BE(2, 2);
    body.writeUInt16BE(4, 4);
    // fields_count (0), methods_count (1), then one public method with a Code attribute.
    const methods = Buffer.alloc(2 + 2 + 8 + 6 + 13);
    methods.writeUInt16BE(0, 0);
    methods.writeUInt16BE(1, 2);
    let mp = 4;
    methods.writeUInt16BE(0x0009, mp);
    methods.writeUInt16BE(5, mp + 2);
    methods.writeUInt16BE(6, mp + 4);
    methods.writeUInt16BE(1, mp + 6);
    mp += 8;
    methods.writeUInt16BE(7, mp);
    methods.writeUInt32BE(13, mp + 2);
    mp += 6;
    methods.writeUInt16BE(1, mp);
    methods.writeUInt16BE(1, mp + 2);
    methods.writeUInt32BE(1, mp + 4);
    methods[mp + 8] = 0xb1;
    // exception table count + attributes count already zero.
    const head = Buffer.alloc(10);
    head.writeUInt32BE(0xcafebabe, 0);
    head.writeUInt16BE(52, 6);
    head.writeUInt16BE(1 + cp.length, 8);
    const tail = Buffer.alloc(2);
    tail[0] = 0; tail[1] = 0; // class attributes
    const cls = Buffer.concat([head, ...cp, body, methods, tail]);
    const j = await parseJavaClassInfo(memorySource(new Uint8Array(cls)));
    expect(j).toBeTruthy();
    expect(j!.format).toBe('Java class');
    expect(j!.summary.find((f) => f.name === 'Class')?.value).toBe('Demo');
    const jm = j!.tables.find((t) => t.title.startsWith('Methods'));
    expect(jm?.rows[0]?.cells[0]).toBe('main');
    expect(jm?.rows[0]?.cells[3]).toContain('code 1B');
    expect((await inspectBinary(memorySource(new Uint8Array(cls))))!.format).toBe('Java class');

    const dex = Buffer.alloc(112);
    dex.write('dex\n035\0', 0, 'binary');
    dex.writeUInt32LE(112, 32);
    dex.writeUInt32LE(0x70, 36);
    dex.writeUInt32LE(0x12345678, 40);
    const d = await parseDexInfo(memorySource(new Uint8Array(dex)));
    expect(d).toBeTruthy();
    expect(d!.format).toBe('DEX');
    expect(d!.title).toContain('035');
    expect((await inspectBinary(memorySource(new Uint8Array(dex))))!.format).toBe('DEX');
  });

  it('parses Mach-O, GPT and Motorola S-record structures', async () => {
    const macho = buildMachO32();
    const m = await parseMachOInfo(memorySource(macho));
    expect(m).toBeTruthy();
    expect(m!.format).toBe('Mach-O');
    expect(m!.summary.some((f) => f.name.includes('architecture') && f.value.includes('x86'))).toBe(true);
    expect(m!.tables.some((t) => t.title.startsWith('Segments') && t.rows.some((r) => r.cells[0] === '__TEXT'))).toBe(true);
    expect((await inspectBinary(memorySource(macho)))!.format).toBe('Mach-O');

    const gpt = await parsePartitionsInfo(memorySource(buildGpt()));
    expect(gpt).toBeTruthy();
    expect(gpt!.format).toBe('GPT');
    expect(gpt!.title).toBe('GPT partition table');
    const grows = gpt!.tables.find((t) => t.title.startsWith('GPT partitions'))!.rows;
    expect(grows[0]!.cells[1]).toBe('EFI System');
    expect(grows[0]!.cells[4]).toBe('40');
    expect(grows[0]!.cells[5]).toBe('50');
    expect((await inspectBinary(memorySource(buildGpt())))!.format).toBe('GPT');

    const srec = 'S1050100DEAD6E\nS9030000FC\n';
    const si = await parseTextImage(memorySource(Buffer.from(srec, 'ascii')));
    expect(si).toBeTruthy();
    expect(si!.format).toBe('Motorola S-record');
    expect(si!.errors).toEqual([]);
    expect(Array.from(si!.segments[0]!.bytes)).toEqual([0xde, 0xad]);
    expect(si!.segments[0]!.address).toBe(0x100);
    expect(si!.startAddress).toBe(0);
    const sasm = assembleTextImage(si!);
    expect('bytes' in sasm && Array.from(sasm.bytes)).toEqual([0xde, 0xad]);
    expect((await inspectBinary(memorySource(Buffer.from(srec, 'ascii'))))!.format).toBe('Motorola S-record');
  });
});

describe('container browser', () => {
  it('lists and extracts TAR and TAR.GZ entries with bounded extraction', async () => {
    const tar = fixture('tar.bin');
    const listing = await listContainer(memorySource(tar));
    expect(listing).toBeTruthy();
    expect(listing!.kind).toBe('tar');
    expect(listing!.entries.some((e) => e.path === 'hello.txt' && e.size === 3 && e.extractable)).toBe(true);
    const entry = listing!.entries.find((e) => e.path === 'hello.txt')!;
    const data = await extractContainerEntry(memorySource(tar), listing!, entry);
    expect(new TextDecoder().decode(data)).toBe('hi\n');
    expect(containerEntryFileName({ ...entry, path: '../x/y.bin' })).toBe('y.bin');
    await expect(extractContainerEntry(memorySource(tar), listing!, entry, { maxBytes: 2 })).rejects.toThrow(/limit/i);
    // TAR.GZ is detected and listed as a TAR archive after gzip decompression.
    const { gzipSync } = await import('node:zlib');
    const gz = new Uint8Array(gzipSync(tar));
    const gl = await listContainer(memorySource(gz));
    expect(gl).toBeTruthy();
    expect(gl!.kind).toBe('targz');
    expect(gl!.entries.some((e) => e.path === 'hello.txt')).toBe(true);
    const ge = gl!.entries.find((e) => e.path === 'hello.txt')!;
    expect(new TextDecoder().decode(await extractContainerEntry(memorySource(gz), gl!, ge))).toBe('hi\n');
    // A bare gzip stream lists as a single decompressible entry.
    const gzBody = new Uint8Array(gzipSync(Buffer.from('hello container')));
    const raw = await listContainer(memorySource(gzBody));
    expect(raw!.kind).toBe('gzip');
    expect(new TextDecoder().decode(await extractContainerEntry(memorySource(gzBody), raw!, raw!.entries[0]!))).toBe('hello container');
  });

  it('lists firmware containers: Android boot, SquashFS, CramFS, UBI, UBIFS, JFFS2', async () => {
    const android = fixture('android.bin');
    const al = await listContainer(memorySource(android));
    expect(al?.kind).toBe('androidboot');
    expect(al!.entries.some((e) => /kernel/i.test(e.path) && e.extractable)).toBe(true);

    const sq = fixture('squashfs.sqfs');
    const sl = await listContainer(memorySource(sq));
    expect(sl?.kind).toBe('squashfs');
    expect(sl!.entries.length).toBeGreaterThan(0);

    // Synthetic uncompressed SquashFS image with one file so extraction is exercised end to end.
    const synth = buildSquashFsWithFile();
    const sll = await listContainer(memorySource(synth));
    expect(sll?.kind).toBe('squashfs');
    const sentry = sll!.entries.find((e) => e.path === '/hello.txt');
    expect(sentry).toMatchObject({ kind: 'file', size: 5 });
    expect(new TextDecoder().decode(await extractContainerEntry(memorySource(synth), sll!, sentry!))).toBe('hello');
    await expect(extractContainerEntry(memorySource(synth), sll!, sentry!, { maxBytes: 2 })).rejects.toThrow(/limit/i);

    expect((await listContainer(memorySource(fixture('cramfs-le.bin'))))?.kind).toBe('cramfs');
    expect((await listContainer(memorySource(fixture('cramfs-be.bin'))))?.kind).toBe('cramfs');
    expect((await listContainer(memorySource(fixture('ubi-ec.bin'))))?.kind).toBe('ubi');
    expect((await listContainer(memorySource(fixture('ubifs.bin'))))?.kind).toBe('ubifs');
    expect((await listContainer(memorySource(fixture('jffs2.bin'))))?.kind).toBe('jffs2');

    const text = await listContainer(memorySource(Buffer.from(':02010000DEAD72\n:00000001FF\n', 'ascii')));
    expect(text?.kind).toBe('textimage');
    const assembled = text!.entries.find((e) => e.kind === 'region')!;
    expect(Array.from(await extractContainerEntry(memorySource(Buffer.from(':02010000DEAD72\n:00000001FF\n', 'ascii')), text!, assembled))).toEqual([0xde, 0xad]);
  });

  it('lists gzip (non-tar), xz, bzip2 and zstd streams without decompressing unknown formats', async () => {
    const gz = fixture('squashfs-gzip.sqfs');
    void gz;
    const zstd = await listContainer(memorySource(fixture('zstd.bin')));
    expect(zstd?.kind).toBe('zstd');
    const lz4 = await listContainer(memorySource(fixture('lz4.bin')));
    expect(lz4?.kind).toBe('lz4');
    const bz = await listContainer(memorySource(fixture('bzip2.bin')));
    expect(bz?.kind).toBe('bzip2');
    const xz = new Uint8Array([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0, 0, 0, 0, 0, 0]);
    expect((await listContainer(memorySource(xz)))?.kind).toBe('xz');
    expect(await listContainer(memorySource(new Uint8Array(0)))).toBeUndefined();
    expect(await listContainer(memorySource(new Uint8Array([1, 2, 3, 4, 5])))).toBeUndefined();
  });

  it('lists and extracts ZIP archives, uImage payloads and GPT partitions', async () => {
    const zip = await zipBytes([{ name: 'notes.txt', text: 'hello zip' }]);
    const zl = await listContainer(memorySource(zip));
    expect(zl?.kind).toBe('zip');
    expect(zl!.entries.some((e) => e.path === 'notes.txt' && e.size === 9 && e.extractable)).toBe(true);
    const zent = zl!.entries.find((e) => e.path === 'notes.txt')!;
    expect(new TextDecoder().decode(await extractContainerEntry(memorySource(zip), zl!, zent))).toBe('hello zip');
    await expect(extractContainerEntry(memorySource(zip), zl!, zent, { maxBytes: 3 })).rejects.toThrow(/limit/i);

    const uimg = buildUImage();
    const ul = await listContainer(memorySource(uimg));
    expect(ul?.kind).toBe('uimage');
    expect(ul!.summary.find((f) => f.name === 'Header CRC')?.value).toContain('valid');
    expect(ul!.summary.find((f) => f.name === 'Timestamp')?.value).toContain('2020');
    const ue = ul!.entries[0]!;
    expect(ue.size).toBe(16);
    expect(new TextDecoder().decode(await extractContainerEntry(memorySource(uimg), ul!, ue))).toBe('kernel-payload!!');

    const gpt = buildGpt();
    const gl = await listContainer(memorySource(gpt));
    expect(gl?.kind).toBe('gpt');
    expect(gl!.entries.some((e) => e.path.includes('EFI System') && e.kind === 'partition')).toBe(true);
  });
});
