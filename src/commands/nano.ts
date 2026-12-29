import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { Buffer_, advanceVisual, graphemes, prevBoundary, visualColumn } from '../terminal/nano-buffer';
import type { Inode } from '../vfs/types';
import { assertWritable, findNode } from './helpers';
import { binaryMessage, loadText, looksBinaryFile } from './textutil';
import { saveEditedFile } from './notepad';

const READ_ONLY_OVER = 5 * 1024 * 1024;
const OPEN_LIMIT = 16 * 1024 * 1024;
const DRAFT_DELAY = 600;

const ENTER_SCREEN = '\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H';
const LEAVE_SCREEN = '\x1b[0m\x1b[?25h\x1b[?1049l';

const HELP_1 = '^G Help     ^O Save     ^F Find     ^K Cut line    ^C Position';
const HELP_2 = '^X Exit     ^U Paste    ^_ Go to    Alt+U Undo     Alt+E Redo';
const HELP_STATUS =
  'Ctrl+O save  Ctrl+X exit  Ctrl+F find  Ctrl+K cut line  Ctrl+U paste  Ctrl+_ go to line  Alt+U undo  Alt+E redo';

type KeyName = 'up' | 'down' | 'left' | 'right' | 'home' | 'end' | 'pgup' | 'pgdn' | 'del' | 'enter' | 'backspace' | 'tab' | 'esc' | 'f1' | 'f6';

type KeyEv =
  | { t: 'ctrl'; k: string }
  | { t: 'alt'; k: string }
  | { t: 'key'; k: KeyName }
  | { t: 'char'; s: string };

/** Turn a raw xterm data chunk into individual key events (arrows, Alt+key, control keys, text). */
export function parseKeys(data: string): KeyEv[] {
  const evs: KeyEv[] = [];
  let i = 0;
  while (i < data.length) {
    const ch = data[i]!;
    if (ch === '\x1b') {
      const nx = data[i + 1];
      if (nx === '[') {
        let j = i + 2;
        while (j < data.length && !/[@-~]/.test(data[j]!)) j++;
        const final = data[j] ?? '';
        const params = data.slice(i + 2, j);
        i = j + 1;
        const parts = params.split(';');
        const num = parseInt(parts[0] ?? '', 10);
        const mod = parseInt(parts[1] ?? '', 10);
        if (final === 'A') evs.push({ t: 'key', k: 'up' });
        else if (final === 'B') evs.push({ t: 'key', k: 'down' });
        else if (final === 'C') evs.push({ t: 'key', k: 'right' });
        else if (final === 'D') evs.push({ t: 'key', k: 'left' });
        else if (final === 'H') evs.push({ t: 'key', k: 'home' });
        else if (final === 'F') evs.push({ t: 'key', k: 'end' });
        else if (final === '~') {
          if (num === 1 || num === 7) evs.push({ t: 'key', k: 'home' });
          else if (num === 4 || num === 8) evs.push({ t: 'key', k: 'end' });
          else if (num === 3) evs.push({ t: 'key', k: 'del' });
          else if (num === 5) evs.push({ t: 'key', k: 'pgup' });
          else if (num === 6) evs.push({ t: 'key', k: 'pgdn' });
          else if (num === 11) evs.push({ t: 'key', k: 'f1' });
          else if (num === 17) evs.push({ t: 'key', k: 'f6' });
        } else if (final === 'u' && mod === 3 && Number.isFinite(num) && num > 0) {
          evs.push({ t: 'alt', k: String.fromCodePoint(num).toLowerCase() });
        }
        continue;
      }
      if (nx === 'O') {
        const f = data[i + 2] ?? '';
        i += 3;
        if (f === 'A') evs.push({ t: 'key', k: 'up' });
        else if (f === 'B') evs.push({ t: 'key', k: 'down' });
        else if (f === 'C') evs.push({ t: 'key', k: 'right' });
        else if (f === 'D') evs.push({ t: 'key', k: 'left' });
        else if (f === 'H') evs.push({ t: 'key', k: 'home' });
        else if (f === 'F') evs.push({ t: 'key', k: 'end' });
        else if (f === 'P') evs.push({ t: 'key', k: 'f1' });
        else if (f === 'Q') evs.push({ t: 'key', k: 'f6' });
        continue;
      }
      if (nx === undefined) {
        evs.push({ t: 'key', k: 'esc' });
        i++;
        continue;
      }
      const cp = data.codePointAt(i + 1)!;
      const s = String.fromCodePoint(cp);
      evs.push({ t: 'alt', k: s.toLowerCase() });
      i += 1 + s.length;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      evs.push({ t: 'key', k: 'enter' });
      i++;
      continue;
    }
    if (ch === '\x7f' || ch === '\b') {
      evs.push({ t: 'key', k: 'backspace' });
      i++;
      continue;
    }
    if (ch === '\t') {
      evs.push({ t: 'key', k: 'tab' });
      i++;
      continue;
    }
    switch (ch) {
      case '\x0f':
        evs.push({ t: 'ctrl', k: 'o' });
        i++;
        continue;
      case '\x18':
        evs.push({ t: 'ctrl', k: 'x' });
        i++;
        continue;
      case '\x06':
        evs.push({ t: 'ctrl', k: 'f' });
        i++;
        continue;
      case '\x0b':
        evs.push({ t: 'ctrl', k: 'k' });
        i++;
        continue;
      case '\x15':
        evs.push({ t: 'ctrl', k: 'u' });
        i++;
        continue;
      case '\x1f':
        evs.push({ t: 'ctrl', k: '_' });
        i++;
        continue;
      case '\x03':
        evs.push({ t: 'ctrl', k: 'c' });
        i++;
        continue;
      case '\x07':
        evs.push({ t: 'ctrl', k: 'g' });
        i++;
        continue;
      default:
        break;
    }
    if (ch < ' ' || ch === '\x7f') {
      i++;
      continue;
    }
    const cp = data.codePointAt(i)!;
    const s = String.fromCodePoint(cp);
    evs.push({ t: 'char', s });
    i += s.length;
  }
  return evs;
}

/** Truncate or pad a single-line bar to exactly `width` UTF-16 units. */
function barText(text: string, width: number): string {
  const t = text.length > width ? text.slice(0, width) : text;
  return t + ' '.repeat(Math.max(0, width - t.length));
}

function inverse(text: string, width: number): string {
  return '\x1b[7m' + barText(text, width) + '\x1b[0m';
}

/** Render one buffer line for a body row of `cols` cells starting at visual column `leftVis`. */
export function renderNanoLine(line: string, leftVis: number, cols: number, from: number, to: number): string {
  let out = '';
  let vis = 0;
  let used = 0;
  for (const g of graphemes(line)) {
    const next = advanceVisual(vis, g.s);
    const w = next - vis;
    if (next <= leftVis) {
      vis = next;
      continue;
    }
    if (vis < leftVis) {
      const pad = Math.min(cols - used, next - leftVis);
      if (pad > 0) {
        out += ' '.repeat(pad);
        used += pad;
      }
      vis = next;
      continue;
    }
    if (used + w > cols) break;
    const clean = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(g.s) ? '\u00b7' : g.s;
    out += g.s === '\t' ? ' '.repeat(w) : clean;
    used += w;
    vis = next;
  }
  void from;
  void to;
  return out;
}

type PromptKind = 'search' | 'goto' | 'exit';

interface Prompt {
  kind: PromptKind;
  text: string;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (input === undefined) throw new CliError("Say which file to edit: nano notes.txt (or 'notepad' for the window editor).");
    const { path, node: found } = findNode(ctx, input);
    if (!found) throw new XzError('notFound', input);
    if (found.type !== 'file') throw new XzError('isDir', input);
    assertWritable(path);
    if (await looksBinaryFile(ctx.vfs, found)) throw new CliError(binaryMessage(found.name));
    if (found.size > OPEN_LIMIT) {
      throw new CliError(
        `'${found.name}' is too big to open in nano (${formatBytes(found.size)}). Try 'more ${found.name}' instead.`,
      );
    }
    const tf = await loadText(ctx.vfs, found, { maxBytes: OPEN_LIMIT });
    const readOnly = found.size > READ_ONLY_OVER;
    const eol = tf.eol;
    const bom = tf.bom;

    let startText = tf.text;
    let recovered = false;
    if (!readOnly) {
      let draft: string | null = null;
      try {
        draft = await ctx.ui.getDraft(found.name);
      } catch {
        draft = null;
      }
      if (typeof draft === 'string' && draft !== tf.text) {
        const useDraft = await ctx.ui.confirm(
          `An unsaved draft of '${found.name}' was found (${formatBytes(new TextEncoder().encode(draft).length)}). Recover it? (y/N)`,
        );
        if (useDraft) {
          startText = draft;
          recovered = true;
        } else {
          ctx.ui.clearDraft(found.name);
        }
      } else if (draft !== null) {
        ctx.ui.clearDraft(found.name);
      }
    }

    let node: Inode = found;
    const buf = new Buffer_(startText, eol);
    if (recovered) buf.dirty = true;

    const keys = await ctx.ui.enterScreen('nano');
    const rows = Math.max(5, ctx.rows);
    const cols = Math.max(20, ctx.cols);
    const visibleRows = Math.max(1, rows - 4);
    const barTop = rows - 2; // 0-based index of the first help row

    let top = 0;
    let leftVis = 0;
    let quit = false;
    let status = recovered ? 'Recovered unsaved draft.' : '';
    let prompt: Prompt | null = null;
    let lastSearch = '';
    let draftTimer: ReturnType<typeof setTimeout> | undefined;
    const prevFrame: string[] = new Array<string>(rows).fill('\u0000');

    function titleRow(): string {
      const w = cols;
      const arr = new Array<string>(w).fill(' ');
      const put = (s: string, at: number): void => {
        for (let i = 0; i < s.length && at + i < w; i++) {
          if (at + i >= 0) arr[at + i] = s[i]!;
        }
      };
      put('  XZvac nano 1.0', 0);
      const mid = Math.max(20, Math.floor((w - node.name.length) * 0.42));
      put(node.name, mid);
      const stateText = readOnly ? 'Read only' : buf.dirty ? 'Modified' : '';
      if (stateText) put(stateText, w - stateText.length - 2);
      return '\x1b[1m' + arr.join('') + '\x1b[0m';
    }

    function barRowText(): string {
      if (prompt) {
        if (prompt.kind === 'search') return inverse(`Search: ${prompt.text}_`, cols);
        if (prompt.kind === 'goto') return inverse(`Go to line: ${prompt.text}_`, cols);
        return inverse(
          `Save changes to '${node.name}' before closing?   Y Yes   N No   Esc Cancel`,
          cols,
        );
      }
      if (status) return inverse(' ' + status, cols);
      return inverse(HELP_1, cols);
    }

    function draw(): void {
      if (buf.row < top) top = buf.row;
      if (buf.row >= top + visibleRows) top = buf.row - visibleRows + 1;
      const maxTop = Math.max(0, buf.lineCount - visibleRows);
      if (top > maxTop) top = maxTop;
      if (top < 0) top = 0;

      const line = buf.line();
      const cvis = visualColumn(line, buf.col);
      if (cvis < leftVis) leftVis = cvis;
      if (cvis - leftVis > cols - 2) leftVis = Math.max(0, cvis - (cols - 2));
      if (leftVis < 0) leftVis = 0;

      const frame: string[] = new Array<string>(rows).fill('');
      frame[0] = titleRow();
      for (let i = 0; i < visibleRows; i++) {
        const li = top + i;
        if (li < buf.lineCount) frame[2 + i] = renderNanoLine(buf.lines[li]!, leftVis, cols, 0, cols);
      }
      frame[barTop] = barRowText();
      frame[rows - 1] = inverse(HELP_2, cols);

      let out = '';
      for (let r = 0; r < rows; r++) {
        const text = frame[r]!;
        if (text === prevFrame[r]) continue;
        prevFrame[r] = text;
        const isBar = r >= barTop;
        out += `\x1b[${r + 1};1H${text}${isBar ? '' : '\x1b[K'}`;
      }
      const crow = 3 + (buf.row - top);
      const ccol = Math.max(1, Math.min(cols, cvis - leftVis + 1));
      out += `\x1b[${crow};${ccol}H\x1b[?25h`;
      ctx.ui.write(out);
    }

    function clearDraftTimer(): void {
      if (draftTimer !== undefined) {
        clearTimeout(draftTimer);
        draftTimer = undefined;
      }
    }

    function scheduleDraft(): void {
      ctx.ui.setUnsaved(true);
      clearDraftTimer();
      draftTimer = setTimeout(() => {
        draftTimer = undefined;
        if (!buf.dirty) return;
        try {
          void Promise.resolve(ctx.ui.saveDraft(node.name, buf.text())).catch(() => undefined);
        } catch {
          /* storage full or unavailable; the beforeunload warning stays */
        }
      }, DRAFT_DELAY);
    }

    function markChanged(): void {
      buf.dirty = true;
      scheduleDraft();
    }

    function readOnlyNotice(): void {
      status = `${node.name} is over 5 MB, so it opens read-only. Nothing was changed.`;
    }

    async function doSave(): Promise<boolean> {
      if (readOnly) {
        readOnlyNotice();
        return false;
      }
      try {
        const fresh = ctx.vfs.tree.get(node.id) ?? node;
        const updated = await saveEditedFile(ctx, fresh, buf.text(), eol, bom);
        node = updated;
        buf.dirty = false;
        clearDraftTimer();
        ctx.ui.clearDraft(node.name);
        ctx.ui.setUnsaved(false);
        status = `[ Saved ${node.name} (${formatBytes(node.size)}) ]`;
        return true;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') throw e;
        status = `[ Could not save: ${(e as Error).message} ]`;
        return false;
      }
    }

    function submitPrompt(): void {
      const p = prompt;
      if (!p) return;
      if (p.kind === 'search') {
        const q = p.text;
        prompt = null;
        if (!q) {
          status = '';
          return;
        }
        lastSearch = q;
        if (buf.find(q)) status = '';
        else status = `Search: '${q}' not found`;
        return;
      }
      if (p.kind === 'goto') {
        prompt = null;
        const m = /^\s*(\d+)\s*(?:[,: ]\s*(\d+)\s*)?$/.exec(p.text);
        if (!m) {
          status = 'Go to line needs a line number, like 12.';
          return;
        }
        const row = Math.max(1, parseInt(m[1]!, 10));
        const col = m[2] ? Math.max(1, parseInt(m[2], 10)) : 1;
        buf.goto(row - 1, col - 1);
        status = '';
      }
    }

    async function handle(ev: KeyEv): Promise<void> {
      if (prompt) {
        const p = prompt;
        if (ev.t === 'key' && ev.k === 'esc') {
          prompt = null;
          status = '';
          return;
        }
        if (ev.t === 'ctrl' && ev.k === 'c') {
          prompt = null;
          status = '';
          return;
        }
        if (p.kind === 'exit') {
          if (ev.t === 'char' && (ev.s === 'y' || ev.s === 'Y')) {
            prompt = null;
            const saved = await doSave();
            if (saved) quit = true;
            return;
          }
          if (ev.t === 'char' && (ev.s === 'n' || ev.s === 'N')) {
            prompt = null;
            buf.dirty = false;
            clearDraftTimer();
            ctx.ui.clearDraft(node.name);
            ctx.ui.setUnsaved(false);
            quit = true;
            return;
          }
          return;
        }
        if (ev.t === 'key' && ev.k === 'enter') {
          submitPrompt();
          return;
        }
        if (ev.t === 'key' && ev.k === 'backspace') {
          p.text = p.text.slice(0, prevBoundary(p.text, p.text.length));
          return;
        }
        if (ev.t === 'char' && p.text.length < 200) {
          p.text += ev.s;
          return;
        }
        return;
      }

      if (ev.t === 'alt') {
        if (ev.k === 'u') {
          if (readOnly) readOnlyNotice();
          else if (buf.undo()) {
            markChanged();
            status = 'Undo.';
          } else status = 'Nothing to undo.';
        } else if (ev.k === 'e') {
          if (readOnly) readOnlyNotice();
          else if (buf.redo()) {
            markChanged();
            status = 'Redo.';
          } else status = 'Nothing to redo.';
        }
        return;
      }

      if (ev.t === 'ctrl') {
        switch (ev.k) {
          case 'o':
            await doSave();
            return;
          case 'x':
            if (buf.dirty) prompt = { kind: 'exit', text: '' };
            else quit = true;
            return;
          case 'f':
            prompt = { kind: 'search', text: lastSearch };
            return;
          case 'k':
            if (readOnly) readOnlyNotice();
            else {
              buf.cutLine();
              markChanged();
              status = 'Cut line. Ctrl+U pastes it back.';
            }
            return;
          case 'u':
            if (readOnly) readOnlyNotice();
            else if (buf.paste()) {
              markChanged();
              status = 'Pasted.';
            } else status = 'Nothing to paste yet. Cut a line with Ctrl+K first.';
            return;
          case '_':
            prompt = { kind: 'goto', text: '' };
            return;
          case 'c':
            status = `Line ${buf.row + 1}, column ${buf.col + 1}, ${buf.lineCount.toLocaleString('en-US')} lines, ${buf.dirty ? 'modified' : 'unmodified'}`;
            return;
          case 'g':
            status = HELP_STATUS;
            return;
          default:
            return;
        }
      }

      if (ev.t === 'key') {
        switch (ev.k) {
          case 'up':
            buf.up();
            return;
          case 'down':
            buf.down();
            return;
          case 'left':
            buf.left();
            return;
          case 'right':
            buf.right();
            return;
          case 'home':
            buf.home();
            return;
          case 'end':
            buf.end();
            return;
          case 'pgup':
            buf.pageUp(visibleRows - 1);
            return;
          case 'pgdn':
            buf.pageDown(visibleRows - 1);
            return;
          case 'f1':
            status = HELP_STATUS;
            return;
          case 'f6':
            prompt = { kind: 'search', text: lastSearch };
            return;
          case 'esc':
            status = '';
            return;
          case 'enter':
            if (readOnly) {
              readOnlyNotice();
              return;
            }
            buf.newline();
            markChanged();
            return;
          case 'backspace':
            if (readOnly) {
              readOnlyNotice();
              return;
            }
            buf.backspace();
            markChanged();
            return;
          case 'del':
            if (readOnly) {
              readOnlyNotice();
              return;
            }
            buf.del();
            markChanged();
            return;
          case 'tab':
            if (readOnly) {
              readOnlyNotice();
              return;
            }
            buf.insert('\t');
            markChanged();
            return;
          default:
            return;
        }
      }

      if (ev.t === 'char') {
        if (readOnly) {
          readOnlyNotice();
          return;
        }
        buf.insert(ev.s);
        markChanged();
      }
    }

    ctx.ui.write(ENTER_SCREEN);
    try {
      if (recovered) ctx.ui.setUnsaved(true);
      draw();
      while (!quit && !ctx.signal.aborted) {
        const data = await keys.next();
        if (!data) break;
        if (status) status = '';
        for (const ev of parseKeys(data)) {
          if (quit) break;
          await handle(ev);
        }
        if (!quit && !ctx.signal.aborted) draw();
      }
    } finally {
      clearDraftTimer();
      try {
        keys.close();
      } catch {
        /* already closed */
      }
      if (buf.dirty && !readOnly && !quit) {
        // Leaving with unsaved changes (cancel or closed screen): keep the draft for recovery.
        try {
          void Promise.resolve(ctx.ui.saveDraft(node.name, buf.text())).catch(() => undefined);
        } catch {
          /* ignore */
        }
      }
      ctx.ui.setUnsaved(false);
      ctx.ui.write(LEAVE_SCREEN);
    }
    return 0;
  },
};
