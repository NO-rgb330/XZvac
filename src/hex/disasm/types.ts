/** Architecture list, detection results and worker protocol for Disassembly. */

export const DISASM_ARCHS = [
  { id: 'arm', label: 'ARM (A32)', group: 'ARM', bits: 32, endian: 'little', step: 4 },
  { id: 'thumb', label: 'Thumb (T32)', group: 'ARM', bits: 32, endian: 'little', step: 2 },
  { id: 'arm64', label: 'AArch64', group: 'AArch64', bits: 64, endian: 'little', step: 4 },
  { id: 'mips32le', label: 'MIPS32 little-endian', group: 'MIPS', bits: 32, endian: 'little', step: 4 },
  { id: 'mips32be', label: 'MIPS32 big-endian', group: 'MIPS', bits: 32, endian: 'big', step: 4 },
  { id: 'mips64le', label: 'MIPS64 little-endian', group: 'MIPS', bits: 64, endian: 'little', step: 4 },
  { id: 'mips64be', label: 'MIPS64 big-endian', group: 'MIPS', bits: 64, endian: 'big', step: 4 },
  { id: 'riscv32', label: 'RISC-V 32-bit', group: 'RISC-V', bits: 32, endian: 'little', step: 4 },
  { id: 'riscv64', label: 'RISC-V 64-bit', group: 'RISC-V', bits: 64, endian: 'little', step: 4 },
  { id: 'x86', label: 'x86 (32-bit)', group: 'x86', bits: 32, endian: 'little', step: 1 },
  { id: 'x86_64', label: 'x86-64', group: 'x86', bits: 64, endian: 'little', step: 1 },
  { id: 'ppc32be', label: 'PowerPC 32 big-endian', group: 'PowerPC', bits: 32, endian: 'big', step: 4 },
  { id: 'ppc64be', label: 'PowerPC 64 big-endian', group: 'PowerPC', bits: 64, endian: 'big', step: 4 },
] as const;

export type DisasmArch = (typeof DISASM_ARCHS)[number]['id'];
export type DisasmArchInfo = (typeof DISASM_ARCHS)[number];

const ARCH_BY_ID = new Map<string, DisasmArchInfo>(DISASM_ARCHS.map((a) => [a.id, a]));

export function disasmArchInfo(id: string): DisasmArchInfo | undefined {
  return ARCH_BY_ID.get(id);
}

export function isDisasmArch(id: string): id is DisasmArch {
  return ARCH_BY_ID.has(id);
}

export interface DisasmInstruction {
  /** Byte offset relative to the requested slice. */
  offset: number;
  /** Address of the first byte (absolute, as requested). */
  address: number;
  size: number;
  /** Lower-case hex bytes, no spaces. */
  bytes: string;
  mnemonic: string;
  operands: string;
  /** Absolute branch/call target when the instruction has a direct target. */
  target?: number;
  /** True for `.byte` rows emitted for bytes Capstone could not decode. */
  invalid?: boolean;
}

export interface DisasmResult {
  instructions: DisasmInstruction[];
  /** Number of bytes emitted as `.byte`. */
  failedBytes: number;
  /** Size of the slice that was decoded. */
  totalBytes: number;
  /** True when the instruction cap stopped decoding before the end. */
  truncated: boolean;
}

export interface DisasmRequest {
  bytes: Uint8Array;
  arch: DisasmArch;
  address: number;
}

export interface DisasmWorkerApi {
  disassemble(request: DisasmRequest): Promise<DisasmResult>;
}

export interface DisasmDetection {
  arch: DisasmArch;
  source: 'ELF' | 'PE' | 'uImage';
  /** Short provenance, e.g. "ELF e_machine=40 (ARM)". */
  detail: string;
  reasons: string[];
}
