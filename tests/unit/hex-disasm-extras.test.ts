import { describe, expect, it } from 'vitest';
import { readSymbolLabels, readSymbols, formatSymbolLine } from '../../src/hex/symbols';
import { diffInstructions, instructionToken, type InstrToken } from '../../src/hex/disasm/instdiff';
import { disasmToJson, disasmToText } from '../../src/hex/disasm/export';
import { diffSameOffsets, diffToHtml } from '../../src/hex/diff';
import type { ByteSource } from '../../src/hex/source';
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

function buildElf32(): Uint8Array {
  const strtab = Buffer.from('\0main\0counter\0static_fn\0', 'ascii');
  const buf = Buffer.alloc(52 + 3 * 40 + strtab.length + 4 * 16);
  buf.write('\x7fELF', 0, 'binary');
  buf[4] = 1; // ELF32
  buf[5] = 1; // little-endian
  buf[6] = 1;
  buf.writeUInt16LE(3, 18); // x86
  buf.writeUInt32LE(52, 32); // e_shoff
  buf.writeUInt16LE(52, 40);
  buf.writeUInt16LE(40, 46);
  buf.writeUInt16LE(3, 48);
  buf.writeUInt16LE(0, 50);
  const sh = 52;
  strtab.copy(buf, 52 + 120);
  // Section 1: .strtab (type 3) at index 1, at 52 + 40.
  buf.writeUInt32LE(3, sh + 40 + 4);
  buf.writeUInt32LE(52 + 120, sh + 40 + 16);
  buf.writeUInt32LE(strtab.length, sh + 40 + 20);
  // Section 2: .symtab (type 2) at index 2, linking to 1.
  const symOff = 52 + 120 + strtab.length;
  buf.writeUInt32LE(2, sh + 80 + 4);
  buf.writeUInt32LE(symOff, sh + 80 + 16);
  buf.writeUInt32LE(4 * 16, sh + 80 + 20);
  buf.writeUInt32LE(1, sh + 80 + 24);
  buf.writeUInt32LE(16, sh + 80 + 36);
  // Sym 0 is the null symbol.
  const writeSym = (idx: number, nameOff: number, value: number, size: number, info: number) => {
    const at = symOff + idx * 16;
    buf.writeUInt32LE(nameOff, at);
    buf.writeUInt32LE(value, at + 4);
    buf.writeUInt32LE(size, at + 8);
    buf[at + 12] = info;
    buf[at + 14] = 1;
  };
  writeSym(1, 1, 0x08000100, 12, 0x12); // global function main
  writeSym(2, 6, 0x08000200, 4, 0x11); // global object counter
  // Local function (static) at 0x08000300.
  const localOff = symOff + 3 * 16;
  buf.writeUInt32LE(14, localOff);
  buf.writeUInt32LE(0x08000300, localOff + 4);
  buf.writeUInt32LE(8, localOff + 8);
  buf[localOff + 12] = 0x02; // STB_LOCAL, STT_FUNC
  buf[localOff + 14] = 1;
  return new Uint8Array(buf);
}

function buildPe32(): Uint8Array {
  const buf = Buffer.alloc(0x900);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x40, 0x3c);
  const pe = 0x40;
  buf.write('PE\0\0', pe, 'binary');
  buf.writeUInt16LE(0x14c, pe + 4);
  buf.writeUInt16LE(1, pe + 6);
  buf.writeUInt32LE(0x200, pe + 12); // symbol table
  buf.writeUInt32LE(2, pe + 16); // one symbol + one aux
  buf.writeUInt16LE(224, pe + 20);
  const opt = pe + 24;
  buf.writeUInt16LE(0x10b, opt);
  buf.writeUInt32LE(0x400000, opt + 28); // image base
  const sec = opt + 224;
  buf.write('.text\0\0\0', sec, 'ascii');
  buf.writeUInt32LE(0x1000, sec + 8);
  buf.writeUInt32LE(0x1000, sec + 12);
  buf.writeUInt32LE(0x1000, sec + 16);
  buf.writeUInt32LE(0x400, sec + 20);
  // Symbol at 0x200: "start" value 0x10 in section 1; aux follows.
  buf.write('start\0\0\0', 0x200, 'ascii');
  buf.writeUInt32LE(0x10, 0x208);
  buf.writeInt16LE(1, 0x20c);
  buf.writeUInt16LE(0x20, 0x20e);
  buf[0x210] = 2; // static
  buf[0x211] = 1; // one aux entry
  return new Uint8Array(buf);
}

describe('ELF and PE symbol reader', () => {
  it('reads ELF symtab functions, objects and local names', async () => {
    const symbols = await readSymbols(memorySource(buildElf32()));
    expect(symbols.map((s) => [s.name, s.address, s.kind, s.source])).toEqual([
      ['main', 0x08000100, 'function', 'elf'],
      ['counter', 0x08000200, 'object', 'elf'],
      ['static_fn', 0x08000300, 'function', 'elf'],
    ]);
    const labels = await readSymbolLabels(memorySource(buildElf32()));
    expect(labels.get(0x08000100)).toBe('main');
    expect(formatSymbolLine(symbols[0]!)).toContain('0x08000100 function main');
  });

  it('reads PE COFF symbols and skips aux entries', async () => {
    const symbols = await readSymbols(memorySource(buildPe32()));
    expect(symbols).toEqual([{ name: 'start', address: 0x401010, kind: 'function', source: 'pe' }]);
    const labels = await readSymbolLabels(memorySource(buildPe32()));
    expect(labels.get(0x401010)).toBe('start');
  });

  it('ignores non-ELF/PE data and malformed headers without throwing', async () => {
    expect(await readSymbols(memorySource(new Uint8Array(0)))).toEqual([]);
    expect(await readSymbols(memorySource(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46])))).toEqual([]);
    expect(await readSymbols(memorySource(Uint8Array.from([0x4d, 0x5a, 1, 2, 3, 4, 5, 6])))).toEqual([]);
  });
});

describe('disassembly export', () => {
  const insns: DisasmInstruction[] = [
    { offset: 0, address: 0x1000, size: 1, bytes: '55', mnemonic: 'push', operands: 'rbp' },
    { offset: 1, address: 0x1001, size: 5, bytes: 'e800000000', mnemonic: 'call', operands: '0x1010', target: 0x1010 },
    { offset: 6, address: 0x1006, size: 1, bytes: 'c3', mnemonic: 'ret', operands: '' },
  ];
  it('formats text with confirmed symbol and guessed labels', () => {
    const text = disasmToText(insns, {
      file: 'demo.elf',
      arch: 'x86_64',
      archLabel: 'x86-64',
      startOffset: 0,
      symbols: new Map([[0x1000, 'main']]),
      guesses: new Map([[0x1006, 'sub_00001006']]),
    });
    expect(text).toContain('; File: demo.elf');
    expect(text).toContain('main:');
    expect(text).toContain('; guessed sub_00001006:');
    expect(text).toContain('E8 00 00 00 00');
    expect(text).toContain('call 0x1010');
  });
  it('formats JSON with labels and target fields', () => {
    const parsed = JSON.parse(
      disasmToJson(insns, {
        arch: 'x86_64',
        symbols: new Map([[0x1000, 'main']]),
        generatedAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    expect(parsed.format).toBe('xzvac-hex-disasm');
    expect(parsed.instructions[0]).toMatchObject({ address: 0x1000, label: 'main', labelSource: 'symbol' });
    expect(parsed.instructions[1]).toMatchObject({ target: 0x1010 });
    expect(parsed.generatedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('instruction-level diff', () => {
  const tok = (text: string, addr: number): InstrToken => {
    const [mnemonic, ...rest] = text.split(' ');
    const operands = rest.join(' ');
    return instructionToken({ offset: addr - 0x1000, address: addr, size: 1, bytes: '00', mnemonic: mnemonic!, operands });
  };
  it('classifies changed instructions and added/removed rows', () => {
    const a = [tok('mov eax, 1', 0x1000), tok('add eax, 2', 0x1005), tok('ret', 0x1007)];
    const b = [tok('mov eax, 1', 0x1000), tok('add eax, 3', 0x1005), tok('nop', 0x1007), tok('ret', 0x1008)];
    const diff = diffInstructions(a, b);
    expect(diff.same).toBe(2);
    expect(diff.changed).toBe(1);
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(0);
    expect(diff.rows.map((r) => r.kind)).toEqual(['same', 'changed', 'added', 'same']);
    expect(diff.rows[2]?.b?.text).toBe('nop');
  });
  it('handles identical and empty listings', () => {
    const a = [tok('ret', 0x1000)];
    expect(diffInstructions(a, a)).toMatchObject({ same: 1, changed: 0, added: 0, removed: 0 });
    expect(diffInstructions([], [])).toMatchObject({ rows: [], same: 0 });
  });
});

describe('standalone HTML diff report', () => {
  it('escapes names and includes previews', () => {
    const a = new TextEncoder().encode('<abc>');
    const b = new TextEncoder().encode('<xbc>');
    const res = diffSameOffsets(a, b);
    const html = diffToHtml(res, {
      nameA: '<evil>&"',
      nameB: 'b.bin',
      generatedAt: '2026-01-01T00:00:00.000Z',
      previews: [{ index: 0, aBytes: a, bBytes: b, aTruncated: false, bTruncated: false }],
    });
    expect(html).toContain('&lt;evil&gt;&amp;&quot;');
    expect(html).not.toContain('<evil>');
    expect(html).toContain('<pre>');
    expect(html).toContain('3C 61 62 63 3E');
    expect(html).toContain('Generated 2026-01-01T00:00:00.000Z');
    expect(html).not.toMatch(/<script/i);
  });
});
