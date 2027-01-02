import { describe, expect, it } from 'vitest';
import { buildPatchFromDiff, applyPatchToBytes } from '../../src/hex/diff-patch';
import { parsePatch, formatPatch } from '../../src/hex/patch';
import type { ByteSource } from '../../src/hex/source';
import type { DiffResult } from '../../src/hex/diff';
import { listContainer, extractContainerEntry } from '../../src/hex/containers';
import { decryptCaseText, encryptCaseText, isEncryptedCaseText } from '../../src/hex/crypt';
import { parseRecipeLibrary, serializeRecipeLibrary } from '../../src/hex/recipes';
import { dedupeFindings, extractIocs, mergeIocs, caseToHtml, emptyCase } from '../../src/hex/casefile';
import { splitPromptParts } from '../../src/engine/parts';
import { reviewReportHtml } from '../../src/engine/review-report';
import { pseudoCode, analyzeCode } from '../../src/hex/disasm/analysis';
import { recursiveDisassemble } from '../../src/hex/disasm/recursive';
import { manualAddressMap } from '../../src/hex/address';
import { decodeIlInstruction } from '../../src/hex/formats/il';
import { parseWasmInfo } from '../../src/hex/formats/packs';
import { parsePeInfo } from '../../src/hex/formats/pe';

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

describe('diff binary patches', () => {
  it('builds a patch from diff changes, verifies old bytes and applies with size changes', async () => {
    const a = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const b = Uint8Array.from([1, 2, 0xaa, 0xbb, 5, 6, 7, 8, 9, 0xcc, 0xdd, 10]);
    const result: DiffResult = {
      mode: 'aligned', aSize: a.length, bSize: b.length, limitHit: false,
      changes: [
        { startA: 2, lengthA: 2, startB: 2, lengthB: 2, kind: 'changed' },
        { startA: 9, lengthA: 0, startB: 9, lengthB: 2, kind: 'added' },
      ],
      stats: { changes: 2, bytesChanged: 2, bytesAdded: 2, bytesRemoved: 0, replaced: 0 },
    };
    const patch = await buildPatchFromDiff(memorySource(a), memorySource(b), result);
    expect(patch.hunks).toHaveLength(2);
    expect(patch.fileSize).toBe(10);
    expect(patch.resultSize).toBe(12);
    const reparsed = parsePatch(formatPatch(patch));
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) return;
    const applied = await applyPatchToBytes(memorySource(a), reparsed.patch);
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(Array.from(applied.bytes)).toEqual(Array.from(b));
    // Wrong source bytes are rejected and no output produced.
    const wrong = a.slice();
    wrong[2] = 0;
    const bad = await applyPatchToBytes(memorySource(wrong), reparsed.patch);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('Patch mismatch');
  });
});

function buildCramfs(): Uint8Array {
  const buf = Buffer.alloc(0xc8);
  buf.writeUInt32LE(0x28cd3d45, 0);
  buf.writeUInt32LE(0xc8, 4);
  buf.write('Compressed ROMFS', 16, 'ascii');
  buf.write('test-cramfs', 48, 'ascii');
  // Root inode at 64: dir, size 24, namelen 1, dir data at 0x80 (offset 32).
  const w = (at: number, v: number): void => { buf.writeUInt32LE(v >>> 0, at); };
  w(64, 0x41ed);
  w(68, 24);
  w(72, 1 | (32 << 6));
  // Child inode at 0x80: regular file, size 5, namelen 9, block table at 0xa0 (offset 40).
  const c = 0x80;
  w(c, 0x81a4);
  w(c + 4, 5);
  w(c + 8, 9 | (40 << 6));
  buf.write('hello.txt', c + 12, 'ascii');
  // Block pointer table at 0xa0: uncompressed block at 0xc0, sentinel at 0xc8.
  w(0xa0, 0x80000000 | (0xc0 >> 2));
  w(0xa4, 0xc8 >> 2);
  buf.write('hello\0\0\0', 0xc0, 'binary');
  return new Uint8Array(buf);
}

describe('container extraction and batch recovery helpers', () => {
  it('extracts a regular file from a synthetic CramFS image and exposes extract-all entries', async () => {
    const cram = buildCramfs();
    const listing = await listContainer(memorySource(cram));
    expect(listing?.kind).toBe('cramfs');
    const file = listing!.entries.find((e) => e.path === '/hello.txt');
    expect(file).toMatchObject({ kind: 'file', size: 5, extractable: true });
    const bytes = await extractContainerEntry(memorySource(cram), listing!, file!);
    expect(new TextDecoder().decode(bytes)).toBe('hello');
  });

  it('marks recovery entries in UBI/UBIFS/JFFS2 listings as bounded extractable slices', async () => {
    for (const [name, kind] of [['ubi-ec.bin', 'ubi'], ['ubifs.bin', 'ubifs'], ['jffs2.bin', 'jffs2']] as const) {
      const { readFileSync } = await import('node:fs');
      const { fileURLToPath } = await import('node:url');
      const data = new Uint8Array(readFileSync(fileURLToPath(new URL(`../fixtures/hex/${name}`, import.meta.url))));
      const listing = await listContainer(memorySource(data));
      expect(listing?.kind).toBe(kind);
      const extractable = listing!.entries.filter((e) => e.extractable);
      expect(extractable.length).toBeGreaterThan(0);
      for (const e of extractable.slice(0, 2)) {
        const bytes = await extractContainerEntry(memorySource(data), listing!, e, { maxBytes: 1024 });
        expect(bytes.length).toBe(e.size);
      }
    }
  });
});

describe('case encryption, recipes, IOCs and reports', () => {
  it('encrypts and decrypts case JSON and rejects wrong passwords', async () => {
    const plain = JSON.stringify({ format: 'xzvac-hex-case', version: 1, name: 'secret', files: [] });
    const enc = await encryptCaseText(plain, 'correct horse battery staple');
    expect(isEncryptedCaseText(enc)).toBe(true);
    expect(enc).not.toContain('secret');
    const ok = await decryptCaseText(enc, 'correct horse battery staple');
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.plainText).toBe(plain);
    const bad = await decryptCaseText(enc, 'wrong password');
    expect(bad.ok).toBe(false);
  });

  it('validates and serializes named recipe libraries', () => {
    const text = JSON.stringify({ format: 'xzvac-hex-recipes', version: 1, recipes: [{ name: 'Triage', steps: [{ op: 'hash' }, { op: 'strings', minLength: 4, max: 20 }] }] });
    const parsed = parseRecipeLibrary(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.library.recipes[0]!.name).toBe('Triage');
    expect(parseRecipeLibrary(serializeRecipeLibrary(parsed.library)).ok).toBe(true);
    for (const bad of [
      'not json',
      JSON.stringify({ format: 'wrong', version: 1, recipes: [] }),
      JSON.stringify({ format: 'xzvac-hex-recipes', version: 2, recipes: [] }),
      JSON.stringify({ format: 'xzvac-hex-recipes', version: 1, recipes: [{ name: 'X', steps: [{ op: 'exec' }] }] }),
      JSON.stringify({ format: 'xzvac-hex-recipes', version: 1, recipes: [{ name: 'X', steps: [] }, { name: 'x', steps: [] }] }),
    ]) expect(parseRecipeLibrary(bad).ok, bad).toBe(false);
  });

  it('extracts and merges IOCs, dedupes findings and includes IOCs in reports', () => {
    const iocs = extractIocs([
      'visit https://evil.example/a?b=1 and http://10.0.0.5:8080/x',
      'admin@example.org 10.0.0.5 d41d8cd98f00b204e9800998ecf8427e',
      'sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    ]);
    expect(iocs.urls).toContain('https://evil.example/a?b=1');
    expect(iocs.ips).toEqual(['10.0.0.5']);
    expect(iocs.emails).toContain('admin@example.org');
    expect(iocs.hashes).toHaveLength(2);
    const merged = mergeIocs(iocs, extractIocs(['https://evil.example/a?b=1 other.example.org']));
    expect(merged.urls).toHaveLength(2);
    expect(merged.urls).toContain('https://evil.example/a?b=1');
    const findings = dedupeFindings([
      { id: 'a', type: 'ELF', offset: 0, length: 16, confidence: 'medium', reasons: [], meta: {} },
      { id: 'b', type: 'ELF', offset: 0, length: 16, confidence: 'high', reasons: [], meta: {} },
      { id: 'c', type: 'ZIP', offset: 8, length: 4, confidence: 'low', reasons: [], meta: {} },
    ] as never);
    expect(findings).toHaveLength(2);
    expect(findings.find((f) => f.type === 'ELF')?.confidence).toBe('high');
    const c = emptyCase('IOC case');
    c.iocs = iocs;
    const html = caseToHtml(c);
    expect(html).toContain('Indicators of compromise');
    expect(html).toContain('https://evil.example/a?b=1');
    expect(html).not.toContain('<script');
  });
});

describe('prompt parts, review report and disasm analysis helpers', () => {
  it('splits oversized prompts into numbered parts at line boundaries', () => {
    const text = Array.from({ length: 400 }, (_, i) => `line ${i} ${'x'.repeat(30)}`).join('\n');
    const parts = splitPromptParts(text, 2000, 12);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]).toMatch(/^\[Part 1 of \d+\]/);
    expect(parts[1]).toMatch(/^\[Part 2 of \d+\]/);
    expect(splitPromptParts('short prompt', 2000)).toEqual(['short prompt']);
  });

  it('renders a standalone escaped review report', () => {
    const data = {
      files: [{
        path: 'a.txt', kind: 'modified', language: 'text', hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, scopes: [], ops: [{ type: 'delete', oldLine: 1, text: '<old>' }, { type: 'insert', newLine: 1, text: '<new>' }] }],
        added: 1, removed: 1, unchanged: 0, churnPercent: 50, invisible: [], moved: [], symbols: [], impacted: [], commit: { type: 'fix', confidence: 'high', reasons: [] },
        issues: [{ path: 'a.txt', line: 2, rule: 'xss', severity: 'high', message: '<script>' }], approximate: false, timings: {}, oldLines: 1, newLines: 1,
        ends: { oldFinalNewline: true, newFinalNewline: true, oldLines: 1, newLines: 1 }, ops: [], symbolChanges: [], unterminated: false, risk: 5,
      }],
      oldText: '', newText: '', history: [], texts: {}, baseId: 'abcdef123456', baseMessage: 'base', baseAt: 1, hasCheckpoint: true,
      target: 'saved', path: '', rulesOff: '', contextLines: 3, testChanged: false,
    } as never;
    const html = reviewReportHtml(data, 'Review <test>');
    expect(html).toContain('XZvac');
    expect(html).toContain('script-free');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;old&gt;');
  });

  it('produces pseudocode/IR and bounded recursive disassembly', async () => {
    const code = Uint8Array.from([
      0x55, 0x48, 0x89, 0xe5, 0x83, 0xfe, 0x00, 0x74, 0x05, 0xe8, 0x02, 0x00, 0x00, 0x00, 0x5d, 0xc3, 0xb8, 0x2a, 0x00, 0x00, 0x00, 0x5d, 0xc3,
    ]);
    const ins = [
      { offset: 0, address: 0x1000, size: 1, bytes: '55', mnemonic: 'push', operands: 'rbp' },
      { offset: 1, address: 0x1001, size: 3, bytes: '4889e5', mnemonic: 'mov', operands: 'rbp, rsp' },
      { offset: 4, address: 0x1004, size: 3, bytes: '83fe00', mnemonic: 'cmp', operands: 'esi, 0' },
      { offset: 7, address: 0x1007, size: 2, bytes: '7405', mnemonic: 'je', operands: '0x1010', target: 0x1010 },
      { offset: 9, address: 0x1009, size: 5, bytes: 'e802000000', mnemonic: 'call', operands: '0x1010', target: 0x1010 },
      { offset: 14, address: 0x100e, size: 1, bytes: '5d', mnemonic: 'pop', operands: 'rbp' },
      { offset: 15, address: 0x100f, size: 1, bytes: 'c3', mnemonic: 'ret', operands: '' },
      { offset: 16, address: 0x1010, size: 5, bytes: 'b82a000000', mnemonic: 'mov', operands: 'eax, 0x2a' },
      { offset: 21, address: 0x1015, size: 1, bytes: '5d', mnemonic: 'pop', operands: 'rbp' },
      { offset: 22, address: 0x1016, size: 1, bytes: 'c3', mnemonic: 'ret', operands: '' },
    ];
    const a = analyzeCode(ins, { entry: 0x1000 });
    expect(a.functions.length).toBeGreaterThanOrEqual(1);
    const pseudo = pseudoCode(a.functions[0]!, a);
    expect(pseudo).toContain('rbp = rsp;');
    expect(pseudo).toContain('if (flags ==) goto');
    expect(pseudo).toContain('call ');
    expect(pseudo).toContain('return;');
    const res = await recursiveDisassemble({
      startAddress: 0x1000,
      map: manualAddressMap(0x1000, code.length),
      fileLength: code.length,
      read: async (a2, b2) => code.slice(a2, b2),
      decode: async (bytes, address) => {
        const subset = ins.filter((x) => x.address >= address && x.address < address + bytes.length);
        return { instructions: subset.map((x) => ({ ...x, offset: x.address - address })), failedBytes: 0, totalBytes: bytes.length, truncated: false };
      },
      maxBlocks: 8,
    });
    expect(res.instructions.some((x) => x.address === 0x1010)).toBe(true);
    expect(res.blocks).toBeGreaterThan(0);
    expect(decodeIlInstruction(Uint8Array.from([0x20, 0x2a, 0, 0, 0]), 0)).toMatchObject({ name: 'ldc.i4', operand: '42' });
    expect(decodeIlInstruction(Uint8Array.from([0x28, 0x01, 0, 0, 0x06]), 0)).toMatchObject({ name: 'call', operand: '0x06000001' });
  });

  it('decodes a minimal WASM function body and PE/.NET metadata tree/IL', async () => {
    const wasm = Uint8Array.from([
      0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      1, 4, 1, 0x60, 0, 0,
      3, 2, 1, 0,
      10, 6, 1, 4, 0, 0x41, 0x2a, 0x0b,
    ]);
    const wr = await parseWasmInfo(memorySource(wasm));
    expect(wr?.tables.some((t) => t.title.startsWith('WASM disassembly'))).toBe(true);
    expect(wr?.tables.find((t) => t.title.startsWith('WASM disassembly'))?.rows.some((r) => r.cells[2]?.includes('i32.const'))).toBe(true);
    // Minimal PE with CLR metadata and a tiny method body (all nops).
    const pe = Buffer.alloc(0xa00);
    pe.write('MZ', 0, 'ascii');
    pe.writeUInt32LE(0x80, 0x3c);
    pe.write('PE\0\0', 0x80, 'binary');
    pe.writeUInt16LE(0x14c, 0x84);
    pe.writeUInt16LE(1, 0x86);
    pe.writeUInt16LE(224, 0x94);
    const opt = 0x98;
    pe.writeUInt16LE(0x10b, opt);
    pe.writeUInt32LE(0x400000, opt + 28);
    pe.writeUInt32LE(0x200, opt + 36);
    pe.writeUInt32LE(0x4000, opt + 56);
    pe.writeUInt32LE(0x200, opt + 60);
    pe.writeUInt16LE(3, opt + 68);
    pe.writeUInt32LE(16, opt + 92);
    pe.writeUInt32LE(0x1000, opt + 96 + 14 * 8);
    pe.writeUInt32LE(72, opt + 96 + 14 * 8 + 4);
    const sec = opt + 224;
    pe.write('.text\0\0\0', sec, 'ascii');
    pe.writeUInt32LE(0x2000, sec + 8);
    pe.writeUInt32LE(0x1000, sec + 12);
    pe.writeUInt32LE(0x800, sec + 16);
    pe.writeUInt32LE(0x200, sec + 20);
    pe.writeUInt32LE(0x60000020, sec + 36);
    pe.writeUInt32LE(72, 0x200);
    pe.writeUInt16LE(2, 0x204);
    pe.writeUInt16LE(5, 0x206);
    pe.writeUInt32LE(0x1100, 0x208);
    pe.writeUInt32LE(72, 0x20c);
    const pr = await parsePeInfo(memorySource(new Uint8Array(pe)));
    expect(pr?.format).toBe('PE / .NET');
  });
});
