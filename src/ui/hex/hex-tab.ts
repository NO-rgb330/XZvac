/**
 * Hex Analyser tab (milestone 1): read-only virtualised grid, file picker,
 * opening from the computer in place, go-to offset, SHA-256 worker and large-file
 * scrolling. Files are never loaded whole into memory.
 */
import * as Comlink from 'comlink';
import type { CoreApi, TabFileEntry } from '../../shell/protocol';
import { formatBytes } from '../../shell/format';
import type { ToolController } from '../tool';
import { uploadsEnabled } from '../upload-gate';
import { BlobSource, PagedSource, type ByteSource } from '../../hex/source';
import { clampOffset, parseOffset } from '../../hex/offset';
import { formatOffset, offsetDigits } from '../../hex/view';
import type { HexWorkerApi } from '../../hex/worker-api';
import { HexGrid } from './grid';
import './hex.css';

const HTML = `
<div class="hx-wrap">
  <div class="hx-toolbar">
    <button id="hx-open" class="hx-btn" type="button" title="Open a file already in XZvac">Open</button>
    <button id="hx-from-pc" class="hx-btn" type="button" title="Open a file from your computer in place">From PC</button>
    <input id="hx-file-input" type="file" hidden>
    <span id="hx-file" class="hx-file">No file open</span>
    <span id="hx-size" class="hx-meta"></span>
    <span id="hx-sha" class="hx-meta hx-sha" title="SHA-256">SHA-256: --</span>
    <span class="spacer"></span>
    <label class="hx-field" for="hx-bpr">Bytes/row</label>
    <select id="hx-bpr" class="hx-select" aria-label="Bytes per row"><option value="8">8</option><option value="16" selected>16</option><option value="32">32</option></select>
    <span class="hx-badge" title="Files open read-only">Read-only</span>
  </div>
  <div class="hx-bar">
    <label class="hx-field" for="hx-goto">Go to</label>
    <input id="hx-goto" class="hx-goto" type="text" spellcheck="false" autocomplete="off" placeholder="0x400, 64K, +32, end-16" aria-label="Go to offset">
    <button id="hx-go-btn" class="hx-btn hx-primary" type="button">Go</button>
    <span id="hx-cursor" class="hx-meta">Offset --</span>
    <span id="hx-selection" class="hx-meta">Selection: none</span>
    <span id="hx-msg" class="hx-msg" role="status"></span>
  </div>
  <div class="hx-body">
    <div id="hx-grid"></div>
    <div id="hx-empty" class="hx-empty">Open any file with 'hex &lt;file&gt;', the Open button, or drop a file here.</div>
  </div>
  <div id="hx-picker" class="hx-picker" hidden role="dialog" aria-modal="true" aria-label="Open a file from XZvac">
    <div class="hx-picker-box">
      <div class="hx-picker-head"><strong>Open a file from XZvac</strong><span id="hx-picker-count" class="hx-meta"></span><span class="spacer"></span><button id="hx-picker-close" class="hx-btn" type="button" aria-label="Close file picker">x</button></div>
      <input id="hx-picker-filter" class="hx-goto hx-picker-filter" type="search" placeholder="Filter files..." aria-label="Filter files" spellcheck="false" autocomplete="off">
      <div id="hx-picker-list" class="hx-picker-list" role="listbox" aria-label="Files in XZvac"></div>
    </div>
  </div>
</div>`;

export class HexTab implements ToolController {
  readonly kind = 'hex' as const;
  readonly title = 'Hex Analyser';

  private readonly panel = document.getElementById('tab-hex') as HTMLElement;
  private readonly gridHost: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly fileEl: HTMLElement;
  private readonly sizeEl: HTMLElement;
  private readonly shaEl: HTMLElement;
  private readonly bprSel: HTMLSelectElement;
  private readonly gotoInput: HTMLInputElement;
  private readonly cursorEl: HTMLElement;
  private readonly msgEl: HTMLElement;
  private readonly pickerEl: HTMLElement;
  private readonly pickerListEl: HTMLElement;
  private readonly pickerFilterEl: HTMLInputElement;
  private readonly pickerCountEl: HTMLElement;
  private readonly pickerCloseBtn: HTMLButtonElement;
  private readonly fileInput: HTMLInputElement;
  private readonly grid: HexGrid;

  private source: ByteSource | undefined;
  private paged: PagedSource | undefined;
  private blob: Blob | undefined;
  private path: string | undefined;
  private fileLength = 0;
  private openSeq = 0;
  private fileSeq = 0;
  private hashJobId = 0;
  private activeHashJob = 0;
  private worker: Worker | undefined;
  private workerApi: Comlink.Remote<HexWorkerApi> | undefined;
  private pickerOpen = false;
  private pickerSeq = 0;
  private files: TabFileEntry[] = [];
  private shutdownFlag = false;

  constructor(private readonly core: CoreApi) {
    this.panel.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => this.panel.querySelector('#' + id) as T;
    this.gridHost = q('hx-grid');
    this.emptyEl = q('hx-empty');
    this.fileEl = q('hx-file');
    this.sizeEl = q('hx-size');
    this.shaEl = q('hx-sha');
    this.bprSel = q<HTMLSelectElement>('hx-bpr');
    this.gotoInput = q<HTMLInputElement>('hx-goto');
    this.cursorEl = q('hx-cursor');
    this.msgEl = q('hx-msg');
    this.pickerEl = q('hx-picker');
    this.pickerListEl = q('hx-picker-list');
    this.pickerFilterEl = q<HTMLInputElement>('hx-picker-filter');
    this.pickerCountEl = q('hx-picker-count');
    this.pickerCloseBtn = q<HTMLButtonElement>('hx-picker-close');
    const fileInput = q<HTMLInputElement>('hx-file-input');
    this.fileInput = fileInput;

    this.grid = new HexGrid(this.gridHost, {
      onCursor: (offset) => this.updateCursor(offset),
      onError: (message) => this.msg(`Could not read bytes: ${message}`, true),
    });

    q<HTMLButtonElement>('hx-open').addEventListener('click', () => {
      if (this.pickerOpen) this.closePicker();
      else void this.openPicker();
    });
    q<HTMLButtonElement>('hx-from-pc').addEventListener('click', () => {
      if (!uploadsEnabled()) {
        this.msg("File uploads are off. Type 'fileupload true' to open files from your computer.", true);
        return;
      }
      this.fileInput.click();
    });
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) this.openExternal(file);
    });
    q<HTMLButtonElement>('hx-go-btn').addEventListener('click', () => this.goToInput());
    this.gotoInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.goToInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.gotoInput.blur();
        this.grid.focus();
      }
    });
    this.bprSel.addEventListener('change', () => {
      const value = Number(this.bprSel.value);
      if ([8, 16, 32].includes(value)) this.grid.setBytesPerRow(value);
    });
    this.pickerCloseBtn.addEventListener('click', () => {
      this.closePicker();
      this.grid.focus();
    });
    this.pickerEl.addEventListener('click', (e) => {
      if (e.target === this.pickerEl) {
        this.closePicker();
        this.grid.focus();
      }
    });
    this.pickerFilterEl.addEventListener('input', () => this.renderPicker());
    this.pickerListEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('.hx-pick-item') as HTMLButtonElement | null;
      if (!btn?.dataset.path) return;
      const path = btn.dataset.path;
      this.closePicker();
      void this.openPath(path);
    });
    this.panel.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        this.gotoInput.focus();
        this.gotoInput.select();
        return;
      }
      if (e.key === 'Escape' && this.pickerOpen) {
        e.preventDefault();
        this.closePicker();
        this.grid.focus();
      }
    });
    // The hexagonal tab owns file drops so a dropped file opens in place (not imported).
    this.panel.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = uploadsEnabled() ? 'copy' : 'none';
    });
    this.panel.addEventListener('drop', (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      if (!uploadsEnabled()) {
        this.msg("File uploads are off. Type 'fileupload true' to open files from your computer.", true);
        return;
      }
      const file = e.dataTransfer.files[0];
      if (file) this.openExternal(file);
    });
  }

  // ------------------------------------------------------------------ ToolController

  onShow(): void {
    this.shutdownFlag = false;
    this.grid.refreshLayout();
    this.grid.focus();
  }

  onHide(): void {
    /* nothing to pause */
  }

  requestClose(): boolean {
    return true;
  }

  focus(): void {
    this.grid.focus();
  }

  shutdown(): void {
    this.shutdownFlag = true;
    this.openSeq++;
    this.fileSeq++;
    this.cancelHash();
    this.workerApi = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.blob = undefined;
    this.paged?.invalidate();
    this.paged = undefined;
    this.source = undefined;
    this.path = undefined;
    this.fileLength = 0;
    this.files = [];
    this.closePicker();
    this.grid.setSource(undefined);
    this.fileEl.textContent = 'No file open';
    this.fileEl.title = '';
    this.sizeEl.textContent = '';
    this.shaEl.textContent = 'SHA-256: --';
    this.shaEl.title = 'SHA-256';
    this.cursorEl.textContent = 'Offset --';
    this.msgEl.textContent = '';
    this.msgEl.classList.remove('err');
    this.emptyEl.hidden = false;
    this.emptyEl.textContent = "Open any file with 'hex <file>', the Open button, or drop a file here.";
  }

  // ------------------------------------------------------------------ opening files

  /** Open a virtual path (used by `hex <file>`, the IDE button and the picker). */
  async openPath(path: string, offset?: number): Promise<void> {
    const seq = ++this.openSeq;
    this.msg(`Opening ${path.slice(path.lastIndexOf('/') + 1)}...`);
    try {
      const res = await this.core.tabOpenBinary(path);
      if (seq !== this.openSeq || this.shutdownFlag) return;
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.loadBlob(res.blob, res.name, res.mime, res.path, offset);
    } catch (e) {
      if (seq !== this.openSeq || this.shutdownFlag) return;
      this.msg(`The file could not be opened: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private openExternal(file: File): void {
    this.openSeq++;
    const mime = file.type || 'application/octet-stream';
    this.loadBlob(file, file.name, mime, undefined, undefined);
  }

  private loadBlob(blob: Blob, name: string, mime: string, path: string | undefined, offset: number | undefined): void {
    void mime;
    this.shutdownFlag = false;
    const seq = ++this.fileSeq;
    this.cancelHash();
    this.blob = blob;
    this.path = path;
    this.fileLength = blob.size;
    const source = new BlobSource(blob);
    const paged = new PagedSource(source);
    this.source = source;
    this.paged = paged;
    const bpr = Number(this.bprSel.value) || 16;
    const initial = offset === undefined ? 0 : clampOffset(offset, blob.size);
    this.grid.setSource(paged, bpr, initial);
    this.fileEl.textContent = name;
    this.fileEl.title = path ?? name;
    this.sizeEl.textContent = formatBytes(blob.size);
    this.shaEl.textContent = 'SHA-256: ...';
    this.shaEl.title = 'SHA-256';
    this.emptyEl.hidden = blob.size > 0;
    this.emptyEl.textContent = blob.size > 0 ? '' : 'This file is empty (0 bytes).';
    this.closePicker();
    this.updateCursor(this.grid.cursorOffset);
    this.msg(`Opened ${name} (${formatBytes(blob.size)}).`);
    this.grid.focus();
    // Let the first rows paint and the main thread go idle before the hash worker reads.
    const start = (): void => {
      if (seq === this.fileSeq && !this.shutdownFlag) this.startHash(blob, seq);
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(start, { timeout: 1000 });
    } else {
      window.setTimeout(start, 150);
    }
  }

  // ------------------------------------------------------------------ go to / cursor

  private goToInput(): void {
    if (!this.source) {
      this.msg('Open a file first.', true);
      return;
    }
    const raw = this.gotoInput.value.trim();
    if (!raw) {
      this.msg('Type an offset first, for example 0x400, 64K, +32 or end-16.', true);
      return;
    }
    const parsed = parseOffset(raw, { length: this.fileLength, current: this.grid.cursorOffset });
    if (parsed === undefined) {
      this.msg(`'${raw}' is not an offset. Try 0x400, 1024, 64K, +32, -16 or end-512.`, true);
      return;
    }
    this.grid.goToOffset(clampOffset(parsed, this.fileLength));
    this.msg('');
    this.grid.focus();
  }

  private updateCursor(offset: number): void {
    if (this.fileLength <= 0 && !this.source) {
      this.cursorEl.textContent = 'Offset --';
      return;
    }
    const digits = offsetDigits(this.fileLength);
    this.cursorEl.textContent = `Offset 0x${formatOffset(offset, digits)} (${offset})`;
  }

  // ------------------------------------------------------------------ SHA-256 worker

  private ensureWorker(): Comlink.Remote<HexWorkerApi> | undefined {
    if (this.workerApi) return this.workerApi;
    try {
      const worker = new Worker(new URL('../../workers/hex.worker.ts', import.meta.url), {
        type: 'module',
        name: 'xzvac-hex',
      });
      worker.addEventListener('error', (e) => {
        if (this.worker !== worker) return;
        this.worker = undefined;
        this.workerApi = undefined;
        this.activeHashJob = 0;
        this.shaEl.textContent = 'SHA-256: unavailable';
        this.msg(`The Hex worker stopped: ${e.message || 'unknown error'}`, true);
      });
      this.worker = worker;
      this.workerApi = Comlink.wrap<HexWorkerApi>(worker);
      return this.workerApi;
    } catch (e) {
      this.msg(`The Hex worker could not start: ${(e as Error)?.message ?? String(e)}`, true);
      return undefined;
    }
  }

  private cancelHash(): void {
    if (this.activeHashJob && this.workerApi) {
      void this.workerApi.cancel(this.activeHashJob).catch(() => undefined);
    }
    this.activeHashJob = 0;
    this.shaEl.textContent = 'SHA-256: ...';
  }

  private startHash(blob: Blob, seq: number): void {
    const api = this.ensureWorker();
    if (!api) {
      this.shaEl.textContent = 'SHA-256: unavailable';
      return;
    }
    const jobId = ++this.hashJobId;
    this.activeHashJob = jobId;
    const progress = Comlink.proxy((done: number, total: number) => {
      if (seq !== this.fileSeq || jobId !== this.activeHashJob) return;
      const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 100;
      this.shaEl.textContent = `SHA-256: ${pct}%`;
    });
    api.hash(blob, jobId, progress).then(
      (hex) => {
        if (seq !== this.fileSeq || jobId !== this.activeHashJob) return;
        this.activeHashJob = 0;
        this.shaEl.textContent = hex ? `SHA-256: ${hex}` : 'SHA-256: cancelled';
        this.shaEl.title = hex ? `SHA-256 ${hex}` : 'SHA-256';
      },
      (error: unknown) => {
        if (seq !== this.fileSeq || jobId !== this.activeHashJob) return;
        this.activeHashJob = 0;
        this.shaEl.textContent = 'SHA-256: unavailable';
        this.msg(`SHA-256 could not be computed: ${(error as Error)?.message ?? String(error)}`, true);
      },
    );
  }

  // ------------------------------------------------------------------ file picker

  private async openPicker(): Promise<void> {
    this.pickerOpen = true;
    this.pickerEl.hidden = false;
    this.pickerListEl.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'hx-empty';
    loading.textContent = 'Loading files...';
    this.pickerListEl.append(loading);
    this.pickerCountEl.textContent = '';
    const seq = ++this.pickerSeq;
    try {
      const files = await this.core.tabListFiles();
      if (seq !== this.pickerSeq || !this.pickerOpen) return;
      this.files = files;
      this.renderPicker();
      this.pickerFilterEl.focus();
    } catch (e) {
      if (seq !== this.pickerSeq || !this.pickerOpen) return;
      this.pickerListEl.replaceChildren();
      const err = document.createElement('div');
      err.className = 'hx-empty hx-err';
      err.textContent = `Could not list files: ${(e as Error)?.message ?? String(e)}`;
      this.pickerListEl.append(err);
    }
  }

  private closePicker(): void {
    this.pickerOpen = false;
    this.pickerSeq++;
    this.pickerEl.hidden = true;
    this.pickerFilterEl.value = '';
  }

  private renderPicker(): void {
    const filter = this.pickerFilterEl.value.trim().toLowerCase();
    const shown = filter ? this.files.filter((f) => f.path.toLowerCase().includes(filter) || f.name.toLowerCase().includes(filter)) : this.files;
    this.pickerCountEl.textContent = `${shown.length} / ${this.files.length}`;
    this.pickerListEl.replaceChildren();
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'hx-empty';
      empty.textContent = this.files.length ? 'No files match that filter.' : 'There are no files in XZvac yet. Import one or open From PC.';
      this.pickerListEl.append(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const f of shown) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-pick-item';
      btn.dataset.path = f.path;
      btn.setAttribute('role', 'option');
      const name = document.createElement('span');
      name.className = 'hx-pick-name';
      name.textContent = f.name;
      const sub = document.createElement('small');
      sub.textContent = `${formatBytes(f.size)}  ${f.path.replace(/^\/home\/user\/?/, '') || f.name}`;
      btn.append(name, sub);
      frag.append(btn);
    }
    this.pickerListEl.append(frag);
  }

  // ------------------------------------------------------------------ status

  private msg(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
  }

  // Referenced so future view state / drafts can key by the full virtual path.
  get currentPath(): string | undefined {
    return this.path;
  }

  get currentBlob(): Blob | undefined {
    return this.blob;
  }
}
