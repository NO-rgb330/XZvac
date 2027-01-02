/** Firmware map page: entropy heat strip plus container / binary region layout. */
import type { ByteSource } from '../../hex/source';
import { formatBytes } from '../../shell/format';
import { hex } from '../../hex/formats/core';
import { listContainer, type ContainerEntry } from '../../hex/containers';
import { inspectBinary, type BinaryReport } from '../../hex/formats';

export interface ToolkitMapHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  jumpTo(offset: number, length?: number): void;
}

export interface ToolkitMapPage {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
}

interface MapRegion {
  name: string;
  kind: string;
  offset: number;
  size: number;
  details: string;
  source: 'container' | 'binary';
}

const HTML = `
<div class="tk-map">
  <div class="hx-tools-row">
    <button id="tk-map-refresh" class="hx-btn hx-primary" type="button">Refresh map</button>
    <span id="tk-map-status" class="hx-meta" role="status"></span>
  </div>
  <div id="tk-map-summary" class="hx-info-grid"></div>
  <canvas id="tk-map-canvas" class="tk-map-canvas" width="960" height="96" aria-label="Firmware entropy and region map"></canvas>
  <div class="tk-map-legend">
    <span><i class="tk-map-swatch tk-map-heat"></i>entropy (low to high)</span>
    <span><i class="tk-map-swatch" style="background:#3a6db8"></i>section/segment</span>
    <span><i class="tk-map-swatch" style="background:#7ec699"></i>file/container entry</span>
    <span><i class="tk-map-swatch" style="background:#e5c07b"></i>partition/resource</span>
    <span><i class="tk-map-swatch" style="background:#c678dd"></i>node/certificate</span>
  </div>
  <div id="tk-map-regions" class="tk-map-regions"></div>
</div>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function regionColour(kind: string): string {
  if (kind.includes('partition') || kind.includes('resource') || kind.includes('gpt') || kind.includes('mbr')) return '#e5c07b';
  if (kind.includes('node') || kind.includes('certificate') || kind.includes('volume')) return '#c678dd';
  if (kind.includes('file') || kind.includes('region')) return '#7ec699';
  return '#3a6db8';
}

function entropyOf(bytes: Uint8Array): number {
  if (!bytes.length) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) counts[bytes[i]!]!++;
  let h = 0;
  for (const c of counts) {
    if (!c) continue;
    const p = c / bytes.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function heatColour(h: number): string {
  const t = Math.max(0, Math.min(1, h / 8));
  if (t < 0.33) return `rgb(${Math.round(20 + t * 80)},${Math.round(40 + t * 140)},${Math.round(110 + t * 80)})`;
  if (t < 0.66) return `rgb(${Math.round(40 + (t - 0.33) * 300)},${Math.round(180 + (t - 0.33) * 120)},${Math.round(140 - (t - 0.33) * 200)})`;
  return `rgb(${Math.round(220 + (t - 0.66) * 100)},${Math.round(160 - (t - 0.66) * 320)},${Math.round(60 + (t - 0.66) * 40)})`;
}

export function createToolkitMap(host: ToolkitMapHost): ToolkitMapPage {
  let seq = 0;
  host.root.innerHTML = HTML;
  const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
  const statusEl = q('tk-map-status');
  const summaryEl = q('tk-map-summary');
  const canvas = q<HTMLCanvasElement>('tk-map-canvas');
  const regionsEl = q('tk-map-regions');
  let regions: MapRegion[] = [];
  let fileLength = 0;
  let entropy: number[] = [];

  const draw = (): void => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#080808';
    ctx.fillRect(0, 0, w, h);
    const n = Math.max(1, entropy.length);
    const bw = w / n;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = heatColour(entropy[i] ?? 0);
      ctx.fillRect(Math.floor(i * bw), 0, Math.ceil(bw), h - 26);
    }
    if (fileLength > 0) {
      // Bottom band: non-overlapping region layout, sorted by offset.
      const sorted = [...regions].sort((a, b) => a.offset - b.offset || b.size - a.size).slice(0, 300);
      for (const r of sorted) {
        const x = Math.max(0, Math.min(w, (r.offset / fileLength) * w));
        const rw = Math.max(1, Math.min(w - x, (Math.max(1, r.size) / fileLength) * w));
        ctx.fillStyle = regionColour(r.kind);
        ctx.fillRect(Math.floor(x), h - 22, Math.ceil(rw), 18);
      }
    }
    ctx.strokeStyle = '#2a2a2a';
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    ctx.fillStyle = '#9a9a9a';
    ctx.font = '11px monospace';
    ctx.fillText(`0x0`, 4, h - 4);
    ctx.fillText(`0x${Math.max(0, fileLength - 1).toString(16).toUpperCase()}`, w - 90, h - 4);
  };

  const renderRegions = (): void => {
    regionsEl.replaceChildren();
    if (!regions.length) {
      regionsEl.append(el('div', 'hx-meta', 'No container or structured-format regions were found. The heat strip still shows entropy across the file.'));
      return;
    }
    const head = el('div', 'hx-meta', `${regions.length} region(s), sorted by offset. Click a row to jump to it (opens Hex for XZvac files).`);
    regionsEl.append(head);
    const sorted = [...regions].sort((a, b) => a.offset - b.offset || b.size - a.size).slice(0, 400);
    for (const r of sorted) {
      const btn = el('button', 'tk-map-row');
      btn.type = 'button';
      const sw = el('span', 'tk-map-dot');
      sw.style.background = regionColour(r.kind);
      const name = el('strong', undefined, r.name);
      const meta = el('span', 'hx-meta', ` [${r.kind}] offset ${hex(r.offset)} size ${formatBytes(r.size)}${r.details ? ` - ${r.details}` : ''}`);
      btn.append(sw, name, meta);
      btn.title = `Jump to ${hex(r.offset)} (${r.size} bytes)`;
      btn.addEventListener('click', () => host.jumpTo(r.offset, r.size));
      regionsEl.append(btn);
    }
  };

  const load = async (): Promise<void> => {
    const my = ++seq;
    const f = host.getFile();
    regions = [];
    entropy = [];
    fileLength = 0;
    summaryEl.replaceChildren();
    if (!f || f.length === 0) {
      statusEl.textContent = f ? 'The file is empty.' : 'Open a file first.';
      draw();
      renderRegions();
      return;
    }
    statusEl.textContent = 'Building firmware map...';
    fileLength = f.length;
    const buckets = 64;
    const entropyVals: number[] = [];
    try {
      const per = f.length / buckets;
      const sample = Math.max(64, Math.min(8192, Math.floor(per)));
      for (let b = 0; b < buckets; b++) {
        if (my !== seq) return;
        const start = Math.floor(b * per);
        const end = Math.min(f.length, start + Math.min(sample, Math.max(1, Math.floor(per))));
        try {
          const bytes = await f.source.read(start, end);
          entropyVals.push(entropyOf(bytes));
        } catch {
          entropyVals.push(0);
        }
      }
      if (my !== seq) return;
      entropy = entropyVals;
      let listing: Awaited<ReturnType<typeof listContainer>>;
      let report: BinaryReport | undefined;
      try {
        listing = await listContainer(f.source);
      } catch {
        listing = undefined;
      }
      if (my !== seq) return;
      try {
        report = await inspectBinary(f.source);
      } catch {
        report = undefined;
      }
      if (my !== seq) return;
      if (listing && listing.kind !== 'error') {
        for (const e of listing.entries as ContainerEntry[]) {
          if (!Number.isFinite(e.offset) || !Number.isFinite(e.size) || e.size <= 0) continue;
          if (e.offset < 0 || e.offset >= f.length) continue;
          regions.push({ name: e.path, kind: e.kind, offset: e.offset, size: Math.min(e.size, f.length - e.offset), details: e.details ?? '', source: 'container' });
        }
      }
      if (report) {
        for (const s of report.sections) {
          if (s.size <= 0 || s.offset < 0 || s.offset >= f.length) continue;
          regions.push({ name: s.name, kind: s.kind, offset: s.offset, size: Math.min(s.size, f.length - s.offset), details: s.details ?? '', source: 'binary' });
        }
      }
      const avg = entropy.length ? entropy.reduce((a, b) => a + b, 0) / entropy.length : 0;
      const max = entropy.length ? Math.max(...entropy) : 0;
      const fields: Array<[string, string]> = [
        ['File', f.name],
        ['Size', formatBytes(f.length)],
        ['Entropy mean / max', `${avg.toFixed(2)} / ${max.toFixed(2)} bits/byte`],
        ['Map buckets', String(entropy.length)],
        ['Regions', String(regions.length)],
        ['Container', listing && listing.kind !== 'error' ? `${listing.label} (${listing.entries.length} entries)` : 'none'],
        ['Binary report', report ? `${report.title} (${report.sections.length} sections)` : 'none'],
      ];
      for (const [k, v] of fields) {
        const row = el('div', 'hx-info-field');
        row.append(el('span', 'hx-info-k', k), el('span', 'hx-info-v', v));
        summaryEl.append(row);
      }
      draw();
      renderRegions();
      statusEl.textContent = `Map ready: ${regions.length} region(s), entropy ${avg.toFixed(2)} bits/byte average.`;
    } catch (e) {
      if (my !== seq) return;
      statusEl.textContent = `Map failed: ${(e as Error)?.message ?? String(e)}`;
    }
  };

  q('tk-map-refresh').addEventListener('click', () => void load());
  canvas.addEventListener('click', (e) => {
    if (fileLength <= 0) return;
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const offset = Math.min(fileLength - 1, Math.floor(ratio * fileLength));
    host.jumpTo(offset);
  });

  return {
    onShow() {
      void load();
    },
    onFileChanged() {
      seq++;
      regions = [];
      entropy = [];
      fileLength = 0;
      summaryEl.replaceChildren();
      statusEl.textContent = '';
      draw();
      renderRegions();
    },
    shutdown() {
      seq++;
    },
  };
}
