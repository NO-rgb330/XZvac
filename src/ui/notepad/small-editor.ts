/**
 * Native-textarea editor used for files up to 2 MB.
 *
 * The real textarea keeps the full value (`#nt-text`), so all existing tab tests
 * and the prompt buffer integration see the exact same element. A token overlay
 * and a gutter line up with its text grid; only the visible window is rendered.
 */
import { highlight, hasGrammar, type HlToken } from './highlight';
import {
  CONTEXT_LINES,
  LINE_H,
  OVERSCAN,
  PAD_LEFT,
  PAD_TOP,
  clamp,
  countMatchesInString,
  renderTokens,
  replaceAllInLine,
  type EditorCallbacks,
  type Gutter,
} from './util';

export class SmallEditor {
  private active = false;
  private lines: string[] = [''];
  private version = 0;
  private language = 'text';
  private langToken = 0;
  private renderedStart = -1;
  private renderedEnd = -1;
  private renderedVersion = -1;
  private renderedLang = '';
  private raf = 0;
  private cursorLine = 0;
  private readonly linesEl = document.createElement('div');

  constructor(
    private readonly ta: HTMLTextAreaElement,
    private readonly pre: HTMLElement,
    private readonly gutter: Gutter,
    private readonly cb: EditorCallbacks,
  ) {
    this.linesEl.className = 'nt-hl-lines';
    this.pre.replaceChildren(this.linesEl);
    ta.addEventListener('input', () => {
      if (!this.active) return;
      this.syncLines();
      this.version++;
      this.notifyCursor();
      this.cb.onEdit();
      this.scheduleRender();
    });
    ta.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
        this.afterProgrammaticChange();
      }
    });
    for (const ev of ['keyup', 'click', 'select'] as const) {
      ta.addEventListener(ev, () => {
        if (!this.active) return;
        this.notifyCursor();
        this.scheduleRender();
      });
    }
    ta.addEventListener('scroll', () => {
      if (!this.active) return;
      this.scheduleRender();
    });
  }

  setActive(v: boolean): void {
    this.active = v;
    if (v) this.scheduleRender();
  }

  getActive(): boolean {
    return this.active;
  }

  setText(text: string, language: string): void {
    this.ta.value = text;
    this.lines = text.split('\n');
    this.version++;
    this.renderedVersion = -1;
    this.ta.scrollTop = 0;
    this.ta.scrollLeft = 0;
    this.ta.setSelectionRange(0, 0);
    this.cursorLine = 0;
    this.setLanguageInternal(language);
    this.notifyCursor();
    this.scheduleRender();
  }

  clear(): void {
    this.ta.value = '';
    this.lines = [''];
    this.version++;
    this.renderedVersion = -1;
    this.renderedStart = -1;
    this.renderedEnd = -1;
    this.linesEl.replaceChildren();
    this.gutter.clear();
    this.pre.style.transform = 'translate(0px, 0px)';
    this.cursorLine = 0;
  }

  getText(): string {
    return this.ta.value;
  }

  lineCount(): number {
    return this.lines.length;
  }

  cursorLine1(): number {
    return this.cursorLine + 1;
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
        this.scheduleRender();
      });
    }
    this.renderedVersion = -1;
    this.scheduleRender();
  }

  private syncLines(): void {
    this.lines = this.ta.value.split('\n');
  }

  private afterProgrammaticChange(): void {
    this.syncLines();
    this.version++;
    this.notifyCursor();
    this.cb.onEdit();
    this.scheduleRender();
  }

  private notifyCursor(): void {
    const value = this.ta.value;
    const pos = this.ta.selectionStart;
    let line = 0;
    let last = -1;
    for (let i = 0; i < pos; i++) {
      if (value.charCodeAt(i) === 10) {
        line++;
        last = i;
      }
    }
    this.cursorLine = line;
    this.cb.onCursor(line + 1, pos - last);
  }

  private scheduleRender(force = false): void {
    if (force) this.renderedVersion = -1;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  onShow(): void {
    this.scheduleRender(true);
  }

  focus(): void {
    this.ta.focus();
  }

  private render(): void {
    if (!this.active) return;
    const ta = this.ta;
    const scrollTop = ta.scrollTop;
    const scrollLeft = ta.scrollLeft;
    const height = ta.clientHeight || 400;
    const first = Math.floor((scrollTop - PAD_TOP) / LINE_H);
    const last = Math.floor((scrollTop + height - PAD_TOP) / LINE_H);
    const start = clamp(first - OVERSCAN, 0, this.lines.length - 1);
    const end = clamp(last + OVERSCAN, 0, this.lines.length - 1);
    const rebuild =
      this.renderedVersion !== this.version ||
      this.renderedStart !== start ||
      this.renderedEnd !== end ||
      this.renderedLang !== this.language;
    if (rebuild) {
      const frag = document.createDocumentFragment();
      let tokens: HlToken[][] | undefined;
      let ctxStart = start;
      if (this.language !== 'text' && highlight.isLoaded(this.language)) {
        ctxStart = Math.max(0, start - CONTEXT_LINES);
        let total = 0;
        for (let i = start; i <= end; i++) total += (this.lines[i]?.length ?? 0) + 1;
        while (ctxStart < start) {
          const add = (this.lines[ctxStart]?.length ?? 0) + 1;
          if (total + add > 160_000) break;
          total += add;
          ctxStart++;
        }
        const code = this.lines.slice(ctxStart, end + 1).join('\n');
        tokens = highlight.tokenize(code, this.language) ?? undefined;
      }
      for (let i = start; i <= end; i++) {
        const row = document.createElement('div');
        row.className = 'nt-hl-line';
        const text = this.lines[i] ?? '';
        renderTokens(row, tokens?.[i - ctxStart], text);
        frag.append(row);
      }
      this.linesEl.replaceChildren(frag);
      this.linesEl.style.transform = `translateY(${start * LINE_H}px)`;
      this.renderedStart = start;
      this.renderedEnd = end;
      this.renderedVersion = this.version;
      this.renderedLang = this.language;
    }
    this.pre.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
    this.gutter.render(start, end - start + 1, PAD_TOP + start * LINE_H - scrollTop, this.lines.length, this.cursorLine);
  }

  // ------------------------------------------------------------------ search

  private lineAtPos(pos: number): number {
    const value = this.ta.value;
    let line = 0;
    const limit = Math.min(pos, value.length);
    for (let i = 0; i < limit; i++) if (value.charCodeAt(i) === 10) line++;
    return line;
  }

  private scrollToSelection(): void {
    const ta = this.ta;
    const line = this.lineAtPos(ta.selectionStart);
    const y = PAD_TOP + line * LINE_H;
    const height = ta.clientHeight || 400;
    if (y < ta.scrollTop + LINE_H) ta.scrollTop = Math.max(0, y - LINE_H * 2);
    else if (y + LINE_H > ta.scrollTop + height - LINE_H) ta.scrollTop = y + LINE_H * 3 - height;
    this.scheduleRender();
  }

  countMatches(query: string, caseSensitive: boolean): number {
    return countMatchesInString(this.ta.value, query, caseSensitive);
  }

  find(query: string, caseSensitive: boolean, forward: boolean): boolean {
    if (!query) return false;
    const ta = this.ta;
    const value = ta.value;
    const hay = caseSensitive ? value : value.toLowerCase();
    const q = caseSensitive ? query : query.toLowerCase();
    let idx: number;
    if (forward) {
      idx = hay.indexOf(q, ta.selectionEnd);
      if (idx === -1) idx = hay.indexOf(q, 0);
      if (idx === -1) return false;
      ta.setSelectionRange(idx, idx + query.length, 'forward');
    } else {
      idx = hay.lastIndexOf(q, ta.selectionStart - 1);
      if (idx === -1) idx = hay.lastIndexOf(q, hay.length);
      if (idx === -1) return false;
      ta.setSelectionRange(idx, idx + query.length, 'backward');
    }
    this.cursorLine = this.lineAtPos(idx);
    this.cb.onCursor(this.cursorLine + 1, idx - value.lastIndexOf('\n', idx - 1));
    this.scrollToSelection();
    return true;
  }

  replaceOne(query: string, replacement: string, caseSensitive: boolean): boolean {
    if (!query) return false;
    const ta = this.ta;
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const matches = caseSensitive ? selected === query : selected.toLowerCase() === query.toLowerCase();
    if (!matches) {
      if (!this.find(query, caseSensitive, true)) return false;
    }
    const start = ta.selectionStart;
    ta.setRangeText(replacement, ta.selectionStart, ta.selectionEnd, 'end');
    const newCaret = start + replacement.length;
    ta.setSelectionRange(newCaret, newCaret);
    this.afterProgrammaticChange();
    return true;
  }

  replaceAll(query: string, replacement: string, caseSensitive: boolean): number {
    if (!query) return 0;
    const lines = this.ta.value.split('\n');
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      const res = replaceAllInLine(lines[i]!, query, replacement, caseSensitive);
      if (res.count) {
        lines[i] = res.line;
        count += res.count;
      }
    }
    if (!count) return 0;
    const next = lines.join('\n');
    const caret = Math.min(this.ta.selectionStart, next.length);
    this.ta.value = next;
    this.ta.setSelectionRange(caret, caret);
    this.afterProgrammaticChange();
    this.scheduleRender(true);
    return count;
  }

  gotoLine(line1: number): void {
    const line = clamp(line1 - 1, 0, this.lines.length - 1);
    const value = this.ta.value;
    const parts = value.split('\n');
    let offset = 0;
    for (let i = 0; i < line; i++) offset += (parts[i]?.length ?? 0) + 1;
    this.ta.setSelectionRange(offset, offset);
    this.ta.scrollTop = Math.max(0, PAD_TOP + line * LINE_H - (this.ta.clientHeight || 400) / 2);
    this.notifyCursor();
    this.scheduleRender();
  }

  /** Character width is fixed for the VGA face; exported for symmetry with the large editor. */
  static readonly gutterWidthChars = 4;

  /** Kept for the shared editor facade; overlay x is handled by the browser. */
  readonly padLeft = PAD_LEFT;
}
