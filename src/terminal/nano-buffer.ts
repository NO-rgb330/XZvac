/**
 * Text buffer for the in-terminal nano editor (section 26.3). The cursor moves
 * by grapheme cluster using Intl.Segmenter, undo stores only the changed line
 * ranges, and wide characters are measured so horizontal scrolling stays sane.
 */

export interface Grapheme {
  s: string;
  i: number;
}

const segmenter: Intl.Segmenter | undefined =
  typeof Intl !== 'undefined' && typeof (Intl as { Segmenter?: unknown }).Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

export function graphemes(line: string): Grapheme[] {
  const out: Grapheme[] = [];
  if (segmenter) {
    for (const seg of segmenter.segment(line)) out.push({ s: seg.segment, i: seg.index });
  } else {
    let i = 0;
    for (const ch of line) {
      out.push({ s: ch, i });
      i += ch.length;
    }
  }
  return out;
}

const WIDE =
  /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u;
const ZERO = /\p{M}|\u200b|\u200c|\u200d|\ufe0f/gu;

export const TAB_WIDTH = 4;

/** Terminal cell width of one grapheme cluster. */
export function graphemeWidth(s: string): number {
  if (s === '' || s === '\n' || s === '\r') return 0;
  if (s === '\t') return TAB_WIDTH;
  const stripped = s.replace(ZERO, '');
  if (!stripped) return 0;
  const cp = stripped.codePointAt(0)!;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x1f3fb && cp <= 0x1f3ff)) return 0; // variation selectors, skin tones
  const first = String.fromCodePoint(cp);
  if (WIDE.test(first)) return 2;
  if (s.includes('\ufe0f')) return 2; // emoji presentation
  return 1;
}

/** Advance a visual column across one grapheme (handles tab stops). */
export function advanceVisual(vis: number, s: string): number {
  if (s === '\t') return vis + (TAB_WIDTH - (vis % TAB_WIDTH));
  return vis + graphemeWidth(s);
}

/** Visual column of a UTF-16 index inside a line. */
export function visualColumn(line: string, col: number, startVis = 0): number {
  let vis = startVis;
  for (const g of graphemes(line)) {
    if (g.i >= col) break;
    vis = advanceVisual(vis, g.s);
  }
  return vis;
}

/** UTF-16 index of the grapheme boundary just left of `col`. */
export function prevBoundary(line: string, col: number): number {
  let prev = 0;
  for (const g of graphemes(line)) {
    if (g.i >= col) break;
    prev = g.i;
  }
  return prev;
}

/** UTF-16 index of the grapheme boundary just right of `col`. */
export function nextBoundary(line: string, col: number): number {
  for (const g of graphemes(line)) {
    const end = g.i + g.s.length;
    if (end > col) return end;
  }
  return line.length;
}

/** Pull a UTF-16 index back to the start of its grapheme. */
export function floorBoundary(line: string, col: number): number {
  if (col >= line.length) return line.length;
  let at = 0;
  for (const g of graphemes(line)) {
    if (g.i + g.s.length > col) return g.i;
    at = g.i + g.s.length;
  }
  return at;
}

export interface UndoEdit {
  lo: number;
  oldLines: string[];
  at: number;
  newLines: string[];
  prevRow: number;
  prevCol: number;
  row: number;
  col: number;
}

const MAX_UNDO = 300;

export class Buffer_ {
  lines: string[];
  row = 0;
  col = 0;
  dirty = false;
  cut: string | undefined;
  readonly eol: '\n' | '\r\n';
  private undoStack: UndoEdit[] = [];
  private redoStack: UndoEdit[] = [];

  constructor(text: string, eol?: '\n' | '\r\n') {
    this.eol = eol ?? (text.includes('\r\n') ? '\r\n' : '\n');
    this.lines = text.replace(/\r\n/g, '\n').split('\n');
    if (!this.lines.length) this.lines = [''];
  }

  line(): string {
    return this.lines[this.row] ?? '';
  }

  get lineCount(): number {
    return this.lines.length;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private record(lo: number, oldLines: string[], prevRow: number, prevCol: number, newLo: number): void {
    const prevLen = oldLines.length === 0 ? this.lines.length : this.lines.length;
    void prevLen;
    // The caller mutates first; `oldLines.length` is the number of replaced source lines.
    const newCount = oldLines.length + (this.lines.length - this.lastLen);
    const newLines = this.lines.slice(newLo, newLo + Math.max(0, newCount));
    this.undoStack.push({ lo, oldLines, at: newLo, newLines, prevRow, prevCol, row: this.row, col: this.col });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
  }

  private lastLen = 0;

  private before(lo: number, count: number): { oldLines: string[]; prevRow: number; prevCol: number } {
    this.lastLen = this.lines.length;
    return { oldLines: this.lines.slice(lo, lo + count), prevRow: this.row, prevCol: this.col };
  }

  insert(s: string): void {
    if (!s) return;
    // Split pasted newlines into real line breaks; strip other control characters.
    const parts = s.replace(/\r\n?/g, '\n').split('\n');
    if (parts.length > 1) {
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) this.newline();
        const clean = parts[i]!.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
        if (clean) this.insert(clean);
      }
      return;
    }
    const clean = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    if (!clean) return;
    const b = this.before(this.row, 1);
    const line = this.line();
    const at = floorBoundary(line, this.col);
    this.lines[this.row] = line.slice(0, at) + clean + line.slice(at);
    this.col = at + clean.length;
    this.record(this.row, b.oldLines, b.prevRow, b.prevCol, this.row);
  }

  newline(): void {
    const lo = this.row;
    const b = this.before(lo, 1);
    const line = this.line();
    const at = floorBoundary(line, this.col);
    const tail = line.slice(at);
    this.lines[this.row] = line.slice(0, at);
    this.lines.splice(this.row + 1, 0, tail);
    this.row++;
    this.col = 0;
    this.record(lo, b.oldLines, b.prevRow, b.prevCol, lo);
  }

  backspace(): void {
    if (this.col > 0) {
      const line = this.line();
      const b = this.before(this.row, 1);
      const at = floorBoundary(line, this.col);
      const from = prevBoundary(line, at);
      this.lines[this.row] = line.slice(0, from) + line.slice(at);
      this.col = from;
      this.record(this.row, b.oldLines, b.prevRow, b.prevCol, this.row);
    } else if (this.row > 0) {
      const lo = this.row - 1;
      const b = this.before(lo, 2);
      const tail = this.line();
      const prev = this.lines[lo]!;
      this.lines.splice(this.row, 1);
      this.row = lo;
      this.col = prev.length;
      this.lines[lo] = prev + tail;
      this.record(lo, b.oldLines, b.prevRow, b.prevCol, lo);
    }
  }

  del(): void {
    const line = this.line();
    if (this.col < line.length) {
      const b = this.before(this.row, 1);
      const at = floorBoundary(line, this.col);
      const to = nextBoundary(line, at);
      this.lines[this.row] = line.slice(0, at) + line.slice(to);
      this.col = at;
      this.record(this.row, b.oldLines, b.prevRow, b.prevCol, this.row);
    } else if (this.row < this.lines.length - 1) {
      const b = this.before(this.row, 2);
      this.lines[this.row] = line + (this.lines[this.row + 1] ?? '');
      this.lines.splice(this.row + 1, 1);
      this.record(this.row, b.oldLines, b.prevRow, b.prevCol, this.row);
    }
  }

  cutLine(): string {
    const lo = this.row;
    const b = this.before(lo, 1);
    this.cut = this.line();
    if (this.lines.length === 1) this.lines[0] = '';
    else this.lines.splice(this.row, 1);
    this.row = Math.min(this.row, this.lines.length - 1);
    this.col = 0;
    // Always a deletion at `lo`; undo puts the line back, redo removes it again.
    this.record(lo, b.oldLines, b.prevRow, b.prevCol, lo);
    return this.cut ?? '';
  }

  paste(): boolean {
    if (this.cut === undefined) return false;
    const lo = this.row;
    const b = this.before(lo, 1);
    this.lines.splice(this.row, 0, this.cut);
    this.col = 0;
    this.record(lo, b.oldLines, b.prevRow, b.prevCol, lo);
    return true;
  }

  undo(): boolean {
    const e = this.undoStack.pop();
    if (!e) return false;
    this.lines.splice(e.lo, e.newLines.length, ...e.oldLines);
    this.row = Math.max(0, Math.min(e.prevRow, this.lines.length - 1));
    this.col = Math.max(0, Math.min(e.prevCol, this.line().length));
    this.redoStack.push(e);
    this.dirty = true;
    return true;
  }

  redo(): boolean {
    const e = this.redoStack.pop();
    if (!e) return false;
    this.lines.splice(e.at, e.oldLines.length, ...e.newLines);
    this.row = Math.max(0, Math.min(e.row, this.lines.length - 1));
    this.col = Math.max(0, Math.min(e.col, this.line().length));
    this.undoStack.push(e);
    this.dirty = true;
    return true;
  }

  // ------------------------------------------------------------------ movement

  left(): void {
    const line = this.line();
    if (this.col > 0) this.col = prevBoundary(line, floorBoundary(line, this.col));
    else if (this.row > 0) {
      this.row--;
      this.col = this.line().length;
    }
  }

  right(): void {
    const line = this.line();
    if (this.col < line.length) this.col = nextBoundary(line, this.col);
    else if (this.row < this.lines.length - 1) {
      this.row++;
      this.col = 0;
    }
  }

  private clampCol(): void {
    const line = this.line();
    this.col = floorBoundary(line, Math.max(0, Math.min(this.col, line.length)));
  }

  up(): void {
    if (this.row > 0) {
      this.row--;
      this.clampCol();
    }
  }

  down(): void {
    if (this.row < this.lines.length - 1) {
      this.row++;
      this.clampCol();
    }
  }

  home(): void {
    this.col = 0;
  }

  end(): void {
    this.col = this.line().length;
  }

  pageUp(rows: number): void {
    this.row = Math.max(0, this.row - Math.max(1, rows));
    this.clampCol();
  }

  pageDown(rows: number): void {
    this.row = Math.min(this.lines.length - 1, this.row + Math.max(1, rows));
    this.clampCol();
  }

  goto(row: number, col = 0): void {
    this.row = Math.max(0, Math.min(this.lines.length - 1, row));
    this.col = Math.max(0, Math.min(col, this.line().length));
    this.clampCol();
  }

  /** Find the next occurrence at or after (row, col), wrapping. Returns false when not found. */
  find(query: string, fromRow = this.row, fromCol = this.col, backwards = false): boolean {
    if (!query) return false;
    const needle = query.toLowerCase();
    const n = this.lines.length;
    if (!backwards) {
      for (let step = 0; step < n; step++) {
        const r = (fromRow + step) % n;
        const start = r === fromRow ? fromCol : 0;
        const idx = this.lines[r]!.toLowerCase().indexOf(needle, start);
        if (idx >= 0) {
          this.row = r;
          this.col = idx;
          return true;
        }
      }
    } else {
      for (let step = 0; step < n; step++) {
        const r = (fromRow - step + n * 2) % n;
        const hay = this.lines[r]!.toLowerCase();
        const limit = r === fromRow ? Math.max(0, fromCol - 1) : hay.length;
        const idx = hay.lastIndexOf(needle, limit);
        if (idx >= 0) {
          this.row = r;
          this.col = idx;
          return true;
        }
      }
    }
    return false;
  }

  text(): string {
    return this.lines.join(this.eol);
  }
}
