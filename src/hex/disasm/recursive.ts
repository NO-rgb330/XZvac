/** Bounded recursive disassembly across direct call and branch targets. */
import type { AddressMap } from '../address';
import { offsetOf } from '../address';
import type { DisasmInstruction, DisasmResult } from './types';
import { isBranchInstruction, isCallInstruction, isReturnInstruction, isUnconditionalBranch } from './analysis';

export interface RecursiveOptions {
  startAddress: number;
  map?: AddressMap;
  fileLength: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  decode(bytes: Uint8Array, address: number): Promise<DisasmResult>;
  maxBlocks?: number;
  maxInstructions?: number;
  cancelled?: () => boolean;
}

export interface RecursiveResult {
  instructions: DisasmInstruction[];
  blocks: number;
  bytesRead: number;
  truncated: boolean;
  cancelled: boolean;
}

/** Follow direct calls/jumps from startAddress, decoding bounded basic blocks (default 256 blocks / 8000 instructions). */
export async function recursiveDisassemble(opts: RecursiveOptions): Promise<RecursiveResult> {
  const maxBlocks = Math.max(1, Math.min(4000, Math.floor(opts.maxBlocks ?? 256)));
  const maxInstructions = Math.max(1, Math.min(100000, Math.floor(opts.maxInstructions ?? 8000)));
  const byAddress = new Map<number, DisasmInstruction>();
  const queued = new Set<number>([opts.startAddress]);
  const work: number[] = [opts.startAddress];
  let blocks = 0;
  let bytesRead = 0;
  let truncated = false;
  let cancelled = false;
  const addressToOffset = (addr: number): number | undefined => {
    if (opts.map) {
      const off = offsetOf(opts.map, addr);
      return off !== undefined && off >= 0 && off < opts.fileLength ? off : undefined;
    }
    return Number.isSafeInteger(addr) && addr >= 0 && addr < opts.fileLength ? addr : undefined;
  };
  const enqueue = (addr: number): void => {
    if (!Number.isFinite(addr) || queued.has(addr)) return;
    if (addressToOffset(addr) === undefined) return;
    queued.add(addr);
    work.push(addr);
  };
  while (work.length && blocks < maxBlocks && !truncated) {
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const seedAddress = work.shift()!;
    const startOffset = addressToOffset(seedAddress);
    if (startOffset === undefined) continue;
    blocks++;
    // Decode up to 256 bytes from this seed, stopping at the first block terminator.
    let cursorOffset = startOffset;
    let cursorAddress = seedAddress;
    let blockSteps = 0;
    while (blockSteps < 64 && cursorOffset < opts.fileLength) {
      if (opts.cancelled?.()) {
        cancelled = true;
        break;
      }
      const want = Math.min(256, opts.fileLength - cursorOffset);
      const bytes = await opts.read(cursorOffset, cursorOffset + want);
      bytesRead += bytes.length;
      if (!bytes.length) break;
      const res = await opts.decode(bytes, cursorAddress);
      if (!res.instructions.length) break;
      let stop = false;
      for (const ins of res.instructions) {
        const addr = ins.address;
        if (byAddress.has(addr)) {
          stop = true;
          break;
        }
        const abs: DisasmInstruction = { ...ins, offset: cursorOffset + ins.offset };
        byAddress.set(addr, abs);
        if (byAddress.size >= maxInstructions) {
          truncated = true;
          stop = true;
          break;
        }
        blockSteps++;
        if (isCallInstruction(abs)) {
          if (abs.target !== undefined) enqueue(abs.target);
          if (blockSteps >= 64) {
            enqueue(addr + Math.max(1, abs.size));
            stop = true;
            break;
          }
          continue;
        }
        if (isReturnInstruction(abs)) {
          stop = true;
          break;
        }
        if (isBranchInstruction(abs)) {
          const unconditional = isUnconditionalBranch(abs);
          if (abs.target !== undefined) enqueue(abs.target);
          if (unconditional) {
            stop = true;
            break;
          }
          // Conditional branches fall through into the next instruction.
          continue;
        }
        if (abs.invalid) {
          stop = true;
          break;
        }
      }
      if (stop || truncated) break;
      // Advance to the next instruction after this decoded chunk.
      const last = res.instructions[res.instructions.length - 1]!;
      const advance = last.offset + Math.max(1, last.size);
      if (advance <= 0) break;
      cursorOffset += advance;
      cursorAddress += advance;
      if (res.instructions.length < 64) break;
    }
  }
  const instructions = [...byAddress.values()].sort((a, b) => a.address - b.address || a.offset - b.offset);
  return { instructions, blocks, bytesRead, truncated, cancelled };
}
