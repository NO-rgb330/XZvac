/** Cell canvas for the full-screen BIOS (80x25), serialised to coloured runs. */
import type { BiosFrame, BiosLine, BiosRun } from '../shell/verify-format';

export const BLACK = 0, BLUE = 1, GREEN = 2, CYAN = 3, RED = 4, MAGENTA = 5, BROWN = 6, LIGHTGRAY = 7;
export const DARKGRAY = 8, LIGHTBLUE = 9, LIGHTGREEN = 10, LIGHTCYAN = 11, LIGHTRED = 12, LIGHTMAGENTA = 13, YELLOW = 14, WHITE = 15;

interface Cell {
  ch: string;
  fg: number;
  bg: number;
  bold: boolean;
}

export class Canvas {
  readonly cols = 80;
  readonly rows = 25;
  private readonly cells: Cell[];

  constructor(fg = LIGHTGRAY, bg = BLACK) {
    this.cells = Array.from({ length: this.cols * this.rows }, () => ({ ch: ' ', fg, bg, bold: false }));
  }

  clear(fg = LIGHTGRAY, bg = BLACK): void {
    for (const c of this.cells) {
      c.ch = ' ';
      c.fg = fg;
      c.bg = bg;
      c.bold = false;
    }
  }

  put(x: number, y: number, ch: string, fg: number, bg: number, bold = false): void {
    if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) return;
    const c = this.cells[y * this.cols + x]!;
    c.ch = ch;
    c.fg = fg;
    c.bg = bg;
    c.bold = bold;
  }

  /** Write text at (x, y), clipped to the canvas; returns the next column. */
  text(x: number, y: number, s: string, fg: number, bg: number, bold = false): number {
    let col = x;
    for (const ch of s) {
      if (col >= this.cols) break;
      if (col >= 0) this.put(col, y, ch, fg, bg, bold);
      col++;
    }
    return col;
  }

  /** Write text clipped to a maximum width (pads nothing). */
  textClip(x: number, y: number, s: string, width: number, fg: number, bg: number, bold = false): number {
    const cut = [...s].slice(0, Math.max(0, width)).join('');
    return this.text(x, y, cut, fg, bg, bold);
  }

  /** Fill a horizontal run of `w` cells with `ch`. */
  fill(x: number, y: number, w: number, ch: string, fg: number, bg: number, bold = false): void {
    for (let i = 0; i < w; i++) this.put(x + i, y, ch, fg, bg, bold);
  }

  /** Fill a whole row with spaces and the given colours. */
  rowBg(y: number, fg: number, bg: number): void {
    this.fill(0, y, this.cols, ' ', fg, bg);
  }

  center(y: number, s: string, fg: number, bg: number, bold = false): void {
    const len = [...s].length;
    this.text(Math.max(0, Math.floor((this.cols - len) / 2)), y, s, fg, bg, bold);
  }

  /** Single-line box with a title embedded in the top border. */
  box(x: number, y: number, w: number, h: number, fg: number, bg: number, title?: string): void {
    const inner = w - 2;
    this.put(x, y, '┌', fg, bg);
    this.fill(x + 1, y, inner, '─', fg, bg);
    this.put(x + w - 1, y, '┐', fg, bg);
    for (let r = 1; r < h - 1; r++) {
      this.put(x, y + r, '│', fg, bg);
      this.fill(x + 1, y + r, inner, ' ', fg, bg);
      this.put(x + w - 1, y + r, '│', fg, bg);
    }
    this.put(x, y + h - 1, '└', fg, bg);
    this.fill(x + 1, y + h - 1, inner, '─', fg, bg);
    this.put(x + w - 1, y + h - 1, '┘', fg, bg);
    if (title) {
      const t = ` ${title} `;
      const tx = x + Math.max(2, Math.floor((w - [...t].length) / 2));
      this.textClip(tx, y, t, inner - 2, fg, bg, true);
    }
  }

  toFrame(bg: number): BiosFrame {
    const lines: BiosLine[] = [];
    for (let y = 0; y < this.rows; y++) {
      const runs: BiosRun[] = [];
      let cur: BiosRun | undefined;
      for (let x = 0; x < this.cols; x++) {
        const c = this.cells[y * this.cols + x]!;
        if (cur && cur.fg === c.fg && cur.bg === c.bg && !!cur.bold === c.bold) {
          cur.t += c.ch;
        } else {
          cur = { t: c.ch, fg: c.fg, bg: c.bg, ...(c.bold ? { bold: true } : {}) };
          runs.push(cur);
        }
      }
      lines.push({ runs });
    }
    return { cols: this.cols, rows: this.rows, bg, lines };
  }
}
