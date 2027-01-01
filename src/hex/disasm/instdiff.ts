/** Instruction-level diff helpers for the Disasm/Diff views. */
import type { DisasmInstruction } from './types';

export interface InstrToken {
  offset: number;
  address: number;
  bytes: string;
  mnemonic: string;
  operands: string;
  text: string;
  invalid?: boolean;
}

export type InstrDiffKind = 'same' | 'added' | 'removed' | 'changed';

export interface InstrDiffRow {
  kind: InstrDiffKind;
  a?: InstrToken;
  b?: InstrToken;
}

export interface InstrDiffResult {
  rows: InstrDiffRow[];
  added: number;
  removed: number;
  changed: number;
  same: number;
  truncated: boolean;
}

export function instructionToken(ins: DisasmInstruction, baseOffset = 0): InstrToken {
  const text = `${ins.mnemonic}${ins.operands ? ' ' + ins.operands : ''}`;
  return {
    offset: ins.offset - baseOffset,
    address: ins.address,
    bytes: ins.bytes,
    mnemonic: ins.mnemonic,
    operands: ins.operands,
    text,
    ...(ins.invalid ? { invalid: true } : {}),
  };
}

function keyOf(t: InstrToken): string {
  return `${t.mnemonic}\u0000${t.operands}`;
}

/**
 * Myers O(ND) shortest edit script over instruction keys. Returns null when
 * the edit distance exceeds maxD or the slice is too large.
 */
function myersOps(a: string[], b: string[], maxD: number): Uint8Array | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  if (max === 0) return new Uint8Array(0);
  if (n === 0) return new Uint8Array(m).fill(2);
  if (m === 0) return new Uint8Array(n).fill(1);
  if (n * m > 4_000_000 && maxD < Math.max(n, m)) return null;
  const limit = Math.min(max, maxD);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let foundD = -1;
  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) x = v[offset + k + 1]!;
      else x = v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    trace.push(v.slice());
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;
  const rev: number[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const vp = trace[d - 1]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && vp[offset + k - 1]! < vp[offset + k + 1]!)) prevK = k + 1;
    else prevK = k - 1;
    const prevX = vp[offset + prevK]!;
    const prevY = prevX - prevK;
    const midX = prevK === k - 1 ? prevX + 1 : prevX;
    const snake = x - midX;
    for (let i = 0; i < snake; i++) rev.push(0);
    rev.push(prevK === k + 1 ? 2 : 1);
    x = prevX;
    y = prevY;
  }
  for (let i = 0; i < x; i++) rev.push(0);
  rev.reverse();
  return Uint8Array.from(rev);
}

/** Compare two instruction listings; consecutive delete+insert pairs become changed rows. */
export function diffInstructions(a: readonly InstrToken[], b: readonly InstrToken[], maxD = 3000): InstrDiffResult {
  const ka = a.map(keyOf);
  const kb = b.map(keyOf);
  const ops = myersOps(ka, kb, maxD);
  const rows: InstrDiffRow[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  let same = 0;
  let truncated = false;
  if (!ops) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const x = a[i];
      const y = b[i];
      if (x && y) {
        if (keyOf(x) === keyOf(y)) {
          rows.push({ kind: 'same', a: x, b: y });
          same++;
        } else {
          rows.push({ kind: 'changed', a: x, b: y });
          changed++;
        }
      } else if (x) {
        rows.push({ kind: 'removed', a: x });
        removed++;
      } else if (y) {
        rows.push({ kind: 'added', b: y });
        added++;
      }
    }
    return { rows, added, removed, changed, same, truncated: true };
  }
  let ia = 0;
  let ib = 0;
  let i = 0;
  while (i < ops.length) {
    const op = ops[i]!;
    if (op === 0) {
      rows.push({ kind: 'same', a: a[ia]!, b: b[ib]! });
      same++;
      ia++;
      ib++;
      i++;
      continue;
    }
    const dels: InstrToken[] = [];
    const ins: InstrToken[] = [];
    while (i < ops.length && ops[i] !== 0) {
      if (ops[i] === 1) dels.push(a[ia++]!);
      else ins.push(b[ib++]!);
      i++;
    }
    const paired = Math.min(dels.length, ins.length);
    for (let k = 0; k < paired; k++) {
      rows.push({ kind: 'changed', a: dels[k]!, b: ins[k]! });
      changed++;
    }
    for (let k = paired; k < dels.length; k++) {
      rows.push({ kind: 'removed', a: dels[k]! });
      removed++;
    }
    for (let k = paired; k < ins.length; k++) {
      rows.push({ kind: 'added', b: ins[k]! });
      added++;
    }
  }
  return { rows, added, removed, changed, same, truncated };
}

/** Normalize address-like immediate operands for branch-shift comparisons. */
export function normalizeOperands(operands: string): string {
  return operands.replace(/0x[0-9a-fA-F]+/g, (m) => {
    const n = parseInt(m.slice(2), 16);
    return Number.isFinite(n) ? `0x${n.toString(16)}` : m;
  });
}

