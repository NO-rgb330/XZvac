/**
 * Virtualised editor for large files (over 2 MB, tested to 35+ MB).
 *
 * Holds the document as an array of lines, renders only the visible window of
 * rows with lazily tokenized spans, and captures keyboard/clipboard input through
 * a 1px proxy textarea (`#nt-text`) so IME, paste and automation still work.
 */
import { highlight, hasGrammar, type HlToken } from './highlight';
import {
  CONTEXT_LINES,
  LINE_H,
  OVERSCAN,
  PAD_LEFT,
  PAD_TOP,
  charWidth,
  clamp,
  colFromVisual,
  countMatchesInString,
  matchesQuery,
  renderTokens,
  replaceAllInLine,
  visualCol,
  visualWidth,
  type EditorCallbacks,
  type Gutter,
  type Pos,
} from './util';

const LONG_LINE_CHARS = 20_000;
const CHUNK_STEP = 1000;
const MAX_DOC_H = 30_000_000;
const MAX_SIZER_W = 12_000_000;
const MAX_VISUAL_COL = 2_000_000;

interface EditEntry {
  kind: 'edit';
  start: Pos;
  removed: string;
  inserted: string;
}

interface WholeEntry {
  kind: 'whole';
  lines: string[];
  caret: Pos;
}

type UndoEntry = EditEntry | WholeEntry;

const UNDO_MAX_ENTRIES = 400;
const UNDO_MAX_COST = 8_000_000;

function undoCost(e: UndoEntry): number {
  return e.kind === 'edit' ? (e.removed.length + e.inserted.length) * 2 : e.lines.length * 16;
}

/** Bound undo history by entries and by retained text size (roughly bytes). */
function trimStack(stack: UndoEntry[]): void {
  let cost = 0;
  for (const e of stack) cost += undoCost(e);
  while (stack.length > 1 && (stack.length > UNDO_MAX_ENTRIES || cost > UNDO_MAX_COST)) {
    cost -= undoCost(stack.shift()!);
  }
}

function posEq(a: Pos, b: Pos): boolean {
  return a.line === b.line && a.col === b.col;
}

function comparePos(a: Pos, b: Pos): number {
  return a.line !== b.line ? a.line - b.line : a.col - b.col;
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

export class LargeEditor {
  private active = false;
  private lines: string[] = [''];
  private textCache: string | null = '';
  private version = 0;
  private language = 'text';
  private langToken = 0;

  private caret: Pos = { line: 0, col: 0 };
  private anchor: Pos | null = null;
  private goalVisCol: number | null = null;

  private readonly undoStack: UndoEntry[] = [];
  private readonly redoStack: UndoEntry[] = [];
  private lastEditKind: 'insert' | 'delete' | null = null;
  private lastEditTime = 0;

  private maxVisualCol = 0;
  private sizerW = -1;
  private sizerH = -1;
  private scrollScale = 1;
  private readonly cw: number;

  private raf = 0;
  private renderedStart = -1;
  private renderedEnd = -1;
  private renderedVersion = -1;
  private renderedLang = '';
  private renderedChunkKey = '';

  private focused = false;
  private composing = false;
  private dragging = false;
  private dragAnchor: Pos | null = null;
  private readonly onWindowMove = (e: MouseEvent): void => this.onDragMove(e);
  private readonly onWindowUp = (): void => this.onDragEnd();
  private readonly onResize = (): void => {
    if (this.active) this.scheduleRender(true);
  };

  constructor(
    private readonly proxy: HTMLTextAreaElement,
    private readonly view: HTMLElement,
    private readonly sizer: HTMLElement,
    private readonly rowsEl: HTMLElement,
    private readonly selsEl: HTMLElement,
    private readonly caretEl: HTMLElement,
    private readonly gutter: Gutter,
    private readonly cb: EditorCallbacks,
  ) {
    this.cw = charWidth();
    view.addEventListener('mousedown', (e) => this.onMouseDown(e));
    view.addEventListener('scroll', () => {
      if (this.active) this.scheduleRender();
    });
    view.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    window.addEventListener('resize', this.onResize);

    proxy.addEventListener('focus', () => {
      if (!this.active) return;
      this.focused = true;
      view.classList.add('focused');
      this.scheduleRender();
    });
    proxy.addEventListener('blur', () => {
      if (!this.active) return;
      this.focused = false;
      view.classList.remove('focused');
      this.scheduleRender();
    });
    proxy.addEventListener('keydown', (e) => this.onKeyDown(e));
    proxy.addEventListener('input', () => {
      if (!this.active || this.composing) return;
      const data = this.proxy.value;
      this.proxy.value = '';
      if (data) this.insertText(data);
    });
    proxy.addEventListener('compositionstart', () => {
      if (!this.active) return;
      this.composing = true;
    });
    proxy.addEventListener('compositionend', () => {
      if (!this.active) return;
      this.composing = false;
      const data = this.proxy.value;
      this.proxy.value = '';
      if (data) this.insertText(data);
    });
    proxy.addEventListener('copy', (e) => {
      if (!this.active) return;
      const text = this.selectionText();
      e.preventDefault();
      if (text) e.clipboardData?.setData('text/plain', text);
    });
    proxy.addEventListener('cut', (e) => {
      if (!this.active) return;
      e.preventDefault();
      const r = this.range();
      if (!r) return;
      const text = this.textInRange(r.start, r.end);
      e.clipboardData?.setData('text/plain', text);
      this.editReplace(r.start, r.end, '', false);
    });
    proxy.addEventListener('paste', (e) => {
      if (!this.active) return;
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text) this.insertText(text);
    });
  }

  setActive(v: boolean): void {
    this.active = v;
    if (!v) {
      this.focused = false;
      this.dragging = false;
      this.view.classList.remove('focused');
      window.removeEventListener('mousemove', this.onWindowMove);
      window.removeEventListener('mouseup', this.onWindowUp);
    } else {
      this.scheduleRender(true);
    }
  }

  getActive(): boolean {
    return this.active;
  }

  clearState(): void {
    this.active = false;
    this.lines = [''];
    this.textCache = '';
    this.version++;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.caret = { line: 0, col: 0 };
    this.anchor = null;
    this.goalVisCol = null;
    this.renderedStart = -1;
    this.renderedEnd = -1;
    this.renderedVersion = -1;
    this.renderedChunkKey = '';
    this.rowsEl.replaceChildren();
    this.selsEl.replaceChildren();
    this.caretEl.style.display = 'none';
    this.gutter.clear();
    this.proxy.value = '';
  }

  setText(text: string, language: string): void {
    this.lines = text.length ? text.split('\n') : [''];
    this.textCache = text;
    this.version++;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.lastEditKind = null;
    this.caret = { line: 0, col: 0 };
    this.anchor = null;
    this.goalVisCol = null;
    this.composing = false;
    this.dragging = false;
    this.proxy.value = '';
    this.view.scrollTop = 0;
    this.view.scrollLeft = 0;
    this.recomputeMax();
    this.renderedStart = -1;
    this.renderedEnd = -1;
    this.renderedVersion = -1;
    this.renderedChunkKey = '';
    this.setLanguageInternal(language);
    this.scheduleRender(true);
    this.notifyCursor();
  }

  getText(): string {
    if (this.textCache === null) this.textCache = this.lines.join('\n');
    return this.textCache;
  }

  lineCount(): number {
    return this.lines.length;
  }

  cursorLine1(): number {
    return this.caret.line + 1;
  }

  setLanguage(id: string): void {
    this.setLanguageInternal(id);
  }

  private setLanguageInternal(id: string): void {
    const next = id || 'text';
    this.language = next;
    const token = ++this.langToken;
    if (next !== 'text' && hasGrammar(next)) {
      void highlight.ensureLanguage(next).then((ok) => {
        if (!ok || token !== this.langToken || !this.active) return;
        this.renderedVersion = -1;
        this.scheduleRender(true);
      });
    }
    this.renderedVersion = -1;
    this.scheduleRender(true);
  }

  onShow(): void {
    // shutdown() removes the resize listener, but the tab instance is reused when reopened.
    window.addEventListener('resize', this.onResize);
    this.scheduleRender(true);
  }

  focus(): void {
    this.proxy.focus({ preventScroll: true });
  }

  shutdown(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('mousemove', this.onWindowMove);
    window.removeEventListener('mouseup', this.onWindowUp);
  }

  // ------------------------------------------------------------------ geometry

  private recomputeMax(): void {
    let max = 0;
    for (const line of this.lines) {
      const w = line.length > LONG_LINE_CHARS ? visualWidth(line) : line.length;
      if (w > max) max = w;
      if (max >= MAX_VISUAL_COL) {
        max = MAX_VISUAL_COL;
        break;
      }
    }
    this.maxVisualCol = Math.min(max, MAX_VISUAL_COL);
  }

  private noteLineWidth(line: string): void {
    const w = line.length > LONG_LINE_CHARS ? visualWidth(line) : line.length;
    if (w > this.maxVisualCol) this.maxVisualCol = Math.min(w, MAX_VISUAL_COL);
  }

  private updateSizer(): void {
    const clientW = this.view.clientWidth || 0;
    const clientH = this.view.clientHeight || 0;
    const docH = PAD_TOP * 2 + this.lines.length * LINE_H;
    const scrollH = Math.max(clientH, Math.min(docH, MAX_DOC_H));
    const scrollableDoc = Math.max(1, docH - clientH);
    const scrollableView = Math.max(1, scrollH - clientH);
    this.scrollScale = docH > MAX_DOC_H ? scrollableView / scrollableDoc : 1;
    const w = Math.min(MAX_SIZER_W, Math.max(PAD_LEFT * 2 + this.maxVisualCol * this.cw + 32, clientW));
    if (w !== this.sizerW) {
      this.sizerW = w;
      this.sizer.style.width = `${w}px`;
    }
    if (scrollH !== this.sizerH) {
      this.sizerH = scrollH;
      this.sizer.style.height = `${scrollH}px`;
    }
  }

  private logicalTop(): number {
    const st = this.view.scrollTop;
    return this.scrollScale === 1 ? st : st / this.scrollScale;
  }

  private topForLine(line: number, scrollTop: number, logicalTop: number): number {
    return scrollTop + PAD_TOP + line * LINE_H - logicalTop;
  }

  private chunkKeyFor(start: number, end: number, scrollLeft: number, drawW: number): string {
    let key = '';
    for (let i = start; i <= end; i++) {
      const text = this.lines[i] ?? '';
      if (text.length > LONG_LINE_CHARS && text.indexOf('\t') === -1) {
        const chunk = this.chunkForLine(text, scrollLeft, drawW);
        key += `${i}:${chunk.start}:${chunk.end};`;
      }
    }
    return key;
  }

  private chunkForLine(line: string, scrollLeft: number, drawW: number): { start: number; end: number } {
    const viewChars = Math.ceil(drawW / this.cw) + 400;
    const raw = Math.floor(Math.max(0, scrollLeft - PAD_LEFT) / this.cw) - 100;
    const maxStart = Math.max(0, line.length - viewChars);
    let start = Math.floor(Math.max(0, raw) / CHUNK_STEP) * CHUNK_STEP;
    if (start > maxStart) start = maxStart;
    const end = Math.min(line.length, start + viewChars + CHUNK_STEP);
    return { start, end };
  }

  // ------------------------------------------------------------------ cursor + selection

  private clampPos(p: Pos): Pos {
    const line = clamp(p.line, 0, this.lines.length - 1);
    const text = this.lines[line] ?? '';
    return { line, col: clamp(p.col, 0, text.length) };
  }

  private range(): { start: Pos; end: Pos } | null {
    if (!this.anchor) return null;
    const cmp = comparePos(this.anchor, this.caret);
    if (cmp === 0) return null;
    return cmp < 0 ? { start: this.anchor, end: this.caret } : { start: this.caret, end: this.anchor };
  }

  private notifyCursor(): void {
    this.cb.onCursor(this.caret.line + 1, this.caret.col + 1);
  }

  private scheduleRender(force = false): void {
    if (force) this.renderedVersion = -1;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  private render(): void {
    if (!this.active) return;
    this.updateSizer();
    const view = this.view;
    const scrollTop = view.scrollTop;
    const scrollLeft = view.scrollLeft;
    const logicalTop = this.logicalTop();
    const drawW = view.clientWidth || 800;
    const drawH = view.clientHeight || 600;
    const len = this.lines.length;
    const first = clamp(Math.floor((logicalTop - PAD_TOP) / LINE_H), 0, len - 1);
    const last = clamp(Math.floor((logicalTop + drawH - PAD_TOP) / LINE_H), 0, len - 1);
    const start = Math.max(0, first - OVERSCAN);
    const end = Math.min(len - 1, last + OVERSCAN);
    const chunkKey = this.chunkKeyFor(start, end, scrollLeft, drawW);
    const rebuild =
      this.renderedVersion !== this.version ||
      this.renderedStart !== start ||
      this.renderedEnd !== end ||
      this.renderedLang !== this.language ||
      this.renderedChunkKey !== chunkKey ||
      this.scrollScale !== 1;

    if (rebuild) {
      const frag = document.createDocumentFragment();
      let tokens: HlToken[][] | undefined;
      let ctxStart = start;
      if (this.language !== 'text' && highlight.isLoaded(this.language)) {
        ctxStart = Math.max(0, start - CONTEXT_LINES);
        let total = 0;
        for (let i = start; i <= end; i++) {
          const t = this.lines[i] ?? '';
          if (t.length <= LONG_LINE_CHARS) total += t.length + 1;
        }
        while (ctxStart < start) {
          const t = this.lines[ctxStart] ?? '';
          const add = t.length > LONG_LINE_CHARS ? 0 : t.length + 1;
          if (total + add > 120_000) break;
          total += add;
          ctxStart++;
        }
        const parts: string[] = [];
        for (let i = ctxStart; i <= end; i++) {
          const t = this.lines[i] ?? '';
          parts.push(t.length > LONG_LINE_CHARS ? '' : t);
        }
        tokens = highlight.tokenize(parts.join('\n'), this.language) ?? undefined;
      }
      for (let i = start; i <= end; i++) {
        const row = document.createElement('div');
        row.className = 'nt-row';
        row.style.height = `${LINE_H}px`;
        const text = this.lines[i] ?? '';
        if (text.length > LONG_LINE_CHARS && text.indexOf('\t') === -1) {
          const chunk = this.chunkForLine(text, scrollLeft, drawW);
          row.style.paddingLeft = `${chunk.start * this.cw}px`;
          const slice = text.slice(chunk.start, chunk.end);
          const longTokens =
            this.language !== 'text' && highlight.isLoaded(this.language)
              ? highlight.tokenize(slice, this.language)?.[0]
              : undefined;
          renderTokens(row, longTokens, slice);
        } else {
          renderTokens(row, tokens?.[i - ctxStart], text);
        }
        frag.append(row);
      }
      this.rowsEl.replaceChildren(frag);
      this.rowsEl.style.top = `${this.topForLine(start, scrollTop, logicalTop)}px`;
      this.renderedStart = start;
      this.renderedEnd = end;
      this.renderedVersion = this.version;
      this.renderedLang = this.language;
      this.renderedChunkKey = chunkKey;
    } else {
      // Keep the row strip anchored in the virtual viewport when scaled.
      this.rowsEl.style.top = `${this.topForLine(start, scrollTop, logicalTop)}px`;
    }
    this.rowsEl.style.left = `${PAD_LEFT}px`;

    // Selection rectangles for the visible window.
    const selFrag = document.createDocumentFragment();
    const r = this.range();
    if (r) {
      const sLine = Math.max(r.start.line, start);
      const eLine = Math.min(r.end.line, end);
      for (let line = sLine; line <= eLine; line++) {
        const text = this.lines[line] ?? '';
        const from = line === r.start.line ? r.start.col : 0;
        const to = line === r.end.line ? r.end.col : text.length;
        const x1 = visualCol(text, from);
        const x2 = visualCol(text, to);
        let width = (x2 - x1) * this.cw;
        if (line < r.end.line) width += this.cw;
        if (width <= 0) width = this.cw;
        const d = document.createElement('div');
        d.className = 'nt-sel';
        d.style.left = `${PAD_LEFT + x1 * this.cw}px`;
        d.style.top = `${this.topForLine(line, scrollTop, logicalTop)}px`;
        d.style.width = `${width}px`;
        d.style.height = `${LINE_H}px`;
        selFrag.append(d);
      }
    }
    this.selsEl.replaceChildren(selFrag);

    // Caret.
    const caretLine = this.caret.line;
    if (this.focused && caretLine >= first - 2 && caretLine <= last + 2) {
      const text = this.lines[caretLine] ?? '';
      const x = visualCol(text, this.caret.col);
      this.caretEl.style.display = 'block';
      this.caretEl.style.left = `${PAD_LEFT + x * this.cw}px`;
      this.caretEl.style.top = `${this.topForLine(caretLine, scrollTop, logicalTop)}px`;
      this.caretEl.style.height = `${LINE_H}px`;
    } else {
      this.caretEl.style.display = 'none';
    }

    // Gutter: numbers scroll vertically with the logical document.
    const gutterFirstY = PAD_TOP + start * LINE_H - logicalTop;
    this.gutter.render(start, end - start + 1, gutterFirstY, len, this.caret.line);
  }

  private scrollCaretIntoView(): void {
    const view = this.view;
    const docY = PAD_TOP + this.caret.line * LINE_H;
    const clientH = view.clientHeight || 600;
    const clientW = view.clientWidth || 800;
    if (this.scrollScale === 1) {
      if (docY < view.scrollTop + 4) view.scrollTop = Math.max(0, docY - 4);
      else if (docY + LINE_H > view.scrollTop + clientH - 4) view.scrollTop = docY + LINE_H + 4 - clientH;
    } else {
      const logicalTop = this.logicalTop();
      if (docY < logicalTop + 4) view.scrollTop = Math.max(0, (docY - 4) * this.scrollScale);
      else if (docY + LINE_H > logicalTop + clientH - 4) view.scrollTop = (docY + LINE_H + 4 - clientH) * this.scrollScale;
    }
    const text = this.lines[this.caret.line] ?? '';
    const x = PAD_LEFT + visualCol(text, this.caret.col) * this.cw;
    if (x < view.scrollLeft + PAD_LEFT) view.scrollLeft = Math.max(0, x - PAD_LEFT);
    else if (x + this.cw > view.scrollLeft + clientW - 4) view.scrollLeft = x + this.cw + 4 - clientW;
  }

  private centerLineInView(line: number): void {
    const docY = PAD_TOP + line * LINE_H;
    const clientH = this.view.clientHeight || 600;
    const logical = Math.max(0, docY - clientH / 2);
    this.view.scrollTop = logical * this.scrollScale;
  }

  private afterMove(): void {
    this.scrollCaretIntoView();
    this.notifyCursor();
    this.scheduleRender();
  }

  private moveTo(pos: Pos, extend: boolean): void {
    if (extend) {
      if (!this.anchor) this.anchor = { ...this.caret };
    } else {
      this.anchor = null;
    }
    this.caret = this.clampPos(pos);
    this.goalVisCol = null;
    this.afterMove();
  }

  private moveLeft(shift: boolean): void {
    const r = this.range();
    if (!shift && r) {
      this.moveTo(r.start, false);
      return;
    }
    if (shift && !this.anchor) this.anchor = { ...this.caret };
    const { line, col } = this.caret;
    if (col > 0) this.moveTo({ line, col: col - 1 }, shift);
    else if (line > 0) {
      const prev = this.lines[line - 1] ?? '';
      this.moveTo({ line: line - 1, col: prev.length }, shift);
    } else {
      this.afterMove();
    }
  }

  private moveRight(shift: boolean): void {
    const r = this.range();
    if (!shift && r) {
      this.moveTo(r.end, false);
      return;
    }
    if (shift && !this.anchor) this.anchor = { ...this.caret };
    const { line, col } = this.caret;
    const text = this.lines[line] ?? '';
    if (col < text.length) this.moveTo({ line, col: col + 1 }, shift);
    else if (line < this.lines.length - 1) this.moveTo({ line: line + 1, col: 0 }, shift);
    else this.afterMove();
  }

  private moveVertical(delta: number, shift: boolean): void {
    const curText = this.lines[this.caret.line] ?? '';
    const desired = this.goalVisCol ?? visualCol(curText, this.caret.col);
    if (shift) {
      if (!this.anchor) this.anchor = { ...this.caret };
    } else {
      const r = this.range();
      if (r) {
        // Collapse to the edge in the direction of travel.
        const targetLine = clamp((delta < 0 ? r.start.line : r.end.line) + delta, 0, this.lines.length - 1);
        this.anchor = null;
        const targetCol = colFromVisual(this.lines[targetLine] ?? '', desired);
        this.caret = { line: targetLine, col: targetCol };
        this.goalVisCol = desired;
        this.afterMove();
        return;
      }
      this.anchor = null;
    }
    const targetLine = clamp(this.caret.line + delta, 0, this.lines.length - 1);
    const targetCol = colFromVisual(this.lines[targetLine] ?? '', desired);
    this.caret = { line: targetLine, col: targetCol };
    this.goalVisCol = desired;
    this.afterMove();
  }

  private moveWord(dir: -1 | 1, shift: boolean): void {
    if (shift) {
      if (!this.anchor) this.anchor = { ...this.caret };
    } else {
      const r = this.range();
      if (r) {
        this.moveTo(dir < 0 ? r.start : r.end, false);
        return;
      }
      this.anchor = null;
    }
    const { line, col } = this.caret;
    const text = this.lines[line] ?? '';
    if (dir < 0) {
      if (col === 0) {
        if (line > 0) {
          const prev = this.lines[line - 1] ?? '';
          this.moveTo({ line: line - 1, col: prev.length }, shift);
        } else this.afterMove();
        return;
      }
      let i = col;
      while (i > 0 && !isWordChar(text[i - 1] ?? '')) i--;
      while (i > 0 && isWordChar(text[i - 1] ?? '')) i--;
      this.moveTo({ line, col: i }, shift);
    } else {
      if (col >= text.length) {
        if (line < this.lines.length - 1) this.moveTo({ line: line + 1, col: 0 }, shift);
        else this.afterMove();
        return;
      }
      let i = col;
      while (i < text.length && !isWordChar(text[i] ?? '')) i++;
      while (i < text.length && isWordChar(text[i] ?? '')) i++;
      this.moveTo({ line, col: i }, shift);
    }
  }

  // ------------------------------------------------------------------ mouse

  private posFromPoint(clientX: number, clientY: number): Pos {
    const rect = this.view.getBoundingClientRect();
    const logicalTop = this.logicalTop();
    const y = logicalTop + (clientY - rect.top) - PAD_TOP;
    const line = clamp(Math.floor(y / LINE_H), 0, this.lines.length - 1);
    const x = clientX - rect.left + this.view.scrollLeft - PAD_LEFT;
    const target = Math.max(0, Math.floor(x / this.cw));
    const text = this.lines[line] ?? '';
    const col = colFromVisual(text, target);
    return { line, col };
  }

  private onMouseDown(e: MouseEvent): void {
    if (!this.active || e.button !== 0) return;
    const rect = this.view.getBoundingClientRect();
    if (e.clientX - rect.left >= this.view.clientWidth || e.clientY - rect.top >= this.view.clientHeight) return;
    e.preventDefault();
    this.proxy.focus({ preventScroll: true });
    const pos = this.posFromPoint(e.clientX, e.clientY);
    this.goalVisCol = null;
    if (e.shiftKey) {
      if (!this.anchor) this.anchor = { ...this.caret };
      this.caret = pos;
    } else {
      this.anchor = { ...pos };
      this.caret = pos;
      this.dragAnchor = pos;
      this.dragging = true;
      window.addEventListener('mousemove', this.onWindowMove);
      window.addEventListener('mouseup', this.onWindowUp);
    }
    this.notifyCursor();
    this.scheduleRender();
  }

  private onDragMove(e: MouseEvent): void {
    if (!this.dragging) return;
    const rect = this.view.getBoundingClientRect();
    const clientH = this.view.clientHeight;
    const clientW = this.view.clientWidth;
    let sx = this.view.scrollLeft;
    let sy = this.view.scrollTop;
    if (e.clientY < rect.top + LINE_H) {
      sy -= LINE_H * 3;
    } else if (e.clientY > rect.top + clientH - LINE_H) {
      sy += LINE_H * 3;
    }
    if (e.clientX < rect.left + this.cw * 2) {
      sx -= this.cw * 6;
    } else if (e.clientX > rect.left + clientW - this.cw * 2) {
      sx += this.cw * 6;
    }
    if (sx !== this.view.scrollLeft || sy !== this.view.scrollTop) {
      this.view.scrollLeft = Math.max(0, sx);
      this.view.scrollTop = Math.max(0, sy);
    }
    const pos = this.posFromPoint(e.clientX, e.clientY);
    this.caret = pos;
    if (this.dragAnchor && !posEq(this.dragAnchor, pos)) this.anchor = this.dragAnchor;
    this.notifyCursor();
    this.scheduleRender();
  }

  private onDragEnd(): void {
    this.dragging = false;
    window.removeEventListener('mousemove', this.onWindowMove);
    window.removeEventListener('mouseup', this.onWindowUp);
    if (this.anchor && posEq(this.anchor, this.caret)) this.anchor = null;
    this.dragAnchor = null;
    this.scheduleRender();
  }

  private onDoubleClick(e: MouseEvent): void {
    if (!this.active) return;
    e.preventDefault();
    const pos = this.posFromPoint(e.clientX, e.clientY);
    const text = this.lines[pos.line] ?? '';
    let a = pos.col;
    let b = pos.col;
    const at = text[Math.min(pos.col, text.length - 1)] ?? '';
    if (isWordChar(at)) {
      while (a > 0 && isWordChar(text[a - 1] ?? '')) a--;
      while (b < text.length && isWordChar(text[b] ?? '')) b++;
    } else if (pos.col > 0 && isWordChar(text[pos.col - 1] ?? '')) {
      a = pos.col - 1;
      b = pos.col;
      while (a > 0 && isWordChar(text[a - 1] ?? '')) a--;
      while (b < text.length && isWordChar(text[b] ?? '')) b++;
    }
    if (a === b) {
      this.anchor = null;
      this.caret = pos;
    } else {
      this.anchor = { line: pos.line, col: a };
      this.caret = { line: pos.line, col: b };
    }
    this.goalVisCol = null;
    this.notifyCursor();
    this.scheduleRender();
  }

  // ------------------------------------------------------------------ keyboard

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.active || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (mod && !e.altKey) {
      const lower = k.toLowerCase();
      if (lower === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (lower === 'y') {
        e.preventDefault();
        e.stopPropagation();
        this.redo();
        return;
      }
      if (lower === 'a') {
        e.preventDefault();
        e.stopPropagation();
        this.selectAll();
        return;
      }
      if (lower === 's' || lower === 'f' || lower === 'g' || lower === 'h') return;
      if (k === 'ArrowLeft') {
        e.preventDefault();
        this.moveWord(-1, e.shiftKey);
        return;
      }
      if (k === 'ArrowRight') {
        e.preventDefault();
        this.moveWord(1, e.shiftKey);
        return;
      }
      if (k === 'Home') {
        e.preventDefault();
        this.moveTo({ line: 0, col: 0 }, e.shiftKey);
        return;
      }
      if (k === 'End') {
        e.preventDefault();
        const lastLine = this.lines.length - 1;
        this.moveTo({ line: lastLine, col: (this.lines[lastLine] ?? '').length }, e.shiftKey);
        return;
      }
      return;
    }
    if (e.altKey) return;
    switch (k) {
      case 'ArrowLeft':
        e.preventDefault();
        this.moveLeft(e.shiftKey);
        return;
      case 'ArrowRight':
        e.preventDefault();
        this.moveRight(e.shiftKey);
        return;
      case 'ArrowUp':
        e.preventDefault();
        this.moveVertical(-1, e.shiftKey);
        return;
      case 'ArrowDown':
        e.preventDefault();
        this.moveVertical(1, e.shiftKey);
        return;
      case 'Home': {
        e.preventDefault();
        this.moveTo({ line: this.caret.line, col: 0 }, e.shiftKey);
        return;
      }
      case 'End': {
        e.preventDefault();
        const text = this.lines[this.caret.line] ?? '';
        this.moveTo({ line: this.caret.line, col: text.length }, e.shiftKey);
        return;
      }
      case 'PageUp':
        e.preventDefault();
        this.moveVertical(-Math.max(1, Math.floor((this.view.clientHeight || 600) / LINE_H) - 1), e.shiftKey);
        return;
      case 'PageDown':
        e.preventDefault();
        this.moveVertical(Math.max(1, Math.floor((this.view.clientHeight || 600) / LINE_H) - 1), e.shiftKey);
        return;
      case 'Enter':
        e.preventDefault();
        this.insertText('\n');
        return;
      case 'Backspace':
        e.preventDefault();
        this.backspace();
        return;
      case 'Delete':
        e.preventDefault();
        this.deleteForward();
        return;
      case 'Tab':
        e.preventDefault();
        if (e.shiftKey) this.outdent();
        else this.insertText('  ');
        return;
      default:
        return;
    }
  }

  private selectAll(): void {
    const lastLine = this.lines.length - 1;
    this.anchor = { line: 0, col: 0 };
    this.caret = { line: lastLine, col: (this.lines[lastLine] ?? '').length };
    this.goalVisCol = null;
    this.notifyCursor();
    this.scheduleRender();
  }

  private outdent(): void {
    const r = this.range();
    const beforeLines = this.lines.slice();
    const beforeCaret = { ...this.caret };
    let changed = false;
    if (r) {
      for (let i = r.start.line; i <= r.end.line; i++) {
        const t = this.lines[i] ?? '';
        if (t.startsWith('  ')) {
          this.lines[i] = t.slice(2);
          changed = true;
        } else if (t.startsWith(' ')) {
          this.lines[i] = t.slice(1);
          changed = true;
        }
      }
      if (!changed) return;
      this.caret = { line: this.caret.line, col: Math.max(0, this.caret.col - 2) };
      this.anchor = null;
    } else {
      const line = this.caret.line;
      const text = this.lines[line] ?? '';
      const remove = text.startsWith('  ') ? 2 : text.startsWith(' ') ? 1 : 0;
      if (!remove) return;
      this.lines[line] = text.slice(remove);
      this.caret = { line, col: Math.max(0, this.caret.col - remove) };
      this.anchor = null;
    }
    this.undoStack.push({ kind: 'whole', lines: beforeLines, caret: beforeCaret });
    this.redoStack.length = 0;
    this.trimUndo();
    this.goalVisCol = null;
    this.lastEditKind = null;
    this.bump();
    this.cb.onEdit();
    this.afterEdit();
  }

  // ------------------------------------------------------------------ editing

  private bump(): void {
    this.version++;
    this.textCache = null;
    this.renderedVersion = -1;
    this.renderedChunkKey = '';
  }

  private afterEdit(): void {
    this.scrollCaretIntoView();
    this.notifyCursor();
    this.scheduleRender(true);
  }

  private textInRange(start: Pos, end: Pos): string {
    const s = this.clampPos(start);
    const e = this.clampPos(end);
    if (s.line === e.line) return (this.lines[s.line] ?? '').slice(s.col, e.col);
    const parts: string[] = [];
    parts.push((this.lines[s.line] ?? '').slice(s.col));
    for (let i = s.line + 1; i < e.line; i++) parts.push(this.lines[i] ?? '');
    parts.push((this.lines[e.line] ?? '').slice(0, e.col));
    return parts.join('\n');
  }

  private posAfter(start: Pos, text: string): Pos {
    const idx = text.lastIndexOf('\n');
    if (idx === -1) return { line: start.line, col: start.col + text.length };
    const tail = text.slice(idx + 1);
    let nl = 0;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) nl++;
    return { line: start.line + nl, col: tail.length };
  }

  private applyReplaceInternal(start: Pos, end: Pos, text: string): Pos {
    const s = this.clampPos(start);
    const e = this.clampPos(end);
    const ins = text.split('\n');
    const startLine = this.lines[s.line] ?? '';
    const endLine = this.lines[e.line] ?? '';
    const prefix = startLine.slice(0, s.col);
    const suffix = endLine.slice(e.col);
    const removeCount = e.line - s.line + 1;
    if (ins.length === 1) {
      const merged = prefix + (ins[0] ?? '') + suffix;
      this.lines.splice(s.line, removeCount, merged);
      this.noteLineWidth(merged);
      return { line: s.line, col: prefix.length + (ins[0] ?? '').length };
    }
    const first = prefix + (ins[0] ?? '');
    const last = (ins[ins.length - 1] ?? '') + suffix;
    const mid = ins.slice(1, -1);
    if (ins.length > 256) {
      const next = this.lines.slice(0, s.line);
      next.push(first);
      // Avoid spreading a huge array into push(): engines cap function arguments.
      for (const l of mid) next.push(l);
      next.push(last);
      this.lines = next.concat(this.lines.slice(e.line + 1));
    } else {
      this.lines.splice(s.line, removeCount, first, ...mid, last);
    }
    this.noteLineWidth(first);
    this.noteLineWidth(last);
    return { line: s.line + ins.length - 1, col: (ins[ins.length - 1] ?? '').length };
  }

  private trimUndo(): void {
    trimStack(this.undoStack);
  }

  private editReplace(start: Pos, end: Pos, rawText: string, mergeTyping: boolean): void {
    const s = this.clampPos(start);
    const e = this.clampPos(end);
    const text = rawText.replace(/\r\n?/g, '\n');
    const removed = this.textInRange(s, e);
    const now = performance.now();
    const last = this.undoStack[this.undoStack.length - 1];
    const canMerge =
      mergeTyping &&
      removed.length === 0 &&
      s.line === e.line &&
      text.length === 1 &&
      text !== '\n' &&
      this.lastEditKind === 'insert' &&
      now - this.lastEditTime < 700 &&
      last?.kind === 'edit' &&
      !last.inserted.endsWith('\n') &&
      posEq(this.posAfter(last.start, last.inserted), s);
    const newCaret = this.applyReplaceInternal(s, e, text);
    if (canMerge && last?.kind === 'edit') {
      last.inserted += text;
    } else {
      if (removed.length > 0 || text.length > 0) {
        this.undoStack.push({ kind: 'edit', start: s, removed, inserted: text });
        this.redoStack.length = 0;
        this.trimUndo();
      }
      this.lastEditKind = text.length > 0 && removed.length === 0 ? 'insert' : 'delete';
    }
    this.lastEditTime = now;
    this.caret = newCaret;
    this.anchor = null;
    this.goalVisCol = null;
    this.bump();
    this.cb.onEdit();
    this.afterEdit();
  }

  private insertText(raw: string): void {
    const text = raw.replace(/\r\n?/g, '\n');
    if (!text) return;
    const r = this.range();
    if (r) this.editReplace(r.start, r.end, text, false);
    else this.editReplace(this.caret, this.caret, text, true);
  }

  private backspace(): void {
    const r = this.range();
    if (r) {
      this.editReplace(r.start, r.end, '', false);
      return;
    }
    const { line, col } = this.caret;
    if (col > 0) {
      this.editReplace({ line, col: col - 1 }, { line, col }, '', false);
    } else if (line > 0) {
      const prev = this.lines[line - 1] ?? '';
      this.editReplace({ line: line - 1, col: prev.length }, { line, col: 0 }, '', false);
    }
  }

  private deleteForward(): void {
    const r = this.range();
    if (r) {
      this.editReplace(r.start, r.end, '', false);
      return;
    }
    const { line, col } = this.caret;
    const text = this.lines[line] ?? '';
    if (col < text.length) {
      this.editReplace({ line, col }, { line, col: col + 1 }, '', false);
    } else if (line < this.lines.length - 1) {
      this.editReplace({ line, col }, { line: line + 1, col: 0 }, '', false);
    }
  }

  private undo(): void {
    const entry = this.undoStack.pop();
    if (!entry) return;
    if (entry.kind === 'edit') {
      const end = this.posAfter(entry.start, entry.inserted);
      const caret = this.applyReplaceInternal(entry.start, end, entry.removed);
      this.redoStack.push(entry);
      trimStack(this.redoStack);
      this.caret = caret;
    } else {
      this.redoStack.push({ kind: 'whole', lines: this.lines, caret: { ...this.caret } });
      trimStack(this.redoStack);
      this.lines = entry.lines;
      this.caret = this.clampPos(entry.caret);
      this.recomputeMax();
    }
    this.anchor = null;
    this.goalVisCol = null;
    this.lastEditKind = null;
    this.bump();
    this.cb.onEdit();
    this.afterEdit();
  }

  private redo(): void {
    const entry = this.redoStack.pop();
    if (!entry) return;
    if (entry.kind === 'edit') {
      const end = this.posAfter(entry.start, entry.removed);
      const caret = this.applyReplaceInternal(entry.start, end, entry.inserted);
      this.undoStack.push(entry);
      trimStack(this.undoStack);
      this.caret = caret;
    } else {
      this.undoStack.push({ kind: 'whole', lines: this.lines, caret: { ...this.caret } });
      trimStack(this.undoStack);
      this.lines = entry.lines;
      this.caret = this.clampPos(entry.caret);
      this.recomputeMax();
    }
    this.anchor = null;
    this.goalVisCol = null;
    this.lastEditKind = null;
    this.bump();
    this.cb.onEdit();
    this.afterEdit();
  }

  // ------------------------------------------------------------------ search

  private selectionText(): string {
    const r = this.range();
    return r ? this.textInRange(r.start, r.end) : '';
  }

  countMatches(query: string, caseSensitive: boolean): number {
    if (!query) return 0;
    let total = 0;
    for (let i = 0; i < this.lines.length; i++) {
      total += countMatchesInString(this.lines[i] ?? '', query, caseSensitive);
    }
    return total;
  }

  find(query: string, caseSensitive: boolean, forward: boolean): boolean {
    if (!query) return false;
    const q = caseSensitive ? query : query.toLowerCase();
    const len = this.lines.length;
    const r = this.range();
    let startLine = this.caret.line;
    let startCol = this.caret.col;
    if (forward) {
      if (r) {
        startLine = r.end.line;
        startCol = r.end.col;
      }
      for (let i = 0; i < len; i++) {
        const lineNo = (startLine + i) % len;
        const lineText = this.lines[lineNo] ?? '';
        const hay = caseSensitive ? lineText : lineText.toLowerCase();
        const from = i === 0 ? startCol : 0;
        const idx = hay.indexOf(q, from);
        if (idx !== -1) {
          this.anchor = { line: lineNo, col: idx };
          this.caret = { line: lineNo, col: idx + query.length };
          this.goalVisCol = null;
          this.scrollCaretIntoView();
          this.notifyCursor();
          this.scheduleRender();
          return true;
        }
      }
    } else {
      if (r) {
        startLine = r.start.line;
        startCol = r.start.col;
      }
      for (let i = 0; i < len; i++) {
        const lineNo = ((startLine - i) % len + len) % len;
        const lineText = this.lines[lineNo] ?? '';
        const hay = caseSensitive ? lineText : lineText.toLowerCase();
        const limit = i === 0 ? startCol : lineText.length;
        if (limit < query.length) continue;
        const idx = hay.lastIndexOf(q, limit - query.length);
        if (idx !== -1) {
          this.anchor = { line: lineNo, col: idx };
          this.caret = { line: lineNo, col: idx + query.length };
          this.goalVisCol = null;
          this.scrollCaretIntoView();
          this.notifyCursor();
          this.scheduleRender();
          return true;
        }
      }
    }
    return false;
  }

  replaceOne(query: string, replacement: string, caseSensitive: boolean): boolean {
    if (!query) return false;
    let r = this.range();
    if (!r || !matchesQuery(this.textInRange(r.start, r.end), query, caseSensitive)) {
      if (!this.find(query, caseSensitive, true)) return false;
      r = this.range();
      if (!r) return false;
    }
    this.editReplace(r.start, r.end, replacement, false);
    return true;
  }

  replaceAll(query: string, replacement: string, caseSensitive: boolean): number {
    if (!query) return 0;
    const oldLines = this.lines;
    const newLines = new Array<string>(oldLines.length);
    let count = 0;
    for (let i = 0; i < oldLines.length; i++) {
      const res = replaceAllInLine(oldLines[i] ?? '', query, replacement, caseSensitive);
      newLines[i] = res.line;
      count += res.count;
    }
    if (count === 0) return 0;
    const beforeCaret = { ...this.caret };
    this.undoStack.push({ kind: 'whole', lines: oldLines, caret: beforeCaret });
    this.redoStack.length = 0;
    this.trimUndo();
    this.lines = newLines;
    this.recomputeMax();
    this.caret = this.clampPos(this.caret);
    this.anchor = null;
    this.goalVisCol = null;
    this.bump();
    this.cb.onEdit();
    this.afterEdit();
    return count;
  }

  gotoLine(line1: number): void {
    const line = clamp(line1 - 1, 0, this.lines.length - 1);
    this.caret = { line, col: 0 };
    this.anchor = null;
    this.goalVisCol = null;
    this.centerLineInView(line);
    this.scrollCaretIntoView();
    this.notifyCursor();
    this.scheduleRender(true);
  }
}
