/**
 * Hex Analyser tab: read-only virtualised grid (milestone 1) plus selection,
 * copy-as, inspector/transform preview and chunk-safe search (milestone 2).
 * Inspector lives in its own lazy chunk; files are never loaded whole.
 */
import * as Comlink from 'comlink';
import type { CoreApi, TabFileEntry } from '../../shell/protocol';
import { formatBytes } from '../../shell/format';
import type { ToolController } from '../tool';
import { uploadsEnabled } from '../upload-gate';
import { BlobSource, type ByteSource } from '../../hex/source';
import { clampOffset, parseOffset } from '../../hex/offset';
import { formatOffset, offsetDigits } from '../../hex/view';
import type { HexSearchRequest, TextEncoding, NumberEndian } from '../../hex/search';
import type { EntropyMapData } from '../../hex/entropy';
import type { HexSignaturesRequest, HexSignaturesResponse, HexStringsResponse, HexWorkerApi } from '../../hex/worker-api';
import type { Finding } from '../../hex/signatures/types';

import { HexGrid, type HexSelection } from './grid';
import type { HexMinimap, MapMode } from './minimap';
import type { HexInspector } from './inspector';
import type { DrawerTab, FindingsJob, HexDrawer, StringsJob } from './drawer';
import type { HexToolsController, HexToolsHost } from './tools-types';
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
    <label class="hx-field" for="hx-map-mode">Map</label>
    <select id="hx-map-mode" class="hx-select" aria-label="Minimap mode"><option value="entropy">Entropy mean</option><option value="entropy-max">Entropy max</option><option value="class">Byte class</option><option value="findings">Findings</option></select>
    <button id="hx-findings-toggle" class="hx-btn" type="button" aria-pressed="false" title="Open the Findings scanner drawer">Findings</button>
    <button id="hx-drawer-toggle" class="hx-btn" type="button" aria-pressed="false" title="Open or close the Strings drawer (D)">Strings</button>
    <button id="hx-insp-toggle" class="hx-btn" type="button" aria-pressed="true" title="Show or hide the Inspector (I)">Inspector</button>
    <button id="hx-contrast" class="hx-btn" type="button" aria-pressed="false" title="High-contrast byte colours">Contrast</button>
    <button id="hx-edit-badge" class="hx-badge" type="button" aria-pressed="false" title="Files open read-only; click for edit mode">Read-only</button>
  </div>
  <div class="hx-bar">
    <label class="hx-field" for="hx-goto">Go to</label>
    <input id="hx-goto" class="hx-goto" type="text" spellcheck="false" autocomplete="off" placeholder="0x400, 64K, +32, end-16" aria-label="Go to offset">
    <button id="hx-go-btn" class="hx-btn hx-primary" type="button">Go</button>
    <span id="hx-cursor" class="hx-meta">Offset --</span>
    <span id="hx-selection" class="hx-meta">Selection: none</span>
    <span class="hx-msg" id="hx-msg" role="status"></span>
    <span class="spacer"></span>
    <button id="hx-find-toggle" class="hx-btn" type="button" title="Find bytes, text or a number (Ctrl+F)">Find</button>
    <button id="hx-tools-btn" class="hx-btn" type="button">Tools</button>
    <label class="hx-field" for="hx-copy-fmt">Copy as</label>
    <select id="hx-copy-fmt" class="hx-select" aria-label="Copy as format"><option value="hex">Hex (DE AD BE EF)</option><option value="plain">Plain (deadbeef)</option><option value="c">C array</option><option value="python">Python bytes</option><option value="base64">Base64</option><option value="text">Text</option></select>
    <button id="hx-copy-btn" class="hx-btn" type="button" title="Copy the selection (Ctrl+C)">Copy</button>
  </div>
  <div id="hx-findbar" class="hx-findbar" hidden>
    <select id="hx-search-mode" class="hx-select" aria-label="Search mode">
      <option value="hex">Hex</option>
      <option value="text">Text</option>
      <option value="number">Number</option>
    </select>
    <input id="hx-search-pattern" class="hx-goto hx-search-input" type="text" spellcheck="false" autocomplete="off" placeholder="48 8B ?? ??" aria-label="Search pattern">
    <select id="hx-search-encoding" class="hx-select" aria-label="Text encoding">
      <option value="utf8">UTF-8</option>
      <option value="ascii">ASCII</option>
      <option value="utf16le">UTF-16 LE</option>
      <option value="utf16be">UTF-16 BE</option>
    </select>
    <label id="hx-search-case-wrap" class="hx-check" title="Ignore case for ASCII letters"><input id="hx-search-case" type="checkbox"> Aa</label>
    <select id="hx-search-size" class="hx-select" aria-label="Number size" hidden>
      <option value="2">u16</option>
      <option value="4">u32</option>
      <option value="8">u64</option>
    </select>
    <select id="hx-search-endian" class="hx-select" aria-label="Number byte order" hidden>
      <option value="le">LE</option>
      <option value="be">BE</option>
    </select>
    <button id="hx-search-run" class="hx-btn hx-primary" type="button">Find</button>
    <button id="hx-search-cancel" class="hx-btn" type="button" hidden>Cancel</button>
    <button id="hx-search-prev" class="hx-btn" type="button" title="Previous match (Shift+F3)">Prev</button>
    <span id="hx-search-count" class="hx-meta">0 / 0</span>
    <button id="hx-search-next" class="hx-btn" type="button" title="Next match (F3)">Next</button>
    <span id="hx-search-progress" class="hx-meta hx-search-progress" role="status"></span>
    <span class="spacer"></span>
    <button id="hx-search-close" class="hx-btn" type="button" aria-label="Close find bar">x</button>
  </div>
  <div class="hx-body">
    <div id="hx-grid"></div>
    <div id="hx-map-wrap" class="hx-map-wrap" hidden>
      <canvas id="hx-minimap" class="hx-minimap" aria-label="Entropy and byte-class minimap"></canvas>
      <div id="hx-map-view" class="hx-map-view"></div>
    </div>
    <div id="hx-resize" class="hx-resize" role="separator" aria-orientation="vertical" title="Drag to resize the Inspector"></div>
    <aside id="hx-inspector" class="hx-inspector" aria-label="Inspector"></aside>
    <div id="hx-empty" class="hx-empty">Open any file with 'hex &lt;file&gt;', the Open button, or drop a file here.</div>
  </div>
  <div id="hx-drawer-resize" class="hx-drawer-resize" hidden title="Drag to resize the Strings drawer"></div>
  <section id="hx-drawer" class="hx-drawer" hidden aria-label="Strings"></section>
  <div id="hx-picker" class="hx-picker" hidden role="dialog" aria-modal="true" aria-label="Open a file from XZvac">
    <div class="hx-picker-box">
      <div class="hx-picker-head"><strong>Open a file from XZvac</strong><span id="hx-picker-count" class="hx-meta"></span><span class="spacer"></span><button id="hx-picker-close" class="hx-btn" type="button" aria-label="Close file picker">x</button></div>
      <input id="hx-picker-filter" class="hx-goto hx-picker-filter" type="search" placeholder="Filter files..." aria-label="Filter files" spellcheck="false" autocomplete="off">
      <div id="hx-picker-list" class="hx-picker-list" role="listbox" aria-label="Files in XZvac"></div>
    </div>
  </div>
</div>`;

const INSPECTOR_WIDTH_KEY = 'xzvac:hex:inspectorWidth';
const DEFAULT_INSPECTOR_WIDTH = 360;
const DRAWER_HEIGHT_KEY = 'xzvac:hex:drawerHeight';
const MAP_MODE_KEY = 'xzvac:hex:mapMode';
const DEFAULT_DRAWER_HEIGHT = 300;

export class HexTab implements ToolController {
  readonly kind = 'hex' as const;
  readonly title = 'Hex Analyser';

  private readonly panel = document.getElementById('tab-hex') as HTMLElement;
  private readonly wrapEl: HTMLElement;
  private readonly gridHost: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly fileEl: HTMLElement;
  private readonly sizeEl: HTMLElement;
  private readonly shaEl: HTMLElement;
  private readonly bprSel: HTMLSelectElement;
  private readonly gotoInput: HTMLInputElement;
  private readonly cursorEl: HTMLElement;
  private readonly selectionEl: HTMLElement;
  private readonly msgEl: HTMLElement;
  private readonly pickerEl: HTMLElement;
  private readonly pickerListEl: HTMLElement;
  private readonly pickerFilterEl: HTMLInputElement;
  private readonly pickerCountEl: HTMLElement;
  private readonly pickerCloseBtn: HTMLButtonElement;
  private readonly fileInput: HTMLInputElement;
  private readonly copyFmtSel: HTMLSelectElement;
  private readonly inspectorEl: HTMLElement;
  private readonly resizeEl: HTMLElement;
  private readonly mapWrap: HTMLElement;
  private readonly mapModeSel: HTMLSelectElement;
  private readonly findingsToggleBtn: HTMLButtonElement;
  private readonly drawerToggleBtn: HTMLButtonElement;
  private readonly drawerEl: HTMLElement;
  private readonly drawerResizeEl: HTMLElement;
  private minimap: HexMinimap | undefined;
  private minimapLoading = false;
  private minimapQueue: Array<(m: HexMinimap) => void> = [];
  private mapMode: MapMode = 'entropy';
  private readonly inspectorToggleBtn: HTMLButtonElement;
  private readonly findbar: HTMLElement;
  private readonly findToggleBtn: HTMLButtonElement;
  private readonly searchModeSel: HTMLSelectElement;
  private readonly searchPattern: HTMLInputElement;
  private readonly searchEncodingSel: HTMLSelectElement;
  private readonly searchCaseWrap: HTMLElement;
  private readonly searchCaseChk: HTMLInputElement;
  private readonly searchSizeSel: HTMLSelectElement;
  private readonly searchEndianSel: HTMLSelectElement;
  private readonly searchCountEl: HTMLElement;
  private readonly searchProgressEl: HTMLElement;
  private readonly searchCancelBtn: HTMLButtonElement;
  private readonly searchRunBtn: HTMLButtonElement;
  private readonly searchPrevBtn: HTMLButtonElement;
  private readonly searchNextBtn: HTMLButtonElement;
  private readonly grid: HexGrid;
  private inspector: HexInspector | undefined;
  private inspectorLoading = false;
  private inspectorOpen = true;
  private drawer: HexDrawer | undefined;
  private drawerLoading = false;
  private drawerOpen = false;
  private drawerTab: DrawerTab = 'strings';
  private fileName = '';
  private readonly editBadge: HTMLButtonElement;
  private tools: HexToolsController | undefined;
  private toolsLoading = false;
  private toolQueue: Array<(t: HexToolsController) => void> = [];
  private baseSource: ByteSource | undefined;
  private baseBlob: Blob | undefined;
  private baseLength = 0;
  private editMode = false;
  private addressFormat: ((offset: number) => string) | undefined;
  private findingsState: Finding[] = [];

  private source: ByteSource | undefined;
  private blob: Blob | undefined;
  private path: string | undefined;
  private fileLength = 0;
  private openSeq = 0;
  private fileSeq = 0;
  private nextJob = 0;
  private activeHashJob = 0;
  private activeSearchJob = 0;
  private activeStringsJob = 0;
  private activeFindingsJob = 0;
  private worker: Worker | undefined;
  private workerApi: Comlink.Remote<HexWorkerApi> | undefined;
  private mapWorker: Worker | undefined;
  private mapWorkerApi: Comlink.Remote<HexWorkerApi> | undefined;
  private activeMapJob = 0;
  private mapSeq = 0;
  private pickerOpen = false;
  private pickerSeq = 0;
  private files: TabFileEntry[] = [];
  private shutdownFlag = false;

  private matches: number[] = [];
  private matchLength = 0;
  private matchIndex = -1;
  private matchTruncated = false;
  private searchSeq = 0;

  constructor(private readonly core: CoreApi) {
    this.panel.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => this.panel.querySelector('#' + id) as T;
    this.wrapEl = this.panel.querySelector('.hx-wrap') as HTMLElement;
    this.gridHost = q('hx-grid');
    this.emptyEl = q('hx-empty');
    this.fileEl = q('hx-file');
    this.sizeEl = q('hx-size');
    this.shaEl = q('hx-sha');
    this.bprSel = q<HTMLSelectElement>('hx-bpr');
    this.gotoInput = q<HTMLInputElement>('hx-goto');
    this.cursorEl = q('hx-cursor');
    this.selectionEl = q('hx-selection');
    this.msgEl = q('hx-msg');
    this.pickerEl = q('hx-picker');
    this.pickerListEl = q('hx-picker-list');
    this.pickerFilterEl = q<HTMLInputElement>('hx-picker-filter');
    this.pickerCountEl = q('hx-picker-count');
    this.pickerCloseBtn = q<HTMLButtonElement>('hx-picker-close');
    this.fileInput = q<HTMLInputElement>('hx-file-input');
    this.copyFmtSel = q<HTMLSelectElement>('hx-copy-fmt');
    this.inspectorEl = q('hx-inspector');
    this.resizeEl = q('hx-resize');
    this.mapWrap = q('hx-map-wrap');
    this.mapModeSel = q<HTMLSelectElement>('hx-map-mode');
    this.findingsToggleBtn = q<HTMLButtonElement>('hx-findings-toggle');
    this.drawerToggleBtn = q<HTMLButtonElement>('hx-drawer-toggle');
    this.drawerEl = q('hx-drawer');
    this.drawerResizeEl = q('hx-drawer-resize');
    this.inspectorToggleBtn = q<HTMLButtonElement>('hx-insp-toggle');
    this.findbar = q('hx-findbar');
    this.findToggleBtn = q<HTMLButtonElement>('hx-find-toggle');
    this.searchModeSel = q<HTMLSelectElement>('hx-search-mode');
    this.searchPattern = q<HTMLInputElement>('hx-search-pattern');
    this.searchEncodingSel = q<HTMLSelectElement>('hx-search-encoding');
    this.searchCaseWrap = q('hx-search-case-wrap');
    this.searchCaseChk = q<HTMLInputElement>('hx-search-case');
    this.searchSizeSel = q<HTMLSelectElement>('hx-search-size');
    this.searchEndianSel = q<HTMLSelectElement>('hx-search-endian');
    this.searchCountEl = q('hx-search-count');
    this.searchProgressEl = q('hx-search-progress');
    this.searchCancelBtn = q<HTMLButtonElement>('hx-search-cancel');
    this.searchRunBtn = q<HTMLButtonElement>('hx-search-run');
    this.searchPrevBtn = q<HTMLButtonElement>('hx-search-prev');
    this.searchNextBtn = q<HTMLButtonElement>('hx-search-next');
    this.editBadge = q<HTMLButtonElement>('hx-edit-badge');

    this.copyFmtSel.value = 'hex';
    this.applyInspectorWidth(this.loadInspectorWidth());
    this.setSearchMode();
    let contrast = false;
    try {
      contrast = localStorage.getItem('xzvac:hex:contrast') === '1';
    } catch {
      /* preference is optional */
    }
    const contrastBtn = q<HTMLButtonElement>('hx-contrast');
    const applyContrast = (on: boolean): void => {
      this.wrapEl.classList.toggle('hx-contrast', on);
      contrastBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    applyContrast(contrast);
    contrastBtn.addEventListener('click', () => {
      contrast = !contrast;
      applyContrast(contrast);
      try {
        localStorage.setItem('xzvac:hex:contrast', contrast ? '1' : '0');
      } catch {
        /* preference is optional */
      }
    });

    this.grid = new HexGrid(this.gridHost, {
      onCursor: (offset) => {
        this.updateCursor(offset);
        this.refreshInspector();
      },
      onSelection: (selection) => {
        this.updateSelection(selection);
        this.refreshInspector();
      },
      onView: (start, end) => {
        const length = this.fileLength;
        this.withMinimap((m) => m.updateView(start, end, length));
      },
      onError: (message) => this.msg(`Could not read bytes: ${message}`, true),
    });
    try {
      const saved = localStorage.getItem(MAP_MODE_KEY);
      if (saved === 'entropy' || saved === 'entropy-max' || saved === 'class' || saved === 'findings') this.mapMode = saved;
    } catch {
      /* preference is optional */
    }
    this.mapModeSel.value = this.mapMode;
    this.ensureMinimap();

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
    q<HTMLButtonElement>('hx-copy-btn').addEventListener('click', () => void this.copySelection());
    this.editBadge.addEventListener('click', () => this.whenTools((t) => t.toggleEditMode()));
    q<HTMLButtonElement>('hx-tools-btn').addEventListener('click', () => this.whenTools());
    this.inspectorToggleBtn.addEventListener('click', () => this.toggleInspector());
    this.resizeEl.addEventListener('mousedown', (e) => this.startResize(e));
    this.mapModeSel.addEventListener('change', () => {
      const mode = this.mapModeSel.value as MapMode;
      this.mapMode = mode;
      this.withMinimap((m) => m.setMode(mode));
      try {
        localStorage.setItem(MAP_MODE_KEY, mode);
      } catch {
        /* preference is optional */
      }
    });
    this.drawerToggleBtn.addEventListener('click', () => this.toggleDrawerTab('strings'));
    this.findingsToggleBtn.addEventListener('click', () => this.toggleDrawerTab('findings'));
    this.drawerResizeEl.addEventListener('mousedown', (e) => this.startDrawerResize(e));
    this.findToggleBtn.addEventListener('click', () => {
      if (this.findbar.hidden) this.openFindbar();
      else this.closeFindbar();
    });
    q<HTMLButtonElement>('hx-search-close').addEventListener('click', () => this.closeFindbar());
    this.searchModeSel.addEventListener('change', () => this.setSearchMode());
    this.searchRunBtn.addEventListener('click', () => this.runSearch());
    this.searchCancelBtn.addEventListener('click', () => this.cancelSearch(true));
    this.searchPrevBtn.addEventListener('click', () => this.nextMatch(-1));
    this.searchNextBtn.addEventListener('click', () => this.nextMatch(1));
    this.searchPattern.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.runSearch();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFindbar();
      }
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
    this.panel.addEventListener('keydown', (e) => this.onPanelKey(e));
    // The Hex tab owns file drops so a dropped file opens in place (not imported).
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
    this.withMinimap((m) => m.resize());
    this.grid.focus();
  }

  private withMinimap(fn: (m: HexMinimap) => void): void {
    if (this.minimap) fn(this.minimap);
    else this.minimapQueue.push(fn);
  }

  private ensureMinimap(): void {
    if (this.minimap || this.minimapLoading) return;
    this.minimapLoading = true;
    void import('./minimap')
      .then(({ HexMinimap }) => {
        this.minimapLoading = false;
        if (this.minimap) return;
        const minimap = new HexMinimap(this.mapWrap, {
          onSeek: (offset) => {
            if (!this.source) return;
            const target = clampOffset(offset, this.fileLength);
            this.grid.goToOffset(target);
            this.msg(`Jumped to 0x${formatOffset(target, offsetDigits(this.fileLength))} via the minimap.`);
          },
        });
        minimap.setMode(this.mapMode);
        this.minimap = minimap;
        for (const action of this.minimapQueue) action(minimap);
        this.minimapQueue = [];
      })
      .catch((e: unknown) => {
        this.minimapLoading = false;
        this.msg(`The minimap could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  onHide(): void {
    /* nothing to pause */
  }

  requestClose(): boolean {
    return !this.tools || this.tools.confirmDiscard(true);
  }

  // ------------------------------------------------------------------ tools host

  private whenTools(action?: (t: HexToolsController) => void): void {
    if (!this.shutdownFlag && this.tools) {
      if (action) action(this.tools);
      else this.tools.open();
      return;
    }
    this.toolQueue.push(action ?? ((t) => t.open()));
    this.loadTools();
  }

  private loadTools(): void {
    if (this.toolsLoading || this.shutdownFlag) return;
    this.toolsLoading = true;
    void import('./tools')
      .then(({ createTools }) => {
        this.toolsLoading = false;
        if (this.shutdownFlag || this.tools) return;
        const t = (this.tools = createTools(this as unknown as HexToolsHost));
        for (const fn of this.toolQueue.splice(0)) fn(t);
      })
      .catch((e: unknown) => {
        this.toolsLoading = false;
        this.msg(`The Hex tools could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  focus(): void {
    this.grid.focus();
  }

  shutdown(): void {
    this.shutdownFlag = true;
    this.openSeq++;
    this.fileSeq++;
    this.tools?.shutdown();
    this.tools?.onFileClosed();
    this.toolQueue = [];
    this.tools = undefined;
    this.toolsLoading = false;
    this.cancelSearch(false);
    this.searchSeq++;
    this.matchIndex = -1;
    this.matches = [];
    this.matchLength = 0;
    this.matchTruncated = false;
    this.searchCountEl.textContent = '0 / 0';
    this.searchProgressEl.textContent = '';
    this.searchCancelBtn.hidden = true;
    this.closeFindbar();
    this.cancelHash();
    this.cancelStringsJob();
    this.cancelFindingsJob();
    this.cancelEntropyMap();
    this.workerApi = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.mapWorkerApi = undefined;
    this.mapWorker?.terminate();
    this.mapWorker = undefined;
    this.blob = undefined;
    this.baseBlob = undefined;
    this.baseSource = undefined;
    this.baseLength = 0;
    this.addressFormat = undefined;
    this.findingsState = [];
    this.source = undefined;
    this.path = undefined;
    this.fileName = '';
    this.fileLength = 0;
    this.files = [];
    this.closePicker();
    this.inspector?.reset();
    this.drawer?.shutdown();
    this.drawerOpen = false;
    this.drawerEl.hidden = true;
    this.drawerResizeEl.hidden = true;
    this.drawerToggleBtn.setAttribute('aria-pressed', 'false');
    this.findingsToggleBtn.setAttribute('aria-pressed', 'false');
    this.grid.setAnnotations([]);
    this.grid.setSource(undefined);
    this.withMinimap((m) => m.setFile(0));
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

  async openPath(path: string, offset?: number): Promise<void> {
    if (this.tools && !this.tools.confirmDiscard(false)) return;
    const seq = ++this.openSeq;
    this.msg(`Opening ${path.slice(path.lastIndexOf('/') + 1)}...`);
    try {
      const res = await this.core.tabOpenBinary(path);
      if (seq !== this.openSeq || this.shutdownFlag) return;
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.loadBlob(res.blob, res.name, res.path, offset);
    } catch (e) {
      if (seq !== this.openSeq || this.shutdownFlag) return;
      this.msg(`The file could not be opened: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private openExternal(file: File): void {
    if (this.tools && !this.tools.confirmDiscard(false)) return;
    this.openSeq++;
    this.loadBlob(file, file.name, undefined, undefined);
  }

  private loadBlob(blob: Blob, name: string, path: string | undefined, offset: number | undefined): void {
    this.shutdownFlag = false;
    const seq = ++this.fileSeq;
    this.cancelHash();
    this.cancelSearch(false);
    this.searchSeq++;
    this.matches = [];
    this.matchLength = 0;
    this.matchIndex = -1;
    this.matchTruncated = false;
    this.searchCountEl.textContent = '0 / 0';
    this.searchProgressEl.textContent = '';
    this.cancelEntropyMap();
    this.cancelStringsJob();
    this.cancelFindingsJob();
    this.grid.setAnnotations([]);
    this.grid.setModifiedRanges([]);
    this.findingsState = [];
    this.addressFormat = undefined;
    this.grid.setAddressColumn(false, undefined);
    this.tools?.onFileClosed();
    this.blob = blob;
    this.path = path;
    this.fileName = name;
    this.fileLength = blob.size;
    const source = new BlobSource(blob);
    this.source = source;
    this.baseSource = source;
    this.baseBlob = blob;
    this.baseLength = blob.size;
    const bpr = Number(this.bprSel.value) || 16;
    const initial = offset === undefined ? 0 : clampOffset(offset, blob.size);
    this.grid.setSource(source, bpr, initial);
    this.fileEl.textContent = name;
    this.fileEl.title = path ?? name;
    this.sizeEl.textContent = formatBytes(blob.size);
    this.sizeEl.classList.remove('hx-len-changed');
    this.shaEl.textContent = 'SHA-256: ...';
    this.shaEl.title = 'SHA-256';
    this.emptyEl.hidden = blob.size > 0;
    this.emptyEl.textContent = blob.size > 0 ? '' : 'This file is empty (0 bytes).';
    this.closePicker();
    this.updateCursor(this.grid.cursorOffset);
    this.updateSelection(undefined);
    this.msg(`Opened ${name} (${formatBytes(blob.size)}).`);
    this.grid.focus();
    this.inspector?.reset();
    this.ensureInspector();
    this.refreshInspector();
    this.withMinimap((m) => m.setFile(blob.size));
    this.withMinimap((m) => m.setFindings([]));
    this.drawer?.setFile(blob.size, name, this.drawerOpen);
    this.tools?.onFileOpened();
    const start = (): void => {
      if (seq === this.fileSeq && !this.shutdownFlag) this.startHash(blob, seq);
    };
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 1000 });
    else window.setTimeout(start, 150);
    window.setTimeout(() => {
      if (seq === this.fileSeq && !this.shutdownFlag) this.startEntropyMap(blob, seq);
    }, 150);
  }

  // ------------------------------------------------------------------ minimap / map worker

  private cancelEntropyMap(): void {
    this.mapSeq++;
    if (this.activeMapJob && this.mapWorkerApi) {
      void this.mapWorkerApi.cancel(this.activeMapJob).catch(() => undefined);
    }
    this.activeMapJob = 0;
  }

  private ensureMapWorker(): Comlink.Remote<HexWorkerApi> | undefined {
    if (this.mapWorkerApi) return this.mapWorkerApi;
    try {
      const worker = new Worker(new URL('../../workers/hex.worker.ts', import.meta.url), {
        type: 'module',
        name: 'xzvac-hex-map',
      });
      worker.addEventListener('error', (e) => {
        if (this.mapWorker !== worker) return;
        this.mapWorker = undefined;
        this.mapWorkerApi = undefined;
        this.activeMapJob = 0;
        worker.terminate();
        this.msg(`The Hex map worker stopped: ${e.message || 'unknown error'}`, true);
      });
      this.mapWorker = worker;
      this.mapWorkerApi = Comlink.wrap<HexWorkerApi>(worker);
      return this.mapWorkerApi;
    } catch (e) {
      this.msg(`The Hex map worker could not start: ${(e as Error)?.message ?? String(e)}`, true);
      return undefined;
    }
  }

  private startEntropyMap(blob: Blob, seq: number): void {
    this.cancelEntropyMap();
    const api = this.ensureMapWorker();
    if (!api) return;
    const runSeq = this.mapSeq;
    const jobId = ++this.nextJob;
    this.activeMapJob = jobId;
    const onMap = Comlink.proxy((map: EntropyMapData) => {
      if (runSeq !== this.mapSeq || seq !== this.fileSeq || jobId !== this.activeMapJob) return;
      this.withMinimap((m) => m.setMap(map));
    });
    api.entropy(blob, jobId, { windowSize: 4096, bins: 1024 }, undefined, onMap).then(
      (res) => {
        if (runSeq !== this.mapSeq || seq !== this.fileSeq || jobId !== this.activeMapJob) return;
        this.activeMapJob = 0;
        if (res.ok) this.withMinimap((m) => m.setMap(res.map));
        else this.msg(`The minimap could not be built: ${res.error}`, true);
      },
      (error: unknown) => {
        if (runSeq !== this.mapSeq || seq !== this.fileSeq || jobId !== this.activeMapJob) return;
        this.activeMapJob = 0;
        this.msg(`The minimap could not be built: ${(error as Error)?.message ?? String(error)}`, true);
      },
    );
  }

  // ------------------------------------------------------------------ Strings drawer

  private cancelStringsJob(): void {
    if (this.activeStringsJob && this.workerApi) {
      const jobId = this.activeStringsJob;
      this.activeStringsJob = 0;
      void this.workerApi.cancel(jobId).catch(() => undefined);
    }
  }

  private startStringsJob(minLength: number, onProgress: (done: number, total: number, count: number) => void): StringsJob {
    const api = this.ensureWorker();
    const blob = this.blob;
    if (!api || !blob) {
      const res: HexStringsResponse = { ok: false, error: 'Open a file first.' };
      return { promise: Promise.resolve(res), cancel: () => undefined };
    }
    this.cancelStringsJob();
    const jobId = ++this.nextJob;
    const fileSeq = this.fileSeq;
    this.activeStringsJob = jobId;
    const progress = Comlink.proxy(onProgress);
    const promise = api.strings(blob, jobId, { minLength, maxStrings: 100000 }, progress).then(
      (res): HexStringsResponse => {
        if (fileSeq === this.fileSeq && this.activeStringsJob === jobId) this.activeStringsJob = 0;
        if (fileSeq !== this.fileSeq) return { ok: false, error: 'The file changed.' };
        return res;
      },
      (error: unknown): HexStringsResponse => {
        if (fileSeq === this.fileSeq && this.activeStringsJob === jobId) this.activeStringsJob = 0;
        return { ok: false, error: (error as Error)?.message ?? String(error) };
      },
    );
    return {
      promise,
      cancel: () => {
        if (this.activeStringsJob === jobId) this.activeStringsJob = 0;
        void api.cancel(jobId).catch(() => undefined);
      },
    };
  }

  private cancelFindingsJob(): void {
    if (this.activeFindingsJob && this.workerApi) {
      const jobId = this.activeFindingsJob;
      this.activeFindingsJob = 0;
      void this.workerApi.cancel(jobId).catch(() => undefined);
    }
  }

  private startFindingsJob(align: number, onProgress: (done: number, total: number, count: number) => void): FindingsJob {
    const api = this.ensureWorker();
    const blob = this.blob;
    if (!api || !blob) {
      const res: HexSignaturesResponse = { ok: false, error: 'Open a file first.' };
      return { promise: Promise.resolve(res), cancel: () => undefined };
    }
    this.cancelFindingsJob();
    const jobId = ++this.nextJob;
    const fileSeq = this.fileSeq;
    this.activeFindingsJob = jobId;
    const progress = Comlink.proxy(onProgress);
    const promise = (async (): Promise<HexSignaturesResponse> => {
      try {
        const custom = await this.core.tabReadText('/home/user/hex-signatures.json').catch(() => undefined);
        const request: HexSignaturesRequest = custom?.ok && custom.text.trim() ? { align, customText: custom.text } : { align };
        const res = await api.signatures(blob, jobId, request, progress);
        if (fileSeq === this.fileSeq && this.activeFindingsJob === jobId) this.activeFindingsJob = 0;
        if (fileSeq !== this.fileSeq) return { ok: false, error: 'The file changed.' };
        return res;
      } catch (error) {
        if (fileSeq === this.fileSeq && this.activeFindingsJob === jobId) this.activeFindingsJob = 0;
        return { ok: false, error: (error as Error)?.message ?? String(error) };
      }
    })();
    return {
      promise,
      cancel: () => {
        if (this.activeFindingsJob === jobId) this.activeFindingsJob = 0;
        void api.cancel(jobId).catch(() => undefined);
      },
    };
  }

  private showFinding(finding: Finding): void {
    if (!this.source) return;
    const start = clampOffset(finding.offset, this.fileLength);
    const headerLength = Math.max(1, Math.min(finding.headerLength ?? 16, this.fileLength - start));
    this.grid.selectRange(start, start + headerLength - 1);
    const annotations = (finding.fields ?? [])
      .map((field, idx) => ({
        start: start + field.offset,
        end: start + field.offset + Math.max(1, field.size) - 1,
        label: field.name,
        shade: idx,
      }))
      .filter((a) => a.start < this.fileLength && a.end >= a.start)
      .map((a) => ({ ...a, end: Math.min(this.fileLength - 1, a.end) }));
    this.grid.setAnnotations(annotations);
    this.msg(`${finding.type} at 0x${formatOffset(start, offsetDigits(this.fileLength))} (${finding.confidence} confidence): ${finding.reasons.join('; ')}`);
  }

  private async carveFinding(finding: Finding, suggestedEnd: number): Promise<void> {
    const blob = this.blob;
    if (!blob) {
      this.msg('Open a file first.', true);
      return;
    }
    // Loaded on demand so the hot Hex tab chunk stays inside its 15 KB budget.
    const { carveName, carveRange } = await import('../../hex/signatures/carve');
    const start = Math.max(0, Math.min(finding.offset, blob.size));
    let end: number;
    if (finding.length !== undefined) {
      const range = carveRange(finding.offset, finding.length, blob.size);
      if (!range) {
        this.msg('The finding has no bytes to carve.', true);
        return;
      }
      end = range.end;
    } else {
      const suggested = Math.max(start + 1, Math.min(blob.size, suggestedEnd));
      const answer = window.prompt(
        `Length unknown for ${finding.type}. Enter an end offset (decimal, 0x hex, +N, end or end-N). Next finding starts at 0x${suggested.toString(16).toUpperCase()}.`,
        String(suggested),
      );
      if (answer === null) return;
      const parsed = parseOffset(answer, { length: blob.size, current: start });
      if (parsed === undefined) {
        this.msg(`'${answer}' is not an end offset.`, true);
        return;
      }
      if (parsed <= start || parsed > blob.size) {
        this.msg(`End offset must be after 0x${start.toString(16).toUpperCase()} and no larger than the file (${formatBytes(blob.size)}).`, true);
        return;
      }
      end = Math.min(blob.size, parsed);
    }
    if (end <= start) {
      this.msg('The finding has no bytes to carve.', true);
      return;
    }
    const name = carveName(finding);
    this.downloadBlob(name, blob.slice(start, end));
    this.msg(`Carved ${formatBytes(end - start)} from 0x${formatOffset(start, offsetDigits(this.fileLength))} as ${name}.`);
  }

  private ensureDrawer(): void {
    if (this.drawer || this.drawerLoading) return;
    this.drawerLoading = true;
    void import('./drawer')
      .then(({ HexDrawer }) => {
        this.drawerLoading = false;
        if (this.drawer) return;
        this.drawer = new HexDrawer(this.drawerEl, {
          startStrings: (minLength, onProgress) => this.startStringsJob(minLength, onProgress),
          startFindings: (align, onProgress) => this.startFindingsJob(align, onProgress),
          onFindings: (findings) => {
            this.findingsState = findings;
            this.withMinimap((m) => m.setFindings(findings));
          },
          onShowFinding: (finding) => this.showFinding(finding),
          onCarve: (finding, suggestedEnd) => void this.carveFinding(finding, suggestedEnd),
          copy: (text) => this.copyText(text),
          onJump: (offset, length) => {
            if (!this.source) return;
            this.grid.selectRange(offset, offset + Math.max(1, length) - 1);
            this.msg(`Jumped to string at 0x${formatOffset(offset, offsetDigits(this.fileLength))}.`);
          },
          onClose: () => this.closeDrawer(),
          formatAddress: (offset) => (this.addressFormat ? this.addressFormat(offset) : '—'),
          onBookmark: (finding) => {
            const length = Math.max(1, finding.length ?? finding.headerLength ?? 1);
            this.whenTools((t) => t.addBookmarkRange(finding.offset, length, finding.type));
          },
        });
        this.drawer.setFile(this.fileLength, this.fileName, false);
        if (this.findingsState.length) this.drawer.restoreFindings(this.findingsState);
        if (this.drawerOpen) this.drawer.show(this.drawerTab);
      })
      .catch((e: unknown) => {
        this.drawerLoading = false;
        this.msg(`The drawer could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private loadDrawerHeight(): number {
    try {
      const n = Number(localStorage.getItem(DRAWER_HEIGHT_KEY));
      if (Number.isFinite(n) && n >= 140 && n <= 700) return Math.round(n);
    } catch {
      /* preference is optional */
    }
    return DEFAULT_DRAWER_HEIGHT;
  }

  private applyDrawerHeight(height: number): void {
    const max = Math.max(140, Math.min(700, window.innerHeight - 180));
    const clamped = Math.max(140, Math.min(max, Math.round(height)));
    this.drawerEl.style.height = `${clamped}px`;
  }

  private updateDrawerButtons(): void {
    this.drawerToggleBtn.setAttribute('aria-pressed', this.drawerOpen && this.drawerTab === 'strings' ? 'true' : 'false');
    this.findingsToggleBtn.setAttribute('aria-pressed', this.drawerOpen && this.drawerTab === 'findings' ? 'true' : 'false');
  }

  private openDrawer(tab: DrawerTab = this.drawerTab): void {
    this.drawerTab = tab;
    if (!this.drawerOpen) {
      this.drawerOpen = true;
      this.drawerEl.hidden = false;
      this.drawerResizeEl.hidden = false;
      this.applyDrawerHeight(this.loadDrawerHeight());
      this.grid.refreshLayout();
      this.withMinimap((m) => m.resize());
    }
    this.updateDrawerButtons();
    this.ensureDrawer();
    if (this.drawer) this.drawer.show(tab);
  }

  private closeDrawer(): void {
    if (!this.drawerOpen) {
      this.updateDrawerButtons();
      return;
    }
    this.drawerOpen = false;
    this.drawerEl.hidden = true;
    this.drawerResizeEl.hidden = true;
    this.updateDrawerButtons();
    this.grid.refreshLayout();
    this.withMinimap((m) => m.resize());
    if (!this.shutdownFlag) this.grid.focus();
  }

  private toggleDrawerTab(tab: DrawerTab): void {
    if (this.drawerOpen && this.drawerTab === tab) this.closeDrawer();
    else this.openDrawer(tab);
  }

  private startDrawerResize(event: MouseEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const wrapRect = this.wrapEl.getBoundingClientRect();
    const move = (e: MouseEvent): void => {
      this.applyDrawerHeight(wrapRect.bottom - e.clientY);
      this.grid.refreshLayout();
      this.withMinimap((m) => m.resize());
    };
    const up = (): void => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      try {
        localStorage.setItem(DRAWER_HEIGHT_KEY, String(Math.round(this.drawerEl.getBoundingClientRect().height)));
      } catch {
        /* preference is optional */
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  // ------------------------------------------------------------------ inspector / layout

  private ensureInspector(): void {
    if (this.inspector || this.inspectorLoading) return;
    this.inspectorLoading = true;
    void import('./inspector')
      .then(({ HexInspector }) => {
        this.inspectorLoading = false;
        if (this.inspector) return;
        this.inspector = new HexInspector(this.inspectorEl, {
          copy: (text) => this.copyText(text),
          msg: (text, err) => this.msg(text, err),
          writeBytes: (offset, bytes) => {
            if (!this.tools) return Promise.resolve({ ok: false, error: 'The Hex tools are still loading.' });
            return this.tools.writeBytes(offset, bytes);
          },
        });
        this.inspector.setEditMode(this.editMode);
        this.refreshInspector();
      })
      .catch((e: unknown) => {
        this.inspectorLoading = false;
        this.msg(`The Inspector could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private refreshInspector(): void {
    this.inspector?.update(this.source, this.grid.cursorOffset, this.fileLength, this.grid.selection);
  }

  private loadInspectorWidth(): number {
    try {
      const n = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY));
      return Number.isFinite(n) && n >= 220 && n <= 640 ? Math.round(n) : DEFAULT_INSPECTOR_WIDTH;
    } catch {
      return DEFAULT_INSPECTOR_WIDTH;
    }
  }

  private applyInspectorWidth(width: number): void {
    this.inspectorEl.style.width = `${width}px`;
  }

  private toggleInspector(): void {
    this.inspectorOpen = !this.inspectorOpen;
    this.inspectorEl.hidden = !this.inspectorOpen;
    this.resizeEl.hidden = !this.inspectorOpen;
    this.inspectorToggleBtn.setAttribute('aria-pressed', this.inspectorOpen ? 'true' : 'false');
    this.grid.refreshLayout();
  }

  private startResize(event: MouseEvent): void {
    if (event.button !== 0 || !this.inspectorOpen) return;
    event.preventDefault();
    const move = (e: MouseEvent): void => {
      const rect = this.inspectorEl.getBoundingClientRect();
      const width = Math.max(220, Math.min(640, Math.round(rect.right - e.clientX)));
      this.applyInspectorWidth(width);
      this.grid.refreshLayout();
    };
    const up = (): void => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const rect = this.inspectorEl.getBoundingClientRect();
      try {
        localStorage.setItem(INSPECTOR_WIDTH_KEY, String(Math.round(rect.width)));
      } catch {
        /* preference is optional */
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  // ------------------------------------------------------------------ key handling

  private onPanelKey(e: KeyboardEvent): void {
    const key = e.key.toLowerCase();
    const target = e.target as HTMLElement | null;
    const typing =
      target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT';
    if ((e.ctrlKey || e.metaKey) && key === 'f') {
      e.preventDefault();
      this.openFindbar();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'g') {
      e.preventDefault();
      this.gotoInput.focus();
      this.gotoInput.select();
      return;
    }
    const onGrid = target === this.gridHost || this.gridHost.contains(target);
    if (this.tools) {
      if (this.tools.keyDown(e, typing, onGrid)) return;
    } else if ((e.ctrlKey || e.metaKey) && key === 's') {
      e.preventDefault();
      this.whenTools((t) => void t.saveDefault());
      return;
    }
    if (e.key === 'F3') {
      e.preventDefault();
      this.nextMatch(e.shiftKey ? -1 : 1);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'c' && !typing) {
      e.preventDefault();
      void this.copySelection();
      return;
    }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && key === 'i') {
      e.preventDefault();
      this.toggleInspector();
      return;
    }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && key === 'd') {
      e.preventDefault();
      if (this.drawerOpen) this.closeDrawer();
      else this.openDrawer(this.drawerTab);
      return;
    }
    if (e.key === 'Escape') {
      if (this.pickerOpen) {
        e.preventDefault();
        this.closePicker();
        this.grid.focus();
      } else if (!this.findbar.hidden && target && this.findbar.contains(target)) {
        e.preventDefault();
        this.closeFindbar();
      } else if (!this.layerOpen() && this.grid.selection) {
        e.preventDefault();
        this.grid.clearSelection();
      }
    }
  }

  private layerOpen(): boolean {
    const layer = this.wrapEl.querySelector('.hx-tools-layer') as HTMLElement | null;
    return !!layer && !layer.hidden;
  }

  // ------------------------------------------------------------------ go to / cursor / selection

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
    if (raw.startsWith('@')) {
      this.whenTools((t) => {
        void t.goTo(raw);
        this.grid.focus();
      });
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

  private updateSelection(selection: HexSelection | undefined): void {
    if (!this.source || !selection) {
      this.selectionEl.textContent = 'Selection: none';
      return;
    }
    const count = selection.end - selection.start + 1;
    const digits = offsetDigits(this.fileLength);
    this.selectionEl.textContent = `Selection: 0x${formatOffset(selection.start, digits)}-0x${formatOffset(selection.end, digits)} (${count.toLocaleString('en-US')} byte${count === 1 ? '' : 's'})`;
  }

  // ------------------------------------------------------------------ clipboard / copy as

  private async copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* fall through to the legacy path */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.setAttribute('readonly', '');
      document.body.append(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  private downloadBlob(name: string, blob: Blob): void {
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

  private async copySelection(): Promise<void> {
    if (!this.source) {
      this.msg('Open a file first.', true);
      return;
    }
    const selection = this.grid.selection;
    const range = selection ?? { start: this.grid.cursorOffset, end: this.grid.cursorOffset };
    const count = range.end - range.start + 1;
    const format = (this.copyFmtSel.value as 'hex' | 'plain' | 'c' | 'python' | 'base64' | 'text') || 'hex';
    const { CLIPBOARD_LIMIT, copyAsBlob, copyAsText, copyExtension } = await import('../../hex/copyas');
    try {
      if (count > CLIPBOARD_LIMIT) {
        const blob = await copyAsBlob(this.source, range.start, range.end + 1, format);
        const digits = offsetDigits(this.fileLength);
        const name = `hex-${formatOffset(range.start, digits)}-${formatOffset(range.end, digits)}.${copyExtension(format)}`;
        this.downloadBlob(name, blob);
        this.msg(`Selection is ${formatBytes(count)} (over the 1 MB clipboard limit); downloaded ${name} instead.`);
        return;
      }
      const bytes = await this.source.read(range.start, range.end + 1);
      const text = copyAsText(bytes, format);
      const ok = await this.copyText(text);
      if (ok) this.msg(`Copied ${count} byte${count === 1 ? '' : 's'} as ${this.copyFmtSel.selectedOptions[0]?.textContent ?? format}.`);
      else this.msg('The clipboard is blocked by the browser.', true);
    } catch (e) {
      this.msg(`Could not copy: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  // ------------------------------------------------------------------ search

  private openFindbar(): void {
    this.findbar.hidden = false;
    this.searchPattern.focus();
    this.searchPattern.select();
  }

  private closeFindbar(): void {
    if (this.findbar.hidden) return;
    this.findbar.hidden = true;
    this.grid.focus();
  }

  private setSearchMode(): void {
    const mode = this.searchModeSel.value;
    const text = mode === 'text';
    const number = mode === 'number';
    this.searchEncodingSel.hidden = !text;
    this.searchCaseWrap.hidden = !text;
    this.searchSizeSel.hidden = !number;
    this.searchEndianSel.hidden = !number;
    this.searchPattern.placeholder = mode === 'hex' ? '48 8B ?? ??' : text ? 'Text to find' : 'Number (0x1234 or 4660)';
  }

  private cancelSearch(announce: boolean): void {
    this.searchSeq++;
    if (this.activeSearchJob && this.workerApi) {
      void this.workerApi.cancel(this.activeSearchJob).catch(() => undefined);
    }
    this.activeSearchJob = 0;
    this.searchCancelBtn.hidden = true;
    if (announce) {
      this.searchProgressEl.textContent = 'Search cancelled.';
      this.msg('Search cancelled.');
    }
  }

  private runSearch(): void {
    if (!this.source || !this.blob) {
      this.msg('Open a file first.', true);
      return;
    }
    const mode = this.searchModeSel.value;
    const pattern = this.searchPattern.value;
    let request: HexSearchRequest;
    if (mode === 'hex') request = { mode: 'hex', pattern };
    else if (mode === 'text') {
      request = {
        mode: 'text',
        pattern,
        encoding: this.searchEncodingSel.value as TextEncoding,
        ignoreCase: this.searchCaseChk.checked,
      };
    } else {
      request = {
        mode: 'number',
        value: pattern,
        size: Number(this.searchSizeSel.value) as 2 | 4 | 8,
        endian: this.searchEndianSel.value as NumberEndian,
      };
    }
    this.cancelSearch(false);
    const api = this.ensureWorker();
    if (!api) {
      this.msg('The Hex worker is not available.', true);
      return;
    }
    const runSeq = ++this.searchSeq;
    const fileSeq = this.fileSeq;
    const jobId = ++this.nextJob;
    this.activeSearchJob = jobId;
    this.matches = [];
    this.matchLength = 0;
    this.matchIndex = -1;
    this.matchTruncated = false;
    this.searchCountEl.textContent = '0 / 0';
    this.searchProgressEl.textContent = 'Searching 0%';
    this.searchCancelBtn.hidden = false;
    this.withMinimap((m) => m.setMatches([]));
    const blob = this.blob;
    const progress = Comlink.proxy((done: number, total: number, count: number) => {
      if (runSeq !== this.searchSeq || fileSeq !== this.fileSeq || jobId !== this.activeSearchJob) return;
      const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 100;
      this.searchProgressEl.textContent = `Searching ${pct}% (${count} found)`;
    });
    api.search(blob, jobId, request, progress).then(
      (res) => {
        if (runSeq !== this.searchSeq || fileSeq !== this.fileSeq || jobId !== this.activeSearchJob) return;
        this.activeSearchJob = 0;
        this.searchCancelBtn.hidden = true;
        if (!res.ok) {
          this.searchProgressEl.textContent = '';
          this.searchCountEl.textContent = '0 / 0';
          this.msg(`Search failed: ${res.error}`, true);
          return;
        }
        if (res.cancelled) {
          this.searchProgressEl.textContent = 'Search cancelled.';
          this.msg('Search cancelled.');
          return;
        }
        this.matches = res.matches;
        this.matchLength = res.length;
        this.matchTruncated = res.truncated;
        this.matchIndex = this.matches.length ? 0 : -1;
        this.withMinimap((m) => m.setMatches(this.matches));
        this.searchProgressEl.textContent = res.truncated
          ? `Stopped at ${res.matches.length.toLocaleString('en-US')} matches (limit); scanned ${formatBytes(res.scanned)}.`
          : '';
        this.updateMatchUi();
        this.tools?.previewReplace();
        if (this.matches.length) {
          this.selectMatch(0);
          this.msg(`Found ${this.matches.length.toLocaleString('en-US')} match${this.matches.length === 1 ? '' : 'es'}${res.truncated ? ' (limit reached)' : ''}.`);
        } else {
          this.msg('No matches found.');
        }
      },
      (error: unknown) => {
        if (runSeq !== this.searchSeq || fileSeq !== this.fileSeq || jobId !== this.activeSearchJob) return;
        this.activeSearchJob = 0;
        this.searchCancelBtn.hidden = true;
        this.searchProgressEl.textContent = '';
        this.msg(`Search failed: ${(error as Error)?.message ?? String(error)}`, true);
      },
    );
  }

  private updateMatchUi(): void {
    if (!this.matches.length) {
      this.searchCountEl.textContent = '0 / 0';
    } else {
      this.searchCountEl.textContent = `${this.matchIndex + 1} / ${this.matches.length}${this.matchTruncated ? '+' : ''}`;
    }
    this.searchPrevBtn.disabled = this.matches.length === 0;
    this.searchNextBtn.disabled = this.matches.length === 0;
  }

  private selectMatch(index: number): void {
    if (!this.matches.length || !this.source) return;
    const n = this.matches.length;
    this.matchIndex = ((index % n) + n) % n;
    const start = this.matches[this.matchIndex]!;
    const end = Math.min(this.fileLength - 1, start + Math.max(1, this.matchLength) - 1);
    this.grid.selectRange(start, end);
    this.updateMatchUi();
  }

  private nextMatch(delta: number): void {
    if (!this.matches.length) {
      this.msg('No search matches yet. Run Find first (Ctrl+F).', true);
      return;
    }
    this.selectMatch(this.matchIndex + delta);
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
        this.activeSearchJob = 0;
        this.searchSeq++;
        worker.terminate();
        this.searchCancelBtn.hidden = true;
        this.shaEl.textContent = 'SHA-256: unavailable';
        this.searchProgressEl.textContent = '';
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
    const jobId = ++this.nextJob;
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
      btn.append(sub);
      btn.prepend(name);
      frag.append(btn);
    }
    this.pickerListEl.append(frag);
  }

  // ------------------------------------------------------------------ status

  private msg(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
  }

  get currentPath(): string | undefined {
    return this.path;
  }

  get currentBlob(): Blob | undefined {
    return this.blob;
  }
}
