/**
 * Binary diff logic for the Hex Analyser (milestone 8).
 *
 * - `same`: byte-for-byte at the same offsets (fast, equal-size patches).
 * - `aligned`: content-defined chunk anchors (rolling hash) + Myers diff per
 *   gap, with a size and time limit per gap; a gap that hits the limit is
 *   reported as one `replaced` change instead of thousands of tiny edits.
 */
import type { Finding } from './signatures/types';

export type DiffMode = 'same' | 'aligned';
export type DiffChangeKind = 'changed' | 'added' | 'removed' | 'replaced';

export interface DiffChange {
  startA: number;
  lengthA: number;
  startB: number;
  lengthB: number;
  kind: DiffChangeKind;
}

export interface DiffStats {
  /** Number of entries in `changes`. */
  changes: number;
  /** Bytes paired as substitutions (min of both lengths in each change). */
  bytesChanged: number;
  bytesAdded: number;
  bytesRemoved: number;
  /** Gaps reported as `replaced` because a gap size/time/edit limit was hit. */
  replaced: number;
}

export interface DiffResult {
  mode: DiffMode;
  aSize: number;
  bSize: number;
  changes: DiffChange[];
  stats: DiffStats;
  /** True when at least one gap hit a size, edit-distance or time limit. */
  limitHit: boolean;
}

export interface DiffWorkerApi {
  compare(blobA: Blob, blobB: Blob, mode: DiffMode): Promise<DiffResult>;
}

export const MAX_DIFF_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_GAP_BYTES = 64 * 1024;
export const MAX_EDIT_DISTANCE = 1024;
export const GAP_TIME_LIMIT_MS = 80;

export function diffStats(changes: readonly DiffChange[]): DiffStats {
  let bytesChanged = 0;
  let bytesAdded = 0;
  let bytesRemoved = 0;
  let replaced = 0;
  for (const c of changes) {
    const common = Math.min(c.lengthA, c.lengthB);
    bytesChanged += common;
    if (c.lengthB > c.lengthA) bytesAdded += c.lengthB - c.lengthA;
    else if (c.lengthA > c.lengthB) bytesRemoved += c.lengthA - c.lengthB;
    if (c.kind === 'replaced') replaced++;
  }
  return { changes: changes.length, bytesChanged, bytesAdded, bytesRemoved, replaced };
}

function resultOf(mode: DiffMode, aSize: number, bSize: number, changes: DiffChange[], limitHit: boolean): DiffResult {
  return { mode, aSize, bSize, changes, stats: diffStats(changes), limitHit };
}

// ------------------------------------------------------------------ same offsets

export function diffSameOffsets(a: Uint8Array, b: Uint8Array): DiffResult {
  const min = Math.min(a.length, b.length);
  const changes: DiffChange[] = [];
  let runStart = -1;
  for (let i = 0; i < min; i++) {
    if (a[i] !== b[i]) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      changes.push({ startA: runStart, lengthA: i - runStart, startB: runStart, lengthB: i - runStart, kind: 'changed' });
      runStart = -1;
    }
  }
  if (runStart >= 0) {
    changes.push({ startA: runStart, lengthA: min - runStart, startB: runStart, lengthB: min - runStart, kind: 'changed' });
  }
  if (a.length > b.length) {
    changes.push({ startA: b.length, lengthA: a.length - b.length, startB: b.length, lengthB: 0, kind: 'removed' });
  } else if (b.length > a.length) {
    changes.push({ startA: a.length, lengthA: 0, startB: a.length, lengthB: b.length - a.length, kind: 'added' });
  }
  return resultOf('same', a.length, b.length, changes, false);
}

// ------------------------------------------------------------------ aligned diff

const WINDOW = 32;
const MIN_CHUNK = 32;
const MAX_CHUNK = 1024;
const CHUNK_MASK = 0xff;
const HASH_BASE = 257;
const HASH_POW = (() => {
  let p = 1;
  for (let i = 0; i < WINDOW; i++) p = Math.imul(p, HASH_BASE) >>> 0;
  return p >>> 0;
})();

interface Chunk {
  start: number;
  len: number;
  hash: number;
}

function chunkHash(bytes: Uint8Array, start: number, len: number): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < len; i++) {
    h = Math.imul(h ^ bytes[start + i]!, 16777619) >>> 0;
  }
  h = Math.imul(h ^ len, 16777619) >>> 0;
  return h >>> 0;
}

/** Content-defined chunks using a rolling hash of the last WINDOW bytes. */
export function contentChunks(bytes: Uint8Array): Array<{ start: number; len: number }> {
  const out: Array<{ start: number; len: number }> = [];
  if (bytes.length === 0) return out;
  let h = 0;
  let start = 0;
  const total = bytes.length;
  for (let i = 0; i < total; i++) {
    const val = bytes[i]! + 1;
    h = (Math.imul(h, HASH_BASE) + val) >>> 0;
    if (i >= WINDOW) {
      const outVal = bytes[i - WINDOW]! + 1;
      h = (h - Math.imul(outVal, HASH_POW)) >>> 0;
    }
    const len = i + 1 - start;
    const haveWindow = i + 1 >= WINDOW;
    if (haveWindow && len >= MIN_CHUNK && ((h & CHUNK_MASK) === 0 || len >= MAX_CHUNK)) {
      out.push({ start, len });
      start = i + 1;
    }
  }
  if (start < total) out.push({ start, len: total - start });
  return out;
}

function sameBytes(a: Uint8Array, aStart: number, b: Uint8Array, bStart: number, len: number): boolean {
  for (let i = 0; i < len; i++) if (a[aStart + i] !== b[bStart + i]) return false;
  return true;
}

interface Anchor {
  aStart: number;
  bStart: number;
  len: number;
}

function findAnchors(a: Uint8Array, b: Uint8Array): Anchor[] {
  const ca = contentChunks(a);
  const cb = contentChunks(b);
  if (!ca.length || !cb.length) return [];
  const mapA = new Map<number, Chunk | null>();
  for (const c of ca) {
    const hash = chunkHash(a, c.start, c.len);
    mapA.set(hash, mapA.has(hash) ? null : { ...c, hash });
  }
  const mapB = new Map<number, Chunk | null>();
  for (const c of cb) {
    const hash = chunkHash(b, c.start, c.len);
    mapB.set(hash, mapB.has(hash) ? null : { ...c, hash });
  }
  const pairs: Array<{ a: Chunk; b: Chunk }> = [];
  for (const c of ca) {
    const hash = chunkHash(a, c.start, c.len);
    const ma = mapA.get(hash);
    const mb = mapB.get(hash);
    if (!ma || !mb) continue; // repeated hash in A or B -> ambiguous, no anchor
    if (ma.len !== mb.len) continue;
    if (!sameBytes(a, ma.start, b, mb.start, ma.len)) continue; // guard against hash collisions
    pairs.push({ a: ma, b: mb });
  }
  if (!pairs.length) return [];
  // Longest increasing subsequence on B offsets keeps anchors monotonic.
  const tails: number[] = [];
  const prev: number[] = new Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const bi = pairs[i]!.b.start;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]!.b.start < bi) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const anchors: Anchor[] = [];
  for (let i = tails[tails.length - 1]!; i >= 0; i = prev[i]!) {
    const p = pairs[i]!;
    anchors.push({ aStart: p.a.start, bStart: p.b.start, len: p.a.len });
  }
  anchors.reverse();
  return anchors;
}

type Op = 0 | 1 | 2; // 0 = equal, 1 = delete from A, 2 = insert from B

/**
 * Myers O(ND) shortest edit script over A[a0..a0+n) and B[b0..b0+m).
 * Returns null when the edit distance, deadline or cap is exceeded.
 */
function myers(
  a: Uint8Array,
  a0: number,
  n: number,
  b: Uint8Array,
  b0: number,
  m: number,
  deadline: number,
  maxD: number,
): Op[] | null {
  const max = n + m;
  if (max === 0) return [];
  if (n === 0) return new Array(m).fill(2) as Op[];
  if (m === 0) return new Array(n).fill(1) as Op[];
  const limit = Math.min(max, maxD);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let foundD = -1;
  for (let d = 0; d <= limit; d++) {
    if ((d & 31) === 0 && Date.now() > deadline) return null;
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) x = v[offset + k + 1]!;
      else x = v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (Date.now() > deadline) return null;
    trace.push(v.slice());
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;

  const rev: Op[] = [];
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
    const midY = prevK === k + 1 ? prevY + 1 : prevY;
    // Backtracking builds the script in reverse: snake first, then the edit.
    const snake = x - midX;
    for (let i = 0; i < snake; i++) rev.push(0);
    rev.push(prevK === k + 1 ? 2 : 1);
    x = prevX;
    y = prevY;
  }
  // Leading snake from (0,0) to (x,y), where x === y.
  for (let i = 0; i < x; i++) rev.push(0);
  rev.reverse();
  return rev;
}

function pushGapChange(
  changes: DiffChange[],
  startA: number,
  lengthA: number,
  startB: number,
  lengthB: number,
  limitHit: { hit: boolean },
  replaced: boolean,
): void {
  if (lengthA === 0 && lengthB === 0) return;
  let kind: DiffChangeKind;
  if (replaced) {
    kind = 'replaced';
    limitHit.hit = true;
  } else if (lengthA === 0) kind = 'added';
  else if (lengthB === 0) kind = 'removed';
  else kind = 'changed';
  changes.push({ startA, lengthA, startB, lengthB, kind });
}

/** Diff a gap between anchors: trim equal prefix/suffix, then Myers or replace. */
function diffGap(
  a: Uint8Array,
  aStart: number,
  aEnd: number,
  b: Uint8Array,
  bStart: number,
  bEnd: number,
  changes: DiffChange[],
  limitHit: { hit: boolean },
): void {
  let n = aEnd - aStart;
  let m = bEnd - bStart;
  if (n <= 0 && m <= 0) return;
  let pre = 0;
  while (pre < n && pre < m && a[aStart + pre] === b[bStart + pre]) pre++;
  let suf = 0;
  while (
    suf < n - pre &&
    suf < m - pre &&
    a[aEnd - 1 - suf] === b[bEnd - 1 - suf]
  ) {
    suf++;
  }
  const midA = aStart + pre;
  const midB = bStart + pre;
  const midN = n - pre - suf;
  const midM = m - pre - suf;
  if (midN === 0 && midM === 0) return;
  if (midN === 0 || midM === 0) {
    pushGapChange(changes, midA, midN, midB, midM, limitHit, false);
    return;
  }
  if (midN + midM > MAX_GAP_BYTES) {
    pushGapChange(changes, midA, midN, midB, midM, limitHit, true);
    return;
  }
  const deadline = Date.now() + GAP_TIME_LIMIT_MS;
  const ops = myers(a, midA, midN, b, midB, midM, deadline, MAX_EDIT_DISTANCE);
  if (!ops) {
    pushGapChange(changes, midA, midN, midB, midM, limitHit, true);
    return;
  }
  let i = 0;
  let la = 0;
  let lb = 0;
  while (i < ops.length) {
    const op = ops[i]!;
    if (op === 0) {
      la++;
      lb++;
      i++;
      continue;
    }
    const startLa = la;
    const startLb = lb;
    let dels = 0;
    let ins = 0;
    while (i < ops.length && ops[i] !== 0) {
      if (ops[i] === 1) {
        la++;
        dels++;
      } else {
        lb++;
        ins++;
      }
      i++;
    }
    pushGapChange(changes, midA + startLa, dels, midB + startLb, ins, limitHit, false);
  }
}

export function diffAligned(a: Uint8Array, b: Uint8Array): DiffResult {
  const changes: DiffChange[] = [];
  const limitHit = { hit: false };
  const anchors = findAnchors(a, b);
  let pa = 0;
  let pb = 0;
  for (const anchor of anchors) {
    if (anchor.aStart < pa || anchor.bStart < pb) continue;
    diffGap(a, pa, anchor.aStart, b, pb, anchor.bStart, changes, limitHit);
    pa = anchor.aStart + anchor.len;
    pb = anchor.bStart + anchor.len;
  }
  diffGap(a, pa, a.length, b, pb, b.length, changes, limitHit);
  return resultOf('aligned', a.length, b.length, changes, limitHit.hit);
}

export function diffArrays(a: Uint8Array, b: Uint8Array, mode: DiffMode): DiffResult {
  return mode === 'aligned' ? diffAligned(a, b) : diffSameOffsets(a, b);
}

// ------------------------------------------------------------------ view model

export const DIFF_BYTES_PER_ROW = 8;

export interface DiffSegment {
  kind: 'same' | 'change';
  aStart: number;
  aLen: number;
  bStart: number;
  bLen: number;
  /** Index in result.changes for change segments, -1 for same segments. */
  changeIndex: number;
}

export interface DiffView {
  segments: DiffSegment[];
  /** Cumulative row count before each segment. */
  rowStarts: number[];
  /** First display row for each change index. */
  changeRows: number[];
  totalRows: number;
  bytesPerRow: number;
}

export function buildDiffView(result: DiffResult, bytesPerRow = DIFF_BYTES_PER_ROW): DiffView {
  const bpr = Math.max(1, Math.floor(bytesPerRow));
  const segments: DiffSegment[] = [];
  const rowStarts: number[] = [];
  const changeRows: number[] = new Array(result.changes.length).fill(0);
  let totalRows = 0;
  const addSeg = (seg: DiffSegment): void => {
    if (seg.aLen <= 0 && seg.bLen <= 0) return;
    rowStarts.push(totalRows);
    if (seg.kind === 'change') changeRows[seg.changeIndex] = totalRows;
    segments.push(seg);
    totalRows += Math.max(Math.ceil(seg.aLen / bpr), Math.ceil(seg.bLen / bpr));
  };
  let pa = 0;
  let pb = 0;
  result.changes.forEach((c, index) => {
    if (c.startA > pa || c.startB > pb) {
      addSeg({ kind: 'same', aStart: pa, aLen: c.startA - pa, bStart: pb, bLen: c.startB - pb, changeIndex: -1 });
    }
    addSeg({
      kind: 'change',
      aStart: c.startA,
      aLen: c.lengthA,
      bStart: c.startB,
      bLen: c.lengthB,
      changeIndex: index,
    });
    pa = c.startA + c.lengthA;
    pb = c.startB + c.lengthB;
  });
  if (pa < result.aSize || pb < result.bSize) {
    addSeg({ kind: 'same', aStart: pa, aLen: result.aSize - pa, bStart: pb, bLen: result.bSize - pb, changeIndex: -1 });
  }
  return { segments, rowStarts, changeRows, totalRows, bytesPerRow: bpr };
}

export interface DiffRowInfo {
  kind: 'same' | 'change';
  changeIndex: number;
  aOffset: number;
  aLen: number;
  bOffset: number;
  bLen: number;
}

export function diffRowAt(view: DiffView, row: number): DiffRowInfo | undefined {
  if (row < 0 || row >= view.totalRows) return undefined;
  // Binary search for the last segment whose rowStarts <= row.
  let lo = 0;
  let hi = view.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (view.rowStarts[mid]! <= row) lo = mid;
    else hi = mid - 1;
  }
  const seg = view.segments[lo]!;
  const rowInSeg = row - view.rowStarts[lo]!;
  const aRel = rowInSeg * view.bytesPerRow;
  const bRel = rowInSeg * view.bytesPerRow;
  return {
    kind: seg.kind,
    changeIndex: seg.changeIndex,
    aOffset: seg.aStart + Math.min(aRel, seg.aLen),
    aLen: Math.max(0, Math.min(view.bytesPerRow, seg.aLen - aRel)),
    bOffset: seg.bStart + Math.min(bRel, seg.bLen),
    bLen: Math.max(0, Math.min(view.bytesPerRow, seg.bLen - bRel)),
  };
}

export function diffRowForOffsetA(view: DiffView, offset: number): number | undefined {
  for (let i = 0; i < view.segments.length; i++) {
    const seg = view.segments[i]!;
    if (seg.aLen <= 0) continue;
    if (offset >= seg.aStart && offset < seg.aStart + seg.aLen) {
      const rowInSeg = Math.floor((offset - seg.aStart) / view.bytesPerRow);
      return view.rowStarts[i]! + rowInSeg;
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ findings + exports

export interface ChangeFinding {
  type: string;
  offset: number;
  length: number;
}

function findingLength(f: Findable): number {
  return Math.max(1, f.length ?? f.headerLength ?? 1);
}

interface Findable {
  offset: number;
  length?: number;
  headerLength?: number;
  type: string;
}

/** Finding types whose range overlaps a change (A-side coordinates). */
export function findingsForChange(change: DiffChange, findings: readonly Finding[]): string[] {
  const cStart = change.startA;
  const cEnd = change.startA + Math.max(1, change.lengthA);
  const types: string[] = [];
  for (const f of findings as unknown as Findable[]) {
    const fStart = f.offset;
    const fEnd = f.offset + findingLength(f);
    if (cStart < fEnd && cEnd > fStart) {
      if (!types.includes(f.type)) types.push(f.type);
    }
  }
  return types;
}

export interface DiffExportMeta {
  nameA?: string;
  nameB?: string;
  findings?: readonly Finding[];
}

function hexOff(v: number): string {
  return `0x${v.toString(16).toUpperCase().padStart(8, '0')}`;
}

export function diffChangeLabel(c: DiffChange): string {
  const a = `${hexOff(c.startA)}+${c.lengthA}`;
  const b = `${hexOff(c.startB)}+${c.lengthB}`;
  return `${c.kind}: A ${a} -> B ${b}`;
}

export function diffToJson(result: DiffResult, meta: DiffExportMeta = {}): string {
  const findings = meta.findings ?? [];
  const out = {
    format: 'xzvac-hex-diff',
    version: 1,
    mode: result.mode,
    files: {
      a: meta.nameA ?? null,
      b: meta.nameB ?? null,
    },
    sizes: { a: result.aSize, b: result.bSize },
    stats: result.stats,
    limitHit: result.limitHit,
    changes: result.changes.map((c, index) => ({
      index: index + 1,
      kind: c.kind,
      startA: c.startA,
      lengthA: c.lengthA,
      startB: c.startB,
      lengthB: c.lengthB,
      rangeA: [hexOff(c.startA), hexOff(c.startA + c.lengthA)],
      rangeB: [hexOff(c.startB), hexOff(c.startB + c.lengthB)],
      findings: findingsForChange(c, findings),
    })),
  };
  return JSON.stringify(out, null, 2);
}

export function diffToText(result: DiffResult, meta: DiffExportMeta = {}): string {
  const findings = meta.findings ?? [];
  const lines: string[] = [];
  lines.push('XZvac binary diff');
  lines.push(`Mode: ${result.mode === 'aligned' ? 'Aligned (content anchors + Myers)' : 'Same offsets'}`);
  if (meta.nameA !== undefined) lines.push(`A: ${meta.nameA} (${result.aSize} bytes)`);
  if (meta.nameB !== undefined) lines.push(`B: ${meta.nameB} (${result.bSize} bytes)`);
  const s = result.stats;
  lines.push(
    `Stats: ${s.changes} change${s.changes === 1 ? '' : 's'}; ${s.bytesChanged} byte${s.bytesChanged === 1 ? '' : 's'} changed, ${s.bytesAdded} added, ${s.bytesRemoved} removed` +
      (s.replaced ? `; ${s.replaced} gap${s.replaced === 1 ? '' : 's'} replaced (limit hit)` : ''),
  );
  if (!result.changes.length) {
    lines.push('No differences.');
    return lines.join('\n') + '\n';
  }
  result.changes.forEach((c, i) => {
    const inside = findingsForChange(c, findings);
    const suffix = inside.length ? ` [inside: ${inside.join(', ')}]` : '';
    lines.push(
      `#${i + 1} ${c.kind}  A ${hexOff(c.startA)}..${hexOff(c.startA + c.lengthA)} (${c.lengthA} B)  ` +
        `B ${hexOff(c.startB)}..${hexOff(c.startB + c.lengthB)} (${c.lengthB} B)${suffix}`,
    );
  });
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------ standalone HTML report

export interface DiffHtmlPreview {
  /** Index into result.changes. */
  index: number;
  aBytes?: Uint8Array;
  bBytes?: Uint8Array;
  aTruncated?: boolean;
  bTruncated?: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hexPreview(bytes: Uint8Array | undefined): string[] {
  if (!bytes || !bytes.length) return ['(no bytes)'];
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = bytes.subarray(i, Math.min(bytes.length, i + 16));
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
    const ascii = Array.from(chunk, (b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${(i).toString(16).toUpperCase().padStart(4, '0')}  ${hex.padEnd(47, ' ')}  ${ascii}`);
  }
  return lines;
}

/** Build a standalone, script-free HTML diff report. All user text is escaped. */
export function diffToHtml(result: DiffResult, meta: DiffExportMeta & { previews?: readonly DiffHtmlPreview[]; generatedAt?: string } = {}): string {
  const findings = meta.findings ?? [];
  const previews = new Map<number, DiffHtmlPreview>();
  for (const p of meta.previews ?? []) previews.set(p.index, p);
  const s = result.stats;
  const title = `XZvac diff: ${meta.nameA ?? 'A'} vs ${meta.nameB ?? 'B'}`;
  const rows = result.changes
    .map((c, i) => {
      const inside = findingsForChange(c, findings);
      const p = previews.get(i);
      const aPre = p?.aBytes ? hexPreview(p.aBytes).map(escapeHtml).join('\n') : '';
      const bPre = p?.bBytes ? hexPreview(p.bBytes).map(escapeHtml).join('\n') : '';
      const preview =
        aPre || bPre
          ? `<div class="preview"><div><div class="ph">A ${p?.aTruncated ? '(first bytes)' : ''}</div><pre>${aPre || '(none)'}</pre></div>` +
            `<div><div class="ph">B ${p?.bTruncated ? '(first bytes)' : ''}</div><pre>${bPre || '(none)'}</pre></div></div>`
          : '';
      return (
        `<tr><td>#${i + 1}</td><td class="k-${escapeHtml(c.kind)}">${escapeHtml(c.kind)}</td>` +
        `<td>${escapeHtml(hexOff(c.startA))} .. ${escapeHtml(hexOff(c.startA + c.lengthA))} (${c.lengthA} B)</td>` +
        `<td>${escapeHtml(hexOff(c.startB))} .. ${escapeHtml(hexOff(c.startB + c.lengthB))} (${c.lengthB} B)</td>` +
        `<td>${escapeHtml(inside.join(', ') || '')}</td></tr>` +
        (preview ? `<tr class="prow"><td></td><td colspan="4">${preview}</td></tr>` : '')
      );
    })
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}body{margin:0;padding:24px;background:#0b0b0b;color:#d4d4d4;font:15px/1.45 system-ui,sans-serif}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px}
.meta{color:#9a9a9a;margin:2px 0}.stats{padding:10px 12px;background:#141414;border:1px solid #2a2a2a;border-radius:6px;margin:12px 0}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #2a2a2a;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#171717;color:#bdbdbd}td{font-family:ui-monospace,Consolas,monospace}.prow td{background:#101010}
.k-added{color:#7ec699}.k-removed{color:#e06c75}.k-replaced{color:#c678dd}.k-changed{color:#e5c07b}
.preview{display:flex;gap:16px;flex-wrap:wrap}.preview>div{flex:1 1 320px;min-width:0}.ph{color:#8a8a8a;margin-bottom:2px}
pre{margin:0;padding:8px;background:#080808;border:1px solid #222;overflow:auto;font-size:12px;line-height:1.35;color:#cfcfcf}
code{font-family:ui-monospace,Consolas,monospace}
</style></head><body>
<h1>${escapeHtml(title)}</h1>
<div class="meta">Generated ${escapeHtml(meta.generatedAt ?? new Date().toISOString())} by XZvac</div>
<div class="meta">Mode: ${result.mode === 'aligned' ? 'Aligned (content anchors + Myers)' : 'Same offsets'} &middot; A: ${escapeHtml(meta.nameA ?? 'A')} (${result.aSize} bytes) &middot; B: ${escapeHtml(meta.nameB ?? 'B')} (${result.bSize} bytes)</div>
<div class="stats">${s.changes} change${s.changes === 1 ? '' : 's'} &middot; ${s.bytesChanged} byte${s.bytesChanged === 1 ? '' : 's'} changed, ${s.bytesAdded} added, ${s.bytesRemoved} removed${s.replaced ? ` &middot; ${s.replaced} gap${s.replaced === 1 ? '' : 's'} reported as replaced after a limit` : ''}${result.limitHit ? ' &middot; diff limit hit' : ''}</div>
${result.changes.length ? `<table><thead><tr><th>#</th><th>Kind</th><th>A range</th><th>B range</th><th>Findings inside</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>No differences.</p>'}
<div class="meta" style="margin-top:20px">Standalone report: no scripts or external resources. Byte previews are capped per change.</div>
</body></html>
`;
}
