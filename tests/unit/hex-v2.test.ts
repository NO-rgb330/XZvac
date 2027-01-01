import { describe, expect, it } from 'vitest';
import { crc32 } from '../../src/lib/crc32';
import type { ByteSource } from '../../src/hex/source';
import {
  buildCustomSignatures,
  parseCustomSignatureText,
} from '../../src/hex/signatures/custom';
import { scanSignatures } from '../../src/hex/signatures/scan';
import {
  applyTemplate,
  parseTemplate,
  templateFieldSize,
  templateToObject,
} from '../../src/hex/templates';
import { caseToHtml, caseToMarkdown, emptyCase, parseHexCase, parseRecipe, serializeHexCase } from '../../src/hex/casefile';
import { analyzeCode, findStringPointerXrefs, xrefsFrom, xrefsTo } from '../../src/hex/disasm/analysis';
import { manualAddressMap } from '../../src/hex/address';
import { findPointers } from '../../src/hex/analysis';
import type { DisasmInstruction } from '../../src/hex/disasm/types';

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

function v2File(signatures: unknown[]): string {
  return JSON.stringify({ format: 'xzvac-hex-signatures', version: 2, signatures });
}

describe('custom signatures v2', () => {
  it('validates wildcards, additional patterns, values, strings, alignment and checksum', async () => {
    const data = new Uint8Array(0x80);
    // Unaligned and wrong-value decoys.
    data.set([0xde, 0xad, 0x00, 0xef], 0);
    data.set([0xde, 0xad, 0x11, 0xef], 0x20);
    // Valid structure at 0x10.
    const base = 0x10;
    data.set([0xde, 0xad, 0x7f, 0xef], base);
    data[base + 4] = 0x34;
    data[base + 5] = 0x12;
    data.set([0xca, 0xfe], base + 8);
    data.set([0x48, 0x69], base + 10);
    const sum = crc32(data.subarray(base, base + 0x40)) >>> 0;
    new DataView(data.buffer).setUint32(base + 0x40, sum, true);

    const parsed = parseCustomSignatureText(
      v2File([
        {
          name: 'V2 structured',
          magic: 'DE AD ?? EF',
          confidence: 'high',
          alignment: 16,
          minFileSize: 64,
          maxFileSize: 200,
          additional: [{ offset: 8, magic: 'CA FE' }],
          values: [{ offset: 4, size: 2, endian: 'le', value: 0x1234 }],
          strings: [{ offset: 10, text: 'Hi', encoding: 'ascii' }],
          checksum: { type: 'crc32', offset: 0, length: 0x40, valueOffset: 0x40, size: 4, endian: 'le' },
        },
      ]),
    );
    expect(parsed.ok, parsed.ok ? '' : parsed.error).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.specs[0]).toMatchObject({
      name: 'V2 structured',
      magic: 'DE AD ?? EF',
      alignment: 16,
      minFileSize: 64,
      maxFileSize: 200,
      values: [{ offset: 4, size: 2, endian: 'le', value: 0x1234 }],
      strings: [{ offset: 10, text: 'Hi', encoding: 'ascii' }],
    });
    const res = await scanSignatures(memorySource(data), { extraSignatures: parsed.signatures });
    const hits = res.findings.filter((f) => f.type === 'V2 structured');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.offset).toBe(0x10);
    expect(hits[0]!.reasons.join(' ')).toContain('crc32 verified');
    expect(hits[0]!.meta.checksum).toBe('crc32');
    expect(hits[0]!.fields?.map((f) => f.name)).toContain('pattern 1');
    // Corrupt the checksum: the candidate is rejected.
    const bad = data.slice();
    bad[base + 0x40] = (bad[base + 0x40] ?? 0) ^ 0xff;
    expect((await scanSignatures(memorySource(bad), { extraSignatures: parsed.signatures })).findings.filter((f) => f.type === 'V2 structured')).toEqual([]);
    // Specs built from parsed data remain valid.
    expect(buildCustomSignatures(parsed.specs)).toHaveLength(1);
  });

  it('applies byte masks with AND semantics and rejects masks that hide the search prefix', async () => {
    const data = new Uint8Array(0x20);
    data.set([0xab, 0xcd, 0x12, 0x34], 8);
    const ok = parseCustomSignatureText(
      v2File([{ name: 'Masked', magic: 'AB CD 12 34', mask: 'FF FF F0 00', alignment: 4 }]),
    );
    expect(ok.ok, ok.ok ? '' : ok.error).toBe(true);
    if (!ok.ok) return;
    const hit = (await scanSignatures(memorySource(data), { extraSignatures: ok.signatures })).findings.find((f) => f.type === 'Masked');
    expect(hit?.offset).toBe(8);
    // Wildcard magic ANDed with a zero mask byte stays wild.
    const wild = parseCustomSignatureText(v2File([{ name: 'Wild mask', magic: 'AB ?? 12 34', mask: 'FF 00 F0 00' }]));
    expect(wild.ok).toBe(true);
    if (wild.ok) {
      const data2 = new Uint8Array(0x10);
      data2.set([0xab, 0x55, 0x1f, 0x99], 4);
      const hit2 = (await scanSignatures(memorySource(data2), { extraSignatures: wild.signatures })).findings.find((f) => f.type === 'Wild mask');
      expect(hit2?.offset).toBe(4);
    }
    expect(parseCustomSignatureText(v2File([{ name: 'Bad', magic: 'AB CD', mask: '00 FF' }])).ok).toBe(false);
    expect(parseCustomSignatureText(v2File([{ name: 'Bad', magic: 'AB CD', mask: 'FF' }])).ok).toBe(false);
    expect(parseCustomSignatureText(v2File([{ name: 'Bad', magic: 'AB CD', mask: 'ZZ FF' }])).ok).toBe(false);
    // v1 does not accept v2-only fields or wildcards.
    expect(parseCustomSignatureText(JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'AB', mask: 'FF' }] })).ok).toBe(false);
    expect(parseCustomSignatureText(JSON.stringify({ format: 'xzvac-hex-signatures', version: 1, signatures: [{ name: 'X', magic: 'A?' }] })).ok).toBe(false);
  });

  it('validates sum16le/sum16be, strings beyond the header and strict v2 fields', async () => {
    const mk = (magic: string, type: string, expected: number) => {
      const d = new Uint8Array(0x20);
      d.set([0xaa, 0xbb], 0);
      d.set([0x01, 0x02, 0x03], 2);
      d.set([expected & 0xff, (expected >> 8) & 0xff], 6);
      return { d, text: v2File([{ name: magic, magic: 'AA BB', headerBytes: 2, checksum: { type, offset: 2, length: 3, valueOffset: 6, size: 2, endian: 'le' } }]) };
    };
    const le = mk('SumLE', 'sum16le', 0x0204);
    const be = mk('SumBE', 'sum16be', 0x0402);
    for (const { d, text } of [le, be]) {
      const p = parseCustomSignatureText(text);
      expect(p.ok, p.ok ? '' : p.error).toBe(true);
      if (!p.ok) continue;
      const out = await scanSignatures(memorySource(d), { extraSignatures: p.signatures });
      expect(out.findings.map((f) => f.type)).toContain(p.specs[0]!.name);
    }
    // A value and string beyond an explicit short header are checked during verifyData.
    const outData = new Uint8Array(64);
    outData.set([0xde, 0xad], 0);
    outData[16] = 0x34;
    outData[17] = 0x12;
    outData.set([0x4f, 0x4b], 32);
    const p = parseCustomSignatureText(
      v2File([
        {
          name: 'Beyond header',
          magic: 'DE AD',
          headerBytes: 2,
          values: [{ offset: 16, size: 2, value: 0x1234 }],
          strings: [{ offset: 32, text: 'OK' }],
        },
      ]),
    );
    expect(p.ok, p.ok ? '' : p.error).toBe(true);
    if (p.ok) {
      const hits = (await scanSignatures(memorySource(outData), { extraSignatures: p.signatures })).findings.filter((f) => f.type === 'Beyond header');
      expect(hits).toHaveLength(1);
      outData[16] = 0;
      const miss = (await scanSignatures(memorySource(outData), { extraSignatures: p.signatures })).findings.filter((f) => f.type === 'Beyond header');
      expect(miss).toEqual([]);
    }
    const bads = [
      v2File([{ name: 'B', magic: 'AB', alignment: 0 }]),
      v2File([{ name: 'B', magic: 'AB', alignment: 8192 }]),
      v2File([{ name: 'B', magic: 'AB CD', mask: 'FF' }]),
      v2File([{ name: 'B', magic: 'AB', additional: [{ offset: 1, magic: 'CD', extra: 1 }] }]),
      v2File([{ name: 'B', magic: 'AB', additional: [{ offset: 1, magic: '??' }] }]),
      v2File([{ name: 'B', magic: 'AB', values: [{ offset: 1, size: 3, value: 1 }] }]),
      v2File([{ name: 'B', magic: 'AB', values: [{ offset: 1, size: 1, value: -1 }] }]),
      v2File([{ name: 'B', magic: 'AB', strings: [{ offset: 1, text: '' }] }]),
      v2File([{ name: 'B', magic: 'AB', strings: [{ offset: 1, text: 'é', encoding: 'ascii' }] }]),
      v2File([{ name: 'B', magic: 'AB', checksum: { type: 'md5', offset: 0, length: 4, valueOffset: 4 } }]),
      v2File([{ name: 'B', magic: 'AB', checksum: { type: 'crc32', offset: 0, length: 0, valueOffset: 4 } }]),
      v2File([{ name: 'B', magic: 'AB', checksum: { type: 'crc32', offset: 0, length: 4, valueOffset: 4, size: 8 } }]),
      v2File([{ name: 'B', magic: 'AB', mask: '0F' }]),
      v2File([{ name: 'B', magic: 'AB', headerBytes: 0 }]),
    ];
    for (const text of bads) expect(parseCustomSignatureText(text).ok, text).toBe(false);
  });
});

describe('structure templates v2', () => {
  const TEXT = JSON.stringify({
    name: 'v2 layout',
    endian: 'little',
    fields: [
      { name: 'magic', type: 'bytes', length: 4 },
      { name: 'version', type: 'u8', enum: { basic: 1, extended: 2 } },
      { name: 'flags', type: 'u16' },
      { name: 'ptr', type: 'pointer', length: 4, base: 4096 },
      { name: 'pair', type: 'struct', count: 2, fields: [{ name: 'id', type: 'u16' }, { name: 'tag', type: 'u8' }] },
      { name: 'bits', type: 'bitfield', length: 2, bits: [{ name: 'lo', width: 3 }, { name: 'hi', width: 5 }, { name: 'top', width: 8 }] },
      { name: 'vals', type: 'u16', count: 2 },
      { name: 'label', type: 'string', length: 8, encoding: 'utf-16le' },
      { name: 'extra', type: 'u32', when: { field: 'version', min: 2 } },
    ],
  });

  it('parses nested/repeated/conditional fields and applies them', () => {
    const parsed = parseTemplate(TEXT);
    expect(parsed.ok, parsed.ok ? '' : parsed.error).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.template.size).toBe(4 + 1 + 2 + 4 + 2 * 3 + 2 + 4 + 8 + 4);
    expect(templateFieldSize(parsed.template.fields[4]!)).toBe(6);
    const bytes = new Uint8Array(parsed.template.size);
    bytes.set([0xde, 0xad, 0xbe, 0xef, 0x02], 0);
    const dv = new DataView(bytes.buffer);
    dv.setUint16(5, 0x1234, true);
    dv.setUint32(7, 0x1020, true); // pointer base 0x1000 -> target 0x20
    dv.setUint16(11, 0x1111, true);
    bytes[13] = 0xaa;
    dv.setUint16(14, 0x2222, true);
    bytes[16] = 0xbb;
    dv.setUint16(17, 0x002b, true); // lo=3, hi=5, top=0
    dv.setUint16(19, 7, true);
    dv.setUint16(21, 9, true);
    dv.setUint16(23, 0x48, true);
    dv.setUint16(25, 0x69, true);
    dv.setUint32(31, 0x01020304, true);
    const app = applyTemplate(bytes, parsed.template, 0x100);
    expect(app.truncated).toBe(false);
    expect(app.size).toBe(parsed.template.size);
    const byName = Object.fromEntries(app.fields.map((f) => [f.name, f]));
    expect(byName.magic!.offset).toBe(0x100);
    expect(byName.version!.display).toContain('0x02 (2)');
    expect(byName.version!.enumLabel).toBe('extended');
    expect(byName['pair[0].id']!.offset).toBe(0x100 + 11);
    expect(byName['pair[1].tag']!.offset).toBe(0x100 + 16);
    expect(byName.ptr!.targetOffset).toBe(0x20);
    expect(byName.ptr!.display).toContain('0x00001020');
    expect(byName['bits.lo']!.display).toContain('0x3 (3)');
    expect(byName['bits.hi']!.display).toContain('0x5 (5)');
    expect(byName['bits.top']!.display).toContain('0x0 (0)');
    expect(byName['vals[1]']!.display).toBe('0x0009 (9)');
    expect(byName.label!.display).toBe('Hi');
    expect(byName.extra!.display).toBe('0x01020304 (16909060)');
    // Conditional version 1 omits extra and consumes fewer bytes.
    bytes[4] = 1;
    const app1 = applyTemplate(bytes, parsed.template);
    expect(app1.fields.some((f) => f.name === 'extra')).toBe(false);
    expect(app1.fields.find((f) => f.name === 'version')!.enumLabel).toBe('basic');
    expect(app1.size).toBe(parsed.template.size - 4);
    // Truncated input is flagged and later fields are marked with an em dash.
    const cut = applyTemplate(bytes.subarray(0, 20), parsed.template);
    expect(cut.truncated).toBe(true);
    expect(cut.fields.find((f) => f.name === 'label')!.display).toBe('\u2014');
    // Round-trip canonical object and strict unknown keys.
    const round = parseTemplate(JSON.stringify(templateToObject(parsed.template)));
    expect(round.ok).toBe(true);
    expect(parseTemplate(JSON.stringify({ name: 'x', endian: 'little', fields: [{ name: 'a', type: 'u8', expr: '1+1' }] })).ok).toBe(false);
    expect(parseTemplate(JSON.stringify({ name: 'x', endian: 'little', fields: [{ name: 'a', type: 'u8', count: 0 }] })).ok).toBe(false);
    expect(parseTemplate(JSON.stringify({ name: 'x', endian: 'little', fields: [{ name: 'a', type: 'struct', fields: [{ name: 'a', type: 'u8', when: { field: 'missing' } }] }] })).ok).toBe(false);
    expect(parseTemplate(JSON.stringify({ name: 'x', endian: 'little', fields: [{ name: 'a', type: 'u8', encoding: 'ascii' }] })).ok).toBe(false);
  });
});

describe('case workspace, reports and recipes', () => {
  it('validates cases, serializes round-trip and renders escaped reports', () => {
    const c = emptyCase('Audit <1>', 1000);
    c.notes = 'hello';
    c.files.push({
      name: 'a.bin',
      size: 3,
      sha256: 'a'.repeat(64),
      notes: 'file note',
      findings: [{ offset: 1, type: '<script>alert(1)</script>', confidence: 'low', reasons: ['x'] } as never],
      bookmarks: [{ id: 1, offset: 2, name: 'bm', length: 1 } as never],
      annotations: { labels: { '0x1': 'entry' }, comments: { '0x2': 'note & more' }, functions: { '0x3': 'fn' }, symbols: {} },
      evidence: [{ kind: 'hash', at: 5, summary: 'hashed' }],
    });
    c.history.push({ at: 10, action: 'add-file', detail: 'a.bin' });
    const text = serializeHexCase(c);
    const parsed = parseHexCase(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.name).toBe('Audit <1>');
    expect(parsed.value.files[0]!.findings!.length).toBe(1);
    expect(parsed.value.history[0]!.action).toBe('add-file');
    const html = caseToHtml(parsed.value);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script');
    const md = caseToMarkdown(parsed.value);
    expect(md).toContain('# Case: Audit <1>');
    expect(md).toContain('a.bin');
    expect(md).toContain('entry');
    expect(md).toContain('file note');
    // Strict imports.
    expect(parseHexCase('nope').ok).toBe(false);
    expect(parseHexCase(JSON.stringify({ format: 'xzvac-hex-case', version: 2 })).ok).toBe(false);
    expect(parseHexCase(JSON.stringify({ format: 'xzvac-hex-case', version: 1, name: 'x', files: [{ name: 'f', size: -4, sha256: 'bad' }] })).ok).toBe(true);
    const partial = parseHexCase(JSON.stringify({ format: 'xzvac-hex-case', version: 1, name: 'x', files: [{ name: 'f', size: -4, sha256: 'bad' }] }));
    if (partial.ok) expect(partial.value.files[0]).toMatchObject({ name: 'f', size: 0, sha256: '0'.repeat(64) });
  });

  it('accepts only allowlisted recipe ops', () => {
    const ok = parseRecipe(JSON.stringify([{ op: 'hash' }, { op: 'strings', minLength: 4, max: 50 }, { op: 'containers' }]));
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.steps.map((s) => s.op)).toEqual(['hash', 'strings', 'containers']);
    for (const bad of [
      '[]',
      'not json',
      JSON.stringify([{ op: 'exec' }]),
      JSON.stringify([{ op: 'hash', expr: '1' }]),
      JSON.stringify([{ op: 'strings', minLength: 0 }]),
      JSON.stringify([{ op: 'strings', max: 100001 }]),
      JSON.stringify(Array.from({ length: 51 }, () => ({ op: 'hash' }))),
    ]) expect(parseRecipe(bad).ok, bad).toBe(false);
  });
});

function ins(address: number, size: number, mnemonic: string, operands: string, target?: number): DisasmInstruction {
  return { offset: address - 0x401000, address, size, bytes: '00', mnemonic, operands, ...(target !== undefined ? { target } : {}) };
}

describe('disassembly code analysis', () => {
  const prog: DisasmInstruction[] = [
    ins(0x401000, 1, 'push', 'rbp'),
    ins(0x401001, 5, 'mov', 'eax, 0x402000'),
    ins(0x401006, 2, 'test', 'eax, eax'),
    ins(0x401008, 2, 'je', '0x401010', 0x401010),
    ins(0x40100e, 1, 'nop', ''),
    ins(0x40100f, 1, 'nop', ''),
    ins(0x401010, 5, 'call', '0x401020', 0x401020),
    ins(0x401015, 1, 'ret', ''),
    ins(0x401020, 2, 'xor', 'eax, eax'),
    ins(0x401022, 1, 'ret', ''),
  ];

  it('discovers functions, basic blocks, call graph and cross-references', () => {
    const map = manualAddressMap(0x400000, 0x4000);
    const analysis = analyzeCode(prog, {
      map,
      fileLength: 0x4000,
      symbols: new Map([[0x401000, 'main']]),
      entry: 0x401000,
      strings: [{ offset: 0x2000, length: 5, text: 'hello' }],
    });
    expect(analysis.functions.map((f) => f.name)).toEqual(['main', 'sub_00401020']);
    expect(analysis.functions[0]!.callees).toEqual([0x401020]);
    expect(analysis.functions[1]!.callers).toEqual([0x401000]);
    expect(analysis.functions[0]!.size).toBe(0x16);
    expect(analysis.blocks.length).toBeGreaterThanOrEqual(4);
    const strXref = analysis.xrefs.find((x) => x.kind === 'string');
    expect(strXref).toMatchObject({ from: 0x401001, to: 0x402000, offsetTo: 0x2000 });
    expect(strXref!.text).toContain('hello');
    expect(xrefsFrom(analysis, 0x401001)).toHaveLength(1);
    expect(xrefsTo(analysis, 0x401010).some((x) => x.kind === 'jump')).toBe(true);
    const firstBlock = analysis.blocks.find((b) => b.startAddress === 0x401000)!;
    expect(firstBlock.successors.length).toBe(2);
    // Manual extra function seeds are honoured.
    const extra = analyzeCode(prog, { functions: [0x401006] });
    expect(extra.functions.map((f) => f.address)).toContain(0x401006);
    expect(analyzeCode([], {}).functions).toEqual([]);
  });

  it('finds 4- and 8-byte pointers to mapped strings', async () => {
    const data = new Uint8Array(0x100);
    const str = 'target';
    data.set([...str].map((c) => c.charCodeAt(0)), 0x80);
    const map = manualAddressMap(0x400000, data.length);
    const addr = 0x400080;
    new DataView(data.buffer).setUint32(0x10, addr, true);
    data.fill(0xff, 0x14, 0x18);
    data[0x1c] = 0xff; data[0x1d] = 0xff; data[0x1e] = 0xff; data[0x1f] = 0x00;
    data.set([0x00, 0x40, 0x00, 0x80], 0x20);
    data.fill(0xff, 0x24, 0x28);
    data[0x3c] = 0xff; data[0x3d] = 0xff; data[0x3e] = 0xff; data[0x3f] = 0x00;
    new DataView(data.buffer).setBigUint64(0x40, BigInt(addr), true);
    data.fill(0xff, 0x48, 0x4c);
    const res = await findStringPointerXrefs(memorySource(data), map, [{ offset: 0x80, length: str.length, text: str }], { stride: 4 });
    expect(res.hits.some((h) => h.kind === 'pointer4-le' && h.fromOffset === 0x10)).toBe(true);
    expect(res.hits.some((h) => h.kind === 'pointer8-le' && h.fromOffset === 0x40)).toBe(true);
    expect(res.hits.every((h) => h.stringOffset === 0x80)).toBe(true);
    // Unmapped input or no strings returns empty.
    expect((await findStringPointerXrefs(memorySource(data), undefined, [])).hits).toEqual([]);
    // 8-byte pointer finder with manual map.
    const p8 = await findPointers(memorySource(data), map, { width: 8, stride: 8, max: 100 });
    expect(p8.hits.some((h) => h.offset === 0x40 && h.targetAddress === addr && h.width === 8)).toBe(true);
  });
});
