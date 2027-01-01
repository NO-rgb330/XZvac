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
import type { HexSignaturesResponse, HexStringsResponse } from '../../hex/worker-api';
import type { Finding } from '../../hex/signatures/types';
import {
  findingDetails,
  findingEnd,
  findingSize,
  findingSummary,
  findingsToCsv,
  findingsToJson,
} from '../../hex/signatures/export';
import type { RegexResponse, RegexTextsRequest } from '../../workers/regex.worker';
import { formatOffset, offsetDigits } from '../../hex/view';

export interface StringsJob {
  promise: Promise<HexStringsResponse>;
  cancel: () => void;
}

export interface FindingsJob {
  promise: Promise<HexSignaturesResponse>;
  cancel: () => void;
}

export type DrawerTab = 'findings' | 'strings';

export interface HexDrawerCallbacks {
  startStrings(minLength: number, onProgress: (done: number, total: number, count: number) => void): StringsJob;
  startFindings(align: number, onProgress: (done: number, total: number, count: number) => void): FindingsJob;
  /** Visible (show-low-filtered) findings for the minimap's Findings mode. */
  onFindings(findings: Finding[]): void;
  onShowFinding(finding: Finding): void;
  onCarve(finding: Finding, suggestedEnd: number): void;
  copy(text: string): Promise<boolean>;
  onJump(offset: number, length: number): void;
  onClose(): void;
  /** Format a file offset as a load address (or the em dash when unmapped). */
  formatAddress?(offset: number): string;
  /** Bookmark a finding's range. */
  onBookmark?(finding: Finding): void;
  /** Export the current low-confidence setting or findings list when restored. */
  restoredFindings?(): Finding[];
}

const HTML = `
<div class="hx-dw-head" role="tablist" aria-label="Hex drawer tabs">
  <button id="hx-dw-tab-findings" class="hx-dw-tab" type="button" role="tab" aria-selected="false">Findings</button>
  <button id="hx-dw-tab-strings" class="hx-dw-tab active" type="button" role="tab" aria-selected="true">Strings</button>
  <span id="hx-str-sub" class="hx-meta"></span>
  <span class="spacer"></span>
  <button id="hx-str-close" class="hx-btn" type="button" aria-label="Close drawer">x</button>
</div>
<div id="hx-dw-panel-findings" class="hx-dw-panel" role="tabpanel" aria-label="Findings" hidden>
  <div class="hx-dw-controls">
    <button id="hx-sig-scan" class="hx-btn hx-primary" type="button">Scan</button>
    <button id="hx-sig-cancel" class="hx-btn" type="button" hidden>Cancel</button>
    <label class="hx-field" for="hx-sig-align">Alignment</label>
    <select id="hx-sig-align" class="hx-select" aria-label="Signature scan alignment">
      <option value="1">Any offset</option>
      <option value="4">Aligned (4)</option>
      <option value="16">Aligned (16)</option>
      <option value="256">Aligned (256)</option>
      <option value="4096">Aligned (4096 flash)</option>
    </select>
    <label class="hx-check" title="Include low-confidence matches"><input id="hx-sig-low" type="checkbox"> Low confidence</label>
    <label class="hx-field" for="hx-sig-sort">Sort</label>
    <select id="hx-sig-sort" class="hx-select" aria-label="Sort findings">
      <option value="offset">Offset</option>
      <option value="size">Size</option>
      <option value="type">Type</option>
      <option value="confidence">Confidence</option>
    </select>
    <input id="hx-sig-filter" class="hx-goto hx-str-filter" type="search" placeholder="Filter findings" aria-label="Filter findings" spellcheck="false" autocomplete="off">
    <span id="hx-sig-status" class="hx-meta hx-str-status" role="status"></span>
    <span class="spacer"></span>
    <button id="hx-sig-copy" class="hx-btn" type="button" disabled>Copy details</button>
    <button id="hx-sig-bookmark" class="hx-btn" type="button" disabled title="Bookmark this finding's range (Ctrl+B)">Bookmark</button>
    <button id="hx-sig-carve" class="hx-btn" type="button" disabled>Carve</button>
    <button id="hx-sig-json" class="hx-btn" type="button">Export JSON</button>
    <button id="hx-sig-csv" class="hx-btn" type="button">Export CSV</button>
  </div>
  <div class="hx-str-wrap">
    <table class="hx-find-table">
      <thead><tr><th>Offset</th><th>Address</th><th>End</th><th>Size</th><th>Type</th><th>Confidence</th><th>Details</th></tr></thead>
      <tbody id="hx-sig-rows"></tbody>
    </table>
    <div id="hx-sig-empty" class="hx-empty">Click Scan to look for known binary structures.</div>
  </div>
  <div class="hx-dw-foot">
    <button id="hx-sig-prev" class="hx-btn" type="button">Prev</button>
    <span id="hx-sig-page" class="hx-meta">0 / 0</span>
    <button id="hx-sig-next" class="hx-btn" type="button">Next</button>
    <span id="hx-sig-msg" class="hx-meta hx-str-msg"></span>
  </div>
</div>
<div id="hx-dw-panel-strings" class="hx-dw-panel" role="tabpanel" aria-label="Strings">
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
</div>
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
  private readonly tabFindingsBtn: HTMLButtonElement;
  private readonly tabStringsBtn: HTMLButtonElement;
  private readonly findingsPanel: HTMLElement;
  private readonly stringsPanel: HTMLElement;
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
  // Findings tab.
  private readonly sigScanBtn: HTMLButtonElement;
  private readonly sigCancelBtn: HTMLButtonElement;
  private readonly sigAlignSel: HTMLSelectElement;
  private readonly sigLowChk: HTMLInputElement;
  private readonly sigSortSel: HTMLSelectElement;
  private readonly sigFilterInput: HTMLInputElement;
  private readonly sigStatusEl: HTMLElement;
  private readonly sigRowsEl: HTMLElement;
  private readonly sigEmptyEl: HTMLElement;
  private readonly sigPageEl: HTMLElement;
  private readonly sigMsgEl: HTMLElement;
  private readonly sigPrevBtn: HTMLButtonElement;
  private readonly sigNextBtn: HTMLButtonElement;
  private readonly sigCopyBtn: HTMLButtonElement;
  private readonly sigBookmarkBtn: HTMLButtonElement;
  private readonly sigCarveBtn: HTMLButtonElement;

  private activeTab: DrawerTab = 'strings';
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

  // Findings state.
  private findings: Finding[] = [];
  private filteredFindings: Finding[] = [];
  private findingPage = 0;
  private findingSelected: Finding | undefined;
  private findingsScanning = false;
  private findingsScanned = false;
  private findingsTruncated = false;
  private findingsCancelled = false;
  private findingScanToken = 0;
  private findingCancel: (() => void) | undefined;
  private nesting = new Map<Finding, number>();

  constructor(root: HTMLElement, private readonly callbacks: HexDrawerCallbacks) {
    root.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => root.querySelector('#' + id) as T;
    this.tabFindingsBtn = q<HTMLButtonElement>('hx-dw-tab-findings');
    this.tabStringsBtn = q<HTMLButtonElement>('hx-dw-tab-strings');
    this.findingsPanel = q('hx-dw-panel-findings');
    this.stringsPanel = q('hx-dw-panel-strings');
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
    this.sigScanBtn = q<HTMLButtonElement>('hx-sig-scan');
    this.sigCancelBtn = q<HTMLButtonElement>('hx-sig-cancel');
    this.sigAlignSel = q<HTMLSelectElement>('hx-sig-align');
    this.sigLowChk = q<HTMLInputElement>('hx-sig-low');
    this.sigSortSel = q<HTMLSelectElement>('hx-sig-sort');
    this.sigFilterInput = q<HTMLInputElement>('hx-sig-filter');
    this.sigStatusEl = q('hx-sig-status');
    this.sigRowsEl = q('hx-sig-rows');
    this.sigEmptyEl = q('hx-sig-empty');
    this.sigPageEl = q('hx-sig-page');
    this.sigMsgEl = q('hx-sig-msg');
    this.sigPrevBtn = q<HTMLButtonElement>('hx-sig-prev');
    this.sigNextBtn = q<HTMLButtonElement>('hx-sig-next');
    this.sigCopyBtn = q<HTMLButtonElement>('hx-sig-copy');
    this.sigBookmarkBtn = q<HTMLButtonElement>('hx-sig-bookmark');
    this.sigCarveBtn = q<HTMLButtonElement>('hx-sig-carve');
    hideLabel(this.emptyEl);
    hideLabel(this.sigEmptyEl);

    this.tabFindingsBtn.addEventListener('click', () => this.setTab('findings'));
    this.tabStringsBtn.addEventListener('click', () => this.setTab('strings'));
    this.sigScanBtn.addEventListener('click', () => this.startFindingsScan());
    this.sigCancelBtn.addEventListener('click', () => this.cancelFindingsScan());
    this.sigLowChk.addEventListener('change', () => this.onFindingFilterChange());
    this.sigSortSel.addEventListener('change', () => this.onFindingFilterChange());
    this.sigFilterInput.addEventListener('input', () => this.onFindingFilterChange());
    this.sigPrevBtn.addEventListener('click', () => {
      if (this.findingPage > 0) {
        this.findingPage--;
        this.renderFindings();
      }
    });
    this.sigNextBtn.addEventListener('click', () => {
      if ((this.findingPage + 1) * PAGE_SIZE < this.filteredFindings.length) {
        this.findingPage++;
        this.renderFindings();
      }
    });
    this.sigCopyBtn.addEventListener('click', () => this.copyFindingDetails());
    this.sigBookmarkBtn.addEventListener('click', () => {
      if (this.findingSelected) this.callbacks.onBookmark?.(this.findingSelected);
    });
    this.sigCarveBtn.addEventListener('click', () => this.carveSelected());
    q<HTMLButtonElement>('hx-sig-json').addEventListener('click', () => this.exportFindings('json'));
    q<HTMLButtonElement>('hx-sig-csv').addEventListener('click', () => this.exportFindings('csv'));
    this.sigRowsEl.addEventListener('click', (e) => this.onFindingClick(e));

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

  /** New file or new scan context. If autoScan is true (drawer open), the active tab scans. */
  setFile(length: number, name: string, autoScan: boolean): void {
    this.scanToken++;
    this.stopScan();
    this.stopRegex();
    this.filterToken++;
    this.regexError = '';
    this.findingScanToken++;
    this.stopFindingsScan();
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
    this.resetFindingsState();
    this.callbacks.onFindings([]);
    this.subEl.textContent = name ? `${name} (${length.toLocaleString('en-US')} bytes)` : '';
    this.setStatus('');
    this.setFindingStatus('');
    this.setFindingMessage('');
    this.render();
    this.renderFindings();
    if (autoScan && this.fileLength > 0) {
      if (this.activeTab === 'findings') this.startFindingsScan();
      else this.startScan();
    }
  }

  /** Format an offset as an address for the Address columns. */
  private addressText(offset: number): string {
    return this.callbacks.formatAddress?.(offset) ?? '—';
  }

  /** Refresh rows after the address mapping or show-address setting changed. */
  refreshAddresses(): void {
    if (!this.scanning) this.render();
    if (!this.findingsScanning) this.renderFindings();
  }

  /** Load findings from a session file without rescanning (metadata only). */
  restoreFindings(findings: Finding[]): void {
    if (this.findingsScanning) return;
    this.findings = findings.map((f) => ({ ...f, reasons: [...f.reasons] }));
    this.findingsScanned = true;
    this.findingSelected = undefined;
    this.findingPage = 0;
    this.sigFilterInput.value = '';
    this.applyFindingFilters();
  }

  /** Current findings (for saving a session). */
  currentFindings(): Finding[] {
    return this.findings.map((f) => ({ ...f }));
  }

  /** Called after the drawer becomes visible, optionally switching tab first. */
  show(tab?: DrawerTab): void {
    if (tab) this.activeTab = tab;
    this.activateTab();
  }

  private setTab(tab: DrawerTab): void {
    this.activeTab = tab;
    this.activateTab();
  }

  private activateTab(): void {
    const findings = this.activeTab === 'findings';
    this.tabFindingsBtn.classList.toggle('active', findings);
    this.tabFindingsBtn.setAttribute('aria-selected', findings ? 'true' : 'false');
    this.tabStringsBtn.classList.toggle('active', !findings);
    this.tabStringsBtn.setAttribute('aria-selected', findings ? 'false' : 'true');
    this.findingsPanel.hidden = !findings;
    this.stringsPanel.hidden = findings;
    if (findings) {
      if (this.fileLength > 0 && !this.findingsScanned && !this.findingsScanning) this.startFindingsScan();
      else this.renderFindings();
    } else if (this.fileLength > 0 && !this.hasScanned && !this.scanning) this.startScan();
    else this.render();
  }

  // ------------------------------------------------------------------ findings scanning / filtering

  private resetFindingsState(): void {
    this.findings = [];
    this.filteredFindings = [];
    this.findingSelected = undefined;
    this.nesting.clear();
    this.findingPage = 0;
    this.findingsScanning = false;
    this.findingsScanned = false;
    this.findingsTruncated = false;
    this.findingsCancelled = false;
    this.findingCancel = undefined;
    this.sigCancelBtn.hidden = true;
    this.sigScanBtn.disabled = false;
    this.sigLowChk.checked = false;
    this.sigSortSel.value = 'offset';
    this.sigFilterInput.value = '';
    this.sigAlignSel.value = '1';
  }

  private stopFindingsScan(): void {
    const cancel = this.findingCancel;
    this.findingCancel = undefined;
    if (cancel) cancel();
  }

  private cancelFindingsScan(): void {
    if (!this.findingsScanning) return;
    this.stopFindingsScan();
    this.setFindingStatus('Cancelling...');
  }

  private startFindingsScan(): void {
    if (this.fileLength <= 0) {
      this.setFindingStatus('Open a file first.', true);
      return;
    }
    this.findingScanToken++;
    this.stopFindingsScan();
    this.findings = [];
    this.filteredFindings = [];
    this.findingSelected = undefined;
    this.nesting.clear();
    this.findingPage = 0;
    this.findingsScanning = true;
    this.findingsScanned = false;
    this.findingsTruncated = false;
    this.findingsCancelled = false;
    this.setFindingMessage('');
    this.sigCancelBtn.hidden = false;
    this.sigScanBtn.disabled = true;
    this.callbacks.onFindings([]);
    this.setFindingStatus('Scanning 0%...');
    this.renderFindings();
    const token = this.findingScanToken;
    const align = Math.max(1, Math.floor(Number(this.sigAlignSel.value) || 1));
    const job = this.callbacks.startFindings(align, (done, total, count) => {
      if (token !== this.findingScanToken || !this.findingsScanning) return;
      const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 100;
      this.setFindingStatus(`Scanning ${pct}% — ${count} finding${count === 1 ? '' : 's'}`);
    });
    this.findingCancel = job.cancel;
    job.promise.then(
      (res) => {
        if (token !== this.findingScanToken) return;
        this.findingsScanning = false;
        this.findingCancel = undefined;
        this.sigCancelBtn.hidden = true;
        this.sigScanBtn.disabled = false;
        if (!res.ok) {
          this.findingsScanned = false;
          this.setFindingStatus(res.error || 'Scan failed.', true);
          this.renderFindings();
          return;
        }
        this.findings = res.findings;
        this.findingsTruncated = res.truncated;
        this.findingsCancelled = res.cancelled;
        this.findingsScanned = true;
        const n = this.findings.length.toLocaleString('en-US');
        this.setFindingStatus(
          res.cancelled
            ? `Scan cancelled — ${n} finding${this.findings.length === 1 ? '' : 's'}`
            : `${n} finding${this.findings.length === 1 ? '' : 's'}${res.truncated ? ' (cap reached)' : ''}`,
        );
        this.findingPage = 0;
        this.updateNesting();
        this.applyFindingFilters();
      },
      (error: unknown) => {
        if (token !== this.findingScanToken) return;
        this.findingsScanning = false;
        this.findingCancel = undefined;
        this.sigCancelBtn.hidden = true;
        this.sigScanBtn.disabled = false;
        this.findingsScanned = false;
        this.setFindingStatus(`Scan failed: ${(error as Error)?.message ?? String(error)}`, true);
        this.renderFindings();
      },
    );
  }

  private updateNesting(): void {
    this.nesting.clear();
    if (this.findings.length > 2000) return;
    for (const f of this.findings) {
      const fEnd = f.offset + (f.length ?? 0);
      let depth = 0;
      for (const p of this.findings) {
        if (p === f || p.length === undefined) continue;
        const pEnd = p.offset + p.length;
        if (p.offset <= f.offset && pEnd >= fEnd && (p.offset < f.offset || p.length > (f.length ?? 0))) depth++;
      }
      if (depth > 0) this.nesting.set(f, depth);
    }
  }

  private findingHaystack(f: Finding): string {
    const meta = Object.entries(f.meta).map(([k, v]) => `${k}=${v}`).join(' ');
    return `${f.type} ${f.confidence} ${f.reasons.join(' ')} ${meta} 0x${f.offset.toString(16)}`.toLowerCase();
  }

  private applyFindingFilters(): void {
    const showLow = this.sigLowChk.checked;
    const needle = this.sigFilterInput.value.trim().toLowerCase();
    const list = this.findings.filter(
      (f) => (showLow || f.confidence !== 'low') && (!needle || this.findingHaystack(f).includes(needle)),
    );
    const sort = this.sigSortSel.value;
    const rank = { high: 3, medium: 2, low: 1 } as const;
    list.sort((a, b) => {
      if (sort === 'size') return (b.length ?? -1) - (a.length ?? -1) || a.offset - b.offset;
      if (sort === 'type') return a.type.localeCompare(b.type) || a.offset - b.offset;
      if (sort === 'confidence') return rank[b.confidence] - rank[a.confidence] || a.offset - b.offset;
      return a.offset - b.offset || (b.length ?? 0) - (a.length ?? 0) || a.type.localeCompare(b.type);
    });
    this.filteredFindings = list;
    this.callbacks.onFindings(this.findings.filter((f) => showLow || f.confidence !== 'low'));
    this.renderFindings();
  }

  private onFindingFilterChange(): void {
    this.findingPage = 0;
    this.applyFindingFilters();
  }

  private renderFindings(): void {
    if (this.findingsScanning) {
      this.sigRowsEl.replaceChildren();
      this.sigEmptyEl.hidden = false;
      this.sigEmptyEl.textContent = 'Scanning...';
      this.sigPageEl.textContent = '0 / 0';
      this.sigPrevBtn.disabled = true;
      this.sigNextBtn.disabled = true;
      this.sigCopyBtn.disabled = true;
      this.sigBookmarkBtn.disabled = true;
      this.sigCarveBtn.disabled = true;
      return;
    }
    const total = this.filteredFindings.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (this.findingPage >= pages) this.findingPage = pages - 1;
    if (this.findingPage < 0) this.findingPage = 0;
    const start = this.findingPage * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);
    this.sigPrevBtn.disabled = this.findingPage <= 0;
    this.sigNextBtn.disabled = end >= total;
    this.sigPageEl.textContent = total ? `${start + 1}-${end} of ${total}` : '0 / 0';
    const selectedVisible = this.findingSelected !== undefined && this.filteredFindings.includes(this.findingSelected);
    this.sigCopyBtn.disabled = !selectedVisible;
    this.sigBookmarkBtn.disabled = !selectedVisible;
    this.sigCarveBtn.disabled = !selectedVisible;
    this.sigRowsEl.replaceChildren();
    if (!total) {
      this.sigEmptyEl.hidden = false;
      if (!this.findingsScanned) this.sigEmptyEl.textContent = 'Click Scan to look for known binary structures.';
      else if (this.findings.length === 0) this.sigEmptyEl.textContent = 'No known structures found.';
      else this.sigEmptyEl.textContent = 'No findings match the filter.';
      return;
    }
    this.sigEmptyEl.hidden = true;
    const digits = offsetDigits(this.fileLength);
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      const f = this.filteredFindings[i]!;
      const tr = document.createElement('tr');
      tr.dataset.index = String(i);
      if (f === this.findingSelected) tr.className = 'active';
      const cell = (text: string): HTMLTableCellElement => {
        const td = document.createElement('td');
        td.textContent = text;
        return td;
      };
      const endOff = findingEnd(f);
      const depth = this.nesting.get(f) ?? 0;
      const typeText = `${'  '.repeat(Math.min(depth, 6))}${depth ? '↳ ' : ''}${f.type}`;
      const details = findingDetails(f);
      const detailsCell = cell(details);
      detailsCell.className = 'hx-find-details';
      detailsCell.title = details;
      tr.title = 'Click to jump to this structure';
      tr.append(
        cell(formatOffset(f.offset, digits)),
        cell(this.addressText(f.offset)),
        cell(endOff === undefined ? '—' : formatOffset(endOff, digits)),
        cell(findingSize(f)),
        cell(typeText),
        cell(f.confidence),
        detailsCell,
      );
      frag.append(tr);
    }
    this.sigRowsEl.append(frag);
  }

  private onFindingClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    const tr = target?.closest('tr[data-index]') as HTMLTableRowElement | null;
    if (!tr) return;
    const f = this.filteredFindings[Number(tr.dataset.index)];
    if (!f) return;
    this.findingSelected = f;
    this.renderFindings();
    this.callbacks.onShowFinding(f);
    this.setFindingMessage(`${f.type} at 0x${f.offset.toString(16).toUpperCase()} — ${f.confidence} confidence.`);
  }

  private nextFindingOffset(f: Finding): number {
    let best = Number.POSITIVE_INFINITY;
    for (const x of this.findings) {
      if (x.offset > f.offset && x.offset < best) best = x.offset;
    }
    return Number.isFinite(best) ? best : this.fileLength;
  }

  private copyFindingDetails(): void {
    const f = this.findingSelected;
    if (!f) return;
    void this.callbacks.copy(findingSummary(f)).then(
      (ok) => {
        if (ok) this.setFindingMessage(`Copied details for ${f.type}.`);
        else this.setFindingMessage('The clipboard is blocked by the browser.', true);
      },
      () => this.setFindingMessage('The clipboard is blocked by the browser.', true),
    );
  }

  private carveSelected(): void {
    const f = this.findingSelected;
    if (!f) return;
    this.callbacks.onCarve(f, this.nextFindingOffset(f));
  }

  private exportFindings(kind: 'json' | 'csv'): void {
    if (!this.findings.length) {
      this.setFindingMessage('Nothing to export.', true);
      return;
    }
    const content = kind === 'json' ? findingsToJson(this.findings) : findingsToCsv(this.findings);
    const blob = new Blob([content], { type: kind === 'json' ? 'application/json' : 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `findings.${kind}`;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setFindingMessage(`Exported ${this.findings.length.toLocaleString('en-US')} findings as ${kind.toUpperCase()}.`);
  }

  private setFindingStatus(text: string, err = false): void {
    this.sigStatusEl.textContent = text;
    this.sigStatusEl.classList.toggle('err', err);
  }

  private setFindingMessage(text: string, err = false): void {
    this.sigMsgEl.textContent = text;
    this.sigMsgEl.classList.toggle('err', err);
  }

  shutdown(): void {
    this.scanToken++;
    this.stopScan();
    this.stopRegex();
    this.findingScanToken++;
    this.stopFindingsScan();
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
      tr.append(cell(offsetText), cell(this.addressText(s.offset)), cell(String(s.length)), cell(ENCODING_LABEL.get(s.encoding) ?? s.encoding), cell(CATEGORY_LABEL.get(s.category) ?? s.category));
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
