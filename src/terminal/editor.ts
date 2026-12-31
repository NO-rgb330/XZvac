export interface EditorHost {
  write(s: string): void;
  submit(line: string): Promise<void>;
  interrupt(): void;
  complete(line: string, cursor: number): Promise<string[]>;
  prompt(): string;
  cols(): number;
  started(): void;
  pasteClipboard(): void;
  screenActive(): boolean;
}

type Mode = 'line' | 'ask' | 'input';

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined;

export function graphemes(s: string): string[] {
  if (!segmenter) return Array.from(s);
  const out: string[] = [];
  for (const seg of segmenter.segment(s)) out.push(seg.segment);
  return out;
}

const COMBINING = /^[\p{Mn}\p{Me}\u200d\ufe0e\ufe0f]+$/u;
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;

/** Terminal cell width of one grapheme (0, 1 or 2). */
export function cellWidth(g: string): number {
  if (COMBINING.test(g)) return 0;
  if (g === '\t') return 2;
  if (g === '\u200d' || g === '\ufe0f') return 0;
  if (WIDE.test(g)) return 2;
  if (/^[\p{Extended_Pictographic}]/u.test(g)) {
    // Emoji sequences joined by ZWJ or variation selectors are two cells.
    return 2;
  }
  const cp = g.codePointAt(0) ?? 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  return 1;
}

function widthOf(list: string[], from = 0, to = list.length): number {
  let w = 0;
  for (let i = from; i < to; i++) w += cellWidth(list[i]!);
  return w;
}

function longestCommonPrefix(list: string[]): string {
  if (!list.length) return '';
  const first = graphemes(list[0]!);
  let n = first.length;
  const others = list.slice(1).map((s) => graphemes(s));
  for (const o of others) {
    let i = 0;
    while (i < n && i < o.length && first[i]!.toLowerCase() === o[i]!.toLowerCase()) i++;
    n = i;
  }
  return first.slice(0, n).join('');
}

/**
 * The terminal line editor. Supports grapheme-aware cursor movement, wrapped
 * lines, cmd-style tab cycling, history, y/N questions and single-line prompts.
 */
export class LineEditor {
  private buf: string[] = [];
  private cur = 0;
  private busy = false;
  private mode: Mode = 'line';
  private histPos = 0;
  private draft = '';
  private paintedRows = 0;
  private comp: { start: number; end: number; matches: string[]; index: number } | null = null;
  private generation = 0;
  private prefix = '';
  private askResolve: ((v: boolean) => void) | null = null;
  private inputResolve: ((v: string) => void) | null = null;
  private pendingNotices: string[] = [];
  private cursorVisible = true;

  constructor(
    private readonly host: EditorHost,
    public history: string[] = [],
  ) {
    this.histPos = history.length;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  setHistory(lines: string[]): void {
    this.history = lines;
    this.histPos = lines.length;
  }

  // ------------------------------------------------------------------ painting

  private lineText(): string {
    return this.buf.join('');
  }

  private totalCells(): number {
    const cols = Math.max(1, this.host.cols());
    const c = widthOf(graphemes(this.prefix)) + widthOf(this.buf);
    return Math.min(c, cols * 200);
  }

  private cursorCells(): number {
    return widthOf(graphemes(this.prefix)) + widthOf(this.buf, 0, this.cur);
  }

  private erasePrev(): void {
    if (this.paintedRows <= 0) return;
    const cols = Math.max(1, this.host.cols());
    const rows = this.paintedRows;
    let seq = '\r';
    if (rows > 1) seq += `\x1b[${rows - 1}A`;
    seq += '\x1b[J';
    this.host.write(seq);
    this.paintedRows = 0;
    void cols;
  }

  private paint(): void {
    const cols = Math.max(1, this.host.cols());
    this.erasePrev();
    const text = this.prefix + this.lineText();
    this.host.write(text);
    const total = this.totalCells();
    const curCells = this.cursorCells();
    const endRow = total > 0 ? Math.floor((total - 1) / cols) : 0;
    let tRow = Math.min(endRow, Math.floor(curCells / cols));
    let tCol = curCells - tRow * cols;
    if (tCol >= cols) {
      // Pending-wrap cell at the end of a full row.
      tCol = cols - 1;
    }
    if (curCells > total) {
      tRow = endRow;
      tCol = total - endRow * cols;
      if (tCol >= cols) tCol = cols - 1;
    }
    const up = endRow - tRow;
    let seq = '';
    if (up > 0) seq += `\x1b[${up}A`;
    seq += '\r';
    if (tCol > 0) seq += `\x1b[${tCol}C`;
    if (seq) this.host.write(seq);
    this.paintedRows = endRow + 1;
  }

  /** Start (or restart) the prompt on a fresh line where the cursor already sits. */
  start(): void {
    if (this.mode !== 'line') return;
    this.prefix = this.host.prompt();
    this.paintedRows = 0;
    if (this.pendingNotices.length) {
      const notices = this.pendingNotices.splice(0);
      this.host.write(notices.map((n) => (n.endsWith('\n') ? n : n + '\n')).join(''));
    }
    this.host.started();
    this.paint();
  }

  /** Repaint an idle prompt (after a resize or a settings change). */
  redraw(): void {
    if (this.mode !== 'line' || this.busy || this.paintedRows === 0) return;
    this.prefix = this.host.prompt();
    this.paintedRows = 0;
    this.paint();
  }

  /** Print a line above the current prompt without losing what is typed. */
  notice(text: string): void {
    if (this.busy || this.mode !== 'line' || this.paintedRows === 0) {
      this.pendingNotices.push(text);
      return;
    }
    this.erasePrev();
    this.host.write(text.endsWith('\n') ? text : text + '\n');
    this.paint();
  }

  // ------------------------------------------------------------------ editing helpers

  private resetLine(): void {
    this.buf = [];
    this.cur = 0;
    this.histPos = this.history.length;
    this.draft = '';
    this.comp = null;
    this.generation++;
  }

  private setLine(line: string): void {
    this.buf = graphemes(line);
    this.cur = this.buf.length;
    this.comp = null;
    this.generation++;
  }

  private insertText(text: string): void {
    const clean = text.replace(/\t/g, '  ').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    const gs = graphemes(clean);
    if (!gs.length) return;
    this.buf.splice(this.cur, 0, ...gs);
    this.cur += gs.length;
    this.comp = null;
    this.generation++;
  }

  private replaceRange(startG: number, endG: number, text: string): void {
    const gs = graphemes(text);
    this.buf.splice(startG, endG - startG, ...gs);
    this.cur = startG + gs.length;
    this.generation++;
  }

  private wordLeft(): number {
    let i = this.cur;
    while (i > 0 && /\s/.test(this.buf[i - 1]!)) i--;
    while (i > 0 && !/\s/.test(this.buf[i - 1]!)) i--;
    return i;
  }

  private wordRight(): number {
    let i = this.cur;
    while (i < this.buf.length && /\s/.test(this.buf[i]!)) i++;
    while (i < this.buf.length && !/\s/.test(this.buf[i]!)) i++;
    return i;
  }

  private wordStartAtCur(): number {
    let i = this.cur;
    while (i > 0 && !/\s/.test(this.buf[i - 1]!)) i--;
    return i;
  }

  // ------------------------------------------------------------------ key handling

  async key(data: string): Promise<void> {
    if (!data) return;
    if (this.mode === 'ask') {
      this.askKey(data);
      return;
    }
    if (this.mode === 'input') {
      await this.inputKey(data);
      return;
    }
    if (this.busy) {
      if (data === '\x03') this.host.interrupt();
      return;
    }
    // Multi-character printable data is a paste or fast typing.
    if (data.length > 1 && !data.startsWith('\x1b') && !/[\x00-\x1f\x7f]/.test(data)) {
      this.insertText(data);
      this.paint();
      return;
    }
    if (data === '\r' || data === '\n') {
      await this.enter();
      return;
    }
    // Only a multi-character chunk containing a line break is a paste; a lone Enter was handled above.
    if (data.length > 1 && (data.includes('\n') || data.includes('\r'))) {
      this.paste(data);
      return;
    }

    switch (data) {
      case '\r':
        await this.enter();
        return;
      case '\x7f':
      case '\b':
        if (this.cur > 0) {
          this.buf.splice(this.cur - 1, 1);
          this.cur--;
          this.comp = null;
          this.generation++;
          this.paint();
        }
        return;
      case '\x1b[3~':
        if (this.cur < this.buf.length) {
          this.buf.splice(this.cur, 1);
          this.comp = null;
          this.generation++;
          this.paint();
        }
        return;
      case '\x1b[D':
        if (this.cur > 0) {
          this.cur--;
          this.comp = null;
          this.paint();
        }
        return;
      case '\x1b[C':
        if (this.cur < this.buf.length) {
          this.cur++;
          this.comp = null;
          this.paint();
        }
        return;
      case '\x1b[1;5D':
      case '\x1b[1;3D':
        this.cur = this.wordLeft();
        this.comp = null;
        this.paint();
        return;
      case '\x1b[1;5C':
      case '\x1b[1;3C':
        this.cur = this.wordRight();
        this.comp = null;
        this.paint();
        return;
      case '\x17':
        if (this.cur > 0) {
          const start = this.wordLeft();
          this.buf.splice(start, this.cur - start);
          this.cur = start;
          this.comp = null;
          this.generation++;
          this.paint();
        }
        return;
      case '\x1b[H':
      case '\x1bOH':
      case '\x1b[1~':
      case '\x01':
        this.cur = 0;
        this.comp = null;
        this.paint();
        return;
      case '\x1b[F':
      case '\x1bOF':
      case '\x1b[4~':
      case '\x05':
        this.cur = this.buf.length;
        this.comp = null;
        this.paint();
        return;
      case '\x1b[A':
        this.recall(-1);
        return;
      case '\x1b[B':
        this.recall(1);
        return;
      case '\t':
        await this.tab(false);
        return;
      case '\x1b[Z':
        await this.tab(true);
        return;
      case '\x1b':
        if (this.buf.length) {
          this.setLine('');
          this.histPos = this.history.length;
          this.paint();
        }
        return;
      case '\x03':
        this.host.write('^C\n');
        this.paintedRows = 0;
        this.resetLine();
        this.start();
        return;
      case '\x0c':
        this.host.write('\x1b[2J\x1b[3J\x1b[H');
        this.paintedRows = 0;
        this.paint();
        return;
      case '\x0b':
        if (this.cur < this.buf.length) {
          this.buf.splice(this.cur);
          this.generation++;
          this.paint();
        }
        return;
      case '\x15':
        if (this.cur > 0) {
          this.buf.splice(0, this.cur);
          this.cur = 0;
          this.generation++;
          this.paint();
        }
        return;
      case '\x16':
        this.host.pasteClipboard();
        return;
      default:
        if (data.startsWith('\x1b')) return;
        if (data >= ' ' && data !== '\x7f') {
          this.insertText(data);
          this.paint();
        }
    }
  }

  /** Paste text into the current line. Multi-line text is joined into one command. */
  paste(text: string): void {
    if (this.mode !== 'line' || this.busy) return;
    const normalized = text.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) return;
    if (lines.length === 1) {
      this.insertText(lines[0]!);
      this.paint();
      return;
    }
    const joined = lines.map((l) => l.trim()).filter(Boolean).join(' ');
    this.erasePrev();
    this.host.write(`[${lines.length} lines pasted as one command. Press Enter to run it, or edit it.]\n`);
    this.setLine(joined);
    this.histPos = this.history.length;
    this.generation++;
    this.paint();
  }

  private recall(step: number): void {
    if (!this.history.length && step < 0) return;
    if (this.histPos === this.history.length && step < 0) {
      this.draft = this.lineText();
    }
    const next = Math.max(0, Math.min(this.history.length, this.histPos + step));
    if (next === this.histPos) return;
    this.histPos = next;
    const line = next === this.history.length ? this.draft : this.history[next] ?? '';
    this.setLine(line);
    this.paint();
  }

  private async tab(backwards: boolean): Promise<void> {
    if (
      this.comp &&
      this.comp.matches.length > 1 &&
      (this.comp.start === this.wordStartAtCur() || this.comp.end === this.cur)
    ) {
      const c = this.comp;
      const n = c.matches.length;
      c.index = (c.index + (backwards ? -1 : 1) + n) % n;
      const m = c.matches[c.index]!;
      this.replaceRange(c.start, this.cur, m + (m.endsWith('\\') || m.endsWith('"') ? '' : ' '));
      c.end = this.cur;
      this.comp = c;
      this.paint();
      return;
    }
    const start = this.wordStartAtCur();
    const line = this.lineText();
    const gen = this.generation;
    const utf16 = this.buf.slice(0, this.cur).reduce((n, g) => n + g.length, 0);
    let matches: string[];
    try {
      matches = await this.host.complete(line, utf16);
    } catch {
      matches = [];
    }
    if (gen !== this.generation || this.mode !== 'line' || this.busy) return;
    if (!matches.length) return;
    if (matches.length === 1) {
      const m = matches[0]!;
      const suffix = m.endsWith('\\') || m.endsWith('"') ? '' : ' ';
      this.replaceRange(start, this.cur, m + suffix);
      this.comp = null;
      this.paint();
      return;
    }
    const lcp = longestCommonPrefix(matches);
    const current = this.buf.slice(start, this.cur).join('');
    let idx = -1;
    if (lcp.length > current.length && lcp.toLowerCase().startsWith(current.toLowerCase())) {
      this.replaceRange(start, this.cur, lcp);
    } else {
      const found = matches.findIndex((m) => m.toLowerCase() === current.toLowerCase());
      if (found >= 0) idx = found;
    }
    this.comp = { start, end: this.cur, matches, index: idx };
    this.paint();
  }

  private async enter(): Promise<void> {
    const line = this.lineText();
    this.host.write('\n');
    this.paintedRows = 0;
    this.resetLine();
    this.busy = true;
    try {
      await this.host.submit(line);
    } finally {
      this.busy = false;
      this.mode = 'line';
      if (!this.host.screenActive()) this.start();
    }
  }

  // ------------------------------------------------------------------ y/N and typed prompts

  private askKey(data: string): void {
    if (data === '\x03' || data === '\x1b') {
      this.host.write('^C\n');
      this.paintedRows = 0;
      this.finishAsk(false);
      return;
    }
    if (data === '\r' || data === '\n') {
      this.host.write('\n');
      this.paintedRows = 0;
      this.finishAsk(false);
      return;
    }
    const ch = data[0] ?? '';
    if (/^[yY]$/.test(ch)) {
      this.host.write(ch + '\n');
      this.paintedRows = 0;
      this.finishAsk(true);
      return;
    }
    if (/^[nN]$/.test(ch)) {
      this.host.write(ch + '\n');
      this.paintedRows = 0;
      this.finishAsk(false);
    }
  }

  private finishAsk(v: boolean): void {
    const r = this.askResolve;
    this.askResolve = null;
    this.mode = 'line';
    r?.(v);
  }

  askYesNo(question: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.mode = 'ask';
      this.askResolve = resolve;
      this.paintedRows = 0;
      // Some callers already end the question with "(y/N)"; never show it twice.
      this.host.write(/\(y\/N\)\s*$/i.test(question) ? question + ' ' : `${question} (y/N) `);
    });
  }

  promptLine(question: string): Promise<string> {
    return new Promise<string>((resolve) => {
      this.mode = 'input';
      this.inputResolve = resolve;
      this.prefix = question;
      this.buf = [];
      this.cur = 0;
      this.paintedRows = 0;
      this.paint();
    });
  }

  private async inputKey(data: string): Promise<void> {
    if (data === '\r' || data === '\n') {
      const value = this.lineText();
      this.host.write('\n');
      this.paintedRows = 0;
      this.finishInput(value);
      return;
    }
    if (data === '\x03' || data === '\x1b') {
      this.host.write('^C\n');
      this.paintedRows = 0;
      this.finishInput('');
      return;
    }
    if (data === '\x7f' || data === '\b') {
      if (this.cur > 0) {
        this.buf.splice(--this.cur, 1);
        this.paint();
      }
      return;
    }
    if (data === '\x1b[3~') {
      if (this.cur < this.buf.length) {
        this.buf.splice(this.cur, 1);
        this.paint();
      }
      return;
    }
    if (data === '\x1b[D') {
      this.cur = Math.max(0, this.cur - 1);
      this.paint();
      return;
    }
    if (data === '\x1b[C') {
      this.cur = Math.min(this.buf.length, this.cur + 1);
      this.paint();
      return;
    }
    if (data === '\x1b[H' || data === '\x01') {
      this.cur = 0;
      this.paint();
      return;
    }
    if (data === '\x1b[F' || data === '\x05') {
      this.cur = this.buf.length;
      this.paint();
      return;
    }
    if (data === '\x15') {
      this.buf.splice(0, this.cur);
      this.cur = 0;
      this.paint();
      return;
    }
    if (data.startsWith('\x1b')) return;
    if (data.length > 1 && !/[\x00-\x1f\x7f]/.test(data)) {
      this.insertText(data);
      this.paint();
      return;
    }
    if (data >= ' ') {
      this.insertText(data);
      this.paint();
    }
  }

  private finishInput(value: string): void {
    const r = this.inputResolve;
    this.inputResolve = null;
    this.mode = 'line';
    this.buf = [];
    this.cur = 0;
    this.prefix = this.host.prompt();
    r?.(value);
  }
}
