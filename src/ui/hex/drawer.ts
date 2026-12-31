/**
 * Bottom drawer: Strings view (milestone 3). Lazy-loaded in its own chunk.
 * Shows offset/address/length/encoding/category/text with category, encoding,
 * text and disposable-worker regex filters, secret masking until clicked,
 * pagination, and TXT/CSV export.
 */
import {
  STRING_CATEGORIES,
  STRING_ENCODINGS,
  formatStringsCsv,
  formatStringsText,
  type HexString,
  type StringCategoryFilter,
} from '../../hex/strings';
import type { HexStringsResponse } from '../../hex/worker-api';
import type { RegexResponse, RegexTextsRequest } from '../../workers/regex.worker';
import { formatOffset, offsetDigits } from '../../hex/view';

export interface StringsJob {
  promise: Promise<HexStringsResponse>;
  cancel: () => void;
}

export interface HexDrawerCallbacks {
  startStrings(minLength: number, onProgress: (done: number, total: number, count: number) => void): StringsJob;
  onJump(offset: number, length: number): void;
  onClose(): void;
}

const HTML = `
<div class="hx-dw-head">
  <strong>Strings</strong>
  <span id="hx-str-sub" class="hx-meta"></span>
  <span class="spacer"></span>
  <button id="hx-str-close" class="hx-btn" type="button" aria-label="Close strings drawer">x</button>
</div>
<div class="hx-dw-controls">
  <label class="hx-field" for="hx-str-min">Min length</label>
  <input id="hx-str-min" class="hx-goto hx-str-min" type="number" min="1" max="4096" value="4" aria-label="Minimum string length">
  <button id="hx-str-scan" class="hx-btn hx-primary" type="button">Scan</button>
  <button id="hx-str-cancel" class="hx-btn" type="button" hidden>Cancel</button>
  <label class="hx-field" for="hx-str-cat">Category</label>
  <select id="hx-str-cat" class="hx-select" aria-label="String category"></select>
  <label class="hx-field" for="hx-str-enc">Encoding</label>
  <select id="hx-str-enc" class="hx-select" aria-label="String encoding"></select>
  <input id="hx-str-filter" class="hx-goto hx-str-filter" type="search" placeholder="Text filter" aria-label="Text filter" spellcheck="false" autocomplete="off">
  <input id="hx-str-regex" class="hx-goto hx-str-regex" type="text" placeholder="Regex filter" aria-label="Regular expression filter" spellcheck="false" autocomplete="off">
  <span id="hx-str-status" class="hx-meta hx-str-status" role="status"></span>
  <span class="spacer"></span>
  <button id="hx-str-export-txt" class="hx-btn" type="button">Export text</button>
  <button id="hx-str-export-csv" class="hx-btn" type="button">Export CSV</button>
</div>
<div class="hx-str-wrap">
  <table class="hx-str-table">
    <thead><tr><th>Offset</th><th>Address</th><th>Length</th><th>Encoding</th><th>Category</th><th>Text</th></tr></thead>
    <tbody id="hx-str-rows"></tbody>
  </table>
  <div id="hx-str-empty" class="hx-empty">Click Scan to list strings.</div>
</div>
<div class="hx-dw-foot">
  <button id="hx-str-prev" class="hx-btn" type="button">Prev</button>
  <span id="hx-str-page" class="hx-meta">0 / 0</span>
  <button id="hx-str-next" class="hx-btn" type="button">Next</button>
  <span id="hx-str-msg" class="hx-meta hx-str-msg"></span>
</div>`;

const PAGE_SIZE = 100;
const REGEX_TIMEOUT_MS = 3000;
const REGEX_DEBOUNCE_MS = 200;
const CATEGORY_LABEL = new Map(STRING_CATEGORIES.map((c) => [c.id, c.label]));
const ENCODING_LABEL = new Map(STRING_ENCODINGS.map((e) => [e.id, e.label]));

function hideLabel(el: HTMLElement): void {
  el.hidden = true;
}

export class HexDrawer {
  private readonly subEl: HTMLElement;
  private readonly minInput: HTMLInputElement;
  private readonly scanBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly catSel: HTMLSelectElement;
  private readonly encSel: HTMLSelectElement;
  private readonly filterInput: HTMLInputElement;
  private readonly regexInput: HTMLInputElement;
  private readonly statusEl: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly pageEl: HTMLElement;
  private readonly msgEl: HTMLElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;

  private fileLength = 0;
  private fileName = '';
  private strings: HexString[] = [];
  private filtered: HexString[] = [];
  private revealed = new Set<string>();
  private page = 0;
  private scanning = false;
  private hasScanned = false;
  private truncated = false;
  private cancelled = false;
  private scanToken = 0;
  private cancelActive: (() => void) | undefined;

  private filterToken = 0;
  private regexDebounce: number | undefined;
  private regexTimer: number | undefined;
  private regexWorker: Worker | undefined;
  private regexError = '';

  constructor(root: HTMLElement, private readonly callbacks: HexDrawerCallbacks) {
    root.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => root.querySelector('#' + id) as T;
    this.subEl = q('hx-str-sub');
    this.minInput = q<HTMLInputElement>('hx-str-min');
    this.scanBtn = q<HTMLButtonElement>('hx-str-scan');
    this.cancelBtn = q<HTMLButtonElement>('hx-str-cancel');
    this.catSel = q<HTMLSelectElement>('hx-str-cat');
    this.encSel = q<HTMLSelectElement>('hx-str-enc');
    this.filterInput = q<HTMLInputElement>('hx-str-filter');
    this.regexInput = q<HTMLInputElement>('hx-str-regex');
    this.statusEl = q('hx-str-status');
    this.rowsEl = q('hx-str-rows');
    this.emptyEl = q('hx-str-empty');
    this.pageEl = q('hx-str-page');
    this.msgEl = q('hx-str-msg');
    this.prevBtn = q<HTMLButtonElement>('hx-str-prev');
    this.nextBtn = q<HTMLButtonElement>('hx-str-next');
    hideLabel(this.emptyEl);

    for (const cat of STRING_CATEGORIES) {
      const o = document.createElement('option');
      o.value = cat.id;
      o.textContent = cat.label;
      this.catSel.append(o);
    }
    for (const enc of STRING_ENCODINGS) {
      const o = document.createElement('option');
      o.value = enc.id;
      o.textContent = enc.label;
      this.encSel.append(o);
    }

    q<HTMLButtonElement>('hx-str-close').addEventListener('click', () => this.callbacks.onClose());
    this.scanBtn.addEventListener('click', () => this.startScan());
    this.cancelBtn.addEventListener('click', () => this.cancelScan());
    this.catSel.addEventListener('change', () => {
      this.page = 0;
      this.applyFilters();
    });
    this.encSel.addEventListener('change', () => {
      this.page = 0;
      this.applyFilters();
    });
    this.filterInput.addEventListener('input', () => {
      this.page = 0;
      this.applyFilters();
    });
    this.regexInput.addEventListener('input', () => {
      this.page = 0;
      if (this.regexDebounce !== undefined) clearTimeout(this.regexDebounce);
      this.regexDebounce = window.setTimeout(() => {
        this.regexDebounce = undefined;
        this.applyFilters();
      }, REGEX_DEBOUNCE_MS);
    });
    this.regexInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.regexDebounce !== undefined) {
          clearTimeout(this.regexDebounce);
          this.regexDebounce = undefined;
        }
        this.page = 0;
        this.applyFilters();
      }
    });
    this.prevBtn.addEventListener('click', () => {
      if (this.page > 0) {
        this.page--;
        this.render();
      }
    });
    this.nextBtn.addEventListener('click', () => {
      if ((this.page + 1) * PAGE_SIZE < this.filtered.length) {
        this.page++;
        this.render();
      }
    });
    q<HTMLButtonElement>('hx-str-export-txt').addEventListener('click', () => this.exportStrings('txt'));
    q<HTMLButtonElement>('hx-str-export-csv').addEventListener('click', () => this.exportStrings('csv'));
    this.rowsEl.addEventListener('click', (e) => this.onRowClick(e));
  }

  /** New file or new scan context. If autoScan is true (drawer open), scanning starts. */
  setFile(length: number, name: string, autoScan: boolean): void {
    this.scanToken++;
    this.stopScan();
    this.stopRegex();
    this.filterToken++;
    this.regexError = '';
    this.fileLength = Math.max(0, length);
    this.fileName = name;
    this.strings = [];
    this.filtered = [];
    this.revealed.clear();
    this.page = 0;
    this.scanning = false;
    this.hasScanned = false;
    this.truncated = false;
    this.cancelled = false;
    this.cancelBtn.hidden = true;
    this.scanBtn.disabled = false;
    this.regexInput.value = '';
    this.filterInput.value = '';
    this.catSel.value = 'all';
    this.encSel.value = 'all';
    this.minInput.value = '4';
    this.setMessage('');
    this.subEl.textContent = name ? `${name} (${length.toLocaleString('en-US')} bytes)` : '';
    this.setStatus('');
    this.render();
    if (autoScan && this.fileLength > 0) this.startScan();
  }

  /** Called after the drawer becomes visible. */
  show(): void {
    if (this.fileLength > 0 && !this.hasScanned && !this.scanning) this.startScan();
    else this.render();
  }

  shutdown(): void {
    this.scanToken++;
    this.stopScan();
    this.stopRegex();
    if (this.regexDebounce !== undefined) {
      clearTimeout(this.regexDebounce);
      this.regexDebounce = undefined;
    }
    this.filterToken++;
  }

  // ------------------------------------------------------------------ scanning

  private startScan(): void {
    if (this.fileLength <= 0) {
      this.setStatus('Open a file first.', true);
      return;
    }
    this.scanToken++;
    this.stopScan();
    this.stopRegex();
    this.filterToken++;
    this.regexError = '';
    const rawMin = Number(this.minInput.value);
    const minLength = Number.isFinite(rawMin) ? Math.max(1, Math.min(4096, Math.floor(rawMin))) : 4;
    this.minInput.value = String(minLength);
    this.strings = [];
    this.filtered = [];
    this.revealed.clear();
    this.page = 0;
    this.scanning = true;
    this.hasScanned = false;
    this.truncated = false;
    this.cancelled = false;
    this.regexInput.value = '';
    this.setMessage('');
    this.cancelBtn.hidden = false;
    this.scanBtn.disabled = true;
    this.setStatus('Scanning 0%...');
    this.render();
    const token = this.scanToken;
    const job = this.callbacks.startStrings(minLength, (done, total, count) => {
      if (token !== this.scanToken || !this.scanning) return;
      const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 100;
      this.setStatus(`Scanning ${pct}% — ${count.toLocaleString('en-US')} strings`);
    });
    this.cancelActive = job.cancel;
    job.promise.then(
      (res) => {
        if (token !== this.scanToken) return;
        this.scanning = false;
        this.cancelActive = undefined;
        this.cancelBtn.hidden = true;
        this.scanBtn.disabled = false;
        if (!res.ok) {
          this.hasScanned = false;
          this.setStatus(res.error || 'Scan failed.', true);
          this.render();
          return;
        }
        this.strings = res.strings;
        this.truncated = res.truncated;
        this.cancelled = res.cancelled;
        this.hasScanned = true;
        const n = this.strings.length.toLocaleString('en-US');
        const suffix = res.cancelled
          ? `Scan cancelled — ${n} string${this.strings.length === 1 ? '' : 's'}`
          : `${n} string${this.strings.length === 1 ? '' : 's'}${res.truncated ? ' (result cap reached)' : ''}`;
        this.setStatus(suffix);
        this.page = 0;
        this.applyFilters();
      },
      (error: unknown) => {
        if (token !== this.scanToken) return;
        this.scanning = false;
        this.cancelActive = undefined;
        this.cancelBtn.hidden = true;
        this.scanBtn.disabled = false;
        this.hasScanned = false;
        this.setStatus(`Scan failed: ${(error as Error)?.message ?? String(error)}`, true);
        this.render();
      },
    );
  }

  private stopScan(): void {
    const cancel = this.cancelActive;
    this.cancelActive = undefined;
    if (cancel) cancel();
  }

  private cancelScan(): void {
    if (!this.scanning) return;
    this.stopScan();
    this.setStatus('Cancelling...');
  }

  // ------------------------------------------------------------------ filtering

  private baseFiltered(): HexString[] {
    const cat = this.catSel.value as StringCategoryFilter;
    const enc = this.encSel.value;
    const needle = this.filterInput.value.trim().toLowerCase();
    return this.strings.filter((s) => {
      if (cat !== 'all' && s.category !== cat) return false;
      if (enc !== 'all' && s.encoding !== enc) return false;
      if (needle && !s.text.toLowerCase().includes(needle)) return false;
      return true;
    });
  }

  private stopRegex(): void {
    if (this.regexTimer !== undefined) {
      clearTimeout(this.regexTimer);
      this.regexTimer = undefined;
    }
    if (this.regexWorker) {
      this.regexWorker.terminate();
      this.regexWorker = undefined;
    }
  }

  private applyFilters(): void {
    const token = ++this.filterToken;
    this.stopRegex();
    this.regexError = '';
    const base = this.baseFiltered();
    const pattern = this.regexInput.value;
    if (!pattern) {
      this.filtered = base;
      this.render();
      return;
    }
    if (!base.length) {
      this.filtered = [];
      this.render();
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('../../workers/regex.worker.ts', import.meta.url), {
        type: 'module',
        name: 'xzvac-hex-regex',
      });
    } catch {
      this.filtered = [];
      this.regexError = 'Regex worker could not start.';
      this.render();
      return;
    }
    this.regexWorker = worker;
    this.setStatus('Applying regex...');
    let settled = false;
    const texts = base.map((s) => s.text);
    const cleanup = (): void => {
      if (this.regexWorker === worker) this.regexWorker = undefined;
      worker.terminate();
    };
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      if (token !== this.filterToken) return;
      this.regexError = 'Regex took too long and was stopped.';
      this.filtered = [];
      this.render();
    }, REGEX_TIMEOUT_MS);
    this.regexTimer = timer;
    worker.onmessage = (e: MessageEvent<RegexResponse>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (this.regexTimer === timer) this.regexTimer = undefined;
      cleanup();
      if (token !== this.filterToken) return;
      const res = e.data;
      if (!res.ok) {
        this.regexError = `Regex error: ${res.error ?? 'invalid pattern'}`;
        this.filtered = [];
      } else {
        const keep = new Set(res.indices ?? []);
        this.filtered = base.filter((_, i) => keep.has(i));
        if (res.truncated) this.setMessage('Regex stopped at the match cap.', true);
      }
      this.page = 0;
      this.render();
    };
    worker.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (this.regexTimer === timer) this.regexTimer = undefined;
      cleanup();
      if (token !== this.filterToken) return;
      this.regexError = 'Regex worker failed.';
      this.filtered = [];
      this.page = 0;
      this.render();
    };
    const req: RegexTextsRequest = { kind: 'texts', pattern, flags: '', texts, maxMatches: texts.length };
    worker.postMessage(req);
  }

  // ------------------------------------------------------------------ rendering / export

  private keyFor(s: HexString): string {
    return `${s.offset}:${s.length}:${s.encoding}`;
  }

  private render(): void {
    if (this.scanning) {
      this.rowsEl.replaceChildren();
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = 'Scanning...';
      this.pageEl.textContent = '0 / 0';
      this.prevBtn.disabled = true;
      this.nextBtn.disabled = true;
      return;
    }
    if (this.regexError) {
      this.rowsEl.replaceChildren();
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = this.regexError;
    }
    const total = this.filtered.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (this.page >= pages) this.page = pages - 1;
    if (this.page < 0) this.page = 0;
    const start = this.page * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);
    this.prevBtn.disabled = this.page <= 0;
    this.nextBtn.disabled = end >= total;
    this.pageEl.textContent = total ? `${start + 1}-${end} of ${total}` : '0 / 0';
    if (this.regexError) return;
    this.rowsEl.replaceChildren();
    if (!total) {
      this.emptyEl.hidden = false;
      if (!this.hasScanned) this.emptyEl.textContent = 'Click Scan to list strings.';
      else if (this.strings.length === 0) this.emptyEl.textContent = `No strings found (min length ${this.minInput.value || '4'}).`;
      else this.emptyEl.textContent = 'No strings match the filters.';
      return;
    }
    this.emptyEl.hidden = true;
    const digits = offsetDigits(this.fileLength);
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      const s = this.filtered[i]!;
      const tr = document.createElement('tr');
      tr.dataset.index = String(i);
      tr.title = 'Click to jump to this string';
      const cell = (text: string): HTMLTableCellElement => {
        const td = document.createElement('td');
        td.textContent = text;
        return td;
      };
      const offsetText = formatOffset(s.offset, digits);
      tr.append(cell(offsetText), cell('—'), cell(String(s.length)), cell(ENCODING_LABEL.get(s.encoding) ?? s.encoding), cell(CATEGORY_LABEL.get(s.category) ?? s.category));
      const textCell = document.createElement('td');
      textCell.className = 'hx-str-text';
      const key = this.keyFor(s);
      if (s.category === 'secret' && !this.revealed.has(key)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hx-str-reveal';
        btn.textContent = '•••••• (possible secret - click to reveal)';
        textCell.append(btn);
      } else {
        const span = document.createElement('span');
        span.textContent = s.text + (s.truncated ? '… [cut]' : '');
        textCell.append(span);
        if (s.category === 'secret') textCell.title = 'Possible secret; click the row to jump';
      }
      tr.append(textCell);
      frag.append(tr);
    }
    this.rowsEl.append(frag);
  }

  private onRowClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const tr = target.closest('tr[data-index]') as HTMLTableRowElement | null;
    if (!tr) return;
    const idx = Number(tr.dataset.index);
    const s = this.filtered[idx];
    if (!s) return;
    const reveal = target.closest('.hx-str-reveal');
    if (reveal) {
      const key = this.keyFor(s);
      if (this.revealed.has(key)) this.revealed.delete(key);
      else this.revealed.add(key);
      this.render();
      return;
    }
    this.callbacks.onJump(s.offset, s.length);
  }

  private exportStrings(kind: 'txt' | 'csv'): void {
    if (!this.filtered.length) {
      this.setMessage('Nothing to export.', true);
      return;
    }
    const content = kind === 'csv' ? formatStringsCsv(this.filtered) : formatStringsText(this.filtered);
    const blob = new Blob([content], { type: kind === 'csv' ? 'text/csv' : 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `strings.${kind}`;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setMessage(`Exported ${this.filtered.length.toLocaleString('en-US')} strings as ${kind.toUpperCase()}.`);
  }

  private setStatus(text: string, err = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('err', err);
  }

  private setMessage(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
  }
}
