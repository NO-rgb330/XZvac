import type { HlToken } from './highlight';

/** Shared editor geometry: the IBM VGA 8x16 face at 16px renders on a 20px line grid. */
export const LINE_H = 20;
export const PAD_TOP = 8;
export const PAD_LEFT = 10;
export const OVERSCAN = 14;
export const CONTEXT_LINES = 60;
export const TAB_SIZE = 4;

export interface Pos {
  line: number;
  col: number;
}

export interface EditorCallbacks {
  onEdit(): void;
  onCursor(line: number, col: number): void;
}

export function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

let measuredCharWidth = 0;

/** Measure the 16px VGA glyph width once (8px) so the virtual editor's caret lines up. */
export function charWidth(): number {
  if (measuredCharWidth > 0) return measuredCharWidth;
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.font = '16px "XZ VGA", monospace';
      const w = ctx.measureText('MMMMMMMMMM').width / 10;
      if (Number.isFinite(w) && w >= 4 && w <= 20) {
        measuredCharWidth = w;
        return w;
      }
    }
  } catch {
    /* fall through to the 8px grid */
  }
  measuredCharWidth = 8;
  return measuredCharWidth;
}

export function visualCol(line: string, col: number, tabSize = TAB_SIZE): number {
  if (line.indexOf('\t') === -1) return Math.min(col, line.length);
  let v = 0;
  const end = Math.min(col, line.length);
  for (let i = 0; i < end; i++) {
    if (line.charCodeAt(i) === 9) v += tabSize - (v % tabSize);
    else v += 1;
  }
  return v;
}

export function colFromVisual(line: string, target: number, tabSize = TAB_SIZE): number {
  if (target <= 0) return 0;
  if (line.indexOf('\t') === -1) return Math.min(line.length, target);
  let v = 0;
  for (let i = 0; i < line.length; i++) {
    const w = line.charCodeAt(i) === 9 ? tabSize - (v % tabSize) : 1;
    if (v + w > target) return i;
    v += w;
    if (v === target) return i + 1;
  }
  return line.length;
}

export function visualWidth(line: string): number {
  if (line.indexOf('\t') === -1) return line.length;
  return visualCol(line, line.length);
}

/** Fill a line element with coloured token spans (safe textContent only). */
export function renderTokens(el: HTMLElement, tokens: readonly HlToken[] | undefined, text: string): void {
  if (!tokens || tokens.length === 0) {
    el.textContent = text;
    return;
  }
  const frag = document.createDocumentFragment();
  for (const tok of tokens) {
    if (!tok.text) continue;
    const span = document.createElement('span');
    span.textContent = tok.text;
    span.style.color = tok.color;
    if (tok.fontStyle & 1) span.style.fontStyle = 'italic';
    if (tok.fontStyle & 2) span.style.fontWeight = 'bold';
    if (tok.fontStyle & 4) span.style.textDecoration = 'underline';
    if (tok.fontStyle & 8) span.style.textDecoration = 'line-through';
    frag.append(span);
  }
  el.append(frag);
}

export function countMatchesInString(text: string, query: string, caseSensitive: boolean): number {
  if (!query) return 0;
  const hay = caseSensitive ? text : text.toLowerCase();
  const q = caseSensitive ? query : query.toLowerCase();
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = hay.indexOf(q, from);
    if (idx === -1) return count;
    count++;
    from = idx + q.length;
  }
}

export function replaceAllInLine(
  line: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { line: string; count: number } {
  if (!query) return { line, count: 0 };
  const hay = caseSensitive ? line : line.toLowerCase();
  const q = caseSensitive ? query : query.toLowerCase();
  const parts: string[] = [];
  let from = 0;
  let count = 0;
  for (;;) {
    const idx = hay.indexOf(q, from);
    if (idx === -1) break;
    parts.push(line.slice(from, idx), replacement);
    from = idx + query.length;
    count++;
  }
  if (count === 0) return { line, count: 0 };
  parts.push(line.slice(from));
  return { line: parts.join(''), count };
}

export function matchesQuery(text: string, query: string, caseSensitive: boolean): boolean {
  if (!query || text.length !== query.length) return false;
  return caseSensitive ? text === query : text.toLowerCase() === query.toLowerCase();
}

/** Gutter shared by both editor modes. */
export interface GutterMarker {
  severity: 'error' | 'warn' | 'note';
  count: number;
  title: string;
}

export class Gutter {
  private readonly inner: HTMLDivElement;
  private lastKey = '';
  private lastRender: [number, number, number, number, number] | null = null;
  private markers = new Map<number, GutterMarker>();
  private onLineClick: ((line1: number) => void) | null = null;

  constructor(private readonly el: HTMLElement) {
    this.el.replaceChildren();
    this.inner = document.createElement('div');
    this.inner.className = 'nt-gutter-inner';
    this.el.append(this.inner);
    this.inner.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('.nt-ln');
      const line = Number(target?.dataset.line ?? 0);
      if (line > 0) this.onLineClick?.(line);
    });
  }

  setMarkers(markers: Map<number, GutterMarker>): void {
    this.markers = markers;
    this.lastKey = '';
  }

  setOnLineClick(cb: ((line1: number) => void) | null): void {
    this.onLineClick = cb;
  }

  /** Re-render with the last geometry, e.g. after markers changed without a row rebuild. */
  refresh(): void {
    if (!this.lastRender) return;
    this.lastKey = '';
    this.render(...this.lastRender);
  }

  render(startLine: number, count: number, firstY: number, totalLines: number, currentLine: number): void {
    this.lastRender = [startLine, count, firstY, totalLines, currentLine];
    const digits = Math.max(3, String(totalLines).length);
    const width = `calc(${digits}ch + 16px)`;
    if (this.el.style.width !== width) this.el.style.width = width;
    let markerSig = '';
    for (let i = 0; i < count; i++) {
      const m = this.markers.get(startLine + i + 1);
      if (m) markerSig += `${i}:${m.severity}:${m.count};`;
    }
    const key = `${startLine}:${count}:${firstY}:${currentLine}:${totalLines}:${markerSig}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.inner.style.top = `${firstY}px`;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const line = startLine + i;
      const d = document.createElement('div');
      const marker = this.markers.get(line + 1);
      d.className = `nt-ln${line === currentLine ? ' nt-ln-active' : ''}${marker ? ` nt-ln-${marker.severity}` : ''}`;
      if (marker) d.title = marker.title;
      d.dataset.line = String(line + 1);
      d.textContent = String(line + 1);
      frag.append(d);
    }
    this.inner.replaceChildren(frag);
  }

  clear(): void {
    this.lastKey = '';
    this.lastRender = null;
    this.inner.replaceChildren();
    this.inner.style.top = '0px';
  }
}

/** Visible row window for a fixed-height virtualised list (inclusive start, exclusive end). */
export function treeWindowRange(
  total: number,
  scrollTop: number,
  viewHeight: number,
  rowHeight: number,
  overscan = 4,
): { start: number; end: number } {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const height = Math.max(0, viewHeight);
  const maxScroll = Math.max(0, total * rowHeight - height);
  const top = Math.min(Math.max(0, scrollTop), maxScroll);
  const first = Math.floor(top / rowHeight);
  const last = Math.ceil((top + height) / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, Math.max(start + 1, first + 1, last + overscan));
  return { start, end };
}
