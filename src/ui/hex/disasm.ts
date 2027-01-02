/**
 * Lazy Disassembly tab UI (milestone 7). Loaded on first open of the Disasm
 * page in the Tools panel; its worker and Capstone WASM are only fetched when
 * a disassembly request runs.
 */
import * as Comlink from 'comlink';
import type { AddressMap } from '../../hex/address';
import { addressOf, formatAddress, offsetOf, segmentForOffset } from '../../hex/address';
import type { ByteSource } from '../../hex/source';
import { readEntryPoint, readSymbolLabels } from '../../hex/symbols';
import { formatOffset, offsetDigits } from '../../hex/view';
import {
  DISASM_ARCHS,
  analyzeCode,
  detectDisasmArch,
  disasmToJson,
  disasmToText,
  guessFunctionLabels,
  isDisasmArch,
  pseudoCode,
  recursiveDisassemble,
  type CodeAnalysis,
  type CodeXref,
  type DisasmArch,
  type DisasmDetection,
  type DisasmInstruction,
  type DisasmWorkerApi,
  type FunctionInfo,
} from '../../hex/disasm';

interface Annotations {
  labels: Record<string, string>;
  comments: Record<string, string>;
  functions: Record<string, string>;
  symbols: Record<string, string>;
}

export interface DisasmHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  getCursor(): { offset: number; selection?: { start: number; end: number } };
  getAddressMap(): AddressMap | undefined;
}

export interface HexDisasm {
  onFileChanged(): void;
  onShow(): void;
  back(): boolean;
  shutdown(): void;
}

const HTML = `
<div class="hx-dis">
  <div class="hx-tools-row">
    <label class="hx-field" for="hx-dis-arch">Architecture</label>
    <select id="hx-dis-arch" class="hx-select" aria-label="Disassembly architecture"></select>
    <button id="hx-dis-run" class="hx-btn hx-primary" type="button" title="Disassemble the selection, or 4 KB from the cursor">Disassemble</button>
    <button id="hx-dis-back" class="hx-btn" type="button" disabled title="Back to the previous listing (Alt+Left)">Back</button>
    <span id="hx-dis-arch-label" class="hx-meta hx-dis-arch-label"></span>
    <button id="hx-dis-export-text" class="hx-btn" type="button" disabled title="Download the loaded listing as text">Export text</button>
    <button id="hx-dis-export-json" class="hx-btn" type="button" disabled title="Download the loaded listing as JSON">Export JSON</button>
  </div>
  <div class="hx-tools-row">
    <button id="hx-dis-analyze" class="hx-btn hx-primary" type="button" title="Decode up to 16 KB from the selection/cursor and build functions, CFG and xrefs">Analyze functions</button>
    <button id="hx-dis-recursive" class="hx-btn" type="button" title="Follow direct calls and branch targets recursively (bounded)">Recursive</button>
    <input id="hx-dis-symbols-file" type="file" accept=".json,application/json" hidden>
    <button id="hx-dis-import-symbols" class="hx-btn" type="button" title="Import a JSON symbol map or annotations file">Import symbols</button>
    <button id="hx-dis-export-ann" class="hx-btn" type="button" title="Download labels, comments and function starts as JSON">Export annotations</button>
    <button id="hx-dis-export-ida" class="hx-btn" type="button" title="Download an IDA Python script applying labels and comments">IDA .py</button>
    <button id="hx-dis-export-ghidra" class="hx-btn" type="button" title="Download a Ghidra Python script applying labels and comments">Ghidra .py</button>
    <span id="hx-dis-ann-count" class="hx-meta"></span>
  </div>
  <div id="hx-dis-detect" class="hx-meta"></div>
  <div id="hx-dis-warn" class="hx-tools-warn" role="alert" hidden></div>
  <div id="hx-dis-status" class="hx-meta hx-tools-status" role="status"></div>
  <div class="hx-dis-workspace">
    <div id="hx-dis-wrap" class="hx-dis-wrap" tabindex="0" aria-label="Disassembly listing">
      <table class="hx-dis-table">
        <thead><tr><th>Offset</th><th>Address</th><th>Bytes</th><th>Mnemonic</th><th>Operands</th></tr></thead>
        <tbody id="hx-dis-rows"></tbody>
      </table>
      <div id="hx-dis-empty" class="hx-empty">Open a file, choose an architecture and click Disassemble.</div>
    </div>
    <aside id="hx-dis-side" class="hx-dis-side" aria-label="Code analysis" hidden>
      <div class="hx-dis-side-head"><strong>Code analysis</strong><span id="hx-dis-ann-summary" class="hx-meta"></span></div>
      <div class="hx-dis-ann-row">
        <input id="hx-dis-ann-label" class="hx-goto" type="text" placeholder="Label / function name" spellcheck="false" autocomplete="off" aria-label="Label or function name">
        <button id="hx-dis-ann-set" class="hx-btn" type="button">Set label</button>
        <button id="hx-dis-ann-fn" class="hx-btn" type="button" title="Mark the selected/cursor address as a function start">Define function</button>
      </div>
      <div class="hx-dis-ann-row">
        <input id="hx-dis-ann-comment" class="hx-goto" type="text" placeholder="Comment at address" spellcheck="false" autocomplete="off" aria-label="Comment">
        <button id="hx-dis-ann-comment-set" class="hx-btn" type="button">Set comment</button>
      </div>
      <div id="hx-dis-funcs" class="hx-dis-funcs"></div>
      <div id="hx-dis-cfg" class="hx-dis-cfg"></div>
      <div id="hx-dis-pseudo" class="hx-dis-pseudo"></div>
      <input id="hx-dis-xref-filter" class="hx-goto hx-dis-xref-filter" type="text" placeholder="Filter xrefs (call, jump, data, string, address)..." spellcheck="false" autocomplete="off" aria-label="Filter cross-references">
      <div id="hx-dis-xrefs" class="hx-dis-xrefs"></div>
    </aside>
  </div>
  <div class="hx-meta">Click a branch target to follow it; Alt+Left goes back. Scroll to the bottom to load the next 4 KB. Confirmed symbols label addresses; other call targets are marked (guess). Analyze functions builds a function list, basic-block CFG, call graph and xrefs.</div>
</div>`;

interface ListingState {
  arch: DisasmArch;
  startOffset: number;
  regionEnd: number;
  nextOffset: number;
  instructions: DisasmInstruction[];
  decodedBytes: number;
  failedBytes: number;
  truncated: boolean;
}

interface HistoryEntry {
  offset: number;
  regionEnd: number;
  arch: DisasmArch;
}

function spacedHex(hex: string): string {
  return (hex.match(/../g) ?? []).join(' ').toUpperCase();
}

function optionValue(sel: HTMLSelectElement): DisasmArch | undefined {
  return isDisasmArch(sel.value) ? sel.value : undefined;
}

class Disasm implements HexDisasm {
  private readonly archSel: HTMLSelectElement;
  private readonly runBtn: HTMLButtonElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly archLabel: HTMLElement;
  private readonly detectEl: HTMLElement;
  private readonly warnEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly wrap: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly exportTextBtn: HTMLButtonElement;
  private readonly exportJsonBtn: HTMLButtonElement;
  private readonly analyzeBtn: HTMLButtonElement;
  private readonly sideEl: HTMLElement;
  private readonly funcsEl: HTMLElement;
  private readonly cfgEl: HTMLElement;
  private readonly pseudoEl: HTMLElement;
  private readonly xrefFilter: HTMLInputElement;
  private readonly xrefsEl: HTMLElement;
  private xrefFilterText = '';
  private readonly annLabel: HTMLInputElement;
  private readonly annComment: HTMLInputElement;
  private readonly annCount: HTMLElement;
  private readonly symbolsFile: HTMLInputElement;

  private worker: Worker | undefined;
  private api: Comlink.Remote<DisasmWorkerApi> | undefined;
  private seq = 0;
  private loading = false;
  private needsPrepare = true;
  private detection: DisasmDetection | undefined;
  private listing: ListingState | undefined;
  private history: HistoryEntry[] = [];
  private labels = new Map<number, string>();
  private symbols = new Map<number, string>();
  private annotations: Annotations = { labels: {}, comments: {}, functions: {}, symbols: {} };
  private analysis: CodeAnalysis | undefined;
  private selectedFunction = -1;
  private selectedAddress: number | undefined;
  private entryAddress: number | undefined;

  constructor(private readonly host: DisasmHost) {
    host.root.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
    this.archSel = q<HTMLSelectElement>('hx-dis-arch');
    this.runBtn = q<HTMLButtonElement>('hx-dis-run');
    this.backBtn = q<HTMLButtonElement>('hx-dis-back');
    this.archLabel = q('hx-dis-arch-label');
    this.detectEl = q('hx-dis-detect');
    this.warnEl = q('hx-dis-warn');
    this.statusEl = q('hx-dis-status');
    this.wrap = q('hx-dis-wrap');
    this.rowsEl = q('hx-dis-rows');
    this.emptyEl = q('hx-dis-empty');
    this.exportTextBtn = q<HTMLButtonElement>('hx-dis-export-text');
    this.exportJsonBtn = q<HTMLButtonElement>('hx-dis-export-json');
    this.analyzeBtn = q<HTMLButtonElement>('hx-dis-analyze');
    this.sideEl = q('hx-dis-side');
    this.funcsEl = q('hx-dis-funcs');
    this.cfgEl = q('hx-dis-cfg');
    this.pseudoEl = q('hx-dis-pseudo');
    this.xrefFilter = q<HTMLInputElement>('hx-dis-xref-filter');
    this.xrefsEl = q('hx-dis-xrefs');
    this.annLabel = q<HTMLInputElement>('hx-dis-ann-label');
    this.annComment = q<HTMLInputElement>('hx-dis-ann-comment');
    this.annCount = q('hx-dis-ann-count');
    this.symbolsFile = q<HTMLInputElement>('hx-dis-symbols-file');

    this.fillArchOptions();
    this.archSel.addEventListener('change', () => {
      this.updateArchLabel();
      const arch = optionValue(this.archSel);
      if (arch && this.listing && this.listing.arch !== arch) {
        // Re-run from the current listing start so the effect is immediate.
        void this.runAt(this.listing.startOffset, this.listing.regionEnd, true);
      }
    });
    this.runBtn.addEventListener('click', () => void this.runSelectionOrCursor());
    this.exportTextBtn.addEventListener('click', () => this.exportListing('text'));
    this.exportJsonBtn.addEventListener('click', () => this.exportListing('json'));
    this.analyzeBtn.addEventListener('click', () => void this.runAnalysis());
    q('hx-dis-recursive').addEventListener('click', () => void this.runRecursive());
    this.xrefFilter.addEventListener('input', () => {
      this.xrefFilterText = this.xrefFilter.value.trim().toLowerCase();
      const a = this.analysis;
      const f = a?.functions.find((x) => x.id === this.selectedFunction);
      if (a && f) this.renderXrefs(a, f);
    });
    q('hx-dis-ann-set').addEventListener('click', () => this.setAnnotationLabel());
    q('hx-dis-ann-comment-set').addEventListener('click', () => this.setAnnotationComment());
    q('hx-dis-ann-fn').addEventListener('click', () => this.defineFunction());
    q('hx-dis-export-ann').addEventListener('click', () => this.exportAnnotations('json'));
    q('hx-dis-export-ida').addEventListener('click', () => this.exportAnnotations('ida'));
    q('hx-dis-export-ghidra').addEventListener('click', () => this.exportAnnotations('ghidra'));
    q('hx-dis-import-symbols').addEventListener('click', () => this.symbolsFile.click());
    this.symbolsFile.addEventListener('change', () => {
      const file = this.symbolsFile.files?.[0];
      this.symbolsFile.value = '';
      if (file) void this.importSymbolsFile(file);
    });
    this.funcsEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-fn]');
      if (btn) this.selectFunction(Number(btn.dataset.fn));
    });
    const goto = (e: Event): void => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-goto-addr]');
      if (!btn) return;
      if (btn.dataset.gotoOff !== undefined && btn.dataset.gotoOff !== '') {
        const off = Number(btn.dataset.gotoOff);
        if (Number.isFinite(off)) {
          this.jumpToOffset(off);
          return;
        }
      }
      const addr = Number(btn.dataset.gotoAddr);
      if (Number.isFinite(addr)) this.jumpToAddress(addr);
    };
    this.cfgEl.addEventListener('click', goto);
    this.xrefsEl.addEventListener('click', goto);
    this.backBtn.addEventListener('click', () => {
      this.back();
    });
    this.rowsEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button.hx-dis-target') as HTMLButtonElement | null;
      if (btn) {
        const target = Number(btn.dataset.target);
        if (Number.isFinite(target)) this.followTarget(target);
        return;
      }
      const tr = (e.target as HTMLElement | null)?.closest('tr.hx-dis-row') as HTMLElement | null;
      if (!tr) return;
      const addr = Number(tr.dataset.addr);
      if (Number.isFinite(addr)) {
        this.selectedAddress = addr;
        this.annLabel.value = this.currentLabel(addr) ?? '';
        this.annComment.value = this.annotations.comments[this.hexKey(addr)] ?? '';
        const a = this.analysis;
        const f = a?.functions.find((x) => x.id === this.selectedFunction);
        if (a && f) this.renderXrefs(a, f);
      }
    });
    this.wrap.addEventListener('scroll', () => {
      if (!this.listing || this.loading) return;
      if (this.wrap.scrollTop + this.wrap.clientHeight >= this.wrap.scrollHeight - 300) {
        void this.loadMore();
      }
    });
    this.updateArchLabel();
    this.updateBackButton();
  }

  private fillArchOptions(): void {
    const groups = new Map<string, HTMLOptGroupElement>();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose architecture...';
    this.archSel.append(placeholder);
    for (const a of DISASM_ARCHS) {
      let group = groups.get(a.group);
      if (!group) {
        group = document.createElement('optgroup');
        group.label = a.group;
        groups.set(a.group, group);
        this.archSel.append(group);
      }
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = a.label;
      group.append(opt);
    }
  }

  private archInfo(): (typeof DISASM_ARCHS)[number] | undefined {
    const id = optionValue(this.archSel);
    return id ? DISASM_ARCHS.find((a) => a.id === id) : undefined;
  }

  private updateArchLabel(): void {
    const info = this.archInfo();
    this.archLabel.textContent = info
      ? `Architecture: ${info.label} Â· ${info.bits}-bit Â· ${info.endian}-endian`
      : 'Architecture: none selected';
  }

  private updateBackButton(): void {
    this.backBtn.disabled = this.history.length === 0;
  }

  private setStatus(text: string, err = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('err', err);
  }

  private showWarn(text: string): void {
    this.warnEl.hidden = !text;
    this.warnEl.textContent = text;
  }

  private ensureWorker(): Comlink.Remote<DisasmWorkerApi> {
    if (this.api) return this.api;
    const w = new Worker(new URL('../../workers/disasm.worker.ts', import.meta.url), { type: 'module' });
    this.worker = w;
    w.addEventListener('error', (e) => {
      this.api = undefined;
      this.worker = undefined;
      this.loading = false;
      this.setStatus(`The disassembly worker stopped: ${e.message || 'unknown error'}`, true);
    });
    this.api = Comlink.wrap<DisasmWorkerApi>(w);
    return this.api;
  }

  onFileChanged(): void {
    this.seq++;
    this.loading = false;
    this.needsPrepare = true;
    this.detection = undefined;
    this.listing = undefined;
    this.history = [];
    this.labels.clear();
    this.symbols.clear();
    this.annotations = { labels: {}, comments: {}, functions: {}, symbols: {} };
    this.analysis = undefined;
    this.selectedFunction = -1;
    this.selectedAddress = undefined;
    this.entryAddress = undefined;
    this.sideEl.hidden = true;
    this.funcsEl.replaceChildren();
    this.cfgEl.replaceChildren();
    this.pseudoEl.replaceChildren();
    this.xrefsEl.replaceChildren();
    this.annLabel.value = '';
    this.annComment.value = '';
    this.updateAnnCount();
    this.exportTextBtn.disabled = true;
    this.exportJsonBtn.disabled = true;
    this.rowsEl.replaceChildren();
    this.emptyEl.hidden = false;
    this.emptyEl.textContent = 'Open a file, choose an architecture and click Disassemble.';
    this.detectEl.textContent = '';
    this.showWarn('');
    this.setStatus('');
    this.archSel.value = '';
    this.updateArchLabel();
    this.updateBackButton();
  }

  onShow(): void {
    this.updateArchLabel();
    const f = this.host.getFile();
    if (!f) {
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = 'Open a file first.';
      this.setStatus('No file is open.', true);
      return;
    }
    if (this.needsPrepare) {
      this.needsPrepare = false;
      void this.prepare(f);
    }
  }

  private async prepare(f: { name: string; length: number; source: ByteSource }): Promise<void> {
    if (f.length === 0) {
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = 'This file is empty (0 bytes).';
      this.setStatus('The file is empty; there is nothing to disassemble.', true);
      return;
    }
    const seq = ++this.seq;
    const headerLen = Math.min(4096, f.length);
    let header: Uint8Array;
    try {
      header = await f.source.read(0, headerLen);
    } catch (e) {
      this.setStatus(`Could not read the file header: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    if (seq !== this.seq) return;
    this.symbols = await readSymbolLabels(f.source);
    this.entryAddress = await readEntryPoint(f.source);
    this.loadAnnotations(f.name, f.length);
    if (seq !== this.seq) return;
    const det = detectDisasmArch(header);
    this.detection = det;
    if (det) {
      this.archSel.value = det.arch;
      this.detectEl.textContent = `Pre-selected from ${det.source} header: ${det.reasons.join(' ')}`;
    } else {
      this.detectEl.textContent = 'No ELF, PE or uImage header was recognised; choose the architecture above and override freely.';
    }
    if (this.symbols.size) {
      this.detectEl.textContent += ` - ${this.symbols.size} ELF/PE symbol${this.symbols.size === 1 ? '' : 's'} loaded.`;
    }
    if (this.annotations.labels || Object.keys(this.annotations.labels).length) {
      this.detectEl.textContent += ' - saved annotations loaded.';
    }
    this.updateAnnCount();
    this.updateArchLabel();
    await this.runSelectionOrCursor();
  }

  private async runSelectionOrCursor(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus('Open a file first.', true);
      return;
    }
    if (f.length === 0) {
      this.setStatus('The file is empty; there is nothing to disassemble.', true);
      return;
    }
    const arch = optionValue(this.archSel);
    if (!arch) {
      this.setStatus('Choose an architecture first (none was pre-selected from the header).', true);
      return;
    }
    const cur = this.host.getCursor();
    const sel = cur.selection;
    let start: number;
    let regionEnd: number;
    if (sel && sel.end >= sel.start) {
      start = Math.max(0, Math.min(sel.start, f.length - 1));
      regionEnd = Math.min(f.length, Math.max(start + 1, sel.end + 1));
    } else {
      start = Math.max(0, Math.min(cur.offset, f.length - 1));
      regionEnd = f.length;
    }
    await this.runAt(start, regionEnd, false);
  }

  private async runAt(startOffset: number, regionEnd: number, fromHistory: boolean): Promise<void> {
    const f = this.host.getFile();
    const arch = optionValue(this.archSel);
    if (!f || !arch) return;
    if (!fromHistory) this.history = [];
    this.updateBackButton();
    this.listing = undefined;
    this.labels.clear();
    this.analysis = undefined;
    this.selectedFunction = -1;
    this.selectedAddress = undefined;
    this.sideEl.hidden = true;
    this.funcsEl.replaceChildren();
    this.cfgEl.replaceChildren();
    this.pseudoEl.replaceChildren();
    this.xrefsEl.replaceChildren();
    this.exportTextBtn.disabled = true;
    this.exportJsonBtn.disabled = true;
    this.rowsEl.replaceChildren();
    this.showWarn('');
    this.emptyEl.hidden = true;
    await this.loadSlice(startOffset, regionEnd, arch, true);
  }

  private async loadSlice(startOffset: number, regionEnd: number, arch: DisasmArch, reset: boolean): Promise<void> {
    const f = this.host.getFile();
    if (!f) return;
    const seq = reset ? ++this.seq : this.seq;
    this.loading = true;
    const map = this.host.getAddressMap();
    let startAddress: number;
    const seg = map ? segmentForOffset(map, startOffset) : undefined;
    let end = Math.min(regionEnd, startOffset + 4096);
    if (map) {
      const mapped = addressOf(map, startOffset);
      if (mapped !== undefined) {
        startAddress = mapped;
        if (seg) end = Math.min(end, seg.offset + seg.length);
      } else {
        // Offset outside every mapped segment: keep the listing usable by using
        // the file offset as the address, and say that mapping did not apply.
        startAddress = startOffset;
      }
    } else {
      startAddress = startOffset;
    }
    const length = Math.max(0, Math.min(end, f.length) - startOffset);
    if (length <= 0) {
      this.loading = false;
      return;
    }
    try {
      const bytes = await f.source.read(startOffset, startOffset + length);
      if (seq !== this.seq) return;
      const api = this.ensureWorker();
      const res = await api.disassemble({ bytes, arch, address: startAddress });
      if (seq !== this.seq) return;
      const prev = reset || !this.listing ? undefined : this.listing;
      // Worker offsets are relative to the requested slice; store absolute offsets.
      const withAbs = res.instructions.map((ins) => ({ ...ins, offset: startOffset + ins.offset }));
      const tooMany = (prev?.instructions.length ?? 0) + withAbs.length >= 50000;
      const state: ListingState = prev
        ? {
            ...prev,
            arch,
            nextOffset: prev.nextOffset + res.totalBytes,
            instructions: prev.instructions.concat(withAbs),
            decodedBytes: prev.decodedBytes + res.totalBytes,
            failedBytes: prev.failedBytes + res.failedBytes,
            truncated: prev.truncated || res.truncated || tooMany,
          }
        : {
            arch,
            startOffset,
            regionEnd,
            nextOffset: startOffset + res.totalBytes,
            instructions: withAbs,
            decodedBytes: res.totalBytes,
            failedBytes: res.failedBytes,
            truncated: res.truncated || tooMany,
          };
      this.listing = state;
      this.exportTextBtn.disabled = false;
      this.exportJsonBtn.disabled = false;
      this.renderRows(withAbs, state);
      this.updateStatus(f.length);
      this.updateLabels();
      if (reset) this.wrap.scrollTop = 0;
    } catch (e) {
      if (seq !== this.seq) return;
      this.setStatus(`Disassembly failed: ${(e as Error)?.message ?? String(e)}`, true);
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  private hexKey(addr: number): string {
    return '0x' + (addr >>> 0).toString(16).toUpperCase();
  }

  private currentLabel(addr: number): string | undefined {
    const key = this.hexKey(addr);
    return this.annotations.labels[key] ?? this.annotations.symbols[key] ?? this.annotations.functions[key] ?? this.symbols.get(addr);
  }

  private labelFor(addr: number): { text: string; guess: boolean } | undefined {
    const key = this.hexKey(addr);
    const manual = this.annotations.labels[key] ?? this.annotations.symbols[key] ?? this.annotations.functions[key];
    if (manual) return { text: manual, guess: false };
    const sym = this.symbols.get(addr);
    if (sym) return { text: sym, guess: false };
    const guess = this.labels.get(addr);
    return guess ? { text: guess, guess: true } : undefined;
  }

  private updateLabels(): void {
    const l = this.listing;
    if (!l) return;
    this.labels = guessFunctionLabels(l.instructions);
    const rows = this.rowsEl.querySelectorAll('tr.hx-dis-row');
    rows.forEach((tr) => {
      const el = tr as HTMLElement;
      const addr = Number(el.dataset.addr);
      const mnCell = el.querySelector('.hx-dis-mn');
      if (mnCell) {
        const existing = mnCell.querySelector('.hx-dis-guess');
        const label = this.labelFor(addr);
        if (label) {
          const text = label.guess ? `${label.text} (guess)` : label.text;
          const badge = existing instanceof HTMLElement ? existing : document.createElement('span');
          if (!existing) {
            badge.className = 'hx-dis-guess';
            mnCell.prepend(badge, document.createTextNode(' '));
          }
          badge.textContent = text;
          badge.classList.toggle('hx-dis-sym', !label.guess);
          badge.title = label.guess
            ? 'Guessed function start from a direct call target (not confirmed)'
            : 'Symbol / annotation label';
        } else if (existing) {
          existing.remove();
        }
      }
      const opCell = el.querySelector('.hx-dis-op');
      if (opCell) {
        let c = opCell.querySelector('.hx-dis-comment');
        const text = this.annotations.comments[this.hexKey(addr)];
        if (text) {
          if (!c) {
            c = document.createElement('span');
            c.className = 'hx-dis-comment';
            opCell.append(c);
          }
          c.textContent = `  ; ${text}`;
        } else if (c) c.remove();
      }
    });
    this.updateAnnCount();
  }

  private updateAnnCount(): void {
    const n = Object.keys(this.annotations.labels).length + Object.keys(this.annotations.comments).length + Object.keys(this.annotations.functions).length + Object.keys(this.annotations.symbols).length;
    this.annCount.textContent = `${n} annotation${n === 1 ? '' : 's'}`;
  }

  private annStorageKey(name: string, len: number): string {
    return `xzvac:hex:disasm:${name}:${len}`;
  }

  private loadAnnotations(name: string, len: number): void {
    this.annotations = { labels: {}, comments: {}, functions: {}, symbols: {} };
    try {
      const raw = localStorage.getItem(this.annStorageKey(name, len));
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Annotations>;
      const clean = (o: unknown): Record<string, string> => {
        const out: Record<string, string> = {};
        if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
        let n = 0;
        for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
          if (n++ > 20000) break;
          if (typeof v !== 'string') continue;
          const text = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
          if (text) out[k.toUpperCase().startsWith('0X') ? k.toUpperCase() : k] = text;
        }
        return out;
      };
      this.annotations = {
        labels: clean(parsed.labels),
        comments: clean(parsed.comments),
        functions: clean(parsed.functions),
        symbols: clean(parsed.symbols),
      };
      for (const key of Object.keys(this.annotations.functions)) {
        if (!/^0x[0-9A-F]+$/.test(key)) delete this.annotations.functions[key];
      }
    } catch {
      /* ignore corrupt local annotations */
    }
  }

  private saveAnnotations(): void {
    const f = this.host.getFile();
    if (!f) return;
    try {
      localStorage.setItem(this.annStorageKey(f.name, f.length), JSON.stringify(this.annotations));
    } catch {
      /* best effort */
    }
  }

  private targetAddress(): number | undefined {
    if (this.selectedAddress !== undefined) return this.selectedAddress;
    const f = this.host.getFile();
    if (!f) return undefined;
    const cur = this.host.getCursor();
    const map = this.host.getAddressMap();
    const off = cur.selection ? cur.selection.start : cur.offset;
    return addressOf(map, off) ?? off;
  }

  private labelMap(): Map<number, string> {
    const map = new Map<number, string>();
    for (const [a, n] of this.symbols) map.set(a, n);
    for (const rec of [this.annotations.symbols, this.annotations.labels, this.annotations.functions]) {
      for (const [k, v] of Object.entries(rec)) {
        const a = Number(k);
        if (Number.isFinite(a)) map.set(a, v);
      }
    }
    return map;
  }

  private async buildAnalysis(enrichStrings: boolean): Promise<CodeAnalysis | undefined> {
    const l = this.listing;
    const f = this.host.getFile();
    if (!l || !f) return undefined;
    const manual: number[] = [];
    for (const k of Object.keys(this.annotations.functions)) {
      const a = Number(k);
      if (Number.isFinite(a)) manual.push(a);
    }
    const analysis = analyzeCode(l.instructions, {
      symbols: this.labelMap(),
      functions: manual,
      ...(this.entryAddress !== undefined ? { entry: this.entryAddress } : {}),
      ...(this.host.getAddressMap() ? { map: this.host.getAddressMap()! } : {}),
      fileLength: f.length,
    });
    if (enrichStrings) {
      let n = 0;
      for (const x of analysis.xrefs) {
        if (x.kind !== 'data' || x.offsetTo === undefined || x.offsetTo >= f.length || n >= 300) continue;
        n++;
        try {
          const b = await f.source.read(x.offsetTo, Math.min(f.length, x.offsetTo + 80));
          let out = '';
          let good = 0;
          for (let i = 0; i < b.length; i++) {
            const c = b[i]!;
            if (c === 0) break;
            if (c >= 0x20 && c < 0x7f) {
              out += String.fromCharCode(c);
              good++;
            } else break;
          }
          if (good >= 4) {
            x.kind = 'string';
            x.text = `${x.text} -> "${out.slice(0, 60)}"`;
          }
        } catch {
          /* ignore unreadable string target */
        }
      }
    }
    return analysis;
  }

  private async runAnalysis(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus('Open a file first.', true);
      return;
    }
    const arch = optionValue(this.archSel);
    if (!arch) {
      this.setStatus('Choose an architecture first (or click Disassemble / Analyze after header detection).', true);
      return;
    }
    if (this.loading) return;
    this.loading = true;
    const seq = ++this.seq;
    try {
      const cur = this.host.getCursor();
      const sel = cur.selection;
      const start = Math.max(0, Math.min(sel ? sel.start : cur.offset, Math.max(0, f.length - 1)));
      const length = Math.min(16 * 1024, f.length - start);
      if (length <= 0) {
        this.setStatus('There are no bytes to analyse at this cursor.', true);
        return;
      }
      this.setStatus('Decoding and analysing functions...');
      const bytes = await f.source.read(start, start + length);
      if (seq !== this.seq) return;
      const api = this.ensureWorker();
      const startAddress = addressOf(this.host.getAddressMap(), start) ?? start;
      const res = await api.disassemble({ bytes, arch, address: startAddress });
      if (seq !== this.seq) return;
      const abs = res.instructions.map((ins) => ({ ...ins, offset: start + ins.offset }));
      const state: ListingState = {
        arch,
        startOffset: start,
        regionEnd: start + length,
        nextOffset: start + res.totalBytes,
        instructions: abs,
        decodedBytes: res.totalBytes,
        failedBytes: res.failedBytes,
        truncated: res.truncated,
      };
      this.listing = state;
      this.rowsEl.replaceChildren();
      this.emptyEl.hidden = abs.length > 0;
      this.showWarn('');
      this.exportTextBtn.disabled = false;
      this.exportJsonBtn.disabled = false;
      this.renderRows(abs, state);
      this.updateLabels();
      this.updateStatus(f.length);
      this.wrap.scrollTop = 0;
      const a = await this.buildAnalysis(true);
      if (seq !== this.seq) return;
      this.analysis = a;
      this.sideEl.hidden = !a;
      this.selectedFunction = a && a.functions.length ? 0 : -1;
      if (a && a.functions.length) {
        const fn = a.functions[0]!;
        this.selectedAddress = fn.address;
        this.annLabel.value = this.currentLabel(fn.address) ?? fn.name;
        this.annComment.value = this.annotations.comments[this.hexKey(fn.address)] ?? '';
      }
      this.renderAnalysis();
      if (a) {
        this.setStatus(
          `Analysed ${abs.length.toLocaleString('en-US')} instructions in ${(length / 1024).toFixed(0)} KB from offset 0x${formatOffset(start, offsetDigits(f.length))}: ${a.functions.length} function(s), ${a.blocks.length} basic block(s), ${a.xrefs.length} xref(s).`,
        );
      }
    } catch (e) {
      if (seq === this.seq) this.setStatus(`Analysis failed: ${(e as Error)?.message ?? String(e)}`, true);
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  private async runRecursive(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus('Open a file first.', true);
      return;
    }
    const arch = optionValue(this.archSel);
    if (!arch) {
      this.setStatus('Choose an architecture first (or let the header preselect one).', true);
      return;
    }
    if (this.loading) return;
    this.loading = true;
    const seq = ++this.seq;
    try {
      const cur = this.host.getCursor();
      const sel = cur.selection;
      const start = Math.max(0, Math.min(sel ? sel.start : cur.offset, Math.max(0, f.length - 1)));
      const map = this.host.getAddressMap();
      const startAddress = addressOf(map, start) ?? start;
      this.setStatus(`Recursively following calls and branches from offset 0x${formatOffset(start, offsetDigits(f.length))}...`);
      const api = this.ensureWorker();
      const res = await recursiveDisassemble({
        startAddress,
        ...(map ? { map } : {}),
        fileLength: f.length,
        read: (a, b) => f.source.read(a, b),
        decode: (bytes, address) => api.disassemble({ bytes, arch, address }),
        cancelled: () => seq !== this.seq,
      });
      if (seq !== this.seq) return;
      if (!res.instructions.length) {
        this.setStatus('Recursive disassembly found no instructions at this offset.', true);
        return;
      }
      const firstOffset = res.instructions[0]!.offset;
      const failed = res.instructions.filter((x) => x.invalid).length;
      const state: ListingState = {
        arch,
        startOffset: firstOffset,
        regionEnd: f.length,
        nextOffset: f.length,
        instructions: res.instructions,
        decodedBytes: res.bytesRead,
        failedBytes: failed,
        truncated: res.truncated,
      };
      this.listing = state;
      this.rowsEl.replaceChildren();
      this.emptyEl.hidden = true;
      this.showWarn('');
      this.exportTextBtn.disabled = false;
      this.exportJsonBtn.disabled = false;
      this.renderRows(res.instructions, state);
      this.updateLabels();
      this.updateStatus(f.length);
      this.wrap.scrollTop = 0;
      const a = await this.buildAnalysis(true);
      if (seq !== this.seq) return;
      this.analysis = a;
      this.sideEl.hidden = !a;
      this.selectedFunction = a && a.functions.length ? 0 : -1;
      if (a && a.functions.length) {
        const fn = a.functions[0]!;
        this.selectedAddress = fn.address;
        this.annLabel.value = this.currentLabel(fn.address) ?? fn.name;
        this.annComment.value = this.annotations.comments[this.hexKey(fn.address)] ?? '';
      }
      this.renderAnalysis();
      this.setStatus(
        `Recursive disassembly from 0x${formatOffset(start, offsetDigits(f.length))}: ${res.instructions.length.toLocaleString('en-US')} instructions in ${res.blocks} block${res.blocks === 1 ? '' : 's'}${res.truncated ? ' (limit reached)' : ''}${res.cancelled ? ' (cancelled)' : ''}, ${res.bytesRead.toLocaleString('en-US')} bytes read.`,
      );
    } catch (e) {
      if (seq === this.seq) this.setStatus(`Recursive disassembly failed: ${(e as Error)?.message ?? String(e)}`, true);
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  private renderAnalysis(): void {
    const a = this.analysis;
    if (!a) {
      this.funcsEl.replaceChildren();
      this.cfgEl.replaceChildren();
      this.pseudoEl.replaceChildren();
      this.xrefsEl.replaceChildren();
      return;
    }
    this.funcsEl.replaceChildren();
    const fnHead = document.createElement('div');
    fnHead.className = 'hx-tools-sec';
    fnHead.textContent = `Functions (${a.functions.length})${a.truncated ? ' - xref limit reached' : ''}`;
    this.funcsEl.append(fnHead);
    if (!a.functions.length) {
      const p = document.createElement('div');
      p.className = 'hx-meta';
      p.textContent = 'No functions found in this range.';
      this.funcsEl.append(p);
    }
    for (const f of a.functions.slice(0, 400)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-dis-func' + (f.id === this.selectedFunction ? ' active' : '');
      btn.dataset.fn = String(f.id);
      btn.title = `${formatAddress(f.address)} - ${f.instructionCount} instructions, ${f.blockIds.length} blocks, ${f.callers.length} callers, ${f.callees.length} callees`;
      btn.textContent = `${formatAddress(f.address)}  ${f.name}  (${f.size} B, ${f.instructionCount} ins)`;
      this.funcsEl.append(btn);
    }
    if (a.functions.length > 400) {
      const note = document.createElement('div');
      note.className = 'hx-meta';
      note.textContent = `Showing first 400 of ${a.functions.length} functions.`;
      this.funcsEl.append(note);
    }
    this.cfgEl.replaceChildren();
    this.pseudoEl.replaceChildren();
    this.xrefsEl.replaceChildren();
    const func = a.functions.find((f) => f.id === this.selectedFunction);
    if (!func) return;
    const cfgHead = document.createElement('div');
    cfgHead.className = 'hx-tools-sec';
    cfgHead.textContent = `CFG: ${func.name} @ ${formatAddress(func.address)}`;
    this.cfgEl.append(cfgHead);
    const graph = document.createElement('div');
    graph.className = 'hx-meta';
    const callerNames = func.callers.map((c) => `${this.labelMap().get(c) ?? formatAddress(c)} @ ${formatAddress(c)}`);
    const calleeNames = func.callees.map((c) => `${this.labelMap().get(c) ?? formatAddress(c)} @ ${formatAddress(c)}`);
    graph.textContent = `Callers: ${callerNames.join(', ') || 'none'} | Callees: ${calleeNames.join(', ') || 'none'}`;
    this.cfgEl.append(graph);
    const graphView = this.buildCfgGraph(func, a);
    if (graphView) this.cfgEl.append(graphView);
    const blocks = func.blockIds.map((id) => a.blocks[id]!).filter(Boolean).slice(0, 120);
    let lines = 0;
    for (const b of blocks) {
      const box = document.createElement('div');
      box.className = 'hx-dis-block';
      const header = document.createElement('div');
      header.className = 'hx-dis-block-head';
      header.textContent = `L_${formatAddress(b.startAddress)}  -> ${b.successors.length ? b.successors.map((id) => `L_${formatAddress(a.blocks[id]?.startAddress ?? 0)}`).join(', ') : '(end)'}`;
      const pre = document.createElement('pre');
      pre.className = 'hx-dis-block-body';
      const text: string[] = [];
      for (const ins of b.instructions) {
        if (lines++ > 500) break;
        text.push(`${formatAddress(ins.address)}  ${ins.mnemonic}${ins.operands ? ' ' + ins.operands : ''}`);
      }
      pre.textContent = text.join('\n');
      box.append(header, pre);
      this.cfgEl.append(box);
      if (lines > 500) {
        const note = document.createElement('div');
        note.className = 'hx-meta';
        note.textContent = 'CFG preview capped at 500 instructions.';
        this.cfgEl.append(note);
        break;
      }
    }
    const psHead = document.createElement('div');
    psHead.className = 'hx-tools-sec';
    psHead.textContent = 'Pseudocode / IR';
    const psPre = document.createElement('pre');
    psPre.className = 'hx-dis-pseudo-pre';
    psPre.textContent = pseudoCode(func, a, this.labelMap());
    this.pseudoEl.append(psHead, psPre);
    this.renderXrefs(a, func);
  }

  private buildCfgGraph(func: FunctionInfo, a: CodeAnalysis): HTMLElement | undefined {
    const blocks = func.blockIds.map((id) => a.blocks[id]).filter((b): b is NonNullable<typeof b> => !!b).slice(0, 80);
    if (!blocks.length) return undefined;
    const ids = new Set(blocks.map((b) => b.id));
    const col = new Map<number, number>();
    const rowInCol = new Map<number, number>();
    const queue: Array<{ id: number; depth: number }> = [];
    const first = blocks.find((b) => b.startAddress === func.address) ?? blocks[0]!;
    queue.push({ id: first.id, depth: 0 });
    col.set(first.id, 0);
    const maxDepth = 8;
    while (queue.length) {
      const cur = queue.shift()!;
      const b = a.blocks[cur.id];
      if (!b) continue;
      for (const sid of b.successors) {
        if (!ids.has(sid) || col.has(sid)) continue;
        const nextDepth = Math.min(maxDepth, cur.depth + 1);
        col.set(sid, nextDepth);
        queue.push({ id: sid, depth: nextDepth });
      }
    }
    let maxCol = 0;
    for (const b of blocks) {
      if (!col.has(b.id)) col.set(b.id, 0);
      maxCol = Math.max(maxCol, col.get(b.id)!);
    }
    const colCounts = new Map<number, number>();
    for (const b of blocks) {
      const c = col.get(b.id)!;
      const r = colCounts.get(c) ?? 0;
      rowInCol.set(b.id, r);
      colCounts.set(c, r + 1);
    }
    const maxRows = Math.max(1, ...colCounts.values());
    const nodeW = 168;
    const nodeH = 30;
    const colW = 220;
    const rowH = 42;
    const width = (maxCol + 1) * colW + 12;
    const height = maxRows * rowH + 16;
    const wrap = document.createElement('div');
    wrap.className = 'hx-dis-graph';
    const inner = document.createElement('div');
    inner.className = 'hx-dis-graph-inner';
    inner.style.width = `${width}px`;
    inner.style.height = `${height}px`;
    const pos = (id: number): { x: number; y: number } => {
      const c = col.get(id) ?? 0;
      const r = rowInCol.get(id) ?? 0;
      return { x: 10 + c * colW, y: 8 + r * rowH };
    };
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'hx-dis-gsvg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    for (const b of blocks) {
      const from = pos(b.id);
      for (const sid of b.successors) {
        if (!ids.has(sid)) continue;
        const to = pos(sid);
        const x1 = from.x + nodeW;
        const y1 = from.y + nodeH / 2;
        const x2 = to.x;
        const y2 = to.y + nodeH / 2;
        const line = document.createElementNS(NS, 'path');
        const d = x2 >= x1
          ? `M ${x1} ${y1} C ${x1 + 24} ${y1}, ${x2 - 24} ${y2}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1 + 24} ${y1}, ${x2 - 24} ${y2}, ${x2} ${y2}`;
        line.setAttribute('d', d);
        line.setAttribute('class', 'hx-dis-gedge');
        svg.append(line);
      }
    }
    inner.append(svg);
    for (const b of blocks) {
      const p = pos(b.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-dis-gnode';
      btn.dataset.gotoAddr = String(b.startAddress);
      btn.style.left = `${p.x}px`;
      btn.style.top = `${p.y}px`;
      btn.style.width = `${nodeW}px`;
      btn.style.height = `${nodeH}px`;
      const last = b.instructions[b.instructions.length - 1];
      btn.title = `L_${formatAddress(b.startAddress)} - ${b.instructions.length} instructions${last ? `, ends ${last.mnemonic}` : ''}`;
      btn.textContent = `L_${formatAddress(b.startAddress)} (${b.instructions.length})`;
      inner.append(btn);
    }
    wrap.append(inner);
    return wrap;
  }

  private renderXrefs(a: CodeAnalysis, func: FunctionInfo): void {
    this.xrefsEl.replaceChildren();
    const focus = this.selectedAddress ?? func.address;
    const needle = this.xrefFilterText;
    const match = (x: { kind: string; from: number; to: number; text: string }): boolean => {
      if (!needle) return true;
      return `${x.kind} ${formatAddress(x.from)} ${formatAddress(x.to)} ${x.text}`.toLowerCase().includes(needle);
    };
    const incoming = a.xrefs.filter((x) => x.to === focus && match(x)).slice(0, 200);
    const outgoing = a.xrefs.filter((x) => x.from === focus && match(x)).slice(0, 200);
    const allAtFunc = focus !== func.address ? a.xrefs.filter((x) => (x.to === func.address || x.from === func.address) && !incoming.includes(x) && !outgoing.includes(x) && match(x)).slice(0, 100) : [];
    const xrHead = document.createElement('div');
    xrHead.className = 'hx-tools-sec';
    xrHead.textContent = `Cross-references at ${formatAddress(focus)} (in ${incoming.length}, out ${outgoing.length}${allAtFunc.length ? `, function ${allAtFunc.length}` : ''})`;
    this.xrefsEl.append(xrHead);
    const addGroup = (label: string, xs: CodeXref[]): void => {
      if (!xs.length) return;
      const g = document.createElement('div');
      g.className = 'hx-meta';
      g.textContent = label;
      this.xrefsEl.append(g);
      for (const x of xs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hx-dis-xref';
        btn.dataset.gotoAddr = String(x.kind === 'call' || x.kind === 'jump' ? x.to : x.from);
        if (x.offsetTo !== undefined) btn.dataset.offsetTo = String(x.offsetTo);
        btn.title = 'Jump to the related instruction';
        btn.textContent = `${x.kind.padEnd(5)} ${formatAddress(x.from)} -> ${formatAddress(x.to)}  ${x.text}`;
        this.xrefsEl.append(btn);
      }
    };
    addGroup('Incoming', incoming);
    addGroup('Outgoing', outgoing);
    if (allAtFunc.length) addGroup(`Function ${func.name}`, allAtFunc);
    if (!incoming.length && !outgoing.length && !allAtFunc.length) {
      const p = document.createElement('div');
      p.className = 'hx-meta';
      p.textContent = needle ? 'No xrefs match the filter.' : 'No xrefs recorded at this address.';
      this.xrefsEl.append(p);
    }
  }

  private selectFunction(id: number): void {
    const a = this.analysis;
    const f = a?.functions.find((x) => x.id === id);
    if (!f) return;
    this.selectedFunction = id;
    this.selectedAddress = f.address;
    this.annLabel.value = this.currentLabel(f.address) ?? f.name;
    this.annComment.value = this.annotations.comments[this.hexKey(f.address)] ?? '';
    this.renderAnalysis();
    this.scrollToAddress(f.address);
  }

  private scrollToAddress(addr: number): void {
    const row = this.rowsEl.querySelector<HTMLElement>(`tr.hx-dis-row[data-addr="${addr}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
  }

  private jumpToAddress(addr: number): void {
    this.selectedAddress = addr;
    this.annLabel.value = this.currentLabel(addr) ?? '';
    this.annComment.value = this.annotations.comments[this.hexKey(addr)] ?? '';
    this.scrollToAddress(addr);
    const row = this.rowsEl.querySelector(`tr.hx-dis-row[data-addr="${addr}"]`);
    if (!row) this.followTarget(addr);
    const a = this.analysis;
    const f = a?.functions.find((x) => x.id === this.selectedFunction);
    if (a && f) this.renderXrefs(a, f);
  }

  private jumpToOffset(offset: number): void {
    const f = this.host.getFile();
    const l = this.listing;
    if (!f || !l) return;
    if (offset < 0 || offset >= f.length) {
      this.setStatus(`Offset 0x${offset.toString(16).toUpperCase()} is outside the file.`, true);
      return;
    }
    const row = this.rowsEl.querySelector<HTMLElement>(`tr.hx-dis-row[data-off="${offset}"]`);
    if (row) {
      const addr = Number(row.dataset.addr);
      if (Number.isFinite(addr)) this.selectedAddress = addr;
      row.scrollIntoView({ block: 'center' });
      this.annLabel.value = this.currentLabel(addr) ?? '';
      this.annComment.value = this.annotations.comments[this.hexKey(addr)] ?? '';
      const a = this.analysis;
      const fn = a?.functions.find((x) => x.id === this.selectedFunction);
      if (a && fn) this.renderXrefs(a, fn);
      return;
    }
    this.history.push({ offset: l.startOffset, regionEnd: l.regionEnd, arch: l.arch });
    this.updateBackButton();
    void this.runAt(offset, f.length, true).then(() => {
      if (this.listing) this.setStatus(`${this.statusEl.textContent} - jumped to offset 0x${formatOffset(offset!, offsetDigits(f.length))}`);
    });
  }

  private async rebuildAnalysis(selectAddress?: number): Promise<void> {
    const a = await this.buildAnalysis(false);
    this.analysis = a;
    if (a && selectAddress !== undefined) {
      const idx = a.functions.findIndex((f) => f.address === selectAddress);
      if (idx >= 0) this.selectedFunction = idx;
    }
    this.renderAnalysis();
  }

  private setAnnotationLabel(): void {
    const addr = this.targetAddress();
    if (addr === undefined) return;
    const key = this.hexKey(addr);
    const value = this.annLabel.value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
    if (value) this.annotations.labels[key] = value;
    else delete this.annotations.labels[key];
    this.saveAnnotations();
    this.updateLabels();
    void this.rebuildAnalysis(this.selectedAddress).then(() => {
      this.setStatus(value ? `Label set at ${formatAddress(addr)}: ${value}` : `Label cleared at ${formatAddress(addr)}.`);
    });
  }

  private setAnnotationComment(): void {
    const addr = this.targetAddress();
    if (addr === undefined) return;
    const key = this.hexKey(addr);
    const value = this.annComment.value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (value) this.annotations.comments[key] = value;
    else delete this.annotations.comments[key];
    this.saveAnnotations();
    this.updateLabels();
    this.setStatus(value ? `Comment set at ${formatAddress(addr)}.` : `Comment cleared at ${formatAddress(addr)}.`);
  }

  private defineFunction(): void {
    const addr = this.targetAddress();
    if (addr === undefined) return;
    const key = this.hexKey(addr);
    const value = (this.annLabel.value.trim() || this.currentLabel(addr) || `sub_${addr.toString(16).padStart(8, '0')}`).slice(0, 80);
    this.annotations.functions[key] = value;
    this.selectedAddress = addr;
    this.saveAnnotations();
    this.updateLabels();
    void this.rebuildAnalysis(addr).then(() => {
      const idx = this.analysis?.functions.findIndex((f) => f.address === addr) ?? -1;
      if (idx >= 0) this.selectedFunction = idx;
      this.renderAnalysis();
      this.setStatus(`Defined function ${value} at ${formatAddress(addr)}.`);
    });
  }

  private parseAddressValue(raw: unknown): number | undefined {
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return raw;
    if (typeof raw !== 'string') return undefined;
    const s = raw.trim();
    if (!s) return undefined;
    const v = /^0x[0-9a-f]+$/i.test(s) ? parseInt(s, 16) : /^\d+$/.test(s) ? parseInt(s, 10) : NaN;
    return Number.isSafeInteger(v) && v >= 0 ? v : undefined;
  }

  private async importSymbolsFile(file: File): Promise<void> {
    if (file.size > 2 * 1024 * 1024) {
      this.setStatus('Symbol map is too large (limit 2 MB).', true);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      this.setStatus('Symbol map is not valid JSON.', true);
      return;
    }
    const imported = new Map<number, string>();
    let comments = 0;
    const add = (addrRaw: unknown, nameRaw: unknown): void => {
      const addr = this.parseAddressValue(addrRaw);
      if (addr === undefined || typeof nameRaw !== 'string' || imported.size >= 50000) return;
      const name = nameRaw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
      if (name) imported.set(addr, name);
    };
    const addRecord = (raw: unknown): void => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const kAddr = this.parseAddressValue(k);
        if (kAddr !== undefined) add(kAddr, v);
      }
    };
    if (Array.isArray(parsed)) {
      for (const item of parsed.slice(0, 50000)) {
        if (item && typeof item === 'object') add((item as Record<string, unknown>).address ?? (item as Record<string, unknown>).value, (item as Record<string, unknown>).name);
      }
    } else if (parsed && typeof parsed === 'object') {
      const root = parsed as Record<string, unknown>;
      if (root.format === 'xzvac-hex-annotations' || root.labels || root.symbols || root.comments || root.functions) {
        addRecord(root.labels);
        addRecord(root.symbols);
        addRecord(root.functions);
        if (root.comments && typeof root.comments === 'object' && !Array.isArray(root.comments)) {
          for (const [k, v] of Object.entries(root.comments as Record<string, unknown>)) {
            if (typeof v === 'string' && v.trim()) {
              this.annotations.comments[k.toUpperCase().startsWith('0X') ? k.toUpperCase() : k] = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
              comments++;
            }
          }
        }
        if (Array.isArray(root.symbols)) {
          addRecord({});
          for (const item of root.symbols.slice(0, 50000)) {
            if (item && typeof item === 'object') add((item as Record<string, unknown>).address ?? (item as Record<string, unknown>).value, (item as Record<string, unknown>).name);
          }
        }
      } else if (Array.isArray(root.symbols)) {
        for (const item of root.symbols.slice(0, 50000)) {
          if (item && typeof item === 'object') add((item as Record<string, unknown>).address ?? (item as Record<string, unknown>).value, (item as Record<string, unknown>).name);
        }
      } else {
        addRecord(root);
      }
    }
    if (!imported.size && !comments) {
      this.setStatus('No symbols or annotations were found in that JSON file.', true);
      return;
    }
    for (const [addr, name] of imported) this.annotations.symbols[this.hexKey(addr)] = name;
    this.saveAnnotations();
    this.updateLabels();
    await this.rebuildAnalysis(this.selectedAddress);
    this.setStatus(`Imported ${imported.size} symbol${imported.size === 1 ? '' : 's'}${comments ? ` and ${comments} comment${comments === 1 ? '' : 's'}` : ''} from ${file.name}.`);
  }

  private exportAnnotations(kind: 'json' | 'ida' | 'ghidra'): void {
    const f = this.host.getFile();
    if (!f) return;
    const labels: Record<string, string> = {};
    for (const [a, n] of this.labelMap()) labels[this.hexKey(a)] = n;
    const base = f.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_') || 'file';
    let name: string;
    let content: string;
    if (kind === 'json') {
      name = `${base}.annotations.json`;
      content = JSON.stringify(
        { format: 'xzvac-hex-annotations', version: 1, file: { name: f.name, size: f.length }, labels, comments: this.annotations.comments, functions: this.annotations.functions, symbols: this.annotations.symbols },
        null,
        2,
      ) + '\n';
    } else if (kind === 'ida') {
      name = `${base}.ida.py`;
      const lines = ['# XZvac labels, functions and comments for IDA', 'import idc', ''];
      for (const [addr, label] of Object.entries(labels)) {
        lines.push(`idc.set_name(${addr}, ${JSON.stringify(label)}, idc.SN_CHECK)`);
      }
      for (const addr of Object.keys(this.annotations.functions)) {
        lines.push(`idc.add_func(${addr}, idc.BADADDR)`);
      }
      for (const [addr, comment] of Object.entries(this.annotations.comments)) {
        lines.push(`idc.set_cmt(${addr}, ${JSON.stringify(comment)}, 0)`);
      }
      content = lines.join('\n') + '\n';
    } else {
      name = `${base}.ghidra.py`;
      const lines = [
        '# XZvac labels and comments for Ghidra (Python script)',
        'from ghidra.program.model.symbol import SourceType',
        `LABELS = ${JSON.stringify(labels)}`,
        `COMMENTS = ${JSON.stringify(this.annotations.comments)}`,
        '',
        'for a, n in LABELS.items():',
        '    addr = toAddr(int(a, 16))',
        '    if addr is not None:',
        '        createLabel(addr, n, True, SourceType.USER_DEFINED)',
        'for a, c in COMMENTS.items():',
        '    addr = toAddr(int(a, 16))',
        '    if addr is not None:',
        '        setComment(addr, c)',
      ];
      content = lines.join('\n') + '\n';
    }
    const url = URL.createObjectURL(new Blob([content], { type: kind === 'json' ? 'application/json' : 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setStatus(`Exported ${Object.keys(labels).length} label(s) and ${Object.keys(this.annotations.comments).length} comment(s) to ${name}.`);
  }

  private exportListing(kind: 'text' | 'json'): void {
    const l = this.listing;
    const f = this.host.getFile();
    if (!l || !f) return;
    const info = DISASM_ARCHS.find((a) => a.id === l.arch);
    const meta = {
      file: f.name,
      arch: l.arch,
      archLabel: info?.label ?? l.arch,
      startOffset: l.startOffset,
      symbols: this.symbols,
      guesses: this.labels,
      generatedAt: new Date().toISOString(),
    };
    const base = f.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\.+$/, '') || 'file';
    const name = kind === 'text' ? `${base}.asm.txt` : `${base}.asm.json`;
    const content = kind === 'text' ? disasmToText(l.instructions, meta) : disasmToJson(l.instructions, meta);
    const type = kind === 'text' ? 'text/plain' : 'application/json';
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const count = l.instructions.length.toLocaleString('en-US');
    this.setStatus(`Exported ${count} instruction${l.instructions.length === 1 ? '' : 's'} to ${name}.`);
  }

  private renderRows(batch: DisasmInstruction[], state: ListingState): void {
    const f = this.host.getFile();
    const digits = offsetDigits(f?.length ?? 1);
    if (!this.rowsEl.childElementCount) this.rowsEl.replaceChildren();
    const frag = document.createDocumentFragment();
    for (const ins of batch) {
      const absOff = ins.offset;
      const tr = document.createElement('tr');
      tr.className = 'hx-dis-row' + (ins.invalid ? ' hx-dis-invalid' : '');
      tr.dataset.addr = String(ins.address);
      tr.dataset.off = String(absOff);
      const tdOff = document.createElement('td');
      tdOff.className = 'hx-dis-off';
      tdOff.textContent = formatOffset(absOff, digits);
      const tdAddr = document.createElement('td');
      tdAddr.className = 'hx-dis-addr';
      tdAddr.textContent = formatAddress(ins.address);
      const tdB = document.createElement('td');
      tdB.className = 'hx-dis-bytes';
      tdB.textContent = spacedHex(ins.bytes);
      const tdMn = document.createElement('td');
      tdMn.className = 'hx-dis-mn';
      tdMn.textContent = ins.mnemonic;
      const tdOp = document.createElement('td');
      tdOp.className = 'hx-dis-op';
      if (ins.target !== undefined) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hx-dis-target';
        btn.dataset.target = String(ins.target);
        btn.title = `Follow branch target ${formatAddress(ins.target)}`;
        btn.textContent = ins.operands || formatAddress(ins.target);
        tdOp.append(btn);
      } else {
        tdOp.textContent = ins.operands;
      }
      tr.append(tdOff, tdAddr, tdB, tdMn, tdOp);
      frag.append(tr);
    }
    this.rowsEl.append(frag);
    if (!state.instructions.length) {
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = 'Nothing was decoded in this range.';
    }
  }

  private updateStatus(fileLength: number): void {
    const l = this.listing;
    if (!l) return;
    const info = DISASM_ARCHS.find((a) => a.id === l.arch);
    const map = this.host.getAddressMap();
    const baseNote = map ? map.detail : 'no base map (address = file offset)';
    const fromOff = formatOffset(l.startOffset, offsetDigits(fileLength));
    this.setStatus(
      `${info?.label ?? l.arch} Â· ${l.decodedBytes.toLocaleString('en-US')} bytes decoded Â· ` +
        `${l.instructions.length.toLocaleString('en-US')} instructions/rows Â· from offset 0x${fromOff} Â· base: ${baseNote}`,
    );
    const ratio = l.decodedBytes > 0 ? l.failedBytes / l.decodedBytes : 0;
    if (l.failedBytes >= 8 && ratio >= 0.25) {
      const pct = Math.round(ratio * 100);
      this.showWarn(
        `Warning: ${l.failedBytes.toLocaleString('en-US')} of ${l.decodedBytes.toLocaleString('en-US')} bytes (${pct}%) did not decode as ${info?.label ?? l.arch}. The architecture or mode is probably wrong.`,
      );
    } else if (!l.truncated) {
      this.showWarn('');
    }
    if (l.truncated) {
      this.setStatus(`${this.statusEl.textContent} Â· instruction limit reached (${l.instructions.length})`, true);
    }
  }

  private async loadMore(): Promise<void> {
    const l = this.listing;
    const f = this.host.getFile();
    if (!l || !f || this.loading || l.truncated) return;
    if (l.nextOffset >= l.regionEnd || l.nextOffset >= f.length) return;
    const before = l.instructions.length;
    await this.loadSlice(l.nextOffset, l.regionEnd, l.arch, false);
    const after = this.listing?.instructions.length ?? before;
    if (after === before) {
      // Avoid repeated scroll events when nothing more can be decoded.
      if (this.listing) this.listing.regionEnd = this.listing.nextOffset;
    }
  }

  private followTarget(target: number): void {
    const f = this.host.getFile();
    const l = this.listing;
    if (!f || !l) return;
    const map = this.host.getAddressMap();
    let offset = map ? offsetOf(map, target) : undefined;
    if (offset === undefined && !map && target < f.length) offset = target;
    if (offset === undefined || offset < 0 || offset >= f.length) {
      this.setStatus(`Branch target ${formatAddress(target)} is not mapped to this file.`, true);
      return;
    }
    this.history.push({ offset: l.startOffset, regionEnd: l.regionEnd, arch: l.arch });
    this.updateBackButton();
    void this.runAt(offset, f.length, true).then(() => {
      if (this.listing) {
        this.setStatus(
          `${this.statusEl.textContent} Â· followed ${formatAddress(target)} -> offset 0x${formatOffset(offset!, offsetDigits(f.length))}`,
        );
      }
      this.wrap.focus({ preventScroll: true });
    });
  }

  back(): boolean {
    const entry = this.history.pop();
    if (!entry) return false;
    this.updateBackButton();
    if (isDisasmArch(entry.arch)) this.archSel.value = entry.arch;
    this.updateArchLabel();
    void this.runAt(entry.offset, entry.regionEnd, true).then(() => this.wrap.focus({ preventScroll: true }));
    return true;
  }

  shutdown(): void {
    this.seq++;
    this.worker?.terminate();
    this.worker = undefined;
    this.api = undefined;
  }
}

export function createDisasm(host: DisasmHost): HexDisasm {
  return new Disasm(host);
}
