/**
 * Whole-file entropy / byte-class minimap canvas. Draws only a small strip
 * (no tall element), a box for the visible region, exact-value hover text,
 * and click/drag seeking. Data comes progressively from the hex worker.
 */
import type { EntropyMapData } from '../../hex/entropy';
import { BYTE_CLASS_NAMES, entropyLabel } from '../../hex/entropy';
import type { Finding } from '../../hex/signatures/types';
import { clampOffset } from '../../hex/offset';

export type MapMode = 'entropy' | 'entropy-max' | 'class' | 'findings';

function findingColor(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('squashfs')) return '#c19c00';
  if (t.includes('uimage')) return '#13a10e';
  if (t.includes('elf')) return '#3b78ff';
  if (t.startsWith('pe') || t.includes('executable')) return '#61d6d6';
  if (t.includes('gzip')) return '#c56bd6';
  if (t.includes('xz')) return '#f9f1a5';
  if (t.includes('zip')) return '#16c60c';
  if (t.includes('pem')) return '#e74856';
  if (t.includes('device tree')) return '#b4009e';
  return '#cccccc';
}

const CLASS_COLORS = ['#333333', '#9a7c35', '#3a96dd', '#d8c46a', '#e6c84f', '#c56bd6'];
const LOADING_COLOR = '#171717';
const MAP_WIDTH = 46;

function entropyColor(value: number): string {
  if (value < 1) return '#2f2f2f';
  if (value < 5) return '#2b579a';
  if (value <= 7.2) return '#13a10e';
  return '#e74856';
}

export interface MinimapCallbacks {
  onSeek(offset: number): void;
}

export class HexMinimap {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly box: HTMLElement;
  private readonly wrap: HTMLElement;
  private readonly observer: ResizeObserver | undefined;
  private readonly onWindowMove = (e: MouseEvent): void => {
    if (this.dragging) this.seekFromEvent(e);
  };
  private readonly onWindowUp = (): void => {
    this.dragging = false;
  };

  private map: EntropyMapData | undefined;
  private matchOffsets: number[] = [];
  private findings: Finding[] = [];
  private mode: MapMode = 'entropy';
  private length = 0;
  private viewStart = 0;
  private viewEnd = 0;
  private dragging = false;
  private cssWidth = MAP_WIDTH;
  private cssHeight = 0;
  private dpr = 1;

  constructor(wrap: HTMLElement, private readonly callbacks: MinimapCallbacks) {
    this.wrap = wrap;
    this.canvas = wrap.querySelector('#hx-minimap') as HTMLCanvasElement;
    this.box = wrap.querySelector('#hx-map-view') as HTMLElement;
    this.ctx = this.canvas.getContext('2d');
    if (this.canvas) {
      this.canvas.addEventListener('mousedown', (e) => this.onDown(e));
      this.canvas.addEventListener('mousemove', (e) => this.onHover(e));
      this.canvas.addEventListener('mouseleave', () => {
        this.canvas.title = this.baseTitle();
      });
      this.canvas.addEventListener('dragstart', (e) => e.preventDefault());
    }
    window.addEventListener('mousemove', this.onWindowMove);
    window.addEventListener('mouseup', this.onWindowUp);
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(wrap);
    }
    this.canvas.title = this.baseTitle();
  }

  setMode(mode: MapMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.canvas.title = this.baseTitle();
    this.draw();
  }

  setFile(length: number): void {
    this.length = Math.max(0, length);
    this.map = undefined;
    this.matchOffsets = [];
    this.findings = [];
    delete this.wrap.dataset.findings;
    this.viewStart = 0;
    this.viewEnd = this.length;
    this.wrap.hidden = this.length <= 0;
    this.box.hidden = this.length <= 0;
    delete this.wrap.dataset.computed;
    delete this.wrap.dataset.windows;
    delete this.wrap.dataset.bins;
    delete this.wrap.dataset.matches;
    this.updateBox();
    this.resize();
  }

  setMap(map: EntropyMapData): void {
    this.map = map;
    this.wrap.dataset.computed = String(map.computed);
    this.wrap.dataset.windows = String(map.windows);
    this.wrap.dataset.bins = String(map.bins);
    this.draw();
  }

  /** Search matches shown as bright ticks on the left edge of the map. */
  setMatches(offsets: readonly number[]): void {
    this.matchOffsets = offsets.slice(0, 10_000);
    this.wrap.dataset.matches = String(this.matchOffsets.length);
    this.draw();
  }

  /** Detected structures shown as coloured blocks in Findings mode. */
  setFindings(findings: readonly Finding[]): void {
    this.findings = findings.slice(0, 10_000);
    this.wrap.dataset.findings = String(this.findings.length);
    this.draw();
  }

  updateView(start: number, end: number, length: number): void {
    if (length !== this.length) {
      this.length = Math.max(0, length);
      this.wrap.hidden = this.length <= 0;
    }
    this.viewStart = Math.max(0, Math.min(start, this.length));
    this.viewEnd = Math.max(this.viewStart, Math.min(end, this.length));
    this.updateBox();
  }

  resize(): void {
    if (this.wrap.hidden) return;
    const rect = this.wrap.getBoundingClientRect();
    const w = Math.max(20, Math.round(rect.width || MAP_WIDTH));
    const h = Math.max(1, Math.round(rect.height || 1));
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    if (w === this.cssWidth && h === this.cssHeight && dpr === this.dpr && this.canvas.width > 0) return;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.draw();
  }

  destroy(): void {
    window.removeEventListener('mousemove', this.onWindowMove);
    window.removeEventListener('mouseup', this.onWindowUp);
    this.observer?.disconnect();
  }

  private baseTitle(): string {
    if (this.mode === 'class') return 'Byte-class map: click or drag to jump';
    if (this.mode === 'entropy-max') return 'Entropy map (maximum per row): click or drag to jump';
    if (this.mode === 'findings') return 'Findings map: click or drag to jump';
    return 'Entropy map (mean per row): click or drag to jump';
  }

  private updateBox(): void {
    if (this.length <= 0) {
      this.box.hidden = true;
      return;
    }
    this.box.hidden = false;
    const top = Math.max(0, Math.min(100, (this.viewStart / this.length) * 100));
    const span = Math.max(1.2, ((this.viewEnd - this.viewStart) / this.length) * 100);
    this.box.style.top = `${top}%`;
    this.box.style.height = `${Math.max(1.2, Math.min(100 - top, span))}%`;
  }

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx || this.canvas.width <= 0 || this.canvas.height <= 0) return;
    const w = this.cssWidth;
    const h = this.cssHeight;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = LOADING_COLOR;
    ctx.fillRect(0, 0, w, h);
    if (h <= 0) return;
    if (this.mode === 'findings') {
      this.drawFindings(ctx, w, h);
      this.drawTicks(ctx, h);
      return;
    }
    const map = this.map;
    if (!map || map.bins <= 0) return;
    const bins = map.bins;
    const rows = Math.max(1, Math.ceil(h));
    for (let y = 0; y < rows; y++) {
      const y1 = Math.min(h, y + 1);
      if (y1 <= y) continue;
      const b0 = Math.min(bins - 1, Math.floor((y * bins) / h));
      const b1 = Math.max(b0 + 1, Math.min(bins, Math.ceil(((y + 1) * bins) / h)));
      const color = this.rowColor(map, b0, b1);
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(0, y, w, y1 - y);
    }
    this.drawTicks(ctx, h);
  }

  private drawTicks(ctx: CanvasRenderingContext2D, h: number): void {
    if (!this.matchOffsets.length || this.length <= 0) return;
    const rows = Math.max(1, Math.ceil(h));
    const tickRows = new Set<number>();
    for (const offset of this.matchOffsets) {
      const row = Math.floor((offset / this.length) * h);
      if (row >= 0 && row < rows) tickRows.add(row);
    }
    ctx.fillStyle = '#f9f1a5';
    for (const row of tickRows) ctx.fillRect(0, row, 4, 1);
  }

  private drawFindings(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    if (this.length <= 0) return;
    for (const f of this.findings) {
      const end = f.length === undefined ? f.offset + 16 : f.offset + f.length;
      const y0 = Math.max(0, Math.min(h - 1, Math.floor((f.offset / this.length) * h)));
      const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil((Math.min(this.length, end) / this.length) * h)));
      ctx.globalAlpha = f.confidence === 'high' ? 1 : f.confidence === 'medium' ? 0.7 : 0.4;
      ctx.fillStyle = findingColor(f.type);
      ctx.fillRect(0, y0, w, y1 - y0);
    }
    ctx.globalAlpha = 1;
  }

  private rowColor(map: EntropyMapData, b0: number, b1: number): string | undefined {
    let windows = 0;
    let entropySum = 0;
    let entropyMax = 0;
    let classCount = 0;
    const cls = [0, 0, 0, 0, 0, 0];
    for (let b = b0; b < b1; b++) {
      const n = map.binWindows[b] ?? 0;
      if (n > 0) {
        windows += n;
        entropySum += (map.mean[b] ?? 0) * n;
        if ((map.max[b] ?? 0) > entropyMax) entropyMax = map.max[b] ?? 0;
      }
      for (let k = 0; k < 6; k++) {
        const c = map.classes[b * 6 + k] ?? 0;
        cls[k] = cls[k]! + c;
        classCount += c;
      }
    }
    if (this.mode === 'class') {
      if (classCount <= 0) return undefined;
      let best = 0;
      for (let k = 1; k < 6; k++) if (cls[k]! > cls[best]!) best = k;
      return CLASS_COLORS[best];
    }
    if (windows <= 0) return undefined;
    const value = this.mode === 'entropy-max' ? entropyMax : entropySum / windows;
    return entropyColor(value);
  }

  private fractionAt(e: MouseEvent): number {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.height <= 0) return 0;
    return Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  }

  private seekFromEvent(e: MouseEvent): void {
    if (this.length <= 0) return;
    const frac = Math.min(1, Math.max(0, this.fractionAt(e)));
    const offset = clampOffset(Math.floor(frac * this.length), this.length);
    this.callbacks.onSeek(offset);
  }

  private onDown(e: MouseEvent): void {
    if (e.button !== 0 || this.length <= 0) return;
    e.preventDefault();
    this.dragging = true;
    this.seekFromEvent(e);
  }

  private onHover(e: MouseEvent): void {
    if (this.dragging) return;
    this.canvas.title = this.describeAt(this.fractionAt(e));
  }

  private describeAt(frac: number): string {
    if (this.mode === 'findings') {
      if (!this.length) return 'Findings map: open a file';
      const byte = Math.min(this.length - 1, Math.max(0, Math.floor(frac * this.length)));
      const hit = this.findings.find((f) => byte >= f.offset && byte < f.offset + (f.length === undefined ? 16 : f.length));
      if (!hit) return 'No finding at this row';
      return `${hit.type} — ${hit.confidence} confidence at 0x${hit.offset.toString(16).toUpperCase()}${hit.length === undefined ? '' : ` (${hit.length} bytes)`}${hit.reasons[0] ? ` — ${hit.reasons[0]}` : ''}`;
    }
    const map = this.map;
    if (!map || map.bins <= 0) return 'Minimap is not ready yet';
    const bin = Math.min(map.bins - 1, Math.floor(frac * map.bins));
    if ((map.binWindows[bin] ?? 0) <= 0) return 'Minimap is still scanning this region';
    const scanState = map.computed < map.windows ? `; ${map.computed}/${map.windows} windows scanned` : '';
    if (this.mode === 'class') {
      let total = 0;
      let best = 0;
      const cls = [0, 0, 0, 0, 0, 0];
      for (let k = 0; k < 6; k++) {
        const c = map.classes[bin * 6 + k] ?? 0;
        cls[k] = c;
        total += c;
        if (c > cls[best]!) best = k;
      }
      const pct = total > 0 ? Math.round((cls[best]! / total) * 100) : 0;
      return `Byte class: ${BYTE_CLASS_NAMES[best]} (${pct}%) — ${map.windowSize}-byte windows${scanState}`;
    }
    const value = this.mode === 'entropy-max' ? (map.max[bin] ?? 0) : (map.mean[bin] ?? 0);
    const kind = this.mode === 'entropy-max' ? 'Max entropy' : 'Mean entropy';
    return `${kind} ${value.toFixed(3)} bits/byte — ${entropyLabel(value)} (${map.windowSize}-byte windows${scanState})`;
  }
}
