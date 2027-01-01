/**
 * Disassembly architecture detection from ELF, PE and uImage headers, plus
 * branch-target parsing and guessed function labels. Pure and bounds-checked.
 */
import {
  DISASM_ARCHS,
  type DisasmArch,
  type DisasmDetection,
  type DisasmInstruction,
} from './types';

function u16(b: Uint8Array, off: number, le: boolean): number | undefined {
  if (off < 0 || off + 2 > b.length) return undefined;
  return le ? b[off]! | (b[off + 1]! << 8) : (b[off]! << 8) | b[off + 1]!;
}

function u32(b: Uint8Array, off: number, le: boolean): number | undefined {
  if (off < 0 || off + 4 > b.length) return undefined;
  const v = le
    ? b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)
    : (b[off]! << 24) | (b[off + 1]! << 16) | (b[off + 2]! << 8) | b[off + 3]!;
  return v >>> 0;
}

const ELF_MACHINE: Record<number, string> = {
  3: 'x86',
  8: 'MIPS',
  20: 'PowerPC',
  21: 'PowerPC64',
  40: 'ARM',
  62: 'x86-64',
  183: 'AArch64',
  243: 'RISC-V',
};

function detectElf(h: Uint8Array): DisasmDetection | undefined {
  if (h.length < 20) return undefined;
  if (h[0] !== 0x7f || h[1] !== 0x45 || h[2] !== 0x4c || h[3] !== 0x46) return undefined;
  const cls = h[4];
  const data = h[5];
  if ((cls !== 1 && cls !== 2) || (data !== 1 && data !== 2)) return undefined;
  const is64 = cls === 2;
  const le = data === 1;
  const machine = u16(h, 18, le);
  if (machine === undefined) return undefined;
  const name = ELF_MACHINE[machine];
  if (!name) return undefined;
  const entry = u32(h, 24, le);
  const reasons = [
    `ELF header: ${is64 ? '64-bit' : '32-bit'} ${le ? 'little' : 'big'}-endian image, e_machine=${machine} (${name})`,
  ];
  const detail = `ELF e_machine=${machine} (${name})`;
  let arch: DisasmArch | undefined;
  switch (machine) {
    case 3:
      arch = is64 ? 'x86_64' : 'x86';
      break;
    case 62:
      arch = 'x86_64';
      break;
    case 183:
      arch = 'arm64';
      break;
    case 40:
      if (is64) return undefined;
      arch = entry !== undefined && (entry & 1) === 1 ? 'thumb' : 'arm';
      reasons.push(
        arch === 'thumb'
          ? 'ARM program entry has bit 0 set, so Thumb (T32) was selected'
          : 'ARM program entry has bit 0 clear, so ARM (A32) was selected',
      );
      break;
    case 8:
      arch = is64 ? (le ? 'mips64le' : 'mips64be') : le ? 'mips32le' : 'mips32be';
      break;
    case 243:
      arch = is64 ? 'riscv64' : 'riscv32';
      break;
    case 20:
      arch = 'ppc32be';
      break;
    case 21:
      arch = le ? undefined : 'ppc64be';
      if (!arch) return undefined;
      break;
    default:
      return undefined;
  }
  if (!arch) return undefined;
  reasons.push(`Mode: ${disasmArchInfoLabel(arch)}; override it above if the file is unusual.`);
  return { arch, source: 'ELF', detail, reasons };
}

function disasmArchInfoLabel(arch: DisasmArch): string {
  return DISASM_ARCHS.find((a) => a.id === arch)?.label ?? arch;
}

const PE_MACHINE: Record<number, DisasmArch> = {
  0x014c: 'x86',
  0x8664: 'x86_64',
  0x01c0: 'arm',
  0x01c2: 'thumb',
  0x01c4: 'thumb',
  0xaa64: 'arm64',
  0x01f0: 'ppc32be',
  0x01f1: 'ppc64be',
  0x5032: 'riscv32',
  0x5064: 'riscv64',
};

function detectPe(h: Uint8Array): DisasmDetection | undefined {
  if (h.length < 0x40 || h[0] !== 0x4d || h[1] !== 0x5a) return undefined;
  const peOff = u32(h, 0x3c, true);
  if (peOff === undefined || peOff + 6 > h.length) return undefined;
  if (h[peOff] !== 0x50 || h[peOff + 1] !== 0x45 || h[peOff + 2] !== 0 || h[peOff + 3] !== 0) return undefined;
  const machine = u16(h, peOff + 4, true);
  if (machine === undefined) return undefined;
  const arch = PE_MACHINE[machine];
  if (!arch) return undefined;
  const hex = `0x${machine.toString(16).padStart(4, '0')}`;
  return {
    arch,
    source: 'PE',
    detail: `PE machine=${hex}`,
    reasons: [
      `PE header: machine ${hex} maps to ${disasmArchInfoLabel(arch)}`,
      'Mode was selected from the COFF machine field; override it above if needed.',
    ],
  };
}

const UIMAGE_ARCH: Record<number, { arch: DisasmArch; name: string; note?: string }> = {
  2: { arch: 'arm', name: 'ARM' },
  3: { arch: 'x86', name: 'x86' },
  5: { arch: 'mips32be', name: 'MIPS' },
  6: { arch: 'mips64be', name: 'MIPS64' },
  7: { arch: 'ppc32be', name: 'PowerPC' },
  22: { arch: 'arm64', name: 'ARM64' },
  24: { arch: 'x86_64', name: 'x86-64' },
  26: { arch: 'riscv64', name: 'RISC-V' },
};

function detectUImage(h: Uint8Array): DisasmDetection | undefined {
  if (h.length < 30) return undefined;
  if (h[0] !== 0x27 || h[1] !== 0x05 || h[2] !== 0x19 || h[3] !== 0x56) return undefined;
  const code = h[29]!;
  const mapped = UIMAGE_ARCH[code];
  if (!mapped) return undefined;
  const reasons = [`uImage header: ih_arch=${code} (${mapped.name})`];
  if (mapped.note) reasons.push(mapped.note);
  reasons.push('Architecture pre-selected from the uImage header; override it above if needed.');
  return { arch: mapped.arch, source: 'uImage', detail: `uImage ih_arch=${code} (${mapped.name})`, reasons };
}

/** Detect a likely disassembly architecture from the first header bytes. */
export function detectDisasmArch(header: Uint8Array): DisasmDetection | undefined {
  return detectElf(header) ?? detectPe(header) ?? detectUImage(header);
}

// ------------------------------------------------------------------ branch targets

const BRANCH_RE =
  /^(?:b|bl|blx|bx|beq|bne|bcs|bhs|bcc|blo|bmi|bpl|bvs|bvc|bhi|bls|bge|blt|bgt|ble|bal|cbz|cbnz|tbz|tbnz|b\.[a-z]{2}|bl\.[a-z]{2}|j[a-z0-9]+|loop[a-z]*|jal|jr|jalr|beqz|bnez|blez|bgez|bltz|bgtz|ba|bla|bdnz|bdz|beql|bnel|bgtzl|blezl|bgezl|bltzl|bgtzal|blezal|bgezal|bltzal|bc1t|bc1f|bctr|bctrl|call|callq|lcall)$/;

const CALL_RE = /^(?:bl|blx|bal|jal|jalr|call|callq|lcall|bcl|bgezal|bltzal|bl\.[a-z]+)$/;

const NO_TARGET = new Set([
  'bx',
  'br',
  'blr',
  'bctr',
  'bctrl',
  'jr',
  'jalr',
  'ret',
]);

function mnBase(m: string): string {
  return m.trim().toLowerCase();
}

function isBranchMnemonic(m: string): boolean {
  return BRANCH_RE.test(mnBase(m));
}

function isCallMnemonic(m: string): boolean {
  return CALL_RE.test(mnBase(m));
}

/**
 * Absolute direct branch/call target when the operands name one. Indirect
 * branches (registers, memory, `ptr` operands) return undefined.
 */
export function parseBranchTarget(
  _arch: DisasmArch,
  _address: number,
  mnemonic: string,
  operands: string,
): number | undefined {
  const mn = mnBase(mnemonic);
  if (!mn || !isBranchMnemonic(mn) || NO_TARGET.has(mn)) return undefined;
  const ops = operands.trim();
  if (!ops) return undefined;
  const lower = ops.toLowerCase();
  if (lower.includes('ptr') || lower.includes('[') || lower.includes('(') && !lower.includes('0x')) return undefined;
  // The target is printed as 0x...; take the last hex number (branch targets
  // come last in ARM64/MIPS/RISC-V/PPC multi-operand forms).
  const matches = [...ops.matchAll(/0x([0-9a-f]+)/gi)];
  if (!matches.length) return undefined;
  // x86 indirect memory forms like `qword ptr [rip + 0x123]` were rejected above.
  const last = matches[matches.length - 1]![1]!;
  const value = parseInt(last, 16);
  if (!Number.isSafeInteger(value) || value < 0) return undefined;
  return value;
}

/** Guess function starts from direct call targets that land on listed instructions. */
export function guessFunctionLabels(
  instructions: readonly DisasmInstruction[],
): Map<number, string> {
  const labels = new Map<number, string>();
  if (!instructions.length) return labels;
  const starts = new Set<number>();
  for (const ins of instructions) starts.add(ins.address);
  for (const ins of instructions) {
    if (ins.invalid || ins.target === undefined) continue;
    if (!isCallMnemonic(ins.mnemonic)) continue;
    if (!starts.has(ins.target)) continue;
    if (ins.target === ins.address) continue;
    if (!labels.has(ins.target)) {
      labels.set(ins.target, `sub_${ins.target.toString(16).padStart(8, '0')}`);
    }
  }
  return labels;
}

/** True when the mnemonic looks like a branch or call (for UI/hints). */
export function isBranchLike(mnemonic: string): boolean {
  return isBranchMnemonic(mnemonic);
}
