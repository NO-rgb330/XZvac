/**
 * Capstone decoding engine shared by the Disassembly worker and unit tests.
 * The Capstone WASM module is injected so the worker can lazy-load it.
 */
import type { DisasmArch, DisasmInstruction, DisasmResult } from './types';
import { disasmArchInfo } from './types';
import { parseBranchTarget } from './detect';

export interface CapstoneInsn {
  id: number;
  address: bigint | number;
  size: number;
  bytes: number[];
  mnemonic: string;
  op_str: string;
}

export interface CapstoneDecoder {
  disasm_iter(
    buffer: ArrayLike<number>,
    addr: bigint,
    callback: (insn: CapstoneInsn, ptr: number) => boolean | void,
  ): number;
  close(): void;
}

export interface CapstoneModule {
  ARCH_ARM: number;
  ARCH_ARM64: number;
  ARCH_MIPS: number;
  ARCH_X86: number;
  ARCH_PPC: number;
  ARCH_RISCV: number;
  MODE_ARM: number;
  MODE_THUMB: number;
  MODE_32: number;
  MODE_64: number;
  MODE_MIPS32: number;
  MODE_MIPS64: number;
  MODE_RISCV32: number;
  MODE_RISCV64: number;
  MODE_BIG_ENDIAN: number;
  Capstone: new (arch: number, mode: number) => CapstoneDecoder;
}

function archMode(cs: CapstoneModule, arch: DisasmArch): [number, number] {
  switch (arch) {
    case 'arm':
      return [cs.ARCH_ARM, cs.MODE_ARM];
    case 'thumb':
      return [cs.ARCH_ARM, cs.MODE_THUMB];
    case 'arm64':
      return [cs.ARCH_ARM64, 0];
    case 'mips32le':
      return [cs.ARCH_MIPS, cs.MODE_MIPS32];
    case 'mips32be':
      return [cs.ARCH_MIPS, cs.MODE_MIPS32 | cs.MODE_BIG_ENDIAN];
    case 'mips64le':
      return [cs.ARCH_MIPS, cs.MODE_MIPS64];
    case 'mips64be':
      return [cs.ARCH_MIPS, cs.MODE_MIPS64 | cs.MODE_BIG_ENDIAN];
    case 'riscv32':
      return [cs.ARCH_RISCV, cs.MODE_RISCV32];
    case 'riscv64':
      return [cs.ARCH_RISCV, cs.MODE_RISCV64];
    case 'x86':
      return [cs.ARCH_X86, cs.MODE_32];
    case 'x86_64':
      return [cs.ARCH_X86, cs.MODE_64];
    case 'ppc32be':
      return [cs.ARCH_PPC, cs.MODE_32 | cs.MODE_BIG_ENDIAN];
    case 'ppc64be':
      return [cs.ARCH_PPC, cs.MODE_64 | cs.MODE_BIG_ENDIAN];
  }
}

const decoders = new WeakMap<object, Map<DisasmArch, CapstoneDecoder>>();

function decoderFor(cs: CapstoneModule, arch: DisasmArch): CapstoneDecoder {
  let map = decoders.get(cs);
  if (!map) {
    map = new Map();
    decoders.set(cs, map);
  }
  let d = map.get(arch);
  if (!d) {
    const [a, m] = archMode(cs, arch);
    d = new cs.Capstone(a, m);
    map.set(arch, d);
  }
  return d;
}

function hexOf(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += bytes[start + i]!.toString(16).padStart(2, '0');
  return out;
}

function toBig(v: bigint | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(Math.trunc(v));
}

export const MAX_DISASM_INSTRUCTIONS = 20000;

export interface EngineOptions {
  maxInstructions?: number;
}

/**
 * Decode `bytes` at absolute `address`. Undecodable bytes become `.byte` rows
 * (aligned to the architecture's natural instruction width) and decoding
 * resumes after them; it never stops at the first bad byte.
 */
export function disassembleWithCapstone(
  cs: CapstoneModule,
  bytes: Uint8Array,
  arch: DisasmArch,
  address: number,
  opts: EngineOptions = {},
): DisasmResult {
  if (!disasmArchInfo(arch)) throw new Error(`Unsupported architecture: ${arch}`);
  if (!Number.isSafeInteger(address) || address < 0) throw new Error('Address must be a safe non-negative integer.');
  const maxInstructions = Math.max(1, Math.floor(opts.maxInstructions ?? MAX_DISASM_INSTRUCTIONS));
  const info = disasmArchInfo(arch)!;
  const step = Math.max(1, info.step);
  const decoder = decoderFor(cs, arch);
  const instructions: DisasmInstruction[] = [];
  let pos = 0;
  let failedBytes = 0;
  let truncated = false;

  while (pos < bytes.length) {
    if (instructions.length >= maxInstructions) {
      truncated = true;
      break;
    }
    const base = address + pos;
    let lastEnd = pos;
    decoder.disasm_iter(bytes.subarray(pos), BigInt(base), (insn) => {
      const start = pos + Number(toBig(insn.address) - BigInt(base));
      const size = insn.size;
      if (!Number.isFinite(start) || start < pos || size <= 0 || start + size > bytes.length) return false;
      const mn = (insn.mnemonic ?? '').trim();
      const ops = (insn.op_str ?? '').trim();
      const abs = address + start;
      const target = parseBranchTarget(arch, abs, mn, ops);
      const out: DisasmInstruction = {
        offset: start,
        address: abs,
        size,
        bytes: hexOf(bytes, start, size),
        mnemonic: mn,
        operands: ops,
      };
      if (target !== undefined) out.target = target;
      instructions.push(out);
      lastEnd = start + size;
      return instructions.length < maxInstructions;
    });
    if (lastEnd > pos) {
      pos = lastEnd;
      if (instructions.length >= maxInstructions && pos < bytes.length) {
        truncated = true;
        break;
      }
      continue;
    }
    if (instructions.length >= maxInstructions) {
      truncated = true;
      break;
    }
    // Undecodable: emit one `.byte` row per skipped byte and keep going. Fixed
    // width architectures skip a full instruction so the next decode stays aligned.
    const advance = Math.min(step, bytes.length - pos);
    for (let i = 0; i < advance; i++) {
      const b = bytes[pos + i]!;
      instructions.push({
        offset: pos + i,
        address: address + pos + i,
        size: 1,
        bytes: b.toString(16).padStart(2, '0'),
        mnemonic: '.byte',
        operands: `0x${b.toString(16).padStart(2, '0')}`,
        invalid: true,
      });
      failedBytes++;
    }
    pos += advance;
  }

  return { instructions, failedBytes, totalBytes: bytes.length, truncated };
}

/** Clear all cached decoders for a Capstone module (tests/worker shutdown). */
export function closeCapstoneDecoders(cs: CapstoneModule): void {
  const map = decoders.get(cs);
  if (!map) return;
  for (const d of map.values()) {
    try {
      d.close();
    } catch {
      /* already closed */
    }
  }
  decoders.delete(cs);
}
