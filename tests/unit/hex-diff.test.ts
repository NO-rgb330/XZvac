import { describe, expect, it } from 'vitest';
import {
  buildDiffView,
  contentChunks,
  diffAligned,
  diffArrays,
  diffRowAt,
  diffRowForOffsetA,
  diffSameOffsets,
  diffStats,
  diffToJson,
  diffToText,
  findingsForChange,
  MAX_GAP_BYTES,
  type DiffChange,
  type DiffResult,
} from '../../src/hex/diff';
import type { Finding } from '../../src/hex/signatures/types';

function makeRandom(len: number, seed: number): Uint8Array {
  const out = new Uint8Array(len);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function bytesEqual(a: Uint8Array, aStart: number, aEnd: number, b: Uint8Array, bStart: number, bEnd: number): boolean {
  if (aEnd - aStart !== bEnd - bStart) return false;
  for (let i = aStart, j = bStart; i < aEnd; i++, j++) if (a[i] !== b[j]) return false;
  return true;
}

/** Verify changes are ordered and every byte outside changes is equal in A and B. */
function verifyAligned(a: Uint8Array, b: Uint8Array, res: DiffResult): void {
  expect(res.aSize).toBe(a.length);
  expect(res.bSize).toBe(b.length);
  expect(res.stats).toEqual(diffStats(res.changes));
  let pa = 0;
  let pb = 0;
  for (const c of res.changes) {
    expect(c.startA).toBeGreaterThanOrEqual(pa);
    expect(c.startB).toBeGreaterThanOrEqual(pb);
    expect(c.startA + c.lengthA).toBeLessThanOrEqual(a.length);
    expect(c.startB + c.lengthB).toBeLessThanOrEqual(b.length);
    expect(c.lengthA + c.lengthB).toBeGreaterThan(0);
    if (c.kind === 'added') expect(c.lengthA).toBe(0);
    if (c.kind === 'removed') expect(c.lengthB).toBe(0);
    if (c.kind === 'changed' || c.kind === 'replaced') {
      expect(c.lengthA).toBeGreaterThan(0);
      expect(c.lengthB).toBeGreaterThan(0);
    }
    // Everything between the previous change and this one is an equal gap.
    expect(bytesEqual(a, pa, c.startA, b, pb, c.startB)).toBe(true);
    pa = c.startA + c.lengthA;
    pb = c.startB + c.lengthB;
  }
  expect(bytesEqual(a, pa, a.length, b, pb, b.length)).toBe(true);
}

describe('same-offset diff', () => {
  it('reports no changes for identical files', () => {
    const a = makeRandom(1000, 7);
    const res = diffSameOffsets(a, a.slice());
    expect(res.changes).toEqual([]);
    expect(res.stats).toEqual({ changes: 0, bytesChanged: 0, bytesAdded: 0, bytesRemoved: 0, replaced: 0 });
    expect(res.limitHit).toBe(false);
  });

  it('groups adjacent differing bytes and separates runs', () => {
    const a = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const b = new Uint8Array([1, 9, 9, 4, 5, 8, 7, 8]);
    const res = diffSameOffsets(a, b);
    expect(res.changes).toEqual([
      { startA: 1, lengthA: 2, startB: 1, lengthB: 2, kind: 'changed' },
      { startA: 5, lengthA: 1, startB: 5, lengthB: 1, kind: 'changed' },
    ]);
    expect(res.stats).toMatchObject({ changes: 2, bytesChanged: 3, bytesAdded: 0, bytesRemoved: 0 });
  });

  it('reports differing tails as added or removed', () => {
    const a = new Uint8Array([1, 2, 3]);
    const added = diffSameOffsets(a, new Uint8Array([1, 2, 3, 4, 5]));
    expect(added.changes).toEqual([{ startA: 3, lengthA: 0, startB: 3, lengthB: 2, kind: 'added' }]);
    expect(added.stats).toMatchObject({ bytesAdded: 2, bytesRemoved: 0, bytesChanged: 0 });
    const removed = diffSameOffsets(new Uint8Array([1, 2, 3, 4]), a);
    expect(removed.changes).toEqual([{ startA: 3, lengthA: 1, startB: 3, lengthB: 0, kind: 'removed' }]);
    expect(removed.stats).toMatchObject({ bytesAdded: 0, bytesRemoved: 1 });
  });
});

describe('aligned diff', () => {
  it('reports one inserted byte as one change, not thousands', () => {
    const base = makeRandom(12000, 42);
    const at = 5432;
    const b = concat(base.subarray(0, at), new Uint8Array([0xaa]), base.subarray(at));
    const res = diffAligned(base, b);
    expect(res.changes).toEqual([{ startA: at, lengthA: 0, startB: at, lengthB: 1, kind: 'added' }]);
    expect(res.stats).toEqual({ changes: 1, bytesChanged: 0, bytesAdded: 1, bytesRemoved: 0, replaced: 0 });
    expect(res.limitHit).toBe(false);
    verifyAligned(base, b, res);
  });

  it('reports one deleted byte as one change and finds nearby replacements', () => {
    const base = makeRandom(9000, 99);
    const at = 2000;
    const del = concat(base.subarray(0, at), base.subarray(at + 1));
    const rDel = diffAligned(base, del);
    expect(rDel.changes).toEqual([{ startA: at, lengthA: 1, startB: at, lengthB: 0, kind: 'removed' }]);
    expect(rDel.stats).toMatchObject({ changes: 1, bytesRemoved: 1, bytesAdded: 0 });
    verifyAligned(base, del, rDel);

    const mod = base.slice();
    mod[4000] = mod[4000]! ^ 0xff;
    mod[4001] = mod[4001]! ^ 0x55;
    const rMod = diffAligned(base, mod);
    expect(rMod.changes).toEqual([{ startA: 4000, lengthA: 2, startB: 4000, lengthB: 2, kind: 'changed' }]);
    expect(rMod.stats).toMatchObject({ changes: 1, bytesChanged: 2, bytesAdded: 0, bytesRemoved: 0 });
    verifyAligned(base, mod, rMod);
  });

  it('handles insertions in repetitive data without exploding', () => {
    const base = new Uint8Array(4096);
    base[100] = 0x11;
    base[3000] = 0x22;
    const at = 1500;
    const b = concat(base.subarray(0, at), new Uint8Array([0x7f]), base.subarray(at));
    const res = diffAligned(base, b);
    expect(res.stats.changes).toBeGreaterThanOrEqual(1);
    verifyAligned(base, b, res);
    // The inserted non-zero byte must be inside one of the changes.
    expect(res.changes.some((c) => c.kind === 'added' && c.startB === at && c.lengthB === 1)).toBe(true);
  });

  it('handles empty files and pure length changes', () => {
    const data = makeRandom(500, 3);
    const a = diffAligned(new Uint8Array(0), data);
    expect(a.changes).toEqual([{ startA: 0, lengthA: 0, startB: 0, lengthB: 500, kind: 'added' }]);
    expect(a.stats.bytesAdded).toBe(500);
    const b = diffAligned(data, new Uint8Array(0));
    expect(b.changes).toEqual([{ startA: 0, lengthA: 500, startB: 0, lengthB: 0, kind: 'removed' }]);
    expect(b.stats.bytesRemoved).toBe(500);
    const empty = diffAligned(new Uint8Array(0), new Uint8Array(0));
    expect(empty.changes).toEqual([]);
    expect(empty.stats.changes).toBe(0);
  });

  it('reports a gap over the size limit as one replaced change', () => {
    const size = Math.floor(MAX_GAP_BYTES / 2) + 1000; // A+B exceeds MAX_GAP_BYTES
    const a = makeRandom(size, 1001);
    const b = makeRandom(size, 2002);
    const res = diffAligned(a, b);
    expect(res.limitHit).toBe(true);
    expect(res.stats.replaced).toBeGreaterThanOrEqual(1);
    expect(res.changes.some((c) => c.kind === 'replaced')).toBe(true);
    expect(res.changes.length).toBeLessThan(10);
    verifyAligned(a, b, res);
  });

  it('reports a high-edit-distance gap within the size limit as replaced', () => {
    const a = makeRandom(4096, 555);
    const b = makeRandom(4096, 556);
    const res = diffAligned(a, b);
    expect(res.limitHit).toBe(true);
    expect(res.changes.some((c) => c.kind === 'replaced')).toBe(true);
    expect(res.changes.length).toBeLessThan(10);
    verifyAligned(a, b, res);
  });

  it('keeps invariants across 120 random edit scenarios', () => {
    let seed = 0xfeedbeef;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let t = 0; t < 120; t++) {
      const len = 500 + (rand() % 3500);
      const a = makeRandom(len, rand());
      let b: Uint8Array = a.slice();
      const edits = 1 + (rand() % 6);
      for (let e = 0; e < edits; e++) {
        if (b.length === 0) break;
        const kind = rand() % 3;
        const at = rand() % b.length;
        if (kind === 0) {
          const n = 1 + (rand() % 8);
          b = concat(b.subarray(0, at), makeRandom(n, rand()), b.subarray(at));
        } else if (kind === 1) {
          const n = 1 + (rand() % Math.min(8, b.length - at));
          b = concat(b.subarray(0, at), b.subarray(at + n));
        } else {
          const n = 1 + (rand() % Math.min(8, b.length - at));
          b[at] = b[at]! ^ 1 + (rand() % 255);
          b[at] = b[at]! & 0xff;
          if (n > 1) b[at + n - 1] = b[at + n - 1]! ^ 0x5a;
        }
      }
      const res = diffArrays(a, b, 'aligned');
      verifyAligned(a, b, res);
    }
  });
});

describe('content-defined chunks and diff view model', () => {
  it('produces deterministic contiguous chunks covering the input', () => {
    const data = makeRandom(20000, 17);
    const c1 = contentChunks(data);
    const c2 = contentChunks(data);
    expect(c1).toEqual(c2);
    let at = 0;
    for (const c of c1) {
      expect(c.start).toBe(at);
      expect(c.len).toBeGreaterThan(0);
      expect(c.len).toBeLessThanOrEqual(1024);
      at += c.len;
    }
    expect(at).toBe(data.length);
    expect(contentChunks(new Uint8Array(0))).toEqual([]);
  });

  it('builds a row model with same/change segments and supports lookups', () => {
    const result: DiffResult = {
      mode: 'aligned',
      aSize: 20,
      bSize: 21,
      changes: [{ startA: 8, lengthA: 0, startB: 8, lengthB: 1, kind: 'added' }],
      stats: { changes: 1, bytesChanged: 0, bytesAdded: 1, bytesRemoved: 0, replaced: 0 },
      limitHit: false,
    };
    const view = buildDiffView(result, 8);
    expect(view.segments.map((s) => [s.kind, s.aStart, s.aLen, s.bStart, s.bLen])).toEqual([
      ['same', 0, 8, 0, 8],
      ['change', 8, 0, 8, 1],
      ['same', 8, 12, 9, 12],
    ]);
    expect(view.totalRows).toBe(1 + 1 + 2);
    expect(view.changeRows).toEqual([1]);
    expect(diffRowAt(view, 0)).toEqual({ kind: 'same', changeIndex: -1, aOffset: 0, aLen: 8, bOffset: 0, bLen: 8 });
    expect(diffRowAt(view, 1)).toEqual({ kind: 'change', changeIndex: 0, aOffset: 8, aLen: 0, bOffset: 8, bLen: 1 });
    expect(diffRowAt(view, 2)).toEqual({ kind: 'same', changeIndex: -1, aOffset: 8, aLen: 8, bOffset: 9, bLen: 8 });
    expect(diffRowAt(view, 3)).toEqual({ kind: 'same', changeIndex: -1, aOffset: 16, aLen: 4, bOffset: 17, bLen: 4 });
    expect(diffRowAt(view, 4)).toBeUndefined();
    expect(diffRowForOffsetA(view, 0)).toBe(0);
    expect(diffRowForOffsetA(view, 8)).toBe(2);
    expect(diffRowForOffsetA(view, 19)).toBe(3);
    expect(diffRowForOffsetA(view, 20)).toBeUndefined();
  });

  it('handles an empty diff view and identical-file view', () => {
    const empty: DiffResult = {
      mode: 'same',
      aSize: 0,
      bSize: 0,
      changes: [],
      stats: { changes: 0, bytesChanged: 0, bytesAdded: 0, bytesRemoved: 0, replaced: 0 },
      limitHit: false,
    };
    const view = buildDiffView(empty);
    expect(view.segments).toEqual([]);
    expect(view.totalRows).toBe(0);
    expect(diffRowAt(view, 0)).toBeUndefined();
    const same: DiffResult = { ...empty, aSize: 10, bSize: 10 };
    const sv = buildDiffView(same, 8);
    expect(sv.segments.length).toBe(1);
    expect(sv.totalRows).toBe(2);
    expect(sv.changeRows).toEqual([]);
  });
});

describe('findings overlap and exports', () => {
  const finding = (offset: number, length: number, type: string): Finding =>
    ({ offset, length, type, confidence: 'high', details: '', fields: [], reasons: [] }) as unknown as Finding;

  it('lists finding types overlapping a change', () => {
    const change: DiffChange = { startA: 10, lengthA: 5, startB: 10, lengthB: 5, kind: 'changed' };
    const findings = [finding(0, 12, 'ELF 32-bit'), finding(14, 10, 'gzip'), finding(100, 10, 'PE')];
    expect(findingsForChange(change, findings)).toEqual(['ELF 32-bit', 'gzip']);
    const added: DiffChange = { startA: 20, lengthA: 0, startB: 20, lengthB: 1, kind: 'added' };
    expect(findingsForChange(added, findings)).toEqual(['gzip']);
    expect(findingsForChange({ ...change, startA: 500 }, findings)).toEqual([]);
  });

  it('exports JSON and text reports with stats and change ranges', () => {
    const a = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const b = new Uint8Array([1, 2, 9, 9, 5, 6, 7, 8, 10]);
    const res = diffAligned(a, b);
    const meta = { nameA: 'a.bin', nameB: 'b.bin', findings: [finding(2, 4, 'ELF 32-bit')] };
    const json = JSON.parse(diffToJson(res, meta));
    expect(json).toMatchObject({
      format: 'xzvac-hex-diff',
      version: 1,
      mode: 'aligned',
      files: { a: 'a.bin', b: 'b.bin' },
      sizes: { a: 8, b: 9 },
      stats: res.stats,
      limitHit: false,
    });
    expect(json.changes.length).toBe(res.changes.length);
    const first = json.changes[0];
    expect(first).toMatchObject({ index: 1, kind: 'changed', startA: 2, lengthA: 2, startB: 2, lengthB: 2 });
    expect(first.findings).toContain('ELF 32-bit');
    expect(Array.isArray(first.rangeA)).toBe(true);
    const text = diffToText(res, meta);
    expect(text).toContain('XZvac binary diff');
    expect(text).toContain('Mode: Aligned');
    expect(text).toContain('A: a.bin (8 bytes)');
    expect(text).toContain('B: b.bin (9 bytes)');
    expect(text).toContain('Stats:');
    expect(text).toContain('added');
    expect(text).toContain('[inside: ELF 32-bit]');
    expect(text).toContain('#1 changed');
    const sameText = diffToText(diffSameOffsets(a, a.slice()));
    expect(sameText).toContain('No differences.');
  });
});
