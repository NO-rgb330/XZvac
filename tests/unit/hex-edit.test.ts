import { describe, expect, it } from 'vitest';
import { PieceTable, pieceLength, pieceTableFromBytes, type Piece } from '../../src/hex/piece-table';
import {
  applyPatchToBytes,
  applyPatchToTable,
  buildPatchFromPieces,
  bytesToHex,
  patchFromTable,
  formatPatch,
  hexToBytes,
  parsePatch,
  verifyPatch,
  type HexPatch,
} from '../../src/hex/patch';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

function bytesOf(table: PieceTable | { read(s: number, e: number): Promise<Uint8Array> }): Promise<Uint8Array> {
  return table.read(0, Number.MAX_SAFE_INTEGER);
}

async function snapshot(table: PieceTable): Promise<Uint8Array> {
  return bytesOf(table);
}

function plain(initial: Uint8Array) {
  const buf = Array.from(initial);
  return {
    buf,
    splice(offset: number, remove: number, bytes: ArrayLike<number>) {
      buf.splice(offset, remove, ...Array.from(bytes));
    },
    get length() {
      return buf.length;
    },
    bytes: () => Uint8Array.from(buf),
  };
}

describe('piece table basics', () => {
  it('overwrite, insert, delete and fill match a plain array', async () => {
    const original = Uint8Array.from({ length: 64 }, (_, i) => i);
    const table = pieceTableFromBytes(original);
    const model = plain(original);

    table.overwrite(4, Uint8Array.from([0xaa, 0xbb]));
    model.splice(4, 2, [0xaa, 0xbb]);
    expect([...(await snapshot(table))]).toEqual(model.buf);

    table.insert(10, Uint8Array.from([1, 2, 3]));
    model.splice(10, 0, [1, 2, 3]);
    expect([...(await snapshot(table))]).toEqual(model.buf);

    table.remove(0, 3);
    model.splice(0, 3, []);
    expect([...(await snapshot(table))]).toEqual(model.buf);

    table.fill(5, 4, 0xff);
    model.splice(5, 4, [0xff, 0xff, 0xff, 0xff]);
    expect([...(await snapshot(table))]).toEqual(model.buf);

    table.insert(0, Uint8Array.from([9]));
    model.splice(0, 0, [9]);
    table.insert(table.length, Uint8Array.from([7, 8]));
    model.splice(model.length, 0, [7, 8]);
    expect([...(await snapshot(table))]).toEqual(model.buf);
    expect(table.length).toBe(model.length);
    expect(await snapshot(table)).toEqual(model.bytes());
  });

  it('reads arbitrary ranges with clamping and copies', async () => {
    const table = pieceTableFromBytes(Uint8Array.from([1, 2, 3, 4, 5]));
    expect([...(await table.read(-5, 2))]).toEqual([1, 2]);
    expect([...(await table.read(3, 99))]).toEqual([4, 5]);
    expect([...(await table.read(5, 6))]).toEqual([]);
    expect([...(await table.read(4, 4))]).toEqual([]);
    const out = await table.read(1, 3);
    out[0] = 99;
    expect([...(await table.read(1, 3))]).toEqual([2, 3]);
  });

  it('empty files support insert and are not modified at zero length', async () => {
    const table = pieceTableFromBytes(new Uint8Array(0));
    expect(table.length).toBe(0);
    expect(table.isModified).toBe(false);
    table.insert(0, Uint8Array.from([5, 6]));
    expect([...(await table.read(0, 2))]).toEqual([5, 6]);
    expect(table.isModified).toBe(true);
    table.undo();
    expect(table.length).toBe(0);
    expect(table.isModified).toBe(false);
    expect(() => table.remove(0, 1)).toThrow(/past the end/);
    expect(() => table.insert(3, Uint8Array.from([1]))).toThrow(/past the end/);
    expect(() => table.fill(0, 0, 0)).toThrow();
    expect(() => table.fill(0, 1, 256)).toThrow();
    expect(() => table.fill(0, 1, -1)).toThrow();
    expect(() => table.overwrite(1.5, Uint8Array.from([1]))).toThrow(/whole number/);
  });

  it('reports modified ranges, added bytes and assembles a Blob of slices', async () => {
    const original = new Blob([Uint8Array.from({ length: 20 }, (_, i) => i)]);
    const table = pieceTableFromBytes(Uint8Array.from({ length: 20 }, (_, i) => i));
    table.overwrite(2, Uint8Array.from([0xaa, 0xbb, 0xcc]));
    table.insert(8, Uint8Array.from([0x11, 0x22]));
    table.overwrite(12, Uint8Array.from([0x99]));
    expect(table.modifiedRanges()).toEqual([
      { start: 2, end: 5 },
      { start: 8, end: 10 },
      { start: 12, end: 13 },
    ]);
    expect(table.addedBytesInUse()).toBe(6);
    const blob = table.toBlob(original, 'application/x-test');
    expect(blob.type).toBe('application/x-test');
    const out = Uint8Array.from(new Uint8Array(await blob.arrayBuffer()));
    const expected = await snapshot(table);
    expect(out).toEqual(expected);
    expect(blob.size).toBe(table.length);
    expect(table.isModified).toBe(true);
    table.clearHistory();
    expect(table.canUndo).toBe(false);
    expect(table.canRedo).toBe(false);
    expect(table.undoBytesHeld).toBe(0);
  });

  it('replaceMany is one undo step and replaces at all offsets', async () => {
    const table = pieceTableFromBytes(Uint8Array.from({ length: 20 }, (_, i) => i));
    expect(table.replaceMany([12, 2, 12, 6], Uint8Array.from([0xee, 0xdd]))).toBe(3);
    const after = await snapshot(table);
    expect([...after.slice(0, 10)]).toEqual([0, 1, 0xee, 0xdd, 4, 5, 0xee, 0xdd, 8, 9]);
    expect([...after.slice(12, 14)]).toEqual([0xee, 0xdd]);
    expect(table.undoDepth).toBe(1);
    expect(table.undo()).toBe(true);
    expect([...(await snapshot(table))]).toEqual([...Array.from({ length: 20 }, (_, i) => i)]);
    expect(table.redo()).toBe(true);
    expect(await snapshot(table)).toEqual(after);
    expect(() => table.replaceMany([25], Uint8Array.from([1]))).toThrow();
  });

  it('applyHunks handles insert, delete and overwrite in one undo step', async () => {
    const original = Uint8Array.from({ length: 12 }, (_, i) => i);
    const table = pieceTableFromBytes(original);
    table.applyHunks([
      { offset: 1, oldLength: 2, newBytes: Uint8Array.from([0xaa]) }, // delete one byte
      { offset: 5, oldLength: 1, newBytes: Uint8Array.from([0xbb, 0xcc]) }, // insert one byte
      { offset: 9, oldLength: 1, newBytes: Uint8Array.from([0xdd]) },
    ]);
    expect([...(await snapshot(table))]).toEqual([0, 0xaa, 3, 4, 0xbb, 0xcc, 6, 7, 8, 0xdd, 10, 11]);
    expect(table.undoDepth).toBe(1);
    table.undo();
    expect([...(await snapshot(table))]).toEqual([...original]);
    table.redo();
    expect([...(await snapshot(table))]).toEqual([0, 0xaa, 3, 4, 0xbb, 0xcc, 6, 7, 8, 0xdd, 10, 11]);
    expect(() =>
      table.applyHunks([
        { offset: 2, oldLength: 3, newBytes: Uint8Array.from([1]) },
        { offset: 4, oldLength: 1, newBytes: Uint8Array.from([1]) },
      ]),
    ).toThrow(/overlap/);
    expect(() => table.applyHunks([{ offset: 0, oldLength: 0, newBytes: new Uint8Array(0) }])).toThrow(/changes nothing/);
  });

  it('undo and redo are no-ops on an empty stack', () => {
    const table = pieceTableFromBytes(Uint8Array.from([1, 2]));
    expect(table.undo()).toBe(false);
    expect(table.redo()).toBe(false);
    expect(table.length).toBe(2);
  });

  it('coalesces contiguous original pieces and keeps read exact across splits', async () => {
    const table = pieceTableFromBytes(Uint8Array.from({ length: 10 }, (_, i) => i));
    table.overwrite(4, Uint8Array.from([0xf0]));
    table.remove(4, 1);
    const pieces: readonly Piece[] = table.pieceSnapshot();
    expect(pieces.every((p) => pieceLength(p) > 0)).toBe(true);
    // After reverting the edit there should be a single original piece again.
    table.undo();
    table.undo();
    expect(table.pieceSnapshot()).toEqual([{ from: 'original', start: 0, length: 10 }]);
    expect([...(await snapshot(table))]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe('piece table random edits vs plain array', () => {
  it('1,000 random edits match, then full undo equals the original and redo restores', async () => {
    const random = rng(0x5eed1234);
    const original = Uint8Array.from({ length: 200 }, () => Math.floor(random() * 256));
    const table = pieceTableFromBytes(original, 32 * 1024 * 1024);
    const model = plain(original);
    const snapshots: Uint8Array[] = [original.slice()];

    for (let step = 0; step < 1000; step++) {
      const len = model.length;
      const op = Math.floor(random() * 5);
      if (op === 0 && len > 0) {
        // overwrite
        const at = Math.floor(random() * len);
        const n = 1 + Math.floor(random() * Math.min(8, len - at));
        const bytes = Uint8Array.from({ length: n }, () => Math.floor(random() * 256));
        table.overwrite(at, bytes);
        model.splice(at, n, bytes);
      } else if (op === 1) {
        // insert
        const at = Math.floor(random() * (len + 1));
        const n = 1 + Math.floor(random() * 6);
        const bytes = Uint8Array.from({ length: n }, () => Math.floor(random() * 256));
        table.insert(at, bytes);
        model.splice(at, 0, bytes);
      } else if (op === 2 && len > 0) {
        // delete
        const at = Math.floor(random() * len);
        const n = 1 + Math.floor(random() * Math.min(6, len - at));
        table.remove(at, n);
        model.splice(at, n, []);
      } else if (op === 3 && len > 0) {
        // fill
        const at = Math.floor(random() * len);
        const n = 1 + Math.floor(random() * Math.min(5, len - at));
        const byte = Math.floor(random() * 256);
        table.fill(at, n, byte);
        model.splice(at, n, Array.from({ length: n }, () => byte));
      } else {
        // replace with length change
        const at = len === 0 ? 0 : Math.floor(random() * (len + 1));
        const remove = at >= len ? 0 : Math.floor(random() * Math.min(4, len - at)) + 1;
        const n = Math.floor(random() * 5);
        if (remove === 0 && n === 0) continue;
        const bytes = Uint8Array.from({ length: n }, () => Math.floor(random() * 256));
        table.replaceRange(at, remove, bytes);
        model.splice(at, remove, bytes);
      }
      expect(table.length).toBe(model.length);
      if (step % 7 === 0 || step > 990) {
        expect(await snapshot(table)).toEqual(model.bytes());
      } else {
        // Spot-check a random slice without reading the whole document.
        if (model.length > 0) {
          const a = Math.floor(random() * model.length);
          const b = a + Math.floor(random() * (model.length - a + 1));
          expect([...(await table.read(a, b))]).toEqual(model.buf.slice(a, b));
        }
      }
      snapshots.push(model.bytes());
    }
    const finalBytes = model.bytes();
    expect(await snapshot(table)).toEqual(finalBytes);

    // Random undo/redo interleaving, then a complete unwind.
    const total = table.undoDepth;
    expect(total).toBe(snapshots.length - 1);
    expect(total).toBeGreaterThan(900);
    let pos = total;
    for (let i = 0; i < 40; i++) {
      if (random() < 0.5) {
        if (table.undo()) pos--;
      } else if (table.redo()) {
        pos++;
      }
      expect(await snapshot(table)).toEqual(snapshots[pos]);
    }
    while (table.undo()) {
      /* unwind */
    }
    expect(await snapshot(table)).toEqual(original);
    expect(table.isModified).toBe(false);
    expect(table.length).toBe(original.length);
    while (table.redo()) {
      /* rewind */
    }
    expect(await snapshot(table)).toEqual(finalBytes);
    expect(table.isModified).toBe(true);
  });

  it('drops empty files to zero added bytes after undo', async () => {
    const original = Uint8Array.from([1, 2, 3]);
    const table = pieceTableFromBytes(original);
    table.remove(0, 3);
    expect(table.length).toBe(0);
    expect(await snapshot(table)).toEqual(new Uint8Array(0));
    table.undo();
    expect(await snapshot(table)).toEqual(original);
    table.redo();
    expect(await snapshot(table)).toEqual(new Uint8Array(0));
  });
});

describe('undo memory budget', () => {
  it('evicts the oldest commands once over budget but keeps the latest', async () => {
    const table = pieceTableFromBytes(Uint8Array.from({ length: 100 }, () => 0), 10);
    for (let i = 0; i < 5; i++) table.overwrite(i * 4, Uint8Array.from([1, 2, 3, 4]).map((n) => n + i));
    // Each command holds the 4 added bytes it wrote; a budget of 10 keeps two commands.
    expect(table.undoDepth).toBe(2);
    expect(table.undoBytesHeld).toBeLessThanOrEqual(10);
    expect(table.undo()).toBe(true);
    expect(table.undo()).toBe(true);
    expect(table.undo()).toBe(false);
    const out = await snapshot(table);
    expect([...out.slice(0, 20)]).toEqual([
      1, 2, 3, 4,
      2, 3, 4, 5,
      3, 4, 5, 6,
      0, 0, 0, 0,
      0, 0, 0, 0,
    ]);
  });

  it('keeps at least one undo step even with a zero budget', async () => {
    const table = pieceTableFromBytes(Uint8Array.from([9, 9, 9]), 0);
    table.overwrite(0, Uint8Array.from([1]));
    table.overwrite(1, Uint8Array.from([2]));
    expect(table.undoDepth).toBe(1);
    table.undo();
    expect([...(await snapshot(table))]).toEqual([1, 9, 9]);
  });
});

describe('patch export and apply', () => {
  const original = Uint8Array.from({ length: 32 }, (_, i) => i);

  it('builds a compact patch in original coordinates and applies byte for byte', async () => {
    const table = pieceTableFromBytes(original);
    table.overwrite(4, Uint8Array.from([0xaa, 0xbb])); // same length
    table.insert(10, Uint8Array.from([0x11, 0x22])); // grows
    table.remove(20, 3); // shrinks
    const patch = await patchFromTable(table);
    expect(patch.format).toBe('xzvac-hex-patch');
    expect(patch.version).toBe(1);
    expect(patch.fileSize).toBe(32);
    expect(patch.resultSize).toBe(table.length);
    expect(patch.hunks).toEqual([
      { offset: 4, old: '0405', new: 'AABB' },
      { offset: 10, old: '', new: '1122' },
      // The removal at document offset 20 lands on original bytes 18..20 because of the insert.
      { offset: 18, old: '121314', new: '' },
    ]);
    const text = formatPatch(patch);
    const parsed = parsePatch(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.patch).toEqual(patch);

    const out = await applyPatchToBytes(original, text);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.bytes).toEqual(await snapshot(table));

    const live = pieceTableFromBytes(original);
    const applied = await applyPatchToTable(live, parsed.patch);
    expect(applied.ok).toBe(true);
    expect(await snapshot(live)).toEqual(out.bytes);
    live.undo();
    expect(await snapshot(live)).toEqual(original);
  });

  it('merges adjacent edits and drops hunks with identical old and new bytes', async () => {
    const table = pieceTableFromBytes(original);
    table.overwrite(2, Uint8Array.from([0xfe]));
    table.overwrite(3, Uint8Array.from([0xfd]));
    table.overwrite(8, Uint8Array.from([8])); // writes the same byte back
    const patch = await patchFromTable(table);
    expect(patch.hunks).toEqual([{ offset: 2, old: '0203', new: 'FEFD' }]);
    expect((await buildPatchFromPieces(pieceTableFromBytes(original), [{ from: 'original', start: 0, length: 32 }], 32, 32)).hunks).toEqual([]);
  });

  it('a mismatched patch leaves both a byte buffer and a live piece table unchanged', async () => {
    const table = pieceTableFromBytes(original);
    table.overwrite(4, Uint8Array.from([0xaa, 0xbb]));
    const patch = await patchFromTable(table);
    const tampered = original.slice();
    tampered[4] = 0x00;
    const out = await applyPatchToBytes(tampered, formatPatch(patch));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/mismatch at 0x4/i);
    expect(tampered[4]).toBe(0x00);

    const live = pieceTableFromBytes(tampered);
    const versionBefore = live.editVersion;
    const before = await snapshot(live);
    const applied = await applyPatchToTable(live, patch);
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.offset).toBe(4);
      expect(applied.error).toMatch(/nothing was changed/i);
    }
    expect(live.editVersion).toBe(versionBefore);
    expect(live.undoDepth).toBe(0);
    expect(await snapshot(live)).toEqual(before);
  });

  it('verifies against a truncated file and rejects invalid patches strictly', async () => {
    const short = original.slice(0, 6);
    const table = pieceTableFromBytes(original);
    table.overwrite(5, Uint8Array.from([0xaa, 0xbb]));
    const patch = await patchFromTable(table);
    const verify = await verifyPatch(
      { length: short.length, async read(a, b) { return short.slice(Math.max(0, a), Math.min(short.length, b)); } },
      patch,
    );
    expect(verify.ok).toBe(false);
    if (!verify.ok) expect(verify.error).toMatch(/too short/i);

    const base = { format: 'xzvac-hex-patch', version: 1, fileSize: 32, resultSize: 32, hunks: [] };
    expect(parsePatch('not json')).toMatchObject({ ok: false });
    expect(parsePatch('[]')).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, format: 'other' })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, version: 2 })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, fileSize: -1 })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, resultSize: 1.5 })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: 'no' })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: [null] })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: [{ offset: 0, old: '0', new: '0' }] })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: [{ offset: 0, old: 'zz', new: '00' }] })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: [{ offset: 0, old: '00', new: '0 0' }] })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: [{ offset: 32, old: '00', new: '00' }] })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, hunks: [{ offset: -1, old: '', new: '00' }] })).toMatchObject({ ok: false });
    // Non-increasing offsets.
    expect(
      parsePatch({
        ...base,
        resultSize: 34,
        hunks: [
          { offset: 4, old: '', new: '00' },
          { offset: 4, old: '', new: '00' },
        ],
      }),
    ).toMatchObject({ ok: false });
    // resultSize must agree with the hunks.
    expect(parsePatch({ ...base, resultSize: 32, hunks: [{ offset: 0, old: '', new: '00' }] })).toMatchObject({ ok: false });
    expect(parsePatch({ ...base, resultSize: 33, hunks: [{ offset: 0, old: '', new: '00' }] }).ok).toBe(true);
    // Identical old/new hunks are dropped from the parsed patch.
    const noop = parsePatch({
      ...base,
      hunks: [
        { offset: 0, old: '00', new: '00' },
        { offset: 2, old: '00', new: '01' },
      ],
    });
    expect(noop.ok).toBe(true);
    if (noop.ok) expect(noop.patch.hunks).toEqual([{ offset: 2, old: '00', new: '01' }]);
    // Pure deletion.
    const del = parsePatch({ ...base, resultSize: 30, hunks: [{ offset: 1, old: '0102', new: '' }] });
    expect(del.ok).toBe(true);
    if (del.ok) {
      const applied = await applyPatchToBytes(original, formatPatch(del.patch));
      expect(applied.ok).toBe(true);
      if (applied.ok) {
        expect(applied.bytes.length).toBe(30);
        expect([...applied.bytes.slice(0, 4)]).toEqual([0, 3, 4, 5]);
      }
    }
  });

  it('hex helpers round-trip and reject malformed input', () => {
    expect(bytesToHex(Uint8Array.from([0, 1, 0xab, 0xff]))).toBe('0001ABFF');
    expect([...hexToBytes('0001abFF')!]).toEqual([0, 1, 0xab, 0xff]);
    expect(hexToBytes('')).toEqual(new Uint8Array(0));
    expect(hexToBytes('0')).toBeUndefined();
    expect(hexToBytes('0g')).toBeUndefined();
    expect(hexToBytes(null as unknown as string)).toBeUndefined();
  });

  it('builds patches against a large original without loading it', async () => {
    let reads = 0;
    const length = 64 * 1024 * 1024;
    const big = {
      length,
      async read(a: number, b: number): Promise<Uint8Array> {
        reads++;
        const out = new Uint8Array(b - a);
        for (let i = 0; i < out.length; i++) out[i] = (a + i) & 0xff;
        return out;
      },
    };
    const table = new PieceTable(big);
    table.overwrite(1024, Uint8Array.from([0xde, 0xad]));
    table.overwrite(40 * 1024 * 1024, Uint8Array.from([0xbe, 0xef]));
    const patch: HexPatch = await patchFromTable(table);
    expect(patch.hunks).toEqual([
      { offset: 1024, old: '0001', new: 'DEAD' },
      { offset: 40 * 1024 * 1024, old: '0001', new: 'BEEF' },
    ]);
    expect(reads).toBe(2);
  });
});
