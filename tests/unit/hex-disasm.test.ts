import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import MCapstone from '../../src/hex/disasm/vendor/capstone.js';
import {
  DISASM_ARCHS,
  closeCapstoneDecoders,
  detectDisasmArch,
  disassembleWithCapstone,
  guessFunctionLabels,
  isDisasmArch,
  parseBranchTarget,
  type CapstoneModule,
  type DisasmArch,
  type DisasmInstruction,
} from '../../src/hex/disasm';

let cs: CapstoneModule;

beforeAll(async () => {
  const wasm = readFileSync(fileURLToPath(new URL('../../src/hex/disasm/vendor/capstone.wasm', import.meta.url)));
  cs = (await MCapstone({ wasmBinary: wasm })) as unknown as CapstoneModule;
});

/** Expected rows generated with native Capstone (Python capstone 5.0.7, core cs_version 1280). */
const NATIVE_FIXTURES: Record<DisasmArch, { hex: string; addr: number; rows: Array<[number, number, string, string, string]> }> = {
  x86_64: {
    hex: '554889e5b801000000c3e8000000007405ebf9',
    addr: 0x401000,
    rows: [
      [0x401000, 1, '55', 'push', 'rbp'],
      [0x401001, 3, '4889e5', 'mov', 'rbp, rsp'],
      [0x401004, 5, 'b801000000', 'mov', 'eax, 1'],
      [0x401009, 1, 'c3', 'ret', ''],
      [0x40100a, 5, 'e800000000', 'call', '0x40100f'],
      [0x40100f, 2, '7405', 'je', '0x401016'],
      [0x401011, 2, 'ebf9', 'jmp', '0x40100c'],
    ],
  },
  x86: {
    hex: '5589e5b801000000c3e8000000007405',
    addr: 0x401000,
    rows: [
      [0x401000, 1, '55', 'push', 'ebp'],
      [0x401001, 2, '89e5', 'mov', 'ebp, esp'],
      [0x401003, 5, 'b801000000', 'mov', 'eax, 1'],
      [0x401008, 1, 'c3', 'ret', ''],
      [0x401009, 5, 'e800000000', 'call', '0x40100e'],
      [0x40100e, 2, '7405', 'je', '0x401015'],
    ],
  },
  arm: {
    hex: '00482de904b08de20000a0e31eff2fe1',
    addr: 0x8000000,
    rows: [
      [0x8000000, 4, '00482de9', 'push', '{fp, lr}'],
      [0x8000004, 4, '04b08de2', 'add', 'fp, sp, #4'],
      [0x8000008, 4, '0000a0e3', 'mov', 'r0, #0'],
      [0x800000c, 4, '1eff2fe1', 'bx', 'lr'],
    ],
  },
  thumb: {
    hex: '80b500af002080bd',
    addr: 0x8000000,
    rows: [
      [0x8000000, 2, '80b5', 'push', '{r7, lr}'],
      [0x8000002, 2, '00af', 'add', 'r7, sp, #0'],
      [0x8000004, 2, '0020', 'movs', 'r0, #0'],
      [0x8000006, 2, '80bd', 'pop', '{r7, pc}'],
    ],
  },
  arm64: {
    hex: 'fd7bbfa9fd03009120008052fd7bbfa9c0035fd6',
    addr: 0x400000,
    rows: [
      [0x400000, 4, 'fd7bbfa9', 'stp', 'x29, x30, [sp, #-0x10]!'],
      [0x400004, 4, 'fd030091', 'mov', 'x29, sp'],
      [0x400008, 4, '20008052', 'mov', 'w0, #1'],
      [0x40000c, 4, 'fd7bbfa9', 'stp', 'x29, x30, [sp, #-0x10]!'],
      [0x400010, 4, 'c0035fd6', 'ret', ''],
    ],
  },
  mips32le: {
    hex: 'e0ffbd270400bfaf000000000800e00300000000',
    addr: 0x80000000,
    rows: [
      [0x80000000, 4, 'e0ffbd27', 'addiu', '$sp, $sp, -0x20'],
      [0x80000004, 4, '0400bfaf', 'sw', '$ra, 4($sp)'],
      [0x80000008, 4, '00000000', 'nop', ''],
      [0x8000000c, 4, '0800e003', 'jr', '$ra'],
      [0x80000010, 4, '00000000', 'nop', ''],
    ],
  },
  mips32be: {
    hex: '27bdffe0afbf00040000000003e0000800000000',
    addr: 0x80000000,
    rows: [
      [0x80000000, 4, '27bdffe0', 'addiu', '$sp, $sp, -0x20'],
      [0x80000004, 4, 'afbf0004', 'sw', '$ra, 4($sp)'],
      [0x80000008, 4, '00000000', 'nop', ''],
      [0x8000000c, 4, '03e00008', 'jr', '$ra'],
      [0x80000010, 4, '00000000', 'nop', ''],
    ],
  },
  mips64le: {
    hex: 'e0ffbd670400bfff000000000800e00300000000',
    addr: 0x80000000,
    rows: [
      [0x80000000, 4, 'e0ffbd67', 'daddiu', '$sp, $sp, -0x20'],
      [0x80000004, 4, '0400bfff', 'sd', '$ra, 4($sp)'],
      [0x80000008, 4, '00000000', 'nop', ''],
      [0x8000000c, 4, '0800e003', 'jr', '$ra'],
      [0x80000010, 4, '00000000', 'nop', ''],
    ],
  },
  mips64be: {
    hex: '67bdffe0ffbf00040000000003e0000800000000',
    addr: 0x80000000,
    rows: [
      [0x80000000, 4, '67bdffe0', 'daddiu', '$sp, $sp, -0x20'],
      [0x80000004, 4, 'ffbf0004', 'sd', '$ra, 4($sp)'],
      [0x80000008, 4, '00000000', 'nop', ''],
      [0x8000000c, 4, '03e00008', 'jr', '$ra'],
      [0x80000010, 4, '00000000', 'nop', ''],
    ],
  },
  riscv32: {
    hex: '930100001305100067000000',
    addr: 0x80000000,
    rows: [
      [0x80000000, 4, '93010000', 'mv', 'gp, zero'],
      [0x80000004, 4, '13051000', 'addi', 'a0, zero, 1'],
      [0x80000008, 4, '67000000', 'jr', 'zero'],
    ],
  },
  riscv64: {
    hex: '130101ff2330810067800000',
    addr: 0x80000000,
    rows: [
      [0x80000000, 4, '130101ff', 'addi', 'sp, sp, -0x10'],
      [0x80000004, 4, '23308100', 'sd', 's0, 0(sp)'],
      [0x80000008, 4, '67800000', 'ret', ''],
    ],
  },
  ppc32be: {
    hex: '7c0802a69421fff0900100044e800020',
    addr: 0x10000,
    rows: [
      [0x10000, 4, '7c0802a6', 'mflr', 'r0'],
      [0x10004, 4, '9421fff0', 'stwu', 'r1, -0x10(r1)'],
      [0x10008, 4, '90010004', 'stw', 'r0, 4(r1)'],
      [0x1000c, 4, '4e800020', 'blr', ''],
    ],
  },
  ppc64be: {
    hex: '7c0802a69421fff04e800020',
    addr: 0x10000,
    rows: [
      [0x10000, 4, '7c0802a6', 'mflr', 'r0'],
      [0x10004, 4, '9421fff0', 'stwu', 'r1, -0x10(r1)'],
      [0x10008, 4, '4e800020', 'blr', ''],
    ],
  },
};

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)!.map((x) => parseInt(x, 16)));
}

function rowOf(ins: DisasmInstruction): [number, number, string, string, string] {
  return [ins.address, ins.size, ins.bytes, ins.mnemonic, ins.operands];
}

describe('disassembly architecture detection', () => {
  function elf(machine: number, cls: 1 | 2, le: boolean, entry = 0): Uint8Array {
    const b = new Uint8Array(cls === 2 ? 64 : 52);
    b.set([0x7f, 0x45, 0x4c, 0x46, cls, le ? 1 : 2, 1], 0);
    const v = new DataView(b.buffer);
    v.setUint16(18, machine, le);
    if (cls === 2) v.setBigUint64(24, BigInt(entry), le);
    else v.setUint32(24, entry >>> 0, le);
    return b;
  }
  function pe(machine: number): Uint8Array {
    const b = new Uint8Array(0x100);
    b[0] = 0x4d;
    b[1] = 0x5a;
    new DataView(b.buffer).setUint32(0x3c, 0x80, true);
    b.set([0x50, 0x45, 0, 0], 0x80);
    new DataView(b.buffer).setUint16(0x84, machine, true);
    return b;
  }
  function uimage(arch: number): Uint8Array {
    const b = new Uint8Array(64);
    b.set([0x27, 0x05, 0x19, 0x56], 0);
    b[28] = 5; // Linux
    b[29] = arch;
    return b;
  }

  it('pre-selects from ELF headers for every supported family', () => {
    expect(detectDisasmArch(elf(40, 1, true, 0x1000))?.arch).toBe('arm');
    expect(detectDisasmArch(elf(40, 1, true, 0x1001))?.arch).toBe('thumb');
    expect(detectDisasmArch(elf(40, 1, true, 0x1001))?.reasons.join(' ')).toContain('Thumb');
    expect(detectDisasmArch(elf(183, 2, true))?.arch).toBe('arm64');
    expect(detectDisasmArch(elf(62, 2, true))?.arch).toBe('x86_64');
    expect(detectDisasmArch(elf(3, 1, true))?.arch).toBe('x86');
    expect(detectDisasmArch(elf(8, 1, true))?.arch).toBe('mips32le');
    expect(detectDisasmArch(elf(8, 1, false))?.arch).toBe('mips32be');
    expect(detectDisasmArch(elf(8, 2, true))?.arch).toBe('mips64le');
    expect(detectDisasmArch(elf(8, 2, false))?.arch).toBe('mips64be');
    expect(detectDisasmArch(elf(243, 1, true))?.arch).toBe('riscv32');
    expect(detectDisasmArch(elf(243, 2, true))?.arch).toBe('riscv64');
    expect(detectDisasmArch(elf(20, 1, false))?.arch).toBe('ppc32be');
    expect(detectDisasmArch(elf(21, 2, false))?.arch).toBe('ppc64be');
    const arm = detectDisasmArch(elf(40, 1, true));
    expect(arm?.source).toBe('ELF');
    expect(arm?.detail).toContain('ELF');
    expect(arm?.reasons.length).toBeGreaterThan(1);
  });

  it('pre-selects from PE and uImage headers and rejects unknown/truncated headers', () => {
    expect(detectDisasmArch(pe(0x14c))?.arch).toBe('x86');
    expect(detectDisasmArch(pe(0x8664))?.arch).toBe('x86_64');
    expect(detectDisasmArch(pe(0xaa64))?.arch).toBe('arm64');
    expect(detectDisasmArch(pe(0x1c0))?.arch).toBe('arm');
    expect(detectDisasmArch(pe(0x5064))?.arch).toBe('riscv64');
    expect(detectDisasmArch(pe(0x9999))).toBeUndefined();
    expect(detectDisasmArch(uimage(2))?.arch).toBe('arm');
    expect(detectDisasmArch(uimage(24))?.arch).toBe('x86_64');
    expect(detectDisasmArch(uimage(22))?.arch).toBe('arm64');
    expect(detectDisasmArch(uimage(26))?.arch).toBe('riscv64');
    expect(detectDisasmArch(uimage(99))).toBeUndefined();
    expect(detectDisasmArch(new Uint8Array(0))).toBeUndefined();
    expect(detectDisasmArch(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]))).toBeUndefined();
    expect(detectDisasmArch(pe(0x14c).slice(0, 50))).toBeUndefined();
  });

  it('fuzzes 10,000 random headers without throwing', { timeout: 60_000 }, () => {
    let seed = 0x12345678;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let i = 0; i < 10000; i++) {
      const len = rand() % 96;
      const b = new Uint8Array(len);
      for (let j = 0; j < len; j++) b[j] = rand() & 0xff;
      // Frequently plant a known magic so parsers see the interesting paths.
      if (i % 3 === 0 && len >= 4) b.set([0x7f, 0x45, 0x4c, 0x46], 0);
      if (i % 3 === 1 && len >= 2) b.set([0x4d, 0x5a], 0);
      if (i % 3 === 2 && len >= 4) b.set([0x27, 0x05, 0x19, 0x56], 0);
      const res = detectDisasmArch(b);
      if (res) {
        expect(isDisasmArch(res.arch)).toBe(true);
        expect(res.reasons.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('Capstone decoding matches native Capstone on fixtures', () => {
  for (const arch of Object.keys(NATIVE_FIXTURES) as DisasmArch[]) {
    it(`${arch} matches native Capstone`, () => {
      const fx = NATIVE_FIXTURES[arch];
      const bytes = hexBytes(fx.hex);
      const res = disassembleWithCapstone(cs, bytes, arch, fx.addr);
      expect(res.failedBytes).toBe(0);
      expect(res.totalBytes).toBe(bytes.length);
      expect(res.truncated).toBe(false);
      expect(res.instructions.map(rowOf)).toEqual(fx.rows);
      // Offsets are relative to the slice, addresses are absolute.
      expect(res.instructions.map((i) => i.offset)).toEqual(
        fx.rows.map(([addr]) => addr - fx.addr),
      );
    });
  }

  it('handles empty input and respects maxInstructions with truncation', () => {
    expect(disassembleWithCapstone(cs, new Uint8Array(0), 'x86_64', 0x1000)).toEqual({
      instructions: [],
      failedBytes: 0,
      totalBytes: 0,
      truncated: false,
    });
    const bytes = hexBytes(NATIVE_FIXTURES.x86_64.hex);
    const partial = disassembleWithCapstone(cs, bytes, 'x86_64', 0x401000, { maxInstructions: 3 });
    expect(partial.instructions.map((i) => i.mnemonic)).toEqual(['push', 'mov', 'mov']);
    expect(partial.truncated).toBe(true);
    expect(partial.instructions.every((i) => i.offset + i.size <= bytes.length)).toBe(true);
  });

  it('emits .byte rows for undecodable bytes and resumes after them', () => {
    // ARM64: 0xffffffff is invalid, followed by a valid `mov x0, #1`.
    const a64 = hexBytes('ffffffff20008052');
    const r64 = disassembleWithCapstone(cs, a64, 'arm64', 0x400000);
    expect(r64.failedBytes).toBe(4);
    expect(r64.instructions.map((i) => i.mnemonic)).toEqual(['.byte', '.byte', '.byte', '.byte', 'mov']);
    expect(r64.instructions.slice(0, 4).map((i) => i.address)).toEqual([0x400000, 0x400001, 0x400002, 0x400003]);
    expect(r64.instructions.slice(0, 4).every((i) => i.invalid === true && i.size === 1)).toBe(true);
    expect(r64.instructions[4]).toMatchObject({ address: 0x400004, mnemonic: 'mov', operands: 'w0, #1' });

    // ARM: invalid 0xffffffff then valid mov r0,#0 at the next word boundary.
    const arm = hexBytes('ffffffff0000a0e3');
    const rArm = disassembleWithCapstone(cs, arm, 'arm', 0x8000000);
    expect(rArm.failedBytes).toBe(4);
    expect(rArm.instructions.map((i) => i.mnemonic)).toEqual(['.byte', '.byte', '.byte', '.byte', 'mov']);
    expect(rArm.instructions[4]?.address).toBe(0x8000004);

    // x86: 0f 0f is invalid; the next byte is decoded (or fails) but decoding does not stop.
    const x86 = hexBytes('0f0fc3');
    const r86 = disassembleWithCapstone(cs, x86, 'x86_64', 0x1000);
    expect(r86.failedBytes).toBeGreaterThanOrEqual(1);
    expect(r86.instructions.some((i) => i.invalid)).toBe(true);
    expect(r86.instructions.at(-1)?.mnemonic).toBe('ret');
  });

  it('fuzzes 10,000 random slices across architectures without throwing or hanging', { timeout: 60_000 }, () => {
    let seed = 0xdecafbad;
    const rand = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed;
    };
    for (let i = 0; i < 10000; i++) {
      const arch = DISASM_ARCHS[i % DISASM_ARCHS.length]!.id;
      const len = rand() % 32;
      const b = new Uint8Array(len);
      for (let j = 0; j < len; j++) b[j] = rand() & 0xff;
      const address = (rand() & 0xffff) * 4096;
      const res = disassembleWithCapstone(cs, b, arch, address, { maxInstructions: 8 });
      expect(res.totalBytes).toBe(len);
      expect(res.failedBytes).toBeLessThanOrEqual(len);
      let lastOffset = -1;
      for (const ins of res.instructions) {
        expect(ins.offset).toBeGreaterThanOrEqual(0);
        expect(ins.offset + ins.size).toBeLessThanOrEqual(len);
        expect(ins.address).toBe(address + ins.offset);
        expect(ins.bytes.length).toBe(ins.size * 2);
        expect(ins.mnemonic.length).toBeGreaterThan(0);
        if (!ins.invalid) expect(ins.offset).toBeGreaterThanOrEqual(lastOffset);
        lastOffset = Math.max(lastOffset, ins.offset);
      }
    }
  });
});

describe('branch targets and guessed function labels', () => {
  it('parses direct branch and call targets and ignores indirect forms', () => {
    expect(parseBranchTarget('x86_64', 0x401000, 'call', '0x401050')).toBe(0x401050);
    expect(parseBranchTarget('x86_64', 0x401000, 'jne', '0x401010')).toBe(0x401010);
    expect(parseBranchTarget('x86_64', 0x401000, 'jmp', 'qword ptr [rip + 0x2000]')).toBeUndefined();
    expect(parseBranchTarget('x86_64', 0x401000, 'jmp', 'rax')).toBeUndefined();
    expect(parseBranchTarget('x86_64', 0x401000, 'mov', 'eax, 1')).toBeUndefined();
    expect(parseBranchTarget('arm', 0x8000000, 'bl', '#0x8000100')).toBe(0x8000100);
    expect(parseBranchTarget('arm', 0x8000000, 'beq', '#0x8000104')).toBe(0x8000104);
    expect(parseBranchTarget('arm', 0x8000000, 'bx', 'lr')).toBeUndefined();
    expect(parseBranchTarget('thumb', 0x8000000, 'b', '#0x8000010')).toBe(0x8000010);
    expect(parseBranchTarget('arm64', 0x400000, 'bl', '#0x401000')).toBe(0x401000);
    expect(parseBranchTarget('arm64', 0x400000, 'b.eq', '#0x400040')).toBe(0x400040);
    expect(parseBranchTarget('mips32le', 0x80000000, 'jal', '0x8000100')).toBe(0x8000100);
    expect(parseBranchTarget('mips32le', 0x80000000, 'jr', '$ra')).toBeUndefined();
    expect(parseBranchTarget('riscv64', 0x80000000, 'beq', 'a0, a1, 0x8000020')).toBe(0x8000020);
    expect(parseBranchTarget('riscv64', 0x80000000, 'jal', 'ra, 0x8000080')).toBe(0x8000080);
    expect(parseBranchTarget('ppc32be', 0x10000, 'bl', '0x10020')).toBe(0x10020);
    expect(parseBranchTarget('ppc32be', 0x10000, 'blr', '')).toBeUndefined();
  });

  it('labels guessed function starts from direct calls landing on listed instructions', () => {
    // call +1 (target 0x1006), nop at 0x1005, ret at 0x1006.
    const bytes = hexBytes('e80100000090c3');
    const res = disassembleWithCapstone(cs, bytes, 'x86_64', 0x1000);
    expect(res.instructions[0]).toMatchObject({ mnemonic: 'call', target: 0x1006 });
    const labels = guessFunctionLabels(res.instructions);
    expect(labels.get(0x1006)).toBe('sub_00001006');
    expect(labels.size).toBe(1);
    // A conditional branch is not a call target guess.
    const jumpOnly = disassembleWithCapstone(cs, hexBytes('7405'), 'x86_64', 0x1000);
    expect(guessFunctionLabels(jumpOnly.instructions).size).toBe(0);
    // Calls to addresses outside the listed range get no label.
    const outside = disassembleWithCapstone(cs, hexBytes('e800000000'), 'x86_64', 0x1000);
    expect(guessFunctionLabels(outside.instructions).size).toBe(0);
  });

  it('closes decoders safely', () => {
    expect(() => closeCapstoneDecoders(cs)).not.toThrow();
    // Decoding still works after close (a fresh decoder is created).
    expect(disassembleWithCapstone(cs, hexBytes('c3'), 'x86_64', 0).instructions[0]?.mnemonic).toBe('ret');
  });
});
