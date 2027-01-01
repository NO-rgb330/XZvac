/**
 * Lazy Disassembly tab UI (milestone 7). Loaded on first open of the Disasm
 * page in the Tools panel; its worker and Capstone WASM are only fetched when
 * a disassembly request runs.
 */
import * as Comlink from 'comlink';
import type { AddressMap } from '../../hex/address';
import { addressOf, formatAddress, offsetOf, segmentForOffset } from '../../hex/address';
import type { ByteSource } from '../../hex/source';
import { readSymbolLabels } from '../../hex/symbols';
import { formatOffset, offsetDigits } from '../../hex/view';
import {
  DISASM_ARCHS,
  detectDisasmArch,
  disasmToJson,
  disasmToText,
  guessFunctionLabels,
  isDisasmArch,
  type DisasmArch,
  type DisasmDetection,
  type DisasmInstruction,
  type DisasmWorkerApi,
} from '../../hex/disasm';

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
  <div id="hx-dis-detect" class="hx-meta"></div>
  <div id="hx-dis-warn" class="hx-tools-warn" role="alert" hidden></div>
  <div id="hx-dis-status" class="hx-meta hx-tools-status" role="status"></div>
  <div id="hx-dis-wrap" class="hx-dis-wrap" tabindex="0" aria-label="Disassembly listing">
    <table class="hx-dis-table">
      <thead><tr><th>Offset</th><th>Address</th><th>Bytes</th><th>Mnemonic</th><th>Operands</th></tr></thead>
      <tbody id="hx-dis-rows"></tbody>
    </table>
    <div id="hx-dis-empty" class="hx-empty">Open a file, choose an architecture and click Disassemble.</div>
  </div>
  <div class="hx-meta">Click a branch target to follow it; Alt+Left goes back. Scroll to the bottom to load the next 4 KB. Guessed function starts are marked (guess).</div>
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
    this.backBtn.addEventListener('click', () => {
      this.back();
    });
    this.rowsEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button.hx-dis-target') as HTMLButtonElement | null;
      if (!btn) return;
      const target = Number(btn.dataset.target);
      if (Number.isFinite(target)) this.followTarget(target);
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

  private labelFor(addr: number): { text: string; guess: boolean } | undefined {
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
      if (!mnCell) return;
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
          : 'ELF/PE symbol label from the file symbol table';
      } else if (existing) {
        existing.remove();
      }
    });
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
