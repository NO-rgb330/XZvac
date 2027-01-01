/**
 * Editable piece table over an immutable original ByteSource. Overwrite,
 * insert, delete and fill are expressed as atomic splices; each splice records
 * the pieces it removed and inserted so undo/redo never copies the whole file.
 */
import type { ByteSource } from './source';

export type Piece =
  | { from: 'original'; start: number; length: number }
  | { from: 'added'; bytes: Uint8Array };

export function pieceLength(p: Piece): number {
  return p.from === 'original' ? p.length : p.bytes.length;
}

export interface PieceSplice {
  at: number;
  removed: Piece[];
  inserted: Piece[];
}

interface EditCommand {
  ops: PieceSplice[];
  bytes: number;
  label: string;
}

export interface ModifiedRange {
  /** Inclusive first byte. */
  start: number;
  /** Exclusive end. */
  end: number;
}

export const DEFAULT_UNDO_BUDGET = 64 * 1024 * 1024;
const MAX_EMPTY = 0;

function added(bytes: Uint8Array): Piece {
  return { from: 'added', bytes };
}

function original(start: number, length: number): Piece {
  return { from: 'original', start, length };
}

function spliceBytes(bytes: Uint8Array): Uint8Array {
  // Copy caller-owned arrays so later mutations outside the table cannot change history.
  return bytes.length ? bytes.slice() : new Uint8Array(0);
}

export class PieceTable implements ByteSource {
  readonly original: ByteSource;
  readonly originalLength: number;
  private pieces: Piece[] = [];
  private starts: number[] = [0];
  private total = 0;
  private undoStack: EditCommand[] = [];
  private redoStack: EditCommand[] = [];
  private undoBytes = 0;
  private redoBytes = 0;
  private budget: number;
  private version = 0;

  constructor(original: ByteSource, undoBudgetBytes = DEFAULT_UNDO_BUDGET) {
    this.original = original;
    this.originalLength = original.length;
    this.budget = Math.max(0, Math.floor(undoBudgetBytes));
    if (original.length > 0) this.pieces.push({ from: 'original', start: 0, length: original.length });
    this.rebuildStarts();
  }

  get length(): number {
    return this.total;
  }

  get editVersion(): number {
    return this.version;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  get undoBytesHeld(): number {
    return this.undoBytes;
  }

  get isModified(): boolean {
    for (const p of this.pieces) if (p.from === 'added' && p.bytes.length > 0) return true;
    return false;
  }

  /** A stable view of the current pieces (do not mutate). */
  pieceSnapshot(): readonly Piece[] {
    return this.pieces;
  }

  async read(start: number, end: number): Promise<Uint8Array> {
    const a = Math.max(0, Math.min(start, this.total));
    const b = Math.max(a, Math.min(end, this.total));
    if (b <= a) return new Uint8Array(0);
    const out = new Uint8Array(b - a);
    let pos = a;
    let outAt = 0;
    while (pos < b) {
      const idx = this.locate(pos);
      const p = this.pieces[idx]!;
      const pStart = this.starts[idx]!;
      const pEnd = this.starts[idx + 1]!;
      const local = pos - pStart;
      const take = Math.min(pEnd, b) - pos;
      if (p.from === 'original') {
        const origStart = p.start + local;
        let need = take;
        let next = idx + 1;
        // Coalesce adjacent original pieces that are contiguous in the source.
        while (need < b - pos && next < this.pieces.length) {
          const q = this.pieces[next]!;
          if (q.from !== 'original' || q.start !== origStart + need) break;
          const room = b - pos - need;
          const add = Math.min(q.length, room);
          need += add;
          if (add < q.length) break;
          next++;
        }
        const bytes = await this.original.read(origStart, origStart + need);
        const n = Math.min(need, bytes.length, out.length - outAt);
        if (n > 0) out.set(bytes.subarray(0, n), outAt);
        pos += need;
        outAt += Math.max(0, n);
      } else {
        const n = Math.min(take, out.length - outAt);
        if (n > 0) out.set(p.bytes.subarray(local, local + n), outAt);
        pos += take;
        outAt += n;
      }
    }
    return outAt === out.length ? out : out.slice(0, outAt);
  }
  /** Overwrite existing bytes without changing the file length. */
  overwrite(offset: number, bytes: Uint8Array): void {
    this.assertInt(offset, 'Offset');
    if (offset + bytes.length > this.total) throw new Error('Overwrite runs past the end of the file.');
    if (bytes.length === 0) return;
    this.replaceRange(offset, bytes.length, bytes, 'overwrite');
  }

  /** Insert bytes at an offset, shifting everything after it. */
  insert(offset: number, bytes: Uint8Array): void {
    this.assertInt(offset, 'Offset');
    if (offset > this.total) throw new Error('Insert is past the end of the file.');
    if (bytes.length === 0) throw new Error('Nothing to insert.');
    this.replaceRange(offset, 0, bytes, 'insert');
  }

  /** Delete a byte range, shifting everything after it. */
  remove(offset: number, length: number): void {
    this.assertInt(offset, 'Offset');
    this.assertInt(length, 'Length');
    if (length <= 0) throw new Error('Delete needs at least one byte.');
    if (offset + length > this.total) throw new Error('Delete runs past the end of the file.');
    this.replaceRange(offset, length, new Uint8Array(0), 'delete');
  }

  /** Replace a range with one repeated byte (same length when replacing an existing range). */
  fill(offset: number, length: number, byte: number): void {
    this.assertInt(offset, 'Offset');
    this.assertInt(length, 'Length');
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new Error('Fill needs a byte from 0 to 255.');
    if (length <= 0) throw new Error('Fill needs at least one byte.');
    if (offset + length > this.total) throw new Error('Fill runs past the end of the file.');
    const bytes = new Uint8Array(length);
    bytes.fill(byte);
    this.replaceRange(offset, length, bytes, 'fill');
  }

  /** Replace an arbitrary range, possibly changing its length. */
  replaceRange(offset: number, removeLength: number, bytes: Uint8Array, label = 'replace'): boolean {
    this.assertInt(offset, 'Offset');
    this.assertInt(removeLength, 'Length');
    if (offset < 0 || removeLength < 0 || offset + removeLength > this.total) {
      throw new Error('The edit range is outside the file.');
    }
    if (removeLength === 0 && bytes.length === 0) return false;
    const ops: PieceSplice[] = [];
    this.spliceInternal(offset, removeLength, bytes, ops);
    if (!ops.length) return false;
    this.pushCommand({ ops, bytes: this.commandBytes(ops), label });
    return true;
  }

  /** Replace several equal-length ranges with the same bytes as one undo step. */
  replaceMany(offsets: readonly number[], bytes: Uint8Array): number {
    if (!bytes.length) throw new Error('Nothing to replace with.');
    const unique = Array.from(new Set(offsets)).sort((a, b) => b - a);
    for (const off of unique) {
      this.assertInt(off, 'Offset');
      if (off < 0 || off + bytes.length > this.total) throw new Error('A replacement range is outside the file.');
    }
    if (!unique.length) return 0;
    const ops: PieceSplice[] = [];
    for (const off of unique) this.spliceInternal(off, bytes.length, bytes, ops);
    this.pushCommand({ ops, bytes: this.commandBytes(ops), label: 'replace' });
    return unique.length;
  }

  /** Apply verified patch hunks (offsets in current coordinates, ascending, non-overlapping). */
  applyHunks(hunks: ReadonlyArray<{ offset: number; oldLength: number; newBytes: Uint8Array }>): number {
    const sorted = hunks.map((h, i) => ({ ...h, i })).sort((a, b) => b.offset - a.offset || b.i - a.i);
    let cursor = Number.POSITIVE_INFINITY;
    for (const h of sorted) {
      this.assertInt(h.offset, 'Hunk offset');
      this.assertInt(h.oldLength, 'Hunk old length');
      if (h.offset < 0 || h.oldLength < 0 || h.offset + h.oldLength > this.total) throw new Error('A patch hunk is outside the file.');
      if (h.offset + h.oldLength > cursor) throw new Error('Patch hunks overlap.');
      cursor = h.offset;
      if (h.oldLength === 0 && h.newBytes.length === 0) throw new Error('A patch hunk changes nothing.');
      if (h.oldLength === h.newBytes.length) {
        // Equal length overlaps are still checked against the next lower hunk later.
      }
    }
    const ops: PieceSplice[] = [];
    for (const h of sorted) {
      if (h.oldLength === 0 && h.newBytes.length === 0) continue;
      this.spliceInternal(h.offset, h.oldLength, h.newBytes, ops);
    }
    if (!ops.length) return 0;
    this.pushCommand({ ops, bytes: this.commandBytes(ops), label: 'patch' });
    return sorted.length;
  }

  undo(): boolean {
    const cmd = this.undoStack.pop();
    if (!cmd) return false;
    for (let i = cmd.ops.length - 1; i >= 0; i--) {
      const op = cmd.ops[i]!;
      const insertedLen = op.inserted.reduce((n, p) => n + pieceLength(p), 0);
      const removedLen = op.removed.reduce((n, p) => n + pieceLength(p), 0);
      this.splicePieces(op.at, insertedLen, op.removed);
      if (insertedLen === 0 && removedLen === 0) continue;
    }
    this.undoBytes -= cmd.bytes;
    this.redoStack.push(cmd);
    this.redoBytes += cmd.bytes;
    this.bumpVersion();
    return true;
  }

  redo(): boolean {
    const cmd = this.redoStack.pop();
    if (!cmd) return false;
    for (const op of cmd.ops) {
      const removedLen = op.removed.reduce((n, p) => n + pieceLength(p), 0);
      this.splicePieces(op.at, removedLen, op.inserted);
    }
    this.redoBytes -= cmd.bytes;
    this.undoStack.push(cmd);
    this.undoBytes += cmd.bytes;
    this.enforceUndoBudget();
    this.bumpVersion();
    return true;
  }

  clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.undoBytes = 0;
    this.redoBytes = 0;
  }

  modifiedRanges(): ModifiedRange[] {
    const out: ModifiedRange[] = [];
    let at = 0;
    for (const p of this.pieces) {
      const len = pieceLength(p);
      if (p.from === 'added' && len > 0) {
        const last = out[out.length - 1];
        if (last && last.end === at) last.end = at + len;
        else out.push({ start: at, end: at + len });
      }
      at += len;
    }
    return out;
  }

  addedBytesInUse(): number {
    let n = 0;
    for (const p of this.pieces) if (p.from === 'added') n += p.bytes.length;
    return n;
  }

  toBlob(originalBlob: Blob, type?: string): Blob {
    const parts: BlobPart[] = [];
    for (const p of this.pieces) {
      if (p.from === 'original') {
        if (p.length > 0) parts.push(originalBlob.slice(p.start, p.start + p.length));
      } else if (p.bytes.length > 0) {
        parts.push(p.bytes as unknown as BlobPart);
      }
    }
    return new Blob(parts, type !== undefined ? { type } : { type: originalBlob.type });
  }

  // ------------------------------------------------------------------ internals

  private assertInt(value: number, what: string): void {
    if (!Number.isSafeInteger(value)) throw new Error(`${what} must be a whole number.`);
  }

  private bumpVersion(): void {
    this.version++;
  }

  private rebuildStarts(): void {
    const starts = [0];
    let total = 0;
    for (const p of this.pieces) {
      total += pieceLength(p);
      starts.push(total);
    }
    this.starts = starts;
    this.total = total;
  }

  private locate(offset: number): number {
    // Binary search for the last piece whose start <= offset.
    let lo = 0;
    let hi = this.pieces.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.starts[mid + 1]! <= offset) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, Math.max(0, this.pieces.length - 1));
  }

  private spliceInternal(offset: number, removeLength: number, bytes: Uint8Array, ops: PieceSplice[]): void {
    const before = this.splicePieces(offset, removeLength, bytes.length ? [added(spliceBytes(bytes))] : []);
    if (before.removed.length || bytes.length) ops.push(before);
  }

  /** Replace `removeLength` bytes at `offset` with pieces; returns what was removed/inserted. */
  private splicePieces(offset: number, removeLength: number, insert: readonly Piece[]): PieceSplice {
    const startIdx = this.splitAt(offset);
    const endIdx = removeLength > 0 ? this.splitAt(offset + removeLength) : startIdx;
    const removed = this.pieces.slice(startIdx, endIdx);
    const removedTotal = removed.reduce((n, p) => n + pieceLength(p), 0);
    if (removedTotal !== removeLength) throw new Error('Edit range is outside the file.');
    this.pieces.splice(startIdx, endIdx - startIdx, ...insert);
    this.normalise();
    this.rebuildStarts();
    return { at: offset, removed, inserted: [...insert] };
  }
  private splitAt(pos: number): number {
    if (pos <= 0) return 0;
    if (pos >= this.total) return this.pieces.length;
    const idx = this.locate(pos);
    const p = this.pieces[idx];
    if (!p) return this.pieces.length;
    const pStart = this.starts[idx]!;
    if (pos === pStart) return idx;
    const local = pos - pStart;
    const len = pieceLength(p);
    if (local <= 0) return idx;
    if (local >= len) return idx + 1;
    const left = this.slicePiece(p, 0, local);
    const right = this.slicePiece(p, local, len);
    this.pieces.splice(idx, 1, left, right);
    this.rebuildStarts();
    return idx + 1;
  }

  private slicePiece(p: Piece, from: number, to: number): Piece {
    const len = to - from;
    if (p.from === 'original') return original(p.start + from, len);
    return added(p.bytes.subarray(from, to));
  }

  private normalise(): void {
    const out: Piece[] = [];
    for (const p of this.pieces) {
      const len = pieceLength(p);
      if (len === 0) continue;
      const prev = out[out.length - 1];
      if (prev && prev.from === 'original' && p.from === 'original' && prev.start + prev.length === p.start) {
        out[out.length - 1] = original(prev.start, prev.length + p.length);
      } else {
        out.push(p);
      }
    }
    this.pieces = out;
  }

  private commandBytes(ops: readonly PieceSplice[]): number {
    let n = 0;
    for (const op of ops) {
      for (const p of op.removed) if (p.from === 'added') n += p.bytes.length;
      for (const p of op.inserted) if (p.from === 'added') n += p.bytes.length;
    }
    return n;
  }

  private pushCommand(cmd: EditCommand): void {
    this.undoStack.push(cmd);
    this.undoBytes += cmd.bytes;
    this.redoStack = [];
    this.redoBytes = 0;
    this.enforceUndoBudget();
    this.bumpVersion();
  }

  private enforceUndoBudget(): void {
    while (this.undoStack.length > 1 && this.undoBytes > this.budget) {
      const oldest = this.undoStack.shift()!;
      this.undoBytes -= oldest.bytes;
    }
    if (this.undoBytes < 0) this.undoBytes = 0;
  }
}

export function pieceTableFromBytes(bytes: Uint8Array, undoBudgetBytes?: number): PieceTable {
  const source: ByteSource = {
    length: bytes.length,
    async read(start: number, end: number): Promise<Uint8Array> {
      const a = Math.max(0, Math.min(start, bytes.length));
      const b = Math.max(a, Math.min(end, bytes.length));
      return bytes.slice(a, b);
    },
  };
  return new PieceTable(source, undoBudgetBytes ?? DEFAULT_UNDO_BUDGET);
}

export { MAX_EMPTY };
