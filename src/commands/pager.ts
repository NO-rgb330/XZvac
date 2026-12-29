import type { Ctx } from '../shell/context';
import { sanitize } from '../shell/format';

/** Random-access line source used by the alternate-screen pager. */
export interface LineSource {
  /** Number of complete lines known so far. */
  known(): number;
  /** True once the end of the source has been reached. */
  done(): boolean;
  /** Make line `i` available (or discover that it does not exist). */
  ensure(i: number): Promise<void>;
  /** Line text without its line terminator. */
  line(i: number): Promise<string> | string;
}

export class ArraySource implements LineSource {
  constructor(private readonly lines: string[]) {}
  known(): number {
    return this.lines.length;
  }
  done(): boolean {
    return true;
  }
  async ensure(): Promise<void> {
    /* every line is already in memory */
  }
  line(i: number): string {
    return this.lines[i] ?? '';
  }
}

const SCAN_CHUNK = 1024 * 1024;
const decoder = new TextDecoder();

/**
 * Line index built lazily from a Blob. A 500 MB file is never fully loaded:
 * only byte offsets are kept and a page's lines are decoded on demand.
 */
export class BlobSource implements LineSource {
  private offsets: number[] = [];
  private scanPos = 0;
  private finished: boolean;

  constructor(private readonly file: Blob) {
    this.finished = file.size === 0;
    if (file.size > 0) this.offsets.push(0);
  }

  known(): number {
    return this.offsets.length;
  }

  done(): boolean {
    return this.finished;
  }

  async ensure(i: number): Promise<void> {
    while (!this.finished && this.offsets.length <= i) {
      const end = Math.min(this.file.size, this.scanPos + SCAN_CHUNK);
      const chunk = new Uint8Array(await this.file.slice(this.scanPos, end).arrayBuffer());
      for (let p = 0; p < chunk.length; p++) {
        if (chunk[p] !== 10) continue;
        const next = this.scanPos + p + 1;
        if (next < this.file.size) this.offsets.push(next);
        else this.finished = true;
      }
      this.scanPos = end;
      if (this.scanPos >= this.file.size) this.finished = true;
    }
  }

  async line(i: number): Promise<string> {
    await this.ensure(i);
    const start = this.offsets[i];
    if (start === undefined) return '';
    const end = this.offsets[i + 1] ?? this.file.size;
    const bytes = new Uint8Array(await this.file.slice(start, end).arrayBuffer());
    let text = decoder.decode(bytes);
    if (text.endsWith('\n')) text = text.slice(0, -1);
    if (text.endsWith('\r')) text = text.slice(0, -1);
    return text;
  }
}

function clip(text: string, cols: number): string {
  const clean = sanitize(text).replace(/\t/g, '    ');
  if (clean.length <= cols) return clean;
  return clean.slice(0, Math.max(0, cols - 1)) + '\u2026';
}

export interface PagerOptions {
  /** First line shown (0-based). */
  start?: number;
  /** Optional header line, e.g. a file name. */
  title?: string;
}

/**
 * Alternate-screen pager used by `more`, large `type` output and the tree viewer.
 * Keys: Space/PgDn, b/PgUp, Up/Down, g/G, /text then n, q/Esc.
 */
export async function runPager(ctx: Ctx, source: LineSource, opts: PagerOptions = {}): Promise<void> {
  const height = Math.max(1, ctx.rows - 1);
  const cols = Math.max(20, ctx.cols);
  const keys = await ctx.ui.enterScreen('pager');
  let top = Math.max(0, opts.start ?? 0);
  let status = '';
  let searchMode = false;
  let query = '';
  let lastSearch = '';
  let lastSearchFrom = 0;
  let drawNeeded = false;

  ctx.out('\x1b[?1049h\x1b[?25l\x1b[H\x1b[2J');

  const draw = async (): Promise<void> => {
    const first = top;
    for (let i = first; i < first + height; i++) await source.ensure(i);
    const total = source.known();
    if (top > Math.max(0, total - 1)) top = Math.max(0, total - 1);
    const rows: string[] = [];
    for (let i = top; i < top + height; i++) {
      if (i < source.known()) rows.push(clip(await source.line(i), cols));
      else if (!source.done()) rows.push('');
      else rows.push('');
    }
    const last = Math.min(source.known(), top + height);
    const range = source.known() === 0 ? '0 of 0' : `${top + 1}-${last} of ${source.known()}${source.done() ? '' : '+'}`;
    const footText = searchMode
      ? `/${query}_`
      : `${opts.title ? opts.title + '  ' : ''}-- ${range} --  Space next  b back  / search  q quit${status ? '  ' + status : ''}`;
    let frame = '\x1b[H\x1b[2J';
    for (let r = 0; r < height; r++) frame += (rows[r] ?? '') + '\x1b[K\r\n';
    frame += '\x1b[7m' + clip(footText, cols).padEnd(cols, ' ') + '\x1b[0m';
    ctx.out(frame);
  };

  const findNext = async (from: number): Promise<boolean> => {
    if (!lastSearch) return false;
    const needle = lastSearch.toLowerCase();
    let i = Math.max(0, from);
    for (;;) {
      await source.ensure(i);
      if (i >= source.known()) {
        if (!source.done()) {
          await source.ensure(source.known() + 1000);
          continue;
        }
        status = `Pattern not found: ${lastSearch}`;
        return false;
      }
      const text = (await source.line(i)).toLowerCase();
      if (text.includes(needle)) {
        top = i;
        lastSearchFrom = i;
        status = '';
        return true;
      }
      i++;
    }
  };

  const handleChar = async (ch: string): Promise<boolean> => {
    if (searchMode) {
      if (ch === '\r' || ch === '\n') {
        searchMode = false;
        if (query) {
          lastSearch = query;
          if (await findNext(top)) drawNeeded = true;
          else drawNeeded = true;
        }
        query = '';
        return true;
      }
      if (ch === '\x7f' || ch === '\b') {
        query = Array.from(query).slice(0, -1).join('');
        return true;
      }
      if (ch >= ' ' && ch !== '\x7f') {
        query += ch;
        return true;
      }
      return false;
    }
    switch (ch) {
      case ' ':
      case 'f':
      case '\x06':
        top += height;
        status = '';
        return true;
      case 'b':
        top = Math.max(0, top - height);
        status = '';
        return true;
      case '\r':
      case '\n':
        top += 1;
        return true;
      case 'g':
        top = 0;
        status = '';
        return true;
      case 'G':
        while (!source.done()) await source.ensure(source.known() + 1000);
        top = Math.max(0, source.known() - height);
        status = '';
        return true;
      case 'n':
        if (lastSearch) await findNext(Math.max(top + 1, lastSearchFrom + 1));
        return true;
      case '/':
        searchMode = true;
        query = '';
        return true;
      case 'q':
      case 'Q':
        return false;
      default:
        return false;
    }
  };

  let quit = false;
  try {
    await draw();
    while (!quit) {
      if (ctx.signal.aborted) break;
      const data = await keys.next();
      if (!data) break;
      let i = 0;
      while (i < data.length && !quit) {
        const ch = data[i]!;
        if (ch === '\x1b') {
          if (data[i + 1] === '[') {
            let j = i + 2;
            while (j < data.length && !/[@-~]/.test(data[j]!)) j++;
            const final = data[j] ?? '';
            i = j + 1;
            if (searchMode) {
              if (final === '') {
                searchMode = false;
                query = '';
                drawNeeded = true;
              }
              continue;
            }
            if (final === 'A') {
              top = Math.max(0, top - 1);
              drawNeeded = true;
            } else if (final === 'B') {
              top += 1;
              drawNeeded = true;
            } else if (final === '5') {
              top = Math.max(0, top - height);
              drawNeeded = true;
            } else if (final === '6') {
              top += height;
              drawNeeded = true;
            } else if (final === 'H') {
              top = 0;
              drawNeeded = true;
            } else if (final === 'F') {
              while (!source.done()) await source.ensure(source.known() + 1000);
              top = Math.max(0, source.known() - height);
              drawNeeded = true;
            }
            continue;
          }
          if (data[i + 1] === 'O') {
            const final = data[i + 2] ?? '';
            i += 3;
            if (!searchMode) {
              if (final === 'H') top = 0;
              else if (final === 'F') {
                while (!source.done()) await source.ensure(source.known() + 1000);
                top = Math.max(0, source.known() - height);
              }
              drawNeeded = true;
            }
            continue;
          }
          // Bare Esc (or Alt+key): cancel search or quit the pager.
          i += 1;
          if (searchMode) {
            searchMode = false;
            query = '';
            drawNeeded = true;
            continue;
          }
          quit = true;
          continue;
        }
        i++;
        const keep = await handleChar(ch);
        if (!keep) {
          quit = true;
          break;
        }
        drawNeeded = true;
      }
      if (drawNeeded && !quit) {
        drawNeeded = false;
        await draw();
      }
    }
  } finally {
    keys.close();
    ctx.out('\x1b[?25h\x1b[?1049l');
  }
}
