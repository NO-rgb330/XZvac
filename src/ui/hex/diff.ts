/**
 * Lazy Binary Diff tab UI (milestone 8). Compare the open file (A) with a
 * second file from XZvac or the PC (B) in same-offset or aligned mode, with
 * side-by-side virtualised rows, synced scrolling, change list, minimap and
 * JSON/text exports. The worker is created on the first Compare.
 */
import * as Comlink from 'comlink';
import { formatBytes } from '../../shell/format';
import type { TabFileEntry } from '../../shell/protocol';
import type { ByteSource } from '../../hex/source';
import { BlobSource } from '../../hex/source';
import { PagedSource } from '../../hex/paged-source';
import {
  buildDiffView,
  diffChangeLabel,
  diffRowAt,
  diffToHtml,
  diffToJson,
  diffToText,
  findingsForChange,
  DIFF_BYTES_PER_ROW,
  type DiffHtmlPreview,
  type DiffMode,
  type DiffResult,
  type DiffView,
  type DiffWorkerApi,
} from '../../hex/diff';
import { addressOf, detectAddressMap, formatAddress, type AddressMap } from '../../hex/address';
import { detectDisasmArch, diffInstructions, instructionToken, type DisasmArch, type DisasmWorkerApi } from '../../hex/disasm';
import type { Finding } from '../../hex/signatures/types';
import { applyPatchToBytes, buildPatchFromDiff } from '../../hex/diff-patch';
import { formatPatch, parsePatch } from '../../hex/patch';

export interface DiffHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource; blob: Blob; path?: string } | undefined;
  listFiles(): Promise<TabFileEntry[]>;
  openBinary(path: string): Promise<{ ok: true; name: string; path: string; blob: Blob } | { ok: false; error: string }>;
  getAddressMap(): AddressMap | undefined;
  getFindings(): Finding[];
  msg(text: string, err?: boolean): void;
  /** Save the patched result as a new XZvac file (falls back to a download when absent). */
  saveBinaryAs?(name: string, blob: Blob): Promise<{ ok: boolean; path?: string; error?: string }>;
}

export interface HexDiff {
  onFileChanged(): void;
  onShow(): void;
  shutdown(): void;
}

const ROW_H = 20;

const HTML = `
<div class="hx-diff">
  <div class="hx-tools-row">
    <span class="hx-meta hx-diff-a">A: <strong id="hx-diff-a-label"></strong></span>
    <label class="hx-field" for="hx-diff-file">B</label>
    <select id="hx-diff-file" class="hx-select" aria-label="File B from XZvac"></select>
    <button id="hx-diff-refresh" class="hx-btn" type="button" title="Reload the file list">Refresh</button>
    <input id="hx-diff-pc" type="file" hidden>
    <button id="hx-diff-from-pc" class="hx-btn" type="button">From PC</button>
    <label class="hx-field" for="hx-diff-mode">Mode</label>
    <select id="hx-diff-mode" class="hx-select" aria-label="Diff mode">
      <option value="aligned">Aligned (inserts/deletes)</option>
      <option value="same">Same offsets</option>
    </select>
    <button id="hx-diff-run" class="hx-btn hx-primary" type="button">Compare</button>
    <button id="hx-diff-export-json" class="hx-btn" type="button" disabled>Export JSON</button>
    <button id="hx-diff-export-text" class="hx-btn" type="button" disabled>Export text</button>
    <button id="hx-diff-export-html" class="hx-btn" type="button" disabled title="Download a standalone HTML report">Export HTML report</button>
    <button id="hx-diff-export-patch" class="hx-btn" type="button" disabled title="Download a binary patch that turns A into B">Export patch</button>
    <input id="hx-diff-patch-file" type="file" accept=".json,application/json" hidden>
    <button id="hx-diff-apply-patch" class="hx-btn" type="button" disabled title="Apply a saved binary patch to file A after verifying old bytes">Apply patch</button>
    <button id="hx-diff-instr-run" class="hx-btn" type="button" disabled title="Disassemble both files and compare instructions">Compare instructions</button>
    <label class="hx-field" for="hx-diff-instr-aoff">A off</label>
    <input id="hx-diff-instr-aoff" class="hx-goto hx-edit-small" type="text" placeholder="auto" spellcheck="false" autocomplete="off">
    <label class="hx-field" for="hx-diff-instr-boff">B off</label>
    <input id="hx-diff-instr-boff" class="hx-goto hx-edit-small" type="text" placeholder="auto" spellcheck="false" autocomplete="off">
    <label class="hx-field" for="hx-diff-instr-len">Bytes</label>
    <input id="hx-diff-instr-len" class="hx-goto hx-edit-small" type="text" value="16384" spellcheck="false" autocomplete="off">
  </div>
  <div id="hx-diff-b-label" class="hx-meta"></div>
  <div id="hx-diff-status" class="hx-meta hx-tools-status" role="status"></div>
  <div id="hx-diff-stats" class="hx-diff-stats"></div>
  <div class="hx-diff-nav">
    <button id="hx-diff-prev" class="hx-btn" type="button" disabled>Prev</button>
    <span id="hx-diff-pos" class="hx-meta">No diff yet</span>
    <button id="hx-diff-next" class="hx-btn" type="button" disabled>Next</button>
    <canvas id="hx-diff-map" class="hx-diff-map" height="24" aria-label="Diff minimap"></canvas>
  </div>
  <div class="hx-diff-main">
    <div id="hx-diff-list" class="hx-diff-list" aria-label="Changed ranges"></div>
    <div class="hx-diff-panes">
      <div class="hx-diff-col">
        <div id="hx-diff-head-a" class="hx-meta hx-diff-head"></div>
        <div id="hx-diff-pane-a" class="hx-diff-pane" tabindex="0" aria-label="File A rows"></div>
      </div>
      <div class="hx-diff-col">
        <div id="hx-diff-head-b" class="hx-meta hx-diff-head"></div>
        <div id="hx-diff-pane-b" class="hx-diff-pane" tabindex="0" aria-label="File B rows"></div>
      </div>
    </div>
  </div>
  <div id="hx-diff-instr-wrap" class="hx-diff-instr-wrap" hidden>
    <div id="hx-diff-instr-status" class="hx-meta hx-tools-status" role="status"></div>
    <div id="hx-diff-instr-list" class="hx-diff-instr-list"></div>
  </div>
  <div class="hx-meta">Rows are paired; changed rows are highlighted. Both panes scroll together. Prev/Next walks the changed ranges.</div>
</div>`;

type BChoice =
  | { kind: 'pc'; name: string; blob: Blob }
  | { kind: 'vfs'; path: string; name: string };

interface FileSide {
  name: string;
  length: number;
  blob: Blob;
  source: ByteSource;
  path?: string;
}

function hexRow(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i) out += ' ';
    out += bytes[i]!.toString(16).padStart(2, '0').toUpperCase();
  }
  return out;
}

function asciiRow(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }
  return out;
}

function padOffset(n: number): string {
  return n.toString(16).toUpperCase().padStart(8, '0');
}

function padAddress(n: number): string {
  return '0x' + n.toString(16).toUpperCase().padStart(8, '0');
}

function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '_') || 'file';
}

function changeColour(kind: string): string {
  if (kind === 'added') return '#7ec699';
  if (kind === 'removed') return '#e06c75';
  if (kind === 'replaced') return '#c678dd';
  return '#e5c07b';
}

class Diff implements HexDiff {
  private readonly aLabel: HTMLElement;
  private readonly bSel: HTMLSelectElement;
  private readonly pcInput: HTMLInputElement;
  private readonly bLabel: HTMLElement;
  private readonly modeSel: HTMLSelectElement;
  private readonly statusEl: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly posEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly mapCanvas: HTMLCanvasElement;
  private readonly paneA: HTMLElement;
  private readonly paneB: HTMLElement;
  private readonly headA: HTMLElement;
  private readonly headB: HTMLElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly exportJsonBtn: HTMLButtonElement;
  private readonly exportTextBtn: HTMLButtonElement;
  private readonly exportHtmlBtn: HTMLButtonElement;
  private readonly exportPatchBtn: HTMLButtonElement;
  private readonly patchFileInput: HTMLInputElement;
  private readonly applyPatchBtn: HTMLButtonElement;
  private readonly instrRunBtn: HTMLButtonElement;
  private readonly instrWrap: HTMLElement;
  private readonly instrStatus: HTMLElement;
  private readonly instrList: HTMLElement;
  private readonly instrAOff: HTMLInputElement;
  private readonly instrBOff: HTMLInputElement;
  private readonly instrLen: HTMLInputElement;
  private readonly runBtn: HTMLButtonElement;

  private files: TabFileEntry[] = [];
  private bChoice: BChoice | undefined;
  private seq = 0;
  private worker: Worker | undefined;
  private api: Comlink.Remote<DiffWorkerApi> | undefined;
  private disasmWorker: Worker | undefined;
  private disasmApi: Comlink.Remote<DisasmWorkerApi> | undefined;
  private result: DiffResult | undefined;
  private view: DiffView | undefined;
  private aFile: FileSide | undefined;
  private bFile: FileSide | undefined;
  private selected = -1;
  private renderToken = 0;
  private renderQueued = false;
  private syncing = false;

  constructor(private readonly host: DiffHost) {
    host.root.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
    this.aLabel = q('hx-diff-a-label');
    this.bSel = q<HTMLSelectElement>('hx-diff-file');
    this.pcInput = q<HTMLInputElement>('hx-diff-pc');
    this.bLabel = q('hx-diff-b-label');
    this.modeSel = q<HTMLSelectElement>('hx-diff-mode');
    this.statusEl = q('hx-diff-status');
    this.statsEl = q('hx-diff-stats');
    this.posEl = q('hx-diff-pos');
    this.listEl = q('hx-diff-list');
    this.mapCanvas = q<HTMLCanvasElement>('hx-diff-map');
    this.paneA = q('hx-diff-pane-a');
    this.paneB = q('hx-diff-pane-b');
    this.headA = q('hx-diff-head-a');
    this.headB = q('hx-diff-head-b');
    this.prevBtn = q<HTMLButtonElement>('hx-diff-prev');
    this.nextBtn = q<HTMLButtonElement>('hx-diff-next');
    this.exportJsonBtn = q<HTMLButtonElement>('hx-diff-export-json');
    this.exportTextBtn = q<HTMLButtonElement>('hx-diff-export-text');
    this.exportHtmlBtn = q<HTMLButtonElement>('hx-diff-export-html');
    this.exportPatchBtn = q<HTMLButtonElement>('hx-diff-export-patch');
    this.patchFileInput = q<HTMLInputElement>('hx-diff-patch-file');
    this.applyPatchBtn = q<HTMLButtonElement>('hx-diff-apply-patch');
    this.instrRunBtn = q<HTMLButtonElement>('hx-diff-instr-run');
    this.instrWrap = q('hx-diff-instr-wrap');
    this.instrStatus = q('hx-diff-instr-status');
    this.instrList = q('hx-diff-instr-list');
    this.instrAOff = q<HTMLInputElement>('hx-diff-instr-aoff');
    this.instrBOff = q<HTMLInputElement>('hx-diff-instr-boff');
    this.instrLen = q<HTMLInputElement>('hx-diff-instr-len');
    this.runBtn = q<HTMLButtonElement>('hx-diff-run');

    q('hx-diff-refresh').addEventListener('click', () => void this.refreshFileList());
    q('hx-diff-from-pc').addEventListener('click', () => this.pcInput.click());
    this.pcInput.addEventListener('change', () => {
      const file = this.pcInput.files?.[0];
      this.pcInput.value = '';
      if (!file) return;
      this.bChoice = { kind: 'pc', name: file.name, blob: file };
      this.bSel.value = '';
      this.updateLabels();
      this.setStatus(`B is the PC file ${file.name} (${formatBytes(file.size)}). Click Compare.`);
    });
    this.bSel.addEventListener('change', () => {
      const path = this.bSel.value;
      if (!path) {
        if (this.bChoice?.kind === 'vfs') this.bChoice = undefined;
      } else {
        const entry = this.files.find((f) => f.path === path);
        this.bChoice = { kind: 'vfs', path, name: entry?.name ?? path.slice(path.lastIndexOf('/') + 1) };
      }
      this.updateLabels();
    });
    this.modeSel.addEventListener('change', () => {
      const mode: DiffMode = this.modeSel.value === 'same' ? 'same' : 'aligned';
      if (this.result && this.result.mode !== mode && this.bFile) {
        // Re-run automatically with the other mode when a result is visible.
        void this.runCompare();
      }
    });
    this.runBtn.addEventListener('click', () => void this.runCompare());
    this.prevBtn.addEventListener('click', () => this.step(-1));
    this.nextBtn.addEventListener('click', () => this.step(1));
    this.exportJsonBtn.addEventListener('click', () => {
      void this.exportResult('json');
    });
    this.exportTextBtn.addEventListener('click', () => {
      void this.exportResult('text');
    });
    this.exportHtmlBtn.addEventListener('click', () => {
      void this.exportResult('html');
    });
    this.exportPatchBtn.addEventListener('click', () => void this.exportBinaryPatch());
    this.applyPatchBtn.addEventListener('click', () => this.patchFileInput.click());
    this.patchFileInput.addEventListener('change', () => {
      const file = this.patchFileInput.files?.[0];
      this.patchFileInput.value = '';
      if (file) void this.applyBinaryPatch(file);
    });
    this.instrRunBtn.addEventListener('click', () => void this.compareInstructions());
    this.listEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-change]') as HTMLButtonElement | null;
      if (!btn) return;
      this.selectChange(Number(btn.dataset.change), true);
    });
    this.mapCanvas.addEventListener('click', (e) => {
      const r = this.result;
      if (!r || !r.changes.length) return;
      const rect = this.mapCanvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const total = Math.max(r.aSize, r.bSize, 1);
      const at = ratio * total;
      let best = 0;
      let bestDist = Infinity;
      r.changes.forEach((c, i) => {
        const d = Math.min(Math.abs(c.startA - at), Math.abs(c.startB - at));
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      this.selectChange(best, true);
    });
    const onScroll = (source: HTMLElement, other: HTMLElement): void => {
      if (this.syncing) return;
      this.syncing = true;
      other.scrollTop = source.scrollTop;
      this.syncing = false;
      this.scheduleRender();
    };
    this.paneA.addEventListener('scroll', () => onScroll(this.paneA, this.paneB));
    this.paneB.addEventListener('scroll', () => onScroll(this.paneB, this.paneA));
    this.updateLabels();
    this.drawMap();
  }

  private setStatus(text: string, err = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('err', err);
  }

  private ensureWorker(): Comlink.Remote<DiffWorkerApi> {
    if (this.api) return this.api;
    const w = new Worker(new URL('../../workers/diff.worker.ts', import.meta.url), { type: 'module' });
    this.worker = w;
    w.addEventListener('error', (e) => {
      this.api = undefined;
      this.worker = undefined;
      this.setStatus(`The diff worker stopped: ${e.message || 'unknown error'}`, true);
    });
    this.api = Comlink.wrap<DiffWorkerApi>(w);
    return this.api;
  }

  onFileChanged(): void {
    this.seq++;
    this.result = undefined;
    this.view = undefined;
    this.aFile = undefined;
    this.bFile = undefined;
    this.selected = -1;
    this.listEl.replaceChildren();
    this.statsEl.textContent = '';
    this.posEl.textContent = 'No diff yet';
    this.paneA.replaceChildren();
    this.paneB.replaceChildren();
    this.headA.textContent = '';
    this.headB.textContent = '';
    this.exportJsonBtn.disabled = true;
    this.exportTextBtn.disabled = true;
    this.exportHtmlBtn.disabled = true;
    this.exportPatchBtn.disabled = true;
    this.applyPatchBtn.disabled = true;
    this.instrRunBtn.disabled = true;
    this.instrWrap.hidden = true;
    this.instrStatus.textContent = '';
    this.instrList.replaceChildren();
    this.prevBtn.disabled = true;
    this.nextBtn.disabled = true;
    this.drawMap();
    this.updateLabels();
    this.setStatus('');
  }

  onShow(): void {
    this.updateLabels();
    if (!this.host.getFile()) {
      this.setStatus('Open a file in the Hex Analyser first.', true);
    }
    void this.refreshFileList();
  }

  private updateLabels(): void {
    const a = this.host.getFile();
    const choice = this.bChoice;
    this.aLabel.textContent = a ? `${a.name} (${formatBytes(a.length)})` : 'no file open';
    if (choice?.kind === 'pc') {
      this.bLabel.textContent = `B: ${choice.name} (PC file, ${formatBytes(choice.blob.size)})`;
    } else if (choice?.kind === 'vfs') {
      const entry = this.files.find((f) => f.path === choice.path);
      this.bLabel.textContent = `B: ${entry?.name ?? choice.name}${entry ? ` (${formatBytes(entry.size)})` : ''} from XZvac`;
    } else {
      this.bLabel.textContent = 'B: choose a file from XZvac or From PC';
    }
  }

  private async refreshFileList(): Promise<void> {
    const seq = ++this.seq;
    const a = this.host.getFile();
    let files: TabFileEntry[];
    try {
      files = await this.host.listFiles();
    } catch (e) {
      if (seq === this.seq) this.setStatus(`Could not list files: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    if (seq !== this.seq) return;
    this.files = files.filter((f) => !(a?.path && f.path === a.path));
    const currentChoice = this.bChoice;
    const keep = currentChoice?.kind === 'vfs' ? currentChoice.path : '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = this.files.length ? 'Choose a file...' : 'No other files in XZvac';
    const opts = [placeholder];
    for (const f of this.files) {
      const opt = document.createElement('option');
      opt.value = f.path;
      opt.textContent = `${f.name} (${formatBytes(f.size)})`;
      opts.push(opt);
    }
    this.bSel.replaceChildren(...opts);
    if (keep && this.files.some((f) => f.path === keep)) {
      this.bSel.value = keep;
    } else if (currentChoice?.kind === 'vfs' && !this.files.some((f) => f.path === currentChoice.path)) {
      this.bChoice = undefined;
    } else if (!currentChoice && this.files.length) {
      // Preselect the first other file for convenience.
      this.bSel.value = this.files[0]!.path;
      this.bChoice = { kind: 'vfs', path: this.files[0]!.path, name: this.files[0]!.name };
    } else if (currentChoice?.kind === 'vfs') {
      this.bSel.value = currentChoice.path;
    }
    this.updateLabels();
  }

  private async runCompare(): Promise<void> {
    const a = this.host.getFile();
    if (!a) {
      this.setStatus('Open a file in the Hex Analyser first.', true);
      return;
    }
    const choice = this.bChoice;
    if (!choice) {
      this.setStatus('Choose a second file (file B) to compare with.', true);
      return;
    }
    const seq = ++this.seq;
    const mode: DiffMode = this.modeSel.value === 'same' ? 'same' : 'aligned';
    this.setStatus(`Comparing ${a.name} with ${choice.name}...`);
    let bBlob: Blob;
    let bName: string;
    let bPath: string | undefined;
    if (choice.kind === 'pc') {
      bBlob = choice.blob;
      bName = choice.name;
    } else {
      try {
        const res = await this.host.openBinary(choice.path);
        if (seq !== this.seq) return;
        if (!res.ok) {
          this.setStatus(`Could not open ${choice.name}: ${res.error}`, true);
          return;
        }
        bBlob = res.blob;
        bName = res.name;
        bPath = res.path;
      } catch (e) {
        if (seq === this.seq) this.setStatus(`Could not open ${choice.name}: ${(e as Error)?.message ?? String(e)}`, true);
        return;
      }
    }
    this.setStatus(`Comparing ${a.name} with ${bName} (${mode === 'aligned' ? 'aligned' : 'same offsets'})...`);
    try {
      const api = this.ensureWorker();
      const res = await api.compare(a.blob, bBlob, mode);
      if (seq !== this.seq) return;
      const aSide: FileSide = { name: a.name, length: a.length, blob: a.blob, source: new PagedSource(a.source), ...(a.path !== undefined ? { path: a.path } : {}) };
      const bSource = new PagedSource(new BlobSource(bBlob));
      const bSide: FileSide = { name: bName, length: bBlob.size, blob: bBlob, source: bSource, ...(bPath !== undefined ? { path: bPath } : {}) };
      this.aFile = aSide;
      this.bFile = bSide;
      this.result = res;
      this.view = buildDiffView(res, DIFF_BYTES_PER_ROW);
      this.selected = -1;
      this.renderResult();
      if (res.changes.length) this.selectChange(0, true);
      else {
        this.posEl.textContent = 'No changes';
        this.setStatus('No differences.');
      }
      this.setStatus(
        `Compared ${a.name} with ${bName} (${mode === 'aligned' ? 'aligned' : 'same offsets'}).`,
      );
    } catch (e) {
      if (seq === this.seq) this.setStatus(`Diff failed: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private renderResult(): void {
    const res = this.result;
    const view = this.view;
    if (!res || !view) return;
    const s = res.stats;
    this.statsEl.textContent =
      `${res.mode === 'aligned' ? 'Aligned' : 'Same-offset'} diff: ${s.changes} change${s.changes === 1 ? '' : 's'} — ` +
      `${s.bytesChanged.toLocaleString('en-US')} byte${s.bytesChanged === 1 ? '' : 's'} changed, ` +
      `${s.bytesAdded.toLocaleString('en-US')} added, ${s.bytesRemoved.toLocaleString('en-US')} removed` +
      (s.replaced ? ` (${s.replaced} gap${s.replaced === 1 ? '' : 's'} reported as replaced after a limit)` : '');
    this.headA.textContent = `A: ${this.aFile?.name ?? 'A'} (${formatBytes(res.aSize)})`;
    this.headB.textContent = `B: ${this.bFile?.name ?? 'B'} (${formatBytes(res.bSize)})`;
    this.exportJsonBtn.disabled = false;
    this.exportTextBtn.disabled = false;
    this.exportHtmlBtn.disabled = false;
    this.exportPatchBtn.disabled = false;
    this.applyPatchBtn.disabled = false;
    this.instrRunBtn.disabled = false;
    this.prevBtn.disabled = res.changes.length === 0;
    this.nextBtn.disabled = res.changes.length === 0;

    // Change list.
    const findings = this.host.getFindings();
    const frag = document.createDocumentFragment();
    res.changes.forEach((c, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-diff-change';
      btn.dataset.change = String(i);
      const title = document.createElement('strong');
      title.textContent = `#${i + 1} ${c.kind}`;
      const ranges = document.createElement('span');
      ranges.className = 'hx-meta';
      ranges.textContent = ` A ${padOffset(c.startA)}..${padOffset(c.startA + c.lengthA)} (${c.lengthA} B) → B ${padOffset(c.startB)}..${padOffset(c.startB + c.lengthB)} (${c.lengthB} B)`;
      const inside = findingsForChange(c, findings);
      const insideEl = document.createElement('span');
      insideEl.className = 'hx-meta hx-diff-inside';
      insideEl.textContent = inside.length ? ` inside: ${inside.join(', ')}` : ' no findings';
      btn.title = `${diffChangeLabel(c)}${inside.length ? ` — inside: ${inside.join(', ')}` : ''}`;
      btn.append(title, ranges, insideEl);
      frag.append(btn);
    });
    this.listEl.replaceChildren(frag);

    // Panes.
    const setup = (pane: HTMLElement): HTMLElement => {
      pane.replaceChildren();
      const spacer = document.createElement('div');
      spacer.className = 'hx-diff-spacer';
      spacer.style.height = `${Math.max(1, view.totalRows * ROW_H)}px`;
      const rows = document.createElement('div');
      rows.className = 'hx-diff-rows';
      pane.append(spacer, rows);
      return rows;
    };
    setup(this.paneA);
    setup(this.paneB);
    this.paneA.scrollTop = 0;
    this.paneB.scrollTop = 0;
    this.posEl.textContent = res.changes.length ? `Change 1 / ${res.changes.length}` : 'No changes';
    this.scheduleRender();
  }

  private selectChange(index: number, scroll: boolean): void {
    const res = this.result;
    const view = this.view;
    if (!res || !view || index < 0 || index >= res.changes.length) return;
    this.selected = index;
    this.posEl.textContent = `Change ${index + 1} / ${res.changes.length}`;
    const buttons = this.listEl.querySelectorAll<HTMLButtonElement>('button[data-change]');
    buttons.forEach((b, i) => {
      b.classList.toggle('active', i === index);
      if (i === index) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    if (scroll) {
      const row = view.changeRows[index] ?? 0;
      const top = Math.max(0, row * ROW_H - 2 * ROW_H);
      this.paneA.scrollTop = top;
      this.paneB.scrollTop = top;
      this.scheduleRender();
    }
    this.drawMap();
  }

  private step(delta: number): void {
    const res = this.result;
    if (!res || !res.changes.length) return;
    const n = res.changes.length;
    const next = this.selected < 0 ? (delta > 0 ? 0 : n - 1) : (this.selected + delta + n) % n;
    this.selectChange(next, true);
  }

  private scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    window.requestAnimationFrame(() => {
      this.renderQueued = false;
      void this.renderVisible();
    });
  }

  private async renderVisible(): Promise<void> {
    const view = this.view;
    const aSide = this.aFile;
    const bSide = this.bFile;
    if (!view || !aSide || !bSide) return;
    const token = ++this.renderToken;
    const rowsA = this.paneA.querySelector('.hx-diff-rows') as HTMLElement | null;
    const rowsB = this.paneB.querySelector('.hx-diff-rows') as HTMLElement | null;
    if (!rowsA || !rowsB) return;
    const height = this.paneA.clientHeight || 360;
    const top = Math.max(0, this.paneA.scrollTop);
    const first = Math.max(0, Math.floor(top / ROW_H) - 2);
    const visible = Math.ceil(height / ROW_H) + 6;
    const last = Math.min(view.totalRows, first + visible);
    const items: Array<{ row: number; info: NonNullable<ReturnType<typeof diffRowAt>> }> = [];
    for (let row = first; row < last; row++) {
      const info = diffRowAt(view, row);
      if (info) items.push({ row, info });
    }
    try {
      const data = await Promise.all(
        items.map(async (it) => {
          const a = it.info.aLen ? await aSide.source.read(it.info.aOffset, it.info.aOffset + it.info.aLen) : new Uint8Array(0);
          const b = it.info.bLen ? await bSide.source.read(it.info.bOffset, it.info.bOffset + it.info.bLen) : new Uint8Array(0);
          return { ...it, a, b };
        }),
      );
      if (token !== this.renderToken) return;
      rowsA.style.top = `${first * ROW_H}px`;
      rowsB.style.top = `${first * ROW_H}px`;
      const fragA = document.createDocumentFragment();
      const fragB = document.createDocumentFragment();
      for (const it of data) {
        const changed = it.info.kind === 'change';
        const mkRow = (side: 'a' | 'b', off: number, bytes: Uint8Array): HTMLElement => {
          const row = document.createElement('div');
          row.className = 'hx-diff-row hx-diff-row-' + side + (changed ? ' hx-diff-changed' : '');
          row.dataset.row = String(it.row);
          const o = document.createElement('span');
          o.className = 'hx-diff-o';
          o.textContent = padOffset(off);
          const h = document.createElement('span');
          h.className = 'hx-diff-h';
          h.textContent = hexRow(bytes);
          const c = document.createElement('span');
          c.className = 'hx-diff-c';
          c.textContent = asciiRow(bytes);
          row.append(o, h, c);
          return row;
        };
        fragA.append(mkRow('a', it.info.aOffset, it.a));
        fragB.append(mkRow('b', it.info.bOffset, it.b));
      }
      rowsA.replaceChildren(fragA);
      rowsB.replaceChildren(fragB);
      this.drawMap();
    } catch {
      /* a later scroll/resize render will retry */
    }
  }

  private drawMap(): void {
    const canvas = this.mapCanvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = Math.max(120, Math.floor(canvas.clientWidth || 400));
    const h = 24;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0c0c0c';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#333';
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    const res = this.result;
    const view = this.view;
    if (!res || !view) return;
    const total = Math.max(res.aSize, res.bSize, 1);
    res.changes.forEach((c, i) => {
      const pos = Math.min(total, Math.max(0, c.startA));
      const x = Math.max(0, Math.min(w - 2, Math.floor((pos / total) * w)));
      const span = Math.max(2, Math.round((Math.max(c.lengthA, c.lengthB) / total) * w));
      ctx.fillStyle = changeColour(c.kind);
      ctx.globalAlpha = i === this.selected ? 1 : 0.65;
      ctx.fillRect(x, 3, Math.min(span, w - x), h - 6);
    });
    ctx.globalAlpha = 1;
    if (res.aSize > 0 && view.totalRows > 0) {
      const firstRow = Math.floor(this.paneA.scrollTop / ROW_H);
      const rowsVisible = Math.max(1, Math.ceil((this.paneA.clientHeight || 360) / ROW_H));
      const lastRow = Math.min(view.totalRows - 1, firstRow + rowsVisible);
      const topInfo = diffRowAt(view, Math.max(0, firstRow));
      const botInfo = diffRowAt(view, lastRow);
      const x1 = topInfo ? (Math.min(res.aSize, topInfo.aOffset) / res.aSize) * w : 0;
      const x2 = botInfo ? (Math.min(res.aSize, botInfo.aOffset) / res.aSize) * w : w;
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.55;
      ctx.strokeRect(Math.max(0.5, x1), 1.5, Math.max(2, x2 - x1), h - 3);
      ctx.globalAlpha = 1;
    }
  }

  private async exportBinaryPatch(): Promise<void> {
    const res = this.result;
    const a = this.aFile;
    const b = this.bFile;
    if (!res || !a || !b) {
      this.setStatus('Run a comparison first.', true);
      return;
    }
    try {
      const patch = await buildPatchFromDiff(a.source, b.source, res);
      const name = `${safeName(a.name)}.to.${safeName(b.name)}.hexpatch.json`;
      this.download(name, new Blob([formatPatch(patch)], { type: 'application/json' }));
      this.setStatus(`Exported ${name} (${patch.hunks.length} hunk${patch.hunks.length === 1 ? '' : 's'}, ${res.aSize} -> ${res.bSize} bytes).`);
    } catch (e) {
      this.setStatus(`Could not build the patch: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private async applyBinaryPatch(file: File): Promise<void> {
    const res = this.result;
    const a = this.aFile;
    if (!res || !a) {
      this.setStatus('Run a comparison first so file A is loaded.', true);
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      this.setStatus('That patch file is too large (limit 50 MB).', true);
      return;
    }
    try {
      const parsed = parsePatch(await file.text());
      if (!parsed.ok) {
        this.setStatus(`Patch not applied: ${parsed.error}`, true);
        return;
      }
      const applied = await applyPatchToBytes(a.source, parsed.patch);
      if (!applied.ok) {
        this.setStatus(`Patch not applied: ${applied.error}`, true);
        return;
      }
      const base = safeName(a.name).replace(/\.[^.]+$/, '') || 'file';
      const blob = new Blob([applied.bytes as unknown as BlobPart], { type: 'application/octet-stream' });
      if (this.host.saveBinaryAs) {
        let saved: { ok: boolean; path?: string; error?: string } = { ok: false };
        let usedName = `${base}.patched`;
        for (let n = 0; n < 10; n++) {
          usedName = n === 0 ? `${base}.patched` : `${base}.patched.${n + 1}`;
          saved = await this.host.saveBinaryAs(usedName, blob);
          if (saved.ok) break;
          if (!/already exists|exists/i.test(saved.error ?? '')) break;
        }
        if (!saved.ok) {
          this.setStatus(`Patch verified, but the patched file could not be saved: ${saved.error ?? 'write failed'}.`, true);
          return;
        }
        this.setStatus(`Applied ${parsed.patch.hunks.length} hunk${parsed.patch.hunks.length === 1 ? '' : 's'} from ${file.name} and saved ${saved.path ?? usedName}.`);
      } else {
        const name = `${base}.patched`;
        this.download(name, blob);
        this.setStatus(`Applied ${parsed.patch.hunks.length} hunk${parsed.patch.hunks.length === 1 ? '' : 's'} and downloaded ${name}.`);
      }
    } catch (e) {
      this.setStatus(`Patch not applied: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private async exportResult(kind: 'json' | 'text' | 'html'): Promise<void> {
    const res = this.result;
    const a = this.aFile;
    const b = this.bFile;
    if (!res || !a || !b) {
      this.setStatus('Run a comparison first.', true);
      return;
    }
    const meta = { nameA: a.name, nameB: b.name, findings: this.host.getFindings() };
    const base = `${safeName(a.name)}.vs.${safeName(b.name)}.diff`;
    if (kind === 'json') {
      const name = `${base}.json`;
      this.download(name, new Blob([diffToJson(res, meta)], { type: 'application/json' }));
      this.setStatus(`Exported ${name}.`);
      return;
    }
    if (kind === 'text') {
      const name = `${base}.txt`;
      this.download(name, new Blob([diffToText(res, meta)], { type: 'text/plain' }));
      this.setStatus(`Exported ${name}.`);
      return;
    }
    this.setStatus('Building HTML report...');
    const previews: DiffHtmlPreview[] = [];
    const maxChanges = Math.min(res.changes.length, 200);
    const maxBytes = 64;
    for (let i = 0; i < maxChanges; i++) {
      const c = res.changes[i]!;
      const aLen = Math.min(c.lengthA, maxBytes);
      const bLen = Math.min(c.lengthB, maxBytes);
      try {
        const [aBytes, bBytes] = await Promise.all([
          aLen > 0 ? a.source.read(c.startA, c.startA + aLen) : Promise.resolve(new Uint8Array(0)),
          bLen > 0 ? b.source.read(c.startB, c.startB + bLen) : Promise.resolve(new Uint8Array(0)),
        ]);
        previews.push({ index: i, aBytes, bBytes, aTruncated: c.lengthA > aLen, bTruncated: c.lengthB > bLen });
      } catch {
        /* preview is optional */
      }
    }
    const name = `${base}.html`;
    const html = diffToHtml(res, { ...meta, previews, generatedAt: new Date().toISOString() });
    this.download(name, new Blob([html], { type: 'text/html' }));
    this.setStatus(`Exported ${name} (${previews.length} change preview${previews.length === 1 ? '' : 's'}).`);
  }

  private ensureDisasmWorker(): Comlink.Remote<DisasmWorkerApi> {
    if (this.disasmApi) return this.disasmApi;
    const w = new Worker(new URL('../../workers/disasm.worker.ts', import.meta.url), { type: 'module' });
    this.disasmWorker = w;
    w.addEventListener('error', (e) => {
      this.disasmApi = undefined;
      this.disasmWorker = undefined;
      this.instrStatus.textContent = `The disassembly worker stopped: ${e.message || 'unknown error'}`;
      this.instrStatus.classList.add('err');
    });
    this.disasmApi = Comlink.wrap<DisasmWorkerApi>(w);
    return this.disasmApi;
  }

  private async compareInstructions(): Promise<void> {
    const a = this.aFile;
    const b = this.bFile;
    if (!a || !b) {
      this.setStatus('Run a byte comparison first.', true);
      return;
    }
    this.instrWrap.hidden = false;
    this.instrList.replaceChildren();
    this.instrStatus.classList.remove('err');
    this.instrStatus.textContent = `Disassembling ${a.name} and ${b.name}...`;
    try {
      const parseOff = (raw: string): number | undefined => {
        const t = raw.trim();
        if (!t) return undefined;
        let v: number;
        if (/^0x[0-9a-f]+$/i.test(t)) v = parseInt(t, 16);
        else {
          const m = /^(\d+)\s*(k|m)?$/i.exec(t);
          if (!m) return undefined;
          v = Number(m[1]) * (m[2]?.toLowerCase() === 'm' ? 1024 * 1024 : m[2]?.toLowerCase() === 'k' ? 1024 : 1);
        }
        return Number.isSafeInteger(v) && v >= 0 ? v : undefined;
      };
      const rawLen = parseOff(this.instrLen.value) ?? 16 * 1024;
      if (rawLen < 1 || rawLen > 256 * 1024) {
        this.instrStatus.textContent = 'Bytes must be between 1 and 256K.';
        this.instrStatus.classList.add('err');
        return;
      }
      const manualA = parseOff(this.instrAOff.value);
      const manualB = parseOff(this.instrBOff.value);
      if ((this.instrAOff.value.trim() && manualA === undefined) || (this.instrBOff.value.trim() && manualB === undefined)) {
        this.instrStatus.textContent = 'Offsets must be decimal, 0x hex or end with K/M.';
        this.instrStatus.classList.add('err');
        return;
      }
      const headerA = await a.source.read(0, Math.min(a.length, 4096));
      const headerB = await b.source.read(0, Math.min(b.length, 4096));
      const detA = detectDisasmArch(headerA.subarray(0, Math.min(4096, headerA.length)));
      const detB = detectDisasmArch(headerB.subarray(0, Math.min(4096, headerB.length)));
      const arch: DisasmArch | undefined = detA?.arch ?? detB?.arch;
      if (!arch) {
        this.instrStatus.textContent = 'No ELF, PE or uImage architecture was detected in either file.';
        this.instrStatus.classList.add('err');
        return;
      }
      const mapA = this.host.getAddressMap() ?? (await detectAddressMap(a.source));
      const mapB = await detectAddressMap(b.source);
      const startFor = (map: AddressMap | undefined): number => {
        if (!map || map.source !== 'pe') return 0;
        const text = map.segments.find((s) => s.name === '.text');
        return text?.offset ?? map.segments[0]?.offset ?? 0;
      };
      const startA = manualA !== undefined ? Math.min(manualA, Math.max(0, a.length - 1)) : startFor(mapA);
      const startB = manualB !== undefined ? Math.min(manualB, Math.max(0, b.length - 1)) : startFor(mapB);
      const aLen = Math.max(0, Math.min(a.length - startA, rawLen));
      const bLen = Math.max(0, Math.min(b.length - startB, rawLen));
      if (aLen <= 0 || bLen <= 0) {
        this.instrStatus.textContent = 'There are no code bytes to compare.';
        this.instrStatus.classList.add('err');
        return;
      }
      const [sliceA, sliceB] = await Promise.all([
        a.source.read(startA, startA + aLen),
        b.source.read(startB, startB + bLen),
      ]);
      const api = this.ensureDisasmWorker();
      const [ra, rb] = await Promise.all([
        api.disassemble({ bytes: sliceA, arch, address: addressOf(mapA, startA) ?? startA }),
        api.disassemble({ bytes: sliceB, arch, address: addressOf(mapB, startB) ?? startB }),
      ]);
      const limit = 3000;
      const tokensA = ra.instructions.slice(0, limit).map((ins) => ({
        ...instructionToken(ins),
        offset: startA + ins.offset,
      }));
      const tokensB = rb.instructions.slice(0, limit).map((ins) => ({
        ...instructionToken(ins),
        offset: startB + ins.offset,
      }));
      const diff = diffInstructions(tokensA, tokensB);
      const table = document.createElement('table');
      table.className = 'hx-diff-instr-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const label of ['', `A: ${a.name}`, `B: ${b.name}`]) {
        hr.append(Object.assign(document.createElement('th'), { textContent: label }));
      }
      thead.append(hr);
      const tbody = document.createElement('tbody');
      const frag = document.createDocumentFragment();
      const shown = Math.min(diff.rows.length, 2000);
      for (let i = 0; i < shown; i++) {
        const row = diff.rows[i]!;
        const tr = document.createElement('tr');
        tr.className = `hx-diff-instr-row hx-diff-instr-${row.kind}`;
        const mark = document.createElement('td');
        mark.className = 'hx-diff-instr-mark';
        mark.textContent = row.kind === 'same' ? '=' : row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : '~';
        const mkSide = (tok: typeof row.a): HTMLElement => {
          const td = document.createElement('td');
          if (!tok) {
            td.className = 'hx-diff-instr-empty';
            td.textContent = '—';
            return td;
          }
          const addr = document.createElement('span');
          addr.className = 'hx-diff-instr-addr';
          addr.textContent = formatAddress(tok.address);
          const text = document.createElement('span');
          text.className = 'hx-diff-instr-text';
          text.textContent = tok.text;
          td.append(addr, document.createTextNode('  '), text);
          return td;
        };
        tr.append(mark, mkSide(row.a), mkSide(row.b));
        frag.append(tr);
      }
      tbody.append(frag);
      table.append(thead, tbody);
      this.instrList.append(table);
      const extraA = ra.instructions.length > limit ? ` (first ${limit})` : '';
      const extraB = rb.instructions.length > limit ? ` (first ${limit})` : '';
      const rowNote = diff.rows.length > shown ? ` Showing first ${shown} of ${diff.rows.length} rows.` : '';
      this.instrStatus.textContent =
        `${arch} instruction diff - A ${ra.instructions.length} instructions${extraA}, B ${rb.instructions.length} instructions${extraB} - ` +
        `${diff.same} unchanged, ${diff.changed} changed, ${diff.added} added, ${diff.removed} removed.${rowNote}` +
        (diff.truncated ? ' Edit distance limit reached; rows were aligned by position.' : '');
    } catch (e) {
      this.instrStatus.classList.add('err');
      this.instrStatus.textContent = `Instruction comparison failed: ${(e as Error)?.message ?? String(e)}`;
    }
  }

  private download(name: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  shutdown(): void {
    this.seq++;
    this.renderToken++;
    this.worker?.terminate();
    this.worker = undefined;
    this.api = undefined;
    this.disasmWorker?.terminate();
    this.disasmWorker = undefined;
    this.disasmApi = undefined;
  }
}

export function createDiff(host: DiffHost): HexDiff {
  return new Diff(host);
}
