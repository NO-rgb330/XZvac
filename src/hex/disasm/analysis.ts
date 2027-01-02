/** Function discovery, basic-block CFG, call graph and cross-references for disassembly. */
import type { AddressMap } from '../address';
import { addressOf, offsetOf } from '../address';
import type { ByteSource } from '../source';
import type { DisasmInstruction } from './types';

export interface BasicBlock {
  id: number;
  startAddress: number;
  endAddress: number;
  instructions: DisasmInstruction[];
  successors: number[];
  fallsThrough: boolean;
}

export interface FunctionInfo {
  id: number;
  address: number;
  name: string;
  endAddress: number;
  size: number;
  instructionCount: number;
  blockIds: number[];
  callers: number[];
  callees: number[];
}

export type XrefKind = 'call' | 'jump' | 'data' | 'string';

export interface CodeXref {
  from: number;
  to: number;
  kind: XrefKind;
  text: string;
  offsetTo?: number;
}

export interface CodeAnalysis {
  functions: FunctionInfo[];
  blocks: BasicBlock[];
  xrefs: CodeXref[];
  truncated: boolean;
}

export interface AnalysisOptions {
  /** Confirmed or guessed function names by address. */
  symbols?: ReadonlyMap<number, string>;
  /** Extra function start addresses (manual definitions). */
  functions?: readonly number[];
  /** Preferred entry / seed address. */
  entry?: number;
  map?: AddressMap;
  fileLength?: number;
  /** Known strings, so data references can be labelled as string references. */
  strings?: ReadonlyArray<{ offset: number; length: number; text: string }>;
  maxXrefs?: number;
}

const CALL_RE = /^(?:call|callq|lcall|bl|blx|bal|jal|jalr|bctrl|bcl|bgezal|bltzal|bl\.[a-z]+)$/;
const RET_RE = /^(?:ret|retq|retn|iret|iretd|iretq|eret|rfe|bx\s+lr|jr\s+\$ra|jr\s+ra)$/i;
const UNCOND_RE = /^(?:jmp|jmpq|b|br|bra|ba|bctr|bdnz|bdz)$/i;

function isCall(ins: DisasmInstruction): boolean {
  return CALL_RE.test(ins.mnemonic.trim().toLowerCase());
}

function isRet(ins: DisasmInstruction): boolean {
  const mn = ins.mnemonic.trim().toLowerCase();
  if (RET_RE.test(mn)) return true;
  const op = ins.operands.trim().toLowerCase();
  if (mn === 'bx' && op === 'lr') return true;
  if (mn === 'jr' && (op === '$ra' || op === 'ra')) return true;
  if (mn === 'pop' && op.includes('pc')) return true;
  return false;
}

function isBranch(ins: DisasmInstruction): boolean {
  const mn = ins.mnemonic.trim().toLowerCase();
  if (!mn || ins.target === undefined) return false;
  if (isCall(ins) || isRet(ins)) return false;
  if (UNCOND_RE.test(mn)) return true;
  // x86 conditional jumps such as je/jne/jg/jl/jz/jae/jrcxz.
  if (/^j[a-z]+$/.test(mn)) return true;
  // ARM/Thumb/MIPS conditional branches (beq, bne, bgt, cbz, tbz, ...).
  return /^(?:b[a-z0-9.]*|cb[a-z0-9.]*|tb[a-z0-9.]*|loop[a-z0-9]*)$/.test(mn);
}

export function isCallInstruction(ins: DisasmInstruction): boolean {
  return isCall(ins);
}

export function isReturnInstruction(ins: DisasmInstruction): boolean {
  return isRet(ins);
}

export function isBranchInstruction(ins: DisasmInstruction): boolean {
  return isBranch(ins);
}

export function isUnconditionalBranch(ins: DisasmInstruction): boolean {
  return UNCOND_RE.test(ins.mnemonic.trim().toLowerCase());
}

function functionName(addr: number, symbols?: ReadonlyMap<number, string>): string {
  return symbols?.get(addr) ?? `sub_${addr.toString(16).toUpperCase().padStart(8, '0')}`;
}

function extractHexRefs(operands: string, skip?: number): number[] {
  const out: number[] = [];
  const re = /\b0x([0-9a-f]+)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(operands))) {
    const v = parseInt(m[1]!, 16);
    if (!Number.isSafeInteger(v)) continue;
    if (skip !== undefined && v === skip) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** Build functions, basic-block CFG, call graph and code/data/string xrefs from an instruction listing. */
export function analyzeCode(instructions: readonly DisasmInstruction[], opts: AnalysisOptions = {}): CodeAnalysis {
  const ins = [...instructions].sort((a, b) => a.address - b.address);
  const starts = new Set(ins.map((x) => x.address));
  const maxXrefs = Math.max(100, Math.min(100000, opts.maxXrefs ?? 50000));
  const xrefs: CodeXref[] = [];
  const xrefSeen = new Set<string>();
  const addXref = (x: CodeXref): void => {
    if (xrefs.length >= maxXrefs) return;
    const key = `${x.from}:${x.to}:${x.kind}`;
    if (xrefSeen.has(key)) return;
    xrefSeen.add(key);
    xrefs.push(x);
  };
  // Xrefs (also collect call targets as function seeds).
  const callTargets: number[] = [];
  for (const x of ins) {
    if (x.invalid) continue;
    if (x.target !== undefined) {
      if (isCall(x)) {
        addXref({ from: x.address, to: x.target, kind: 'call', text: `${x.mnemonic} ${x.operands}`.trim() });
        callTargets.push(x.target);
      } else if (isBranch(x) || /^(?:j|b)/i.test(x.mnemonic)) {
        addXref({ from: x.address, to: x.target, kind: 'jump', text: `${x.mnemonic} ${x.operands}`.trim() });
      }
    }
    for (const value of extractHexRefs(x.operands, x.target)) {
      const off = opts.map ? offsetOf(opts.map, value) : undefined;
      if (off === undefined) continue;
      if (opts.fileLength !== undefined && (off < 0 || off >= opts.fileLength)) continue;
      if (starts.has(value) && value !== x.address) continue;
      let kind: XrefKind = 'data';
      let text = `${x.mnemonic} ${x.operands}`.trim();
      if (opts.strings) {
        const s = opts.strings.find((st) => off >= st.offset && off < st.offset + st.length);
        if (s) {
          kind = 'string';
          text = `${x.mnemonic} ${x.operands} -> "${s.text.slice(0, 60)}"`;
        }
      }
      addXref({ from: x.address, to: value, kind, text, offsetTo: off });
    }
  }

  // Function seeds.
  const seedNames = new Map<number, string>();
  if (opts.entry !== undefined && starts.has(opts.entry)) seedNames.set(opts.entry, functionName(opts.entry, opts.symbols));
  if (opts.symbols) for (const [addr] of opts.symbols) if (starts.has(addr)) seedNames.set(addr, functionName(addr, opts.symbols));
  for (const t of callTargets) if (starts.has(t) && !seedNames.has(t)) seedNames.set(t, functionName(t, opts.symbols));
  if (opts.functions) for (const f of opts.functions) if (starts.has(f) && !seedNames.has(f)) seedNames.set(f, functionName(f, opts.symbols));
  if (!seedNames.size && ins.length) {
    const first = ins[0]!;
    seedNames.set(first.address, functionName(first.address, opts.symbols));
  }
  const seedAddrs = [...seedNames.keys()].sort((a, b) => a - b);
  const funcByAddr = new Map<number, FunctionInfo>();
  const functions: FunctionInfo[] = [];
  let currentFn: FunctionInfo | undefined;
  for (const x of ins) {
    const named = seedNames.get(x.address);
    if (named !== undefined) {
      currentFn = {
        id: functions.length,
        address: x.address,
        name: named,
        endAddress: x.address + x.size,
        size: 0,
        instructionCount: 0,
        blockIds: [],
        callers: [],
        callees: [],
      };
      functions.push(currentFn);
      funcByAddr.set(x.address, currentFn);
    } else if (!currentFn) {
      currentFn = {
        id: functions.length,
        address: x.address,
        name: functionName(x.address, opts.symbols),
        endAddress: x.address + x.size,
        size: 0,
        instructionCount: 0,
        blockIds: [],
        callers: [],
        callees: [],
      };
      functions.push(currentFn);
      funcByAddr.set(x.address, currentFn);
    }
    currentFn.endAddress = x.address + x.size;
    currentFn.instructionCount++;
  }
  for (const f of functions) f.size = Math.max(0, f.endAddress - f.address);
  const fnOfAddr = new Map<number, FunctionInfo>();
  for (const f of functions) {
    let active = f;
    for (const x of ins) {
      if (x.address < f.address) continue;
      if (x.address >= f.endAddress) break;
      const maybe = funcByAddr.get(x.address);
      if (maybe) active = maybe;
      fnOfAddr.set(x.address, active);
    }
  }

  // Call graph edges.
  for (const x of xrefs) {
    if (x.kind !== 'call') continue;
    const from = fnOfAddr.get(x.from);
    const to = funcByAddr.get(x.to);
    if (from && to && from.id !== to.id) {
      if (!from.callees.includes(to.address)) from.callees.push(to.address);
      if (!to.callers.includes(from.address)) to.callers.push(from.address);
    }
  }

  // Basic blocks. A block never crosses a function boundary.
  const blocks: BasicBlock[] = [];
  const blockByLeader = new Map<number, BasicBlock>();
  const insByAddr = new Map<number, DisasmInstruction>();
  for (const x of ins) insByAddr.set(x.address, x);
  for (const f of functions) {
    const fIns = ins.filter((x) => x.address >= f.address && x.address < f.endAddress && fnOfAddr.get(x.address) === f);
    if (!fIns.length) continue;
    const fStarts = new Set(fIns.map((x) => x.address));
    const leaders = new Set<number>([fIns[0]!.address]);
    for (let i = 0; i < fIns.length; i++) {
      const x = fIns[i]!;
      if (x.target !== undefined && fStarts.has(x.target)) leaders.add(x.target);
      if ((isBranch(x) || isRet(x)) && i + 1 < fIns.length) leaders.add(fIns[i + 1]!.address);
    }
    const sortedLeaders = [...leaders].sort((a, b) => a - b);
    const local: BasicBlock[] = [];
    for (let li = 0; li < sortedLeaders.length; li++) {
      const start = sortedLeaders[li]!;
      const nextLeader = sortedLeaders[li + 1] ?? f.endAddress;
      const blockIns: DisasmInstruction[] = [];
      for (const x of fIns) if (x.address >= start && x.address < nextLeader) blockIns.push(x);
      if (!blockIns.length) continue;
      const b: BasicBlock = {
        id: blocks.length,
        startAddress: start,
        endAddress: blockIns[blockIns.length - 1]!.address + blockIns[blockIns.length - 1]!.size,
        instructions: blockIns,
        successors: [],
        fallsThrough: false,
      };
      blocks.push(b);
      local.push(b);
      blockByLeader.set(start, b);
      f.blockIds.push(b.id);
    }
    const localIds = new Set(local.map((b) => b.id));
    for (let bi = 0; bi < local.length; bi++) {
      const b = local[bi]!;
      const last = b.instructions[b.instructions.length - 1]!;
      const next = local[bi + 1];
      if (isRet(last)) {
        b.fallsThrough = false;
        continue;
      }
      if (isCall(last)) {
        if (next) {
          b.successors.push(next.id);
          b.fallsThrough = true;
        }
        continue;
      }
      if (isBranch(last) && last.target !== undefined) {
        const targetBlock = blockByLeader.get(last.target);
        if (targetBlock && localIds.has(targetBlock.id) && !b.successors.includes(targetBlock.id)) b.successors.push(targetBlock.id);
        const unconditional = UNCOND_RE.test(last.mnemonic.trim().toLowerCase());
        if (!unconditional && next) {
          if (!b.successors.includes(next.id)) b.successors.push(next.id);
          b.fallsThrough = true;
        }
        continue;
      }
      if (next) {
        b.successors.push(next.id);
        b.fallsThrough = true;
      }
    }
  }
  // Correct block targets that point to a block in another function (should not happen with local filter).
  void seedAddrs;
  for (const f of functions) {
    f.callers.sort((a, b) => a - b);
    f.callees.sort((a, b) => a - b);
  }
  return { functions, blocks, xrefs, truncated: xrefs.length >= maxXrefs };
}

export function xrefsTo(analysis: CodeAnalysis, address: number): CodeXref[] {
  return analysis.xrefs.filter((x) => x.to === address);
}

export function xrefsFrom(analysis: CodeAnalysis, address: number): CodeXref[] {
  return analysis.xrefs.filter((x) => x.from === address);
}

const COND_JUMPS: Record<string, string> = {
  je: '==', jz: '==', jne: '!=', jnz: '!=', jg: '>', jnle: '>', jge: '>=', jnl: '>=',
  jl: '<', jnge: '<', jle: '<=', jng: '<=', ja: '>', jnbe: '>', jae: '>=', jnb: '>=',
  jb: '<', jnae: '<', jbe: '<=', jna: '<=', js: '< 0', jns: '>= 0', jo: 'overflow', jno: 'no overflow',
  jp: 'parity', jnp: 'no parity', beq: '==', bne: '!=', bgt: '>', bge: '>=', blt: '<', ble: '<=',
  bhi: '>', bhs: '>=', blo: '<', bls: '<=', cbz: '== 0', cbnz: '!= 0', tbz: '== 0', tbnz: '!= 0',
};

function targetLabel(addr: number, labels?: ReadonlyMap<number, string>): string {
  const name = labels?.get(addr);
  return name ? `${name} /* 0x${addr.toString(16).toUpperCase()} */` : `L_0x${addr.toString(16).toUpperCase()}`;
}

/** Lightweight deterministic C-like pseudo-IR for a function (x86/ARM/AArch64/MIPS patterns). */
export function pseudoCode(func: FunctionInfo, analysis: CodeAnalysis, labels?: ReadonlyMap<number, string>): string {
  const lines: string[] = [];
  lines.push(`// ${func.name} @ 0x${func.address.toString(16).toUpperCase()} (${func.size} B, ${func.instructionCount} ins)`);
  const blocks = func.blockIds.map((id) => analysis.blocks[id]).filter((b): b is BasicBlock => !!b).sort((a, b) => a.startAddress - b.startAddress);
  const blockByStart = new Map(blocks.map((b) => [b.startAddress, b]));
  if (blocks.length > 0 && blocks[0]!.startAddress !== func.address) lines.push(`${targetLabel(func.address, labels)}:`);
  for (const b of blocks) {
    lines.push(`${targetLabel(b.startAddress, labels)}:`);
    for (const ins of b.instructions) {
      const mn = ins.mnemonic.trim().toLowerCase();
      const ops = ins.operands.trim();
      const arg = (i: number): string => {
        const parts = ops.split(',').map((x) => x.trim());
        return parts[i] ?? '';
      };
      if (ins.invalid) {
        lines.push(`  // .byte ${ins.bytes}`);
        continue;
      }
      if (mn === 'nop' || mn === 'hint' || mn.startsWith('endbr')) continue;
      if (isCall(ins)) {
        const name = ins.target !== undefined ? targetLabel(ins.target, labels) : ops;
        lines.push(`  call ${name};`);
        continue;
      }
      if (isRet(ins)) {
        lines.push('  return;');
        continue;
      }
      if (isBranch(ins) && ins.target !== undefined) {
        const dest = targetLabel(ins.target, labels);
        if (UNCOND_RE.test(mn)) {
          lines.push(`  goto ${dest};`);
        } else {
          const cond = COND_JUMPS[mn] ?? `cond_${mn}`;
          lines.push(`  if (flags ${cond}) goto ${dest};`);
        }
        continue;
      }
      if (mn === 'cmp' || mn === 'test' || mn === 'cmn' || mn === 'tst') {
        lines.push(`  flags = ${mn}(${arg(0)}, ${arg(1)});`);
        continue;
      }
      if (/^(?:mov|movq|movl|movw|movzx|movsx|movsxd|movz|movn|ldr|ldrb|ldrh|li|la|mv)$/.test(mn)) {
        const dst = arg(0);
        const src = arg(1);
        if (!dst) {
          lines.push(`  ${mn} ${ops};`);
          continue;
        }
        if (src.includes('[') || dst.includes('[')) {
          lines.push(`  ${dst.includes('[') ? `mem[${dst}]` : dst} = ${src.includes('[') ? `mem[${src}]` : src};`);
        } else {
          lines.push(`  ${dst} = ${src || '?'};`);
        }
        continue;
      }
      if (mn === 'lea' || mn === 'adr' || mn === 'adrp') {
        lines.push(`  ${arg(0) || 'tmp'} = &${arg(1) || ops};`);
        continue;
      }
      if (/^(?:add|adds|addq|addl|sub|subs|subq|subl|adc|sbb|mul|imul|and|ands|or|orr|eor|xor|xorq|shl|sal|shr|sar|rol|ror|inc|dec|neg|not|bic|orn)$/.test(mn)) {
        const dst = arg(0) || 'tmp';
        const src = arg(1);
        if ((mn === 'xor' || mn === 'sub' || mn === 'eor') && dst === src && dst) lines.push(`  ${dst} = 0;`);
        else if (mn === 'inc' || mn === 'dec' || mn === 'neg' || mn === 'not') lines.push(`  ${dst} = ${mn}(${dst});`);
        else lines.push(`  ${dst} = ${dst} ${mn.toUpperCase()} ${src || '?'};`);
        continue;
      }
      if (mn === 'push' || mn === 'pop') {
        lines.push(`  stack.${mn}(${ops});`);
        continue;
      }
      if (mn === 'stp' || mn === 'ldp' || mn === 'stm' || mn === 'ldm' || mn === 'str') {
        lines.push(`  mem = ${mn} ${ops};`);
        continue;
      }
      lines.push(`  ${mn}${ops ? ` ${ops}` : ''};`);
    }
    if (b.successors.length && !b.fallsThrough) {
      // Explicit fallthrough is represented by block order; keep unreachable targets visible.
      const next = blocks.find((x) => x.startAddress > b.startAddress);
      for (const id of b.successors) {
        const succ = analysis.blocks[id];
        if (succ && succ.startAddress !== next?.startAddress) lines.push(`  goto ${targetLabel(succ.startAddress, labels)};`);
      }
    }
    void blockByStart;
  }
  return lines.join('\n');
}

export interface StringPointerXref {
  stringOffset: number;
  text: string;
  fromOffset: number;
  kind: 'pointer4-le' | 'pointer4-be' | 'pointer8-le' | 'pointer8-be';
  value: number;
}

/** Find pointer words in the file that reference mapped string addresses. */
export async function findStringPointerXrefs(
  source: ByteSource,
  map: AddressMap | undefined,
  strings: ReadonlyArray<{ offset: number; length: number; text: string }>,
  opts: { stride?: number; max?: number; onProgress?: (done: number, total: number) => void; cancelled?: () => boolean } = {},
): Promise<{ hits: StringPointerXref[]; truncated: boolean; cancelled: boolean; scanned: number; total: number }> {
  const hits: StringPointerXref[] = [];
  if (!map || !map.segments.length || !strings.length) return { hits, truncated: false, cancelled: false, scanned: 0, total: 0 };
  const targets = new Map<number, { offset: number; text: string }>();
  for (const s of strings) {
    const a = addressOf(map, s.offset);
    if (a !== undefined && !targets.has(a)) targets.set(a, { offset: s.offset, text: s.text });
  }
  if (!targets.size) return { hits, truncated: false, cancelled: false, scanned: 0, total: 0 };
  const stride = Math.max(1, Math.floor(opts.stride ?? 4));
  const max = Math.max(1, Math.min(5000, Math.floor(opts.max ?? 1000)));
  const total = source.length;
  const chunk = 1024 * 1024;
  let scanned = 0;
  let cancelled = false;
  let truncated = false;
  let last = 0;
  outer: while (scanned < total) {
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const end = Math.min(total, scanned + chunk);
    const bytes = await source.read(scanned, end);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const rel0 = (stride - (scanned % stride)) % stride;
    for (let rel = rel0; rel + 4 <= bytes.length; rel += stride) {
      const abs = scanned + rel;
      const le4 = view.getUint32(rel, true);
      const be4 = view.getUint32(rel, false);
      const candidates: Array<[number, StringPointerXref['kind']]> = [];
      if (le4 !== be4) candidates.push([le4, 'pointer4-le'], [be4, 'pointer4-be']);
      else candidates.push([le4, 'pointer4-le']);
      if (rel + 8 <= bytes.length) {
        const le8 = view.getBigUint64(rel, true);
        const be8 = view.getBigUint64(rel, false);
        if (le8 <= BigInt(Number.MAX_SAFE_INTEGER)) candidates.push([Number(le8), 'pointer8-le']);
        if (be8 <= BigInt(Number.MAX_SAFE_INTEGER)) candidates.push([Number(be8), 'pointer8-be']);
      }
      for (const [value, kind] of candidates) {
        const hit = targets.get(value);
        if (!hit) continue;
        hits.push({ stringOffset: hit.offset, text: hit.text, fromOffset: abs, kind, value });
        if (hits.length >= max) {
          truncated = true;
          break outer;
        }
      }
    }
    scanned = end;
    const now = Date.now();
    if (opts.onProgress && (scanned >= total || now - last >= 150)) {
      last = now;
      opts.onProgress(scanned, total);
    }
  }
  return { hits, truncated, cancelled, scanned, total };
}
