/**
 * Lazy Hex Analyser tools: editing (piece table, undo, save, patches, replace),
 * address mapping, bookmarks, structure templates and sessions. Loaded on
 * demand in its own chunk so the main hex tab stays inside its gzip budget.
 */
import { BlobSource, type ByteSource } from '../../hex/source';
import { PieceTable } from '../../hex/piece-table';
import {
  applyPatchToTable,
  formatPatch,
  hexToBytes,
  parsePatch,
  patchFromTable,
} from '../../hex/patch';
import {
  ADDRESS_PRESETS,
  NO_ADDRESS,
  detectAddressMap,
  formatOffsetAddress,
  hexWord,
  manualAddressMap,
  parseGoTo,
  suggestCortexM,
  type AddressMap,
  type CortexMSuggestion,
} from '../../hex/address';
import {
  BOOKMARK_COLOURS,
  MAX_BOOKMARKS,
  bookmarkColourHex,
  addBookmark,
  makeBookmark,
  newBookmarkId,
  removeBookmark,
  sortBookmarks,
  type Bookmark,
  type BookmarkColour,
} from '../../hex/bookmarks';
import {
  applyTemplate,
  parseTemplate,
  templateFieldSize,
  type StructureTemplate,
  type TemplateApplication,
} from '../../hex/templates';
import {
  SESSION_EXT,
  MAX_SESSION_JSON,
  buildSession,
  parseSession,
  serializeSession,
  sessionFileNameFor,
  sha256Source,
  toSessionFinding,
  verifySessionFile,
  type HexSession,
  type SessionCheck,
} from '../../hex/session';
import { parseMagnitude, parseOffset } from '../../hex/offset';
import { formatOffset, offsetDigits } from '../../hex/view';
import { formatBytes } from '../../shell/format';
import type { Finding } from '../../hex/signatures/types';
import type { TabFileEntry } from '../../shell/protocol';
import type { HexDisasm } from './disasm';
import type { HexDiff } from './diff';
import type { HexAnalyze } from './analyze';
import type { HexInfo } from './info';
import type { HexContainers } from './containers';
import type { HexCasePage } from './case';
import type { HexToolsController, HexToolsHost, OpenFileHandle, SaveFileResult, ToolsTab } from './tools-types';

const HTML = `
<div class="hx-tools-layer" hidden>
  <section class="hx-tools-panel" role="dialog" aria-modal="false" aria-label="Hex tools">
    <div class="hx-tools-head">
      <strong>Hex tools</strong>
      <span id="hx-tools-file" class="hx-meta"></span>
      <span class="spacer"></span>
      <button id="hx-tools-close" class="hx-btn" type="button" aria-label="Close Hex tools">x</button>
    </div>
    <nav class="hx-tools-tabs" role="tablist" aria-label="Hex tool pages">
      <button class="hx-tools-tab" type="button" data-ttab="edit" role="tab">Edit &amp; Save</button>
      <button class="hx-tools-tab" type="button" data-ttab="address" role="tab">Address</button>
      <button class="hx-tools-tab" type="button" data-ttab="bookmarks" role="tab">Bookmarks</button>
      <button class="hx-tools-tab" type="button" data-ttab="templates" role="tab">Templates</button>
      <button class="hx-tools-tab" type="button" data-ttab="session" role="tab">Session</button>
      <button class="hx-tools-tab" type="button" data-ttab="info" role="tab">Info</button>
      <button class="hx-tools-tab" type="button" data-ttab="containers" role="tab">Containers</button>
      <button class="hx-tools-tab" type="button" data-ttab="analyze" role="tab">Analyze</button>
      <button class="hx-tools-tab" type="button" data-ttab="disasm" role="tab">Disasm</button>
      <button class="hx-tools-tab" type="button" data-ttab="diff" role="tab">Diff</button>
      <button class="hx-tools-tab" type="button" data-ttab="case" role="tab">Case</button>
    </nav>
    <div class="hx-tools-body">
      <div class="hx-tools-pane" data-tpanel="edit">
        <p class="hx-meta">Files open read-only. Click the Read-only badge (or press the button below) to switch Edit on. Edits stay in memory until you save; the original file is never changed until you choose Save over.</p>
        <div class="hx-tools-row">
          <button id="hx-edit-mode" class="hx-btn" type="button">Switch edit mode on</button>
          <button id="hx-edit-undo" class="hx-btn" type="button" title="Ctrl+Z">Undo</button>
          <button id="hx-edit-redo" class="hx-btn" type="button" title="Ctrl+Y">Redo</button>
          <span id="hx-edit-info" class="hx-meta"></span>
        </div>
        <div class="hx-tools-row">
          <label class="hx-field" for="hx-edit-bytes">Hex bytes</label>
          <input id="hx-edit-bytes" class="hx-goto" type="text" spellcheck="false" autocomplete="off" placeholder="90 90 CC">
          <button id="hx-edit-overwrite" class="hx-btn hx-primary" type="button">Overwrite</button>
          <button id="hx-edit-in" class="hx-btn" type="button">Insert</button>
          <button id="hx-edit-del" class="hx-btn" type="button">Delete</button>
        </div>
        <div class="hx-tools-row">
          <label class="hx-field" for="hx-edit-fill-byte">Fill byte</label>
          <input id="hx-edit-fill-byte" class="hx-goto hx-edit-small" type="text" value="00" spellcheck="false" autocomplete="off" aria-label="Fill byte">
          <button id="hx-edit-fill" class="hx-btn" type="button">Fill selection</button>
          <span class="hx-meta">Overwrite and fill use the selection, or the byte at the cursor.</span>
        </div>
        <div class="hx-tools-sec">Save</div>
        <div class="hx-tools-row">
          <label class="hx-field" for="hx-save-name">Save as</label>
          <input id="hx-save-name" class="hx-goto hx-save-name" type="text" spellcheck="false" autocomplete="off">
          <button id="hx-save-as" class="hx-btn hx-primary" type="button">Save as</button>
          <button id="hx-save-over" class="hx-btn" type="button" title="Replace the open file in XZvac after asking">Save over</button>
        </div>
        <p class="hx-meta">Save as creates a new file in XZvac and keeps the original. Save over asks first and replaces the original only if the save succeeds.</p>
        <div class="hx-tools-sec">Patches</div>
        <div class="hx-tools-row">
          <button id="hx-patch-export" class="hx-btn" type="button">Export patch (JSON)</button>
          <input id="hx-patch-file" type="file" accept=".json,application/json" hidden>
          <button id="hx-patch-load" class="hx-btn" type="button">Load patch file</button>
          <button id="hx-patch-apply" class="hx-btn" type="button">Apply patch</button>
        </div>
        <textarea id="hx-patch-text" class="hx-tools-text" rows="4" spellcheck="false" placeholder="Paste a patch JSON here"></textarea>
        <div id="hx-edit-status" class="hx-meta hx-tools-status" role="status"></div>
      </div>
      <div class="hx-tools-pane" data-tpanel="address" hidden>
        <div id="hx-addr-info" class="hx-meta"></div>
        <div class="hx-tools-row">
          <label class="hx-field" for="hx-addr-preset">Preset</label>
          <select id="hx-addr-preset" class="hx-select"></select>
          <label class="hx-field" for="hx-addr-base">Base</label>
          <input id="hx-addr-base" class="hx-goto" type="text" placeholder="0x08000000" spellcheck="false" autocomplete="off">
          <button id="hx-addr-apply" class="hx-btn hx-primary" type="button">Apply base</button>
          <button id="hx-addr-clear" class="hx-btn" type="button">Clear manual base</button>
          <label class="hx-check"><input id="hx-addr-show" type="checkbox"> Show address column</label>
        </div>
        <p class="hx-meta">Presets are common base addresses, not detections. Unmapped bytes show an em dash. Go to accepts @0x08000400.</p>
        <div id="hx-addr-cortex" class="hx-tools-box"></div>
        <div id="hx-addr-status" class="hx-meta hx-tools-status" role="status"></div>
      </div>
      <div class="hx-tools-pane" data-tpanel="bookmarks" hidden>
        <div class="hx-tools-row">
          <input id="hx-bm-name" class="hx-goto" type="text" placeholder="Name" aria-label="Bookmark name" spellcheck="false" autocomplete="off">
          <input id="hx-bm-note" class="hx-goto hx-bm-note" type="text" placeholder="Note" aria-label="Bookmark note" spellcheck="false" autocomplete="off">
          <select id="hx-bm-colour" class="hx-select" aria-label="Bookmark colour"></select>
          <button id="hx-bm-add" class="hx-btn hx-primary" type="button">Add for selection</button>
        </div>
        <p class="hx-meta">Ctrl+B bookmarks the current selection (or the byte at the cursor).</p>
        <div id="hx-bm-list" class="hx-bm-list"></div>
        <div id="hx-bm-status" class="hx-meta hx-tools-status" role="status"></div>
      </div>
      <div class="hx-tools-pane" data-tpanel="templates" hidden>
        <p class="hx-meta">Templates are strict JSON, for example: {"name":"Header","endian":"little","fields":[{"name":"magic","type":"u32"},{"name":"label","type":"string","length":8}]}. Only fixed types and lengths; no expressions or code.</p>
        <textarea id="hx-tpl-json" class="hx-tools-text" rows="4" spellcheck="false" placeholder="Paste a template JSON here"></textarea>
        <div class="hx-tools-row">
          <input id="hx-tpl-file" type="file" accept=".json,application/json" hidden>
          <button id="hx-tpl-loadfile" class="hx-btn" type="button">Load file</button>
          <button id="hx-tpl-import" class="hx-btn hx-primary" type="button">Validate and add</button>
          <label class="hx-field" for="hx-tpl-offset">Apply at offset</label>
          <input id="hx-tpl-offset" class="hx-goto hx-edit-small" type="text" placeholder="cursor" spellcheck="false" autocomplete="off">
        </div>
        <div id="hx-tpl-list" class="hx-tpl-list"></div>
        <div id="hx-tpl-out" class="hx-tpl-out"></div>
        <div id="hx-tpl-status" class="hx-meta hx-tools-status" role="status"></div>
      </div>
      <div class="hx-tools-pane" data-tpanel="session" hidden>
        <p class="hx-meta">Sessions are ordinary files stored in XZvac, so checkpoints and backups include them. They store bookmarks, notes, base address, architecture, templates, findings, and the file's SHA-256 and size — never file bytes or extracted strings.</p>
        <div class="hx-tools-row">
          <label class="hx-field" for="hx-session-name">File name</label>
          <input id="hx-session-name" class="hx-goto hx-save-name" type="text" spellcheck="false" autocomplete="off">
          <button id="hx-session-save" class="hx-btn hx-primary" type="button">Save session</button>
          <button id="hx-session-refresh" class="hx-btn" type="button">Refresh list</button>
          <input id="hx-session-file" type="file" accept=".json,application/json" hidden>
          <button id="hx-session-open-pc" class="hx-btn" type="button">Open session file</button>
        </div>
        <div class="hx-tools-row">
          <label class="hx-field" for="hx-session-arch">Architecture</label>
          <input id="hx-session-arch" class="hx-goto" type="text" placeholder="e.g. ARM, x86-64" spellcheck="false" autocomplete="off">
          <span id="hx-session-file-info" class="hx-meta"></span>
        </div>
        <label class="hx-field" for="hx-session-notes">Notes</label>
        <textarea id="hx-session-notes" class="hx-tools-text" rows="3" spellcheck="false" placeholder="Notes about this file"></textarea>
        <div id="hx-session-warning" class="hx-tools-warn" hidden></div>
        <div id="hx-session-list" class="hx-session-list"></div>
        <div id="hx-session-status" class="hx-meta hx-tools-status" role="status"></div>
      </div>
      <div class="hx-tools-pane hx-info-pane" data-tpanel="info" hidden><div id="hx-info-root"></div></div>
      <div class="hx-tools-pane hx-cont-pane" data-tpanel="containers" hidden><div id="hx-containers-root"></div></div>
      <div class="hx-tools-pane hx-an-pane" data-tpanel="analyze" hidden><div id="hx-analyze-root"></div></div>
      <div class="hx-tools-pane hx-dis-pane" data-tpanel="disasm" hidden><div id="hx-dis-root"></div></div>
      <div class="hx-tools-pane hx-diff-pane" data-tpanel="diff" hidden><div id="hx-diff-root"></div></div>
      <div class="hx-tools-pane hx-case-pane" data-tpanel="case" hidden><div id="hx-case-root"></div></div>
    </div>
  </section>
</div>`;

const REPLACE_HTML = `<label class="hx-field" for="hx-replace-pattern">Replace</label>
<input id="hx-replace-pattern" class="hx-goto hx-search-input" type="text" spellcheck="false" autocomplete="off" placeholder="Replacement (hex or text)" aria-label="Replace with">
<label class="hx-check" title="Allow the replacement to change the length"><input id="hx-replace-len" type="checkbox"> Length</label>
<button id="hx-replace-one" class="hx-btn" type="button" title="Replace the current match">Replace</button>
<button id="hx-replace-all" class="hx-btn" type="button" title="Replace all matches">Replace all</button>
<span id="hx-replace-preview" class="hx-meta hx-replace-preview" role="status"></span>`;

function parseHexInput(text: string): Uint8Array | undefined {
  const clean = text.replace(/[\s,:_-]+/g, '');
  if (!clean) return new Uint8Array(0);
  if (clean.length % 2 !== 0) return undefined;
  return hexToBytes(clean);
}

function parseByteInput(text: string): number | undefined {
  const raw = text.trim();
  if (!raw) return undefined;
  let n: number;
  if (/^0x[0-9a-f]+$/i.test(raw)) n = parseInt(raw.slice(2), 16);
  else if (/^[0-9a-f]{1,2}$/i.test(raw) && !/^\d+$/.test(raw)) n = parseInt(raw, 16);
  else if (/^\d+$/.test(raw)) n = parseInt(raw, 10);
  else return undefined;
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : undefined;
}

function encodeText(text: string, encoding: string): Uint8Array | undefined {
  if (encoding === 'utf8') return new TextEncoder().encode(text);
  if (encoding === 'ascii') {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c > 0x7f) return undefined;
      out[i] = c;
    }
    return out;
  }
  if (encoding === 'utf16le' || encoding === 'utf16be') {
    const le = encoding === 'utf16le';
    const out = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      out[le ? i * 2 : i * 2 + 1] = c & 0xff;
      out[le ? i * 2 + 1 : i * 2] = (c >> 8) & 0xff;
    }
    return out;
  }
  return undefined;
}

function elex<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function suggestedSaveName(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name}.edited`;
  return `${name.slice(0, dot)}.edited${name.slice(dot)}`;
}

class Tools implements HexToolsController {
  private readonly layer: HTMLElement;
  private readonly tabs: HTMLButtonElement[];
  private readonly panes: HTMLElement[];
  private readonly fileStatusEl: HTMLElement;
  private readonly replaceWrap: HTMLElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly replaceLen: HTMLInputElement;
  private readonly replacePreviewEl: HTMLElement;
  private readonly onFocus: () => void;
  private readonly onVis: () => void;
  private tab: ToolsTab = 'edit';

  private fileSeq = 0;
  private recomputeTimer: number | undefined;
  private statusKey = '';
  private statusSeq = 0;
  private minimapLength: number | undefined;
  private table: PieceTable | undefined;
  private tableBaseBlob: Blob | undefined;
  private tableBaseSource: ByteSource | undefined;
  private pendingNibble: { offset: number; high: number } | undefined;
  private inputChain: Promise<void> = Promise.resolve();

  private bookmarks: Bookmark[] = [];
  private templates: StructureTemplate[] = [];
  private notes = '';
  private architecture = '';
  private baseAddress: number | null = null;
  private manualMap: AddressMap | undefined;
  private autoMap: AddressMap | undefined;
  private cortex: CortexMSuggestion | undefined;
  private showAddress = false;
  private lastApplied: TemplateApplication | undefined;
  private info: HexInfo | undefined;
  private infoLoading = false;
  private containers: HexContainers | undefined;
  private containersLoading = false;
  private analyze: HexAnalyze | undefined;
  private analyzeLoading = false;
  private disasm: HexDisasm | undefined;
  private disasmLoading = false;
  private diff: HexDiff | undefined;
  private diffLoading = false;
  private casePage: HexCasePage | undefined;
  private caseLoading = false;

  constructor(private readonly host: HexToolsHost) {
    const wrap = elex('div');
    wrap.innerHTML = HTML;
    const layer = wrap.querySelector('.hx-tools-layer') as HTMLElement;
    host.wrapEl.append(layer);
    this.layer = layer;
    const bar = host.wrapEl.querySelector('.hx-bar') as HTMLElement;
    const status = elex('span', 'hx-meta hx-warn');
    status.id = 'hx-file-status';
    status.setAttribute('role', 'status');
    this.fileStatusEl = status;
    bar.insertBefore(status, host.wrapEl.querySelector('#hx-msg'));
    const saveBtn = elex('button', 'hx-btn', 'Save');
    saveBtn.id = 'hx-save-btn';
    saveBtn.type = 'button';
    saveBtn.title = 'Save edits as a new file in XZvac (Ctrl+S)';
    saveBtn.addEventListener('click', () => void this.saveDefault());
    const bmBtn = elex('button', 'hx-btn', 'Bookmark');
    bmBtn.id = 'hx-bm-btn';
    bmBtn.type = 'button';
    bmBtn.title = 'Bookmark the selection (Ctrl+B)';
    bmBtn.addEventListener('click', () => this.bookmarkSelection());
    const disasmBtn = elex('button', 'hx-btn', 'Disasm');
    disasmBtn.id = 'hx-disasm-btn';
    disasmBtn.type = 'button';
    disasmBtn.title = 'Open the Disassembly tab';
    disasmBtn.addEventListener('click', () => this.open('disasm'));
    const diffBtn = elex('button', 'hx-btn', 'Diff');
    diffBtn.id = 'hx-diff-btn';
    diffBtn.type = 'button';
    diffBtn.title = 'Compare with another file';
    diffBtn.addEventListener('click', () => this.open('diff'));
    const findToggle = host.wrapEl.querySelector('#hx-find-toggle') as HTMLElement;
    bar.insertBefore(saveBtn, findToggle);
    bar.insertBefore(bmBtn, findToggle);
    bar.insertBefore(disasmBtn, findToggle);
    bar.insertBefore(diffBtn, findToggle);
    this.tabs = Array.from(layer.querySelectorAll('.hx-tools-tab')) as HTMLButtonElement[];
    this.panes = Array.from(layer.querySelectorAll('.hx-tools-pane')) as HTMLElement[];
    const q = <T extends HTMLElement>(id: string): T => layer.querySelector('#' + id) as T;

    layer.addEventListener('click', (e) => {
      if (e.target === layer) this.close();
    });
    layer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      } else if (e.altKey && e.key === 'ArrowLeft' && this.tab === 'disasm' && this.disasm?.back()) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    for (const btn of this.tabs) {
      btn.addEventListener('click', () => this.selectTab(btn.dataset.ttab as ToolsTab));
    }
    q('hx-tools-close').addEventListener('click', () => this.close());

    // Edit & Save
    q('hx-edit-mode').addEventListener('click', () => this.toggleEditMode());
    q('hx-edit-undo').addEventListener('click', () => this.undo());
    q('hx-edit-redo').addEventListener('click', () => this.redo());
    q('hx-edit-overwrite').addEventListener('click', () => void this.editOverwrite());
    q('hx-edit-in').addEventListener('click', () => void this.editInsert());
    q('hx-edit-del').addEventListener('click', () => void this.editDelete());
    q('hx-edit-fill').addEventListener('click', () => void this.editFill());
    q('hx-save-as').addEventListener('click', () => void this.saveAs());
    q('hx-save-over').addEventListener('click', () => void this.saveOver());
    q('hx-patch-export').addEventListener('click', () => void this.exportPatch());
    const patchFile = q<HTMLInputElement>('hx-patch-file');
    q('hx-patch-load').addEventListener('click', () => patchFile.click());
    patchFile.addEventListener('change', () => {
      const file = patchFile.files?.[0];
      patchFile.value = '';
      if (!file) return;
      if (file.size > 50 * 1024 * 1024) {
        this.setStatus('hx-edit-status', 'The patch file is too large.', true);
        return;
      }
      void file.text().then((text) => {
        q<HTMLTextAreaElement>('hx-patch-text').value = text;
        this.setStatus('hx-edit-status', `Loaded patch ${file.name}. Click Apply patch.`);
      });
    });
    q('hx-patch-apply').addEventListener('click', () => void this.applyPatchFromText());

    // Address
    const presetSel = q<HTMLSelectElement>('hx-addr-preset');
    const none = elex('option', undefined, 'Choose a preset...');
    none.value = '';
    presetSel.append(none);
    for (const p of ADDRESS_PRESETS) {
      const o = elex('option', undefined, p.label);
      o.value = p.id;
      o.title = p.note;
      presetSel.append(o);
    }
    presetSel.addEventListener('change', () => {
      const preset = ADDRESS_PRESETS.find((p) => p.id === presetSel.value);
      if (!preset) return;
      q<HTMLInputElement>('hx-addr-base').value = hexWord(preset.base);
      this.setStatus('hx-addr-status', `${preset.label}: ${preset.note}`);
      this.applyBaseInput();
    });
    q('hx-addr-apply').addEventListener('click', () => this.applyBaseInput());
    q('hx-addr-clear').addEventListener('click', () => this.clearBase());
    q<HTMLInputElement>('hx-addr-show').addEventListener('change', (e) => {
      this.showAddress = (e.target as HTMLInputElement).checked;
      try {
        localStorage.setItem('xzvac:hex:showAddress', this.showAddress ? '1' : '0');
      } catch {
        /* preference is optional */
      }
      this.applyAddressView();
    });

    // Bookmarks
    const colourSel = q<HTMLSelectElement>('hx-bm-colour');
    for (const c of BOOKMARK_COLOURS) {
      const o = elex('option', undefined, c.label);
      o.value = c.id;
      colourSel.append(o);
    }
    q('hx-bm-add').addEventListener('click', () => this.addBookmarkFromPanel());
    q('hx-bm-list').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-bm]') as HTMLButtonElement | null;
      if (!btn?.dataset.bm) return;
      const id = btn.dataset.bm;
      const bm = this.bookmarks.find((b) => b.id === id);
      if (!bm) return;
      if (btn.dataset.act === 'jump') {
        this.host.grid.selectRange(bm.offset, bm.offset + bm.length - 1);
        this.host.msg(`Jumped to bookmark "${bm.name}" at 0x${formatOffset(bm.offset, offsetDigits(this.fileLength()))}.`);
      } else if (btn.dataset.act === 'delete') {
        this.bookmarks = removeBookmark(this.bookmarks, id);
        this.renderBookmarks();
        this.setStatus('hx-bm-status', `Removed bookmark "${bm.name}".`);
      }
    });

    // Templates
    const tplFile = q<HTMLInputElement>('hx-tpl-file');
    q('hx-tpl-loadfile').addEventListener('click', () => tplFile.click());
    tplFile.addEventListener('change', () => {
      const file = tplFile.files?.[0];
      tplFile.value = '';
      if (!file) return;
      if (file.size > 256 * 1024) {
        this.setStatus('hx-tpl-status', 'The template file is too large (limit 256 KB).', true);
        return;
      }
      void file.text().then((text) => {
        q<HTMLTextAreaElement>('hx-tpl-json').value = text;
        this.setStatus('hx-tpl-status', `Loaded ${file.name}. Click Validate and add.`);
      });
    });
    q('hx-tpl-import').addEventListener('click', () => this.importTemplate());
    q('hx-tpl-list').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-tpl]') as HTMLButtonElement | null;
      if (!btn) return;
      const index = Number(btn.dataset.tpl);
      const tpl = this.templates[index];
      if (!tpl) return;
      if (btn.dataset.act === 'apply') void this.applyTemplateAt(tpl);
      else if (btn.dataset.act === 'delete') {
        this.templates.splice(index, 1);
        this.renderTemplates();
        this.setStatus('hx-tpl-status', `Removed template "${tpl.name}".`);
      }
    });

    // Session
    q('hx-session-save').addEventListener('click', () => void this.saveSession());
    q('hx-session-refresh').addEventListener('click', () => void this.refreshSessionList());
    const sesFile = q<HTMLInputElement>('hx-session-file');
    q('hx-session-open-pc').addEventListener('click', () => sesFile.click());
    sesFile.addEventListener('change', () => {
      const file = sesFile.files?.[0];
      sesFile.value = '';
      if (!file) return;
      if (file.size > MAX_SESSION_JSON) {
        this.setStatus('hx-session-status', 'The session file is too large.', true);
        return;
      }
      void file.text().then((text) => this.loadSessionText(text));
    });
    q('hx-session-list').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-ses]') as HTMLButtonElement | null;
      if (!btn?.dataset.ses) return;
      void this.loadSessionFromXz(btn.dataset.ses);
    });
    q<HTMLTextAreaElement>('hx-session-notes').addEventListener('input', (e) => {
      this.notes = (e.target as HTMLTextAreaElement).value;
    });
    q<HTMLInputElement>('hx-session-arch').addEventListener('input', (e) => {
      this.architecture = (e.target as HTMLInputElement).value.slice(0, 40);
    });

    // Replace controls live in the host find bar (inserted lazily with this chunk).
    const rep = elex('span', 'hx-replace');
    rep.hidden = true;
    rep.innerHTML = REPLACE_HTML;
    const mount = elex('span');
    mount.id = 'hx-replace-mount';
    host.findbar.insertBefore(mount, host.findbar.querySelector('#hx-search-close'));
    mount.append(rep);
    this.replaceWrap = rep;
    this.replaceInput = rep.querySelector('#hx-replace-pattern') as HTMLInputElement;
    this.replaceLen = rep.querySelector('#hx-replace-len') as HTMLInputElement;
    this.replacePreviewEl = rep.querySelector('#hx-replace-preview') as HTMLElement;
    this.replaceInput.addEventListener('input', () => this.previewReplace());
    this.replaceLen.addEventListener('change', () => this.previewReplace());
    (rep.querySelector('#hx-replace-one') as HTMLButtonElement).addEventListener('click', () =>
      void this.replaceMatches(this.replaceInput.value, this.replaceLen.checked, false),
    );
    (rep.querySelector('#hx-replace-all') as HTMLButtonElement).addEventListener('click', () =>
      void this.replaceMatches(this.replaceInput.value, this.replaceLen.checked, true),
    );
    this.onFocus = () => void this.checkFileStatus();
    this.onVis = () => {
      if (!document.hidden) void this.checkFileStatus();
    };
    window.addEventListener('focus', this.onFocus);
    document.addEventListener('visibilitychange', this.onVis);
    if (this.openFile()) this.onFileOpened();
  }

  // ------------------------------------------------------------------ overlay

  open(tab?: ToolsTab): void {
    this.layer.hidden = false;
    this.selectTab(tab ?? this.tab);
  }

  close(): void {
    if (!this.layer || this.layer.hidden) return;
    this.layer.hidden = true;
  }

  private selectTab(tab: ToolsTab): void {
    this.tab = tab;
    for (const btn of this.tabs) {
      const active = btn.dataset.ttab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const pane of this.panes) pane.hidden = pane.dataset.tpanel !== tab;
    const panel = this.layer.querySelector('.hx-tools-panel') as HTMLElement | null;
    if (panel) panel.classList.toggle('wide', tab === 'diff');
    this.refreshPanel();
  }

  private ensureCase(): void {
    if (this.casePage) {
      this.casePage.onShow();
      return;
    }
    if (this.caseLoading) return;
    this.caseLoading = true;
    const seq = this.fileSeq;
    void import('./case')
      .then(({ createCasePage }) => {
        this.caseLoading = false;
        if (this.casePage) {
          if (this.tab === 'case' && !this.layer.hidden) this.casePage.onShow();
          return;
        }
        this.casePage = createCasePage({
          root: this.q('hx-case-root'),
          getFile: () => {
            const f = this.openFile();
            return f ? { name: f.name, length: f.length, source: f.source } : undefined;
          },
          getContext: () => ({
            notes: this.notes,
            bookmarks: this.bookmarks.map((b) => ({ ...b })),
            templates: this.templates.map((t) => ({ ...t })),
            findings: this.host.findingsState.map((x) => ({ ...x })),
          }),
          listCaseFiles: async () => {
            try {
              return await this.host.core.tabListFiles();
            } catch {
              return [];
            }
          },
          readTextFile: async (path) => {
            try {
              const res = await this.host.core.tabReadText(path);
              return res.ok ? res.text : undefined;
            } catch {
              return undefined;
            }
          },
          writeTextFile: async (fileName, text) => {
            try {
              const files = await this.host.core.tabListFiles();
              const existing = files.find((f) => f.path === '/home/user/' + fileName);
              const res = await this.host.core.tabWriteText(existing ? existing.path : null, fileName, text, '\n', false, '/home/user');
              return res.ok ? { ok: true } : { ok: false, error: res.error };
            } catch (e) {
              return { ok: false, error: (e as Error)?.message ?? String(e) };
            }
          },
          openBinary: async (path) => {
            try {
              const res = await this.host.core.tabOpenBinary(path);
              return res.ok ? { ok: true as const, name: res.name, source: new BlobSource(res.blob) } : { ok: false as const, error: res.error };
            } catch (e) {
              return { ok: false as const, error: (e as Error)?.message ?? String(e) };
            }
          },
        });
        if (seq !== this.fileSeq) { /* still shown on demand */ }
        if (this.tab === 'case' && !this.layer.hidden) this.casePage.onShow();
      })
      .catch((e: unknown) => {
        this.caseLoading = false;
        this.host.msg(`The Case tab could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private ensureInfo(): void {
    if (this.info) {
      this.info.onShow();
      return;
    }
    if (this.infoLoading) return;
    this.infoLoading = true;
    const seq = this.fileSeq;
    void import('./info')
      .then(({ createInfo }) => {
        this.infoLoading = false;
        if (this.info) {
          if (this.tab === 'info' && !this.layer.hidden) this.info.onShow();
          return;
        }
        this.info = createInfo({
          root: this.q('hx-info-root'),
          getFile: () => {
            const f = this.openFile();
            return f ? { name: f.name, length: f.length, source: f.source } : undefined;
          },
          jumpTo: (offset, length) => {
            if (!this.openFile()) return;
            const len = Math.max(1, length ?? 1);
            const start = Math.max(0, Math.min(offset, Math.max(0, this.fileLength() - 1)));
            const end = Math.min(Math.max(0, this.fileLength() - 1), start + len - 1);
            this.host.grid.selectRange(start, end);
          },
        });
        if (seq !== this.fileSeq) this.info.onFileChanged();
        if (this.tab === 'info' && !this.layer.hidden) this.info.onShow();
      })
      .catch((e: unknown) => {
        this.infoLoading = false;
        this.host.msg(`The Info tab could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private ensureContainers(): void {
    if (this.containers) {
      this.containers.onShow();
      return;
    }
    if (this.containersLoading) return;
    this.containersLoading = true;
    const seq = this.fileSeq;
    void import('./containers')
      .then(({ createContainers }) => {
        this.containersLoading = false;
        if (this.containers) {
          if (this.tab === 'containers' && !this.layer.hidden) this.containers.onShow();
          return;
        }
        this.containers = createContainers({
          root: this.q('hx-containers-root'),
          getFile: () => {
            const f = this.openFile();
            return f ? { name: f.name, length: f.length, source: f.source } : undefined;
          },
          jumpTo: (offset, length) => {
            if (!this.openFile()) return;
            const len = Math.max(1, length ?? 1);
            const start = Math.max(0, Math.min(offset, Math.max(0, this.fileLength() - 1)));
            const end = Math.min(Math.max(0, this.fileLength() - 1), start + len - 1);
            this.host.grid.selectRange(start, end);
          },
          saveBinaryAs: async (name, blob) => {
            try {
              const res = await this.host.core.tabSaveBinaryAs(undefined, name, blob);
              return res.ok ? { ok: true, path: res.path } : { ok: false, error: res.error };
            } catch (e) {
              return { ok: false, error: (e as Error)?.message ?? String(e) };
            }
          },
          saveBinaryBatch: async (folderName, files) => {
            try {
              const res = await this.host.core.tabSaveBinaryBatch(folderName, files);
              return res.ok ? { ok: true, path: res.path, saved: res.saved, skipped: res.skipped } : { ok: false, error: res.error };
            } catch (e) {
              return { ok: false, error: (e as Error)?.message ?? String(e) };
            }
          },
          openPath: async (path) => {
            const h = this.host as unknown as { openPath?: (p: string) => Promise<void> };
            if (typeof h.openPath === 'function') await h.openPath(path);
          },
        });
        if (seq !== this.fileSeq) this.containers.onFileChanged();
        if (this.tab === 'containers' && !this.layer.hidden) this.containers.onShow();
      })
      .catch((e: unknown) => {
        this.containersLoading = false;
        this.host.msg(`The Containers tab could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private ensureAnalyze(): void {
    if (this.analyze) {
      this.analyze.onShow();
      return;
    }
    if (this.analyzeLoading) return;
    this.analyzeLoading = true;
    const seq = this.fileSeq;
    void import('./analyze')
      .then(({ createAnalyze }) => {
        this.analyzeLoading = false;
        if (this.analyze) {
          if (this.tab === 'analyze' && !this.layer.hidden) this.analyze.onShow();
          return;
        }
        this.analyze = createAnalyze({
          root: this.q('hx-analyze-root'),
          getFile: () => {
            const f = this.openFile();
            return f ? { name: f.name, length: f.length, source: f.source } : undefined;
          },
          getSelection: () => {
            const sel = this.host.grid.selection;
            return sel ? { start: Math.min(sel.start, sel.end), end: Math.max(sel.start, sel.end) } : undefined;
          },
          getCursorOffset: () => this.host.grid.cursorOffset,
          getAddressMap: () => this.effectiveMap(),
          jumpTo: (offset, length) => {
            if (!this.openFile()) return;
            const len = Math.max(1, length ?? 1);
            const start = Math.max(0, Math.min(offset, Math.max(0, this.fileLength() - 1)));
            const end = Math.min(Math.max(0, this.fileLength() - 1), start + len - 1);
            this.host.grid.selectRange(start, end);
          },
          saveBinaryAs: async (name, blob) => {
            try {
              const res = await this.host.core.tabSaveBinaryAs(undefined, name, blob);
              return res.ok ? { ok: true, path: res.path } : { ok: false, error: res.error };
            } catch (e) {
              return { ok: false, error: (e as Error)?.message ?? String(e) };
            }
          },
          openPath: async (path) => {
            const h = this.host as unknown as { openPath?: (p: string) => Promise<void> };
            if (typeof h.openPath === 'function') await h.openPath(path);
          },
          readTextFile: async (name) => {
            try {
              const res = await this.host.core.tabReadText('/home/user/' + name);
              return res.ok ? res.text : undefined;
            } catch {
              return undefined;
            }
          },
          writeTextFile: async (name, text) => {
            try {
              const files = await this.host.core.tabListFiles();
              const existing = files.find((f) => f.path === '/home/user/' + name);
              const res = await this.host.core.tabWriteText(existing ? existing.path : null, name, text, '\n', false, '/home/user');
              return res.ok ? { ok: true } : { ok: false, error: res.error };
            } catch (e) {
              return { ok: false, error: (e as Error)?.message ?? String(e) };
            }
          },
        });
        if (seq !== this.fileSeq) this.analyze.onFileChanged();
        if (this.tab === 'analyze' && !this.layer.hidden) this.analyze.onShow();
      })
      .catch((e: unknown) => {
        this.analyzeLoading = false;
        this.host.msg(`The Analyze tab could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private ensureDisasm(): void {
    if (this.disasm) {
      this.disasm.onShow();
      return;
    }
    if (this.disasmLoading) return;
    this.disasmLoading = true;
    const seq = this.fileSeq;
    void import('./disasm')
      .then(({ createDisasm }) => {
        this.disasmLoading = false;
        if (this.disasm) {
          if (this.tab === 'disasm' && !this.layer.hidden) this.disasm.onShow();
          return;
        }
        this.disasm = createDisasm({
          root: this.q('hx-dis-root'),
          getFile: () => {
            const f = this.openFile();
            return f ? { name: f.name, length: f.length, source: f.source } : undefined;
          },
          getCursor: () => {
            const sel = this.host.grid.selection;
            const selection = sel
              ? { start: Math.min(sel.start, sel.end), end: Math.max(sel.start, sel.end) }
              : undefined;
            return selection
              ? { offset: this.host.grid.cursorOffset, selection }
              : { offset: this.host.grid.cursorOffset };
          },
          getAddressMap: () => this.effectiveMap(),
        });
        if (seq !== this.fileSeq) this.disasm.onFileChanged();
        if (this.tab === 'disasm' && !this.layer.hidden) this.disasm.onShow();
      })
      .catch((e: unknown) => {
        this.disasmLoading = false;
        this.host.msg(`The Disassembly tab could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private ensureDiff(): void {
    if (this.diff) {
      this.diff.onShow();
      return;
    }
    if (this.diffLoading) return;
    this.diffLoading = true;
    const seq = this.fileSeq;
    void import('./diff')
      .then(({ createDiff }) => {
        this.diffLoading = false;
        if (this.diff) {
          if (this.tab === 'diff' && !this.layer.hidden) this.diff.onShow();
          return;
        }
        this.diff = createDiff({
          root: this.q('hx-diff-root'),
          getFile: () => {
            const f = this.openFile();
            if (!f) return undefined;
            return f.path !== undefined
              ? { name: f.name, length: f.length, source: f.source, blob: f.blob, path: f.path }
              : { name: f.name, length: f.length, source: f.source, blob: f.blob };
          },
          listFiles: () => this.host.core.tabListFiles(),
          openBinary: async (path: string) => {
            const res = await this.host.core.tabOpenBinary(path);
            return res.ok ? { ok: true as const, name: res.name, path: res.path, blob: res.blob } : { ok: false as const, error: res.error };
          },
          getAddressMap: () => this.effectiveMap(),
          getFindings: () => this.host.findingsState,
          msg: (text, err) => this.host.msg(text, err),
          saveBinaryAs: async (name, blob) => {
            try {
              const res = await this.host.core.tabSaveBinaryAs(undefined, name, blob);
              return res.ok ? { ok: true, path: res.path } : { ok: false, error: res.error };
            } catch (e) {
              return { ok: false, error: (e as Error)?.message ?? String(e) };
            }
          },
        });
        if (seq !== this.fileSeq) this.diff.onFileChanged();
        if (this.tab === 'diff' && !this.layer.hidden) this.diff.onShow();
      })
      .catch((e: unknown) => {
        this.diffLoading = false;
        this.host.msg(`The Diff tab could not load: ${(e as Error)?.message ?? String(e)}`, true);
      });
  }

  private q<T extends HTMLElement>(id: string): T {
    return this.layer.querySelector('#' + id) as T;
  }

  private refreshPanel(): void {
    const f = this.openFile();
    this.q('hx-tools-file').textContent = f ? `${f.name} (${formatBytes(f.length)})` : 'No file open';
    if (this.tab === 'edit') this.refreshEditUi();
    else if (this.tab === 'address') this.renderAddress();
    else if (this.tab === 'bookmarks') this.renderBookmarks();
    else if (this.tab === 'templates') this.renderTemplates();
    else if (this.tab === 'info') this.ensureInfo();
    else if (this.tab === 'containers') this.ensureContainers();
    else if (this.tab === 'analyze') this.ensureAnalyze();
    else if (this.tab === 'disasm') this.ensureDisasm();
    else if (this.tab === 'diff') this.ensureDiff();
    else if (this.tab === 'case') this.ensureCase();
    else this.refreshSessionPanel();
  }

  private setStatus(id: string, text: string, err = false): void {
    const el = this.q(id);
    el.textContent = text;
    el.classList.toggle('err', err);
  }

  private openFile(): OpenFileHandle | undefined {
    const h = this.host;
    if (!h.baseBlob || !h.baseSource || !h.source || !h.blob) return undefined;
    return {
      name: h.fileName,
      path: h.path,
      baseBlob: h.baseBlob,
      baseSource: h.baseSource,
      source: h.source,
      blob: h.blob,
      length: h.fileLength,
      baseLength: h.baseLength,
    };
  }

  private searchInfo() {
    const h = this.host;
    return {
      mode: h.searchModeSel.value,
      pattern: h.searchPattern.value,
      matches: h.matches.slice(),
      matchLength: h.matchLength,
      matchIndex: h.matchIndex,
      encoding: h.searchEncodingSel.value,
    };
  }

  private clearSearch(): void {
    const h = this.host;
    h.matches = [];
    h.matchLength = 0;
    h.matchIndex = -1;
    h.matchTruncated = false;
    h.searchCountEl.textContent = '0 / 0';
    h.withMinimap((m) => m.setMatches([]));
  }

  private setFileStatusLine(text: string, err: boolean): void {
    const el = this.fileStatusEl;
    el.textContent = text;
    el.classList.toggle('hx-err', err);
    el.title = text;
  }

  private restoreFindingsList(findings: Finding[]): void {
    this.host.findingsState = findings;
    this.host.drawer?.restoreFindings(findings);
    this.host.withMinimap((m) => m.setFindings(findings));
  }

  private applyEditModeUi(on: boolean): void {
    const h = this.host;
    h.editMode = on;
    h.editBadge.textContent = on ? 'Edit mode' : 'Read-only';
    h.editBadge.classList.toggle('on', on);
    h.editBadge.setAttribute('aria-pressed', on ? 'true' : 'false');
    h.wrapEl.classList.toggle('hx-edit', on);
    h.grid.setEditMode(on);
    h.inspector?.setEditMode(on);
  }

  private applyContent(source: ByteSource, blob: Blob, length: number, ranges: Array<{ start: number; end: number }>, edited: boolean): void {
    const h = this.host;
    this.disasm?.onFileChanged();
    this.diff?.onFileChanged();
    this.info?.onFileChanged();
    this.containers?.onFileChanged();
    this.analyze?.onFileChanged();
    h.source = source;
    h.blob = blob;
    h.fileLength = length;
    h.cancelHash();
    h.cancelEntropyMap();
    h.cancelSearch(false);
    this.clearSearch();
    h.grid.updateContent(source, length, Math.min(h.grid.cursorOffset, Math.max(0, length - 1)));
    h.grid.setModifiedRanges(ranges);
    h.fileEl.textContent = edited ? `${h.fileName} *` : h.fileName;
    h.sizeEl.textContent =
      length !== h.baseLength ? `${formatBytes(length)} (was ${formatBytes(h.baseLength)})` : formatBytes(length);
    h.sizeEl.classList.toggle('hx-len-changed', length !== h.baseLength);
    if (length !== this.minimapLength) {
      this.minimapLength = length;
      h.withMinimap((m) => m.setFile(length));
    }
    h.refreshInspector();
    this.previewReplace();
    h.msg('Content changed. Strings and Findings lists are stale until rescanned.');
  }

  // ------------------------------------------------------------------ file lifecycle

  onFileOpened(): void {
    this.fileSeq++;
    this.clearRecompute();
    this.statusSeq++;
    this.statusKey = '';
    this.disasm?.onFileChanged();
    this.diff?.onFileChanged();
    this.info?.onFileChanged();
    this.containers?.onFileChanged();
    this.analyze?.onFileChanged();
    this.replaceWrap.hidden = !this.host.editMode;
    this.setReplacePreview('', false);
    this.table = undefined;
    this.tableBaseBlob = undefined;
    this.tableBaseSource = undefined;
    this.pendingNibble = undefined;
    this.bookmarks = [];
    this.templates = [];
    this.notes = '';
    this.architecture = '';
    this.baseAddress = null;
    this.manualMap = undefined;
    this.autoMap = undefined;
    this.cortex = undefined;
    this.lastApplied = undefined;
    try {
      this.showAddress = localStorage.getItem('xzvac:hex:showAddress') === '1';
    } catch {
      this.showAddress = false;
    }
    this.q<HTMLInputElement>('hx-addr-show').checked = this.showAddress;
    this.q<HTMLInputElement>('hx-addr-base').value = '';
    this.q<HTMLSelectElement>('hx-addr-preset').value = '';
    this.q<HTMLTextAreaElement>('hx-tpl-json').value = '';
    this.q<HTMLInputElement>('hx-tpl-offset').value = '';
    this.q('hx-tpl-out').replaceChildren();
    this.q('hx-session-warning').hidden = true;
    this.q('hx-session-warning').textContent = '';
    const f = this.openFile();
    if (f) {
      this.q<HTMLInputElement>('hx-save-name').value = suggestedSaveName(f.name);
      this.q<HTMLInputElement>('hx-session-name').value = sessionFileNameFor(f.name);
      this.q<HTMLInputElement>('hx-session-arch').value = '';
      this.q<HTMLTextAreaElement>('hx-session-notes').value = '';
        this.q('hx-session-file-info').textContent = `${f.name} · ${formatBytes(f.length)}`;
      this.minimapLength = f.length;
    }
    this.setStatus('hx-edit-status', '');
    this.setStatus('hx-addr-status', '');
    this.setStatus('hx-bm-status', '');
    this.setStatus('hx-tpl-status', '');
    this.setStatus('hx-session-status', '');
    this.applyAddressView();
    if (this.tab === 'session' && !this.layer.hidden) void this.refreshSessionList();
    if (!this.layer.hidden) this.refreshPanel();
    const seq = this.fileSeq;
    void this.detectHeaderInfo(seq);
    void this.checkFileStatus();
  }

  onFileClosed(): void {
    this.fileSeq++;
    this.clearRecompute();
    this.statusSeq++;
    this.statusKey = '';
    this.disasm?.onFileChanged();
    this.diff?.onFileChanged();
    this.info?.onFileChanged();
    this.containers?.onFileChanged();
    this.analyze?.onFileChanged();
    if (this.host.editMode) this.applyEditModeUi(false);
    this.host.addressFormat = undefined;
    this.host.grid.setAddressColumn(false, undefined);
    this.host.drawer?.refreshAddresses();
    this.table = undefined;
    this.tableBaseBlob = undefined;
    this.tableBaseSource = undefined;
    this.bookmarks = [];
    this.templates = [];
    this.notes = '';
    this.architecture = '';
    this.baseAddress = null;
    this.autoMap = undefined;
    this.cortex = undefined;
    this.layer.hidden = true;
    this.replaceWrap.hidden = true;
    this.setFileStatusLine('', false);
  }

  private clearRecompute(): void {
    if (this.recomputeTimer !== undefined) clearTimeout(this.recomputeTimer);
    this.recomputeTimer = undefined;
  }

  private scheduleRecompute(blob: Blob): void {
    this.clearRecompute();
    const seq = this.fileSeq;
    this.recomputeTimer = window.setTimeout(() => {
      this.recomputeTimer = undefined;
      if (seq === this.fileSeq) {
        const h = this.host;
        h.cancelHash();
        h.cancelEntropyMap();
        h.startHash(blob, h.fileSeq);
        h.startEntropyMap(blob, h.fileSeq);
      }
    }, 350);
  }

  private async checkFileStatus(): Promise<void> {
    const f = this.openFile();
    if (!f?.path) return;
    const seq = ++this.statusSeq;
    const path = f.path;
    const baseLength = f.baseLength;
    const name = f.name;
    let files: TabFileEntry[];
    try {
      files = await this.host.core.tabListFiles();
    } catch {
      return;
    }
    const cur = this.openFile();
    if (seq !== this.statusSeq || cur?.path !== path) return;
    const entry = files.find((x) => x.path === path);
    let key = '';
    let text = '';
    if (!entry) {
      key = 'deleted';
      text = 'Deleted in XZvac while open; this copy is still readable. Use Save as to keep your edits.';
    } else if (entry.size !== baseLength) {
      key = `changed:${entry.size}`;
      text = `Changed in XZvac (now ${formatBytes(entry.size)}); reopen to load the new version.`;
    }
    if (key === this.statusKey) return;
    this.statusKey = key;
    this.setFileStatusLine(text, key !== '');
    if (key) this.host.msg(`${name}: ${text}`, true);
  }

  private async detectHeaderInfo(seq: number): Promise<void> {
    const f = this.openFile();
    if (!f) return;
    let map: AddressMap | undefined;
    try {
      map = await detectAddressMap(f.baseSource);
    } catch {
      map = undefined;
    }
    if (seq !== this.fileSeq) return;
    this.autoMap = map;
    if (map?.arch && !this.architecture) {
      this.architecture = map.arch.slice(0, 40);
      this.q<HTMLInputElement>('hx-session-arch').value = this.architecture;
    }
    try {
      const first = await f.baseSource.read(0, Math.min(8, f.baseLength));
      if (seq !== this.fileSeq) return;
      this.cortex = suggestCortexM(first, f.length, this.baseAddress ?? undefined);
    } catch {
      this.cortex = undefined;
    }
    if (seq !== this.fileSeq) return;
    this.applyAddressView();
    if (!this.layer.hidden) this.refreshPanel();
  }

  shutdown(): void {
    this.fileSeq++;
    this.statusSeq++;
    this.clearRecompute();
    if (this.host.editMode) this.applyEditModeUi(false);
    window.removeEventListener('focus', this.onFocus);
    document.removeEventListener('visibilitychange', this.onVis);
    this.layer.hidden = true;
    this.replaceWrap.remove();
    this.disasm?.shutdown();
    this.diff?.shutdown();
    this.casePage?.shutdown();
    this.info?.shutdown();
    this.containers?.shutdown();
    this.analyze?.shutdown();
  }

  keyDown(e: KeyboardEvent, typing: boolean, onGrid: boolean): boolean {
    const key = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    if (mod && key === 's') {
      e.preventDefault();
      void this.saveDefault();
      return true;
    }
    if (mod && key === 'b' && !typing) {
      e.preventDefault();
      this.bookmarkSelection();
      return true;
    }
    if (mod && !typing && this.host.editMode && (key === 'z' || key === 'y')) {
      e.preventDefault();
      if (key === 'y' || e.shiftKey) this.redo();
      else this.undo();
      return true;
    }
    if (this.host.editMode && !typing && !mod && !e.altKey && onGrid) {
      if (/^[0-9a-f]$/i.test(e.key)) {
        e.preventDefault();
        this.typeHexDigit(e.key);
        return true;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        this.deleteSelection(e.key === 'Backspace');
        return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------------ edit mode / table

  private fileLength(): number {
    return this.openFile()?.length ?? 0;
  }

  private effectiveMap(): AddressMap | undefined {
    if (this.baseAddress !== null) return this.manualMap;
    return this.autoMap;
  }

  formatAddress = (offset: number): string => {
    const map = this.effectiveMap();
    return map ? formatOffsetAddress(map, offset) : NO_ADDRESS;
  };

  private applyAddressView(): void {
    const show = this.showAddress && !!this.effectiveMap();
    this.host.addressFormat = this.formatAddress;
    this.host.grid.setAddressColumn(show, this.formatAddress);
    this.host.drawer?.refreshAddresses();
    this.disasm?.onFileChanged();
  }

  private ensureTable(): boolean {
    if (this.table) return true;
    const f = this.openFile();
    if (!f) {
      this.host.msg('Open a file first.', true);
      return false;
    }
    this.table = new PieceTable(f.baseSource);
    this.tableBaseBlob = f.baseBlob;
    this.tableBaseSource = f.baseSource;
    return true;
  }

  toggleEditMode(): void {
    if (!this.openFile()) {
      this.host.msg('Open a file first.', true);
      return;
    }
    const next = !this.host.editMode;
    if (next && !this.ensureTable()) return;
    this.pendingNibble = undefined;
    this.applyEditModeUi(next);
    this.replaceWrap.hidden = !next;
    if (next) this.previewReplace();
    else this.setReplacePreview('', false);
    this.host.msg(
      next
        ? 'Edit mode on: changes stay in memory until you save. Undo is Ctrl+Z.'
        : 'Read-only again: edits are kept in memory until you undo them or save.',
    );
    this.refreshEditUi();
  }

  private canEdit(): boolean {
    if (!this.openFile()) {
      this.host.msg('Open a file first.', true);
      return false;
    }
    if (!this.host.editMode) {
      this.host.msg('Switch edit mode on first (click the Read-only badge).', true);
      return false;
    }
    return this.ensureTable();
  }

  private syncContent(): void {
    const table = this.table;
    const base = this.tableBaseBlob;
    if (!table || !base) return;
    const blob = table.toBlob(base);
    const ranges = table.modifiedRanges();
    this.applyContent(table, blob, table.length, ranges, ranges.length > 0);
    this.scheduleRecompute(blob);
    this.refreshEditUi();
  }

  private afterEdit(message: string): void {
    this.pendingNibble = undefined;
    this.syncContent();
    this.host.msg(message);
  }

  confirmDiscard(close: boolean): boolean {
    if (!this.hasEdits()) return true;
    return window.confirm(close
      ? 'This file has unsaved edits. Close the Hex Analyser and discard them?'
      : 'This file has unsaved edits. Open another file and discard them?');
  }

  hasEdits(): boolean {
    return !!this.table && this.table.modifiedRanges().length > 0;
  }

  private refreshEditUi(): void {
    const f = this.openFile();
    const info = this.q('hx-edit-info');
    const btn = this.q<HTMLButtonElement>('hx-edit-mode');
    const edit = this.host.editMode;
    btn.textContent = edit ? 'Switch edit mode off' : 'Switch edit mode on';
    btn.setAttribute('aria-pressed', edit ? 'true' : 'false');
    if (!f) {
      info.textContent = '';
      return;
    }
    const table = this.table;
    const added = table ? table.addedBytesInUse() : 0;
    const ranges = table ? table.modifiedRanges().length : 0;
    const lenNote = f.length !== f.baseLength ? `${formatBytes(f.length)} (original ${formatBytes(f.baseLength)})` : formatBytes(f.length);
    info.textContent = `${edit ? 'Edit mode on' : 'Read-only'} · ${ranges} edited range${ranges === 1 ? '' : 's'} · ${formatBytes(added)} added · size ${lenNote}`;
    this.q<HTMLButtonElement>('hx-save-over').disabled = !f.path;
  }

  private firmwareWarning(): boolean {
    const f = this.openFile();
    if (!f) return false;
    const firmware =
      !!this.autoMap || !!this.cortex || /\.(bin|fw|rom|img|uf2|hex)$/i.test(f.name);
    if (!firmware) return true;
    return window.confirm(
      'This looks like a firmware or executable image. Inserting or deleting bytes shifts every later offset and usually breaks the image. Continue?',
    );
  }

  private targetRange(): { offset: number; length: number } | undefined {
    const sel = this.host.grid.selection;
    if (sel) return { offset: sel.start, length: sel.end - sel.start + 1 };
    const cursor = this.host.grid.cursorOffset;
    const f = this.openFile();
    if (!f || f.length <= 0) return undefined;
    return { offset: Math.min(cursor, f.length - 1), length: 1 };
  }

  private async editOverwrite(): Promise<void> {
    if (!this.canEdit()) return;
    const bytes = parseHexInput(this.q<HTMLInputElement>('hx-edit-bytes').value);
    if (!bytes || bytes.length === 0) {
      this.setStatus('hx-edit-status', 'Type hex bytes to write, for example 90 90 CC.', true);
      return;
    }
    const f = this.openFile();
    const sel = this.host.grid.selection;
    const offset = sel ? sel.start : this.host.grid.cursorOffset;
    if (!f || offset < 0 || offset + bytes.length > f.length) {
      this.setStatus('hx-edit-status', 'The bytes do not fit at the cursor. Use Insert to grow the file.', true);
      return;
    }
    try {
      this.table!.overwrite(offset, bytes);
      this.afterEdit(`Overwrote ${bytes.length} byte${bytes.length === 1 ? '' : 's'} at 0x${formatOffset(offset, offsetDigits(f.length))}.`);
      this.setStatus('hx-edit-status', `Overwrote ${bytes.length} byte(s). Undo is Ctrl+Z.`);
    } catch (e) {
      this.setStatus('hx-edit-status', (e as Error)?.message ?? String(e), true);
    }
  }

  private async editInsert(): Promise<void> {
    if (!this.canEdit()) return;
    const bytes = parseHexInput(this.q<HTMLInputElement>('hx-edit-bytes').value);
    if (!bytes || bytes.length === 0) {
      this.setStatus('hx-edit-status', 'Type hex bytes to insert, for example 90 90 CC.', true);
      return;
    }
    if (!this.firmwareWarning()) return;
    const sel = this.host.grid.selection;
    const offset = sel ? sel.start : Math.min(this.host.grid.cursorOffset, this.table!.length);
    try {
      this.table!.insert(offset, bytes);
      this.afterEdit(`Inserted ${bytes.length} byte${bytes.length === 1 ? '' : 's'} at 0x${formatOffset(offset, offsetDigits(this.table!.length))}; the file is now ${formatBytes(this.table!.length)}.`);
      this.setStatus('hx-edit-status', `Inserted ${bytes.length} byte(s). Later offsets shifted.`);
    } catch (e) {
      this.setStatus('hx-edit-status', (e as Error)?.message ?? String(e), true);
    }
  }

  private async editDelete(): Promise<void> {
    if (!this.canEdit()) return;
    const sel = this.host.grid.selection;
    if (!sel) {
      this.setStatus('hx-edit-status', 'Select the bytes to delete first.', true);
      return;
    }
    if (!this.firmwareWarning()) return;
    const offset = sel.start;
    const length = sel.end - sel.start + 1;
    try {
      this.table!.remove(offset, length);
      this.afterEdit(`Deleted ${length} byte${length === 1 ? '' : 's'} at 0x${formatOffset(offset, offsetDigits(this.table!.length))}; the file is now ${formatBytes(this.table!.length)}.`);
      this.setStatus('hx-edit-status', `Deleted ${length} byte(s).`);
      const next = Math.min(offset, Math.max(0, this.table!.length - 1));
      this.host.grid.selectRange(next, next);
    } catch (e) {
      this.setStatus('hx-edit-status', (e as Error)?.message ?? String(e), true);
    }
  }

  private async editFill(): Promise<void> {
    if (!this.canEdit()) return;
    const byte = parseByteInput(this.q<HTMLInputElement>('hx-edit-fill-byte').value);
    if (byte === undefined) {
      this.setStatus('hx-edit-status', 'Fill byte must be 0-255 (hex like 0x90 or decimal).', true);
      return;
    }
    const range = this.targetRange();
    if (!range) {
      this.setStatus('hx-edit-status', 'No byte to fill.', true);
      return;
    }
    try {
      this.table!.fill(range.offset, range.length, byte);
      this.afterEdit(`Filled ${range.length} byte${range.length === 1 ? '' : 's'} at 0x${formatOffset(range.offset, offsetDigits(this.fileLength()))} with 0x${byte.toString(16).toUpperCase().padStart(2, '0')}.`);
      this.setStatus('hx-edit-status', `Filled ${range.length} byte(s).`);
    } catch (e) {
      this.setStatus('hx-edit-status', (e as Error)?.message ?? String(e), true);
    }
  }

  undo(): void {
    if (!this.table) {
      this.host.msg('Nothing to undo.', true);
      return;
    }
    if (!this.table.undo()) {
      this.host.msg('Nothing to undo.', true);
      return;
    }
    this.pendingNibble = undefined;
    this.syncContent();
    this.host.msg('Undid the last edit.');
  }

  redo(): void {
    if (!this.table) {
      this.host.msg('Nothing to redo.', true);
      return;
    }
    if (!this.table.redo()) {
      this.host.msg('Nothing to redo.', true);
      return;
    }
    this.pendingNibble = undefined;
    this.syncContent();
    this.host.msg('Redid the last edit.');
  }

  writeBytes(offset: number, bytes: Uint8Array): Promise<{ ok: boolean; error?: string }> {
    if (!this.openFile()) return Promise.resolve({ ok: false, error: 'Open a file first.' });
    if (!this.host.editMode) return Promise.resolve({ ok: false, error: 'Switch edit mode on to change bytes.' });
    if (!this.ensureTable()) return Promise.resolve({ ok: false, error: 'No file to edit.' });
    const table = this.table!;
    if (!Number.isSafeInteger(offset) || offset < 0 || bytes.length === 0 || offset + bytes.length > table.length) {
      return Promise.resolve({ ok: false, error: 'Those bytes do not fit at that offset.' });
    }
    try {
      table.overwrite(offset, bytes);
      this.afterEdit(`Wrote ${bytes.length} byte${bytes.length === 1 ? '' : 's'} at 0x${formatOffset(offset, offsetDigits(table.length))}.`);
      return Promise.resolve({ ok: true });
    } catch (e) {
      return Promise.resolve({ ok: false, error: (e as Error)?.message ?? String(e) });
    }
  }

  typeHexDigit(digit: string): void {
    if (!/^[0-9a-fA-F]$/.test(digit)) return;
    this.inputChain = this.inputChain
      .then(() => this.doTypeDigit(digit.toLowerCase()))
      .catch(() => undefined);
  }

  private async doTypeDigit(digit: string): Promise<void> {
    if (!this.host.editMode || !this.openFile()) return;
    if (!this.ensureTable()) return;
    const table = this.table!;
    const offset = this.host.grid.cursorOffset;
    if (offset < 0 || offset >= table.length) return;
    const d = parseInt(digit, 16);
    const pending = this.pendingNibble && this.pendingNibble.offset === offset ? this.pendingNibble : undefined;
    try {
      const cur = await table.read(offset, offset + 1);
      const old = cur[0];
      if (old === undefined) return;
      if (pending) {
        const value = (pending.high << 4) | d;
        table.overwrite(offset, Uint8Array.of(value));
        this.syncContent();
        this.pendingNibble = undefined;
        this.host.msg(`Wrote 0x${value.toString(16).toUpperCase().padStart(2, '0')} at 0x${formatOffset(offset, offsetDigits(table.length))}.`);
        const next = offset + 1 < table.length ? offset + 1 : offset;
        this.host.grid.moveCursor(next);
      } else {
        const value = (d << 4) | (old & 0x0f);
        table.overwrite(offset, Uint8Array.of(value));
        this.syncContent();
        this.pendingNibble = { offset, high: d };
        this.host.msg(`Byte at 0x${formatOffset(offset, offsetDigits(table.length))}: 0x${value.toString(16).toUpperCase().padStart(2, '0')} (type the low nibble).`);
      }
    } catch (e) {
      this.host.msg((e as Error)?.message ?? String(e), true);
    }
  }

  deleteSelection(backspace: boolean): void {
    if (!this.host.editMode) return;
    if (!this.ensureTable()) return;
    const table = this.table!;
    const f = this.openFile();
    if (!f) return;
    const sel = this.host.grid.selection;
    let offset: number;
    let length: number;
    if (sel) {
      offset = sel.start;
      length = sel.end - sel.start + 1;
    } else if (backspace) {
      if (this.host.grid.cursorOffset <= 0) return;
      offset = this.host.grid.cursorOffset - 1;
      length = 1;
    } else {
      if (table.length <= 0 || this.host.grid.cursorOffset >= table.length) return;
      offset = this.host.grid.cursorOffset;
      length = 1;
    }
    if (!this.firmwareWarning()) return;
    try {
      table.remove(offset, length);
      this.afterEdit(`Deleted ${length} byte${length === 1 ? '' : 's'} at 0x${formatOffset(offset, offsetDigits(table.length))}.`);
      const next = Math.min(offset, Math.max(0, table.length - 1));
      this.host.grid.selectRange(next, next);
    } catch (e) {
      this.host.msg((e as Error)?.message ?? String(e), true);
    }
  }

  // ------------------------------------------------------------------ save

  private async checkQuota(bytes: number): Promise<string | undefined> {
    try {
      const est = await navigator.storage?.estimate?.();
      if (!est || !est.quota) return undefined;
      const free = est.quota - (est.usage ?? 0);
      if (bytes > free) {
        return `Not enough storage space: this save needs ${formatBytes(bytes)} but only ${formatBytes(Math.max(0, free))} is free. Your edits are kept; free space or save to another file.`;
      }
    } catch {
      /* estimate is advisory; the write itself still checks quota */
    }
    return undefined;
  }

  private async blobForSave(): Promise<{ blob: Blob; table: PieceTable } | undefined> {
    if (!this.table || !this.tableBaseBlob) {
      this.host.msg('There are no edits to save.', true);
      return undefined;
    }
    const blob = this.table.toBlob(this.tableBaseBlob);
    return { blob, table: this.table };
  }

  private adoptSaved(blob: Blob, path: string | undefined, name: string): void {
    const table = new PieceTable(new BlobSource(blob));
    this.table = table;
    this.tableBaseBlob = blob;
    this.tableBaseSource = table.original;
    this.pendingNibble = undefined;
    const h = this.host;
    h.path = path;
    h.fileName = name;
    h.blob = blob;
    h.baseBlob = blob;
    h.baseSource = table.original;
    h.baseLength = blob.size;
    h.fileLength = blob.size;
    h.fileEl.textContent = name;
    h.fileEl.title = path ?? name;
    h.sizeEl.textContent = formatBytes(blob.size);
    h.sizeEl.classList.remove('hx-len-changed');
    this.applyContent(table, blob, blob.size, [], false);
    this.scheduleRecompute(blob);
    this.statusKey = '';
    this.setFileStatusLine('', false);
    this.q<HTMLInputElement>('hx-save-name').value = suggestedSaveName(name);
    this.q<HTMLInputElement>('hx-session-name').value = sessionFileNameFor(name);
    this.refreshEditUi();
    if (this.tab === 'session' && !this.layer.hidden) void this.refreshSessionList();
  }

  async saveDefault(): Promise<void> {
    const f = this.openFile();
    if (!f) {
      this.host.msg('Open a file first.', true);
      return;
    }
    if (!this.hasEdits()) {
      this.host.msg('There are no edits to save.');
      return;
    }
    await this.saveAs();
  }

  private async saveAs(): Promise<void> {
    const f = this.openFile();
    if (!f) {
      this.host.msg('Open a file first.', true);
      return;
    }
    if (!this.hasEdits()) {
      this.host.msg('There are no edits to save.', true);
      return;
    }
    const target = await this.blobForSave();
    if (!target) return;
    let name = this.q<HTMLInputElement>('hx-save-name').value.trim();
    if (!name) name = suggestedSaveName(f.name);
    if (name === f.name && f.path) {
      this.setStatus('hx-edit-status', `'${name}' already exists. Choose another name, or use Save over to replace it.`, true);
      return;
    }
    this.setStatus('hx-edit-status', `Checking space for ${formatBytes(target.blob.size)}...`);
    const quotaError = await this.checkQuota(target.blob.size);
    if (quotaError) {
      this.setStatus('hx-edit-status', quotaError, true);
      this.host.msg(quotaError, true);
      return;
    }
    this.setStatus('hx-edit-status', `Saving ${formatBytes(target.blob.size)} as ${name}...`);
    let res;
    try {
      res = await this.host.core.tabSaveBinaryAs(undefined, name, target.blob);
    } catch (e) {
      res = { ok: false, error: (e as Error)?.message ?? String(e) };
    }
    if (!res.ok) {
      const message = `${res.error ?? 'The save failed.'} Your edits are still here.`;
      this.setStatus('hx-edit-status', message, true);
      this.host.msg(message, true);
      return;
    }
    this.adoptSaved(target.blob, res.path, res.name ?? name);
    const message = `Saved as ${res.name ?? name} (${formatBytes(target.blob.size)}) in XZvac. The original is unchanged.`;
    this.setStatus('hx-edit-status', message);
    this.host.msg(message);
  }

  private async saveOver(): Promise<void> {
    const f = this.openFile();
    if (!f) {
      this.host.msg('Open a file first.', true);
      return;
    }
    if (!f.path) {
      this.host.msg('This file is not stored in XZvac; use Save as instead.', true);
      return;
    }
    if (!this.hasEdits()) {
      this.host.msg('There are no edits to save.', true);
      return;
    }
    const target = await this.blobForSave();
    if (!target) return;
    const ok = window.confirm(
      `Save over ${f.name} in XZvac? The original file will be replaced by the edited version (${formatBytes(target.blob.size)}).`,
    );
    if (!ok) return;
    const quotaError = await this.checkQuota(target.blob.size);
    if (quotaError) {
      this.setStatus('hx-edit-status', quotaError, true);
      this.host.msg(quotaError, true);
      return;
    }
    this.setStatus('hx-edit-status', `Saving over ${f.name}...`);
    let res;
    try {
      res = await this.host.core.tabSaveBinary(f.path, target.blob);
    } catch (e) {
      res = { ok: false, error: (e as Error)?.message ?? String(e) };
    }
    if (!res.ok) {
      const message = `${res.error ?? 'The save failed.'} The original is untouched and your edits are still here.`;
      this.setStatus('hx-edit-status', message, true);
      this.host.msg(message, true);
      return;
    }
    this.adoptSaved(target.blob, res.path ?? f.path, res.name ?? f.name);
    const message = `Saved over ${res.name ?? f.name} (${formatBytes(target.blob.size)}) in XZvac.`;
    this.setStatus('hx-edit-status', message);
    this.host.msg(message);
  }

  // ------------------------------------------------------------------ patches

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

  private async exportPatch(): Promise<void> {
    if (!this.table || !this.hasEdits()) {
      this.setStatus('hx-edit-status', 'There are no edits to export as a patch.', true);
      return;
    }
    try {
      const patch = await patchFromTable(this.table);
      const name = `${this.openFile()?.name ?? 'file'}.hexpatch.json`;
      this.download(name, new Blob([formatPatch(patch)], { type: 'application/json' }));
      this.setStatus('hx-edit-status', `Exported ${patch.hunks.length} hunk${patch.hunks.length === 1 ? '' : 's'} to ${name}.`);
      this.host.msg(`Exported patch with ${patch.hunks.length} hunk${patch.hunks.length === 1 ? '' : 's'}.`);
    } catch (e) {
      const message = (e as Error)?.message ?? String(e);
      this.setStatus('hx-edit-status', `Could not export the patch: ${message}`, true);
    }
  }

  private async applyPatchFromText(): Promise<void> {
    if (!this.openFile()) {
      this.setStatus('hx-edit-status', 'Open a file first.', true);
      return;
    }
    if (!this.host.editMode) {
      this.setStatus('hx-edit-status', 'Switch edit mode on to apply a patch.', true);
      return;
    }
    if (!this.ensureTable()) return;
    const text = this.q<HTMLTextAreaElement>('hx-patch-text').value;
    if (!text.trim()) {
      this.setStatus('hx-edit-status', 'Paste a patch JSON or load a patch file first.', true);
      return;
    }
    const parsed = parsePatch(text);
    if (!parsed.ok) {
      this.setStatus('hx-edit-status', `Patch not applied: ${parsed.error}`, true);
      return;
    }
    try {
      const verify = await applyPatchToTable(this.table!, parsed.patch);
      if (!verify.ok) {
        this.setStatus('hx-edit-status', `${verify.error} Nothing was changed.`, true);
        this.host.msg(`Patch not applied: ${verify.error}`, true);
        return;
      }
      this.afterEdit(`Applied patch with ${verify.hunks.length} hunk${verify.hunks.length === 1 ? '' : 's'}.`);
      this.setStatus('hx-edit-status', `Applied ${verify.hunks.length} hunk${verify.hunks.length === 1 ? '' : 's'}. Undo is Ctrl+Z.`);
    } catch (e) {
      const message = `Patch not applied: ${(e as Error)?.message ?? String(e)}`;
      this.setStatus('hx-edit-status', message, true);
      this.host.msg(message, true);
    }
  }

  // ------------------------------------------------------------------ find & replace

  private setReplacePreview(text: string, err: boolean): void {
    this.replacePreviewEl.textContent = text;
    this.replacePreviewEl.classList.toggle('err', err);
  }

  previewReplace(): void {
    const replacement = this.replaceInput.value;
    const allowLen = this.replaceLen.checked;
    if (!this.host.editMode) {
      this.setReplacePreview('Switch edit mode on to replace.', true);
      return;
    }
    const info = this.searchInfo();
    if (!info.matches.length) {
      this.setReplacePreview('Run Find first, then preview and replace.', false);
      return;
    }
    const bytes = this.replacementBytes(info.mode, info.encoding, replacement);
    if (!bytes) {
      this.setReplacePreview('Replacement is not valid for this search mode.', true);
      return;
    }
    if (bytes.length !== info.matchLength && !allowLen) {
      this.setReplacePreview(
        `Replacement is ${bytes.length} byte${bytes.length === 1 ? '' : 's'} but each match is ${info.matchLength}. Same-length is the default; tick "Allow length change" for inserts/deletes.`,
        true,
      );
      return;
    }
    const n = info.matches.length;
    const delta = bytes.length - info.matchLength;
    const effect =
      delta === 0
        ? 'length unchanged'
        : `size ${delta > 0 ? '+' : ''}${delta * n} byte${Math.abs(delta * n) === 1 ? '' : 's'} for all ${n}`;
    this.setReplacePreview(
      `Preview: ${n} match${n === 1 ? '' : 'es'} × ${info.matchLength} byte${info.matchLength === 1 ? '' : 's'} → ${bytes.length} byte${bytes.length === 1 ? '' : 's'} (${effect}).`,
      false,
    );
  }

  private replacementBytes(mode: string, encoding: string, text: string): Uint8Array | undefined {
    if (mode === 'hex') {
      return parseHexInput(text);
    }
    if (mode === 'text') {
      return encodeText(text, encoding || 'utf8');
    }
    return undefined;
  }

  async replaceMatches(replacement: string, allowLen: boolean, all: boolean): Promise<void> {
    if (!this.host.editMode) {
      this.host.msg('Switch edit mode on first (click the Read-only badge).', true);
      return;
    }
    if (!this.ensureTable()) return;
    const info = this.searchInfo();
    if (!info.matches.length) {
      this.host.msg('No search matches yet. Run Find first.', true);
      return;
    }
    if (info.mode === 'number') {
      this.host.msg('Replace is not available for number searches.', true);
      return;
    }
    const bytes = this.replacementBytes(info.mode, info.encoding, replacement);
    if (!bytes) {
      this.host.msg(info.mode === 'hex' ? 'Replacement must be hex bytes like 90 90.' : 'Replacement cannot be encoded as ASCII.', true);
      return;
    }
    if (bytes.length === 0) {
      if (!allowLen) {
        this.host.msg('Replacement is empty. Tick "Allow length change" to delete the matches.', true);
        return;
      }
      if (!window.confirm(`Delete ${all ? info.matches.length : 1} match${(all ? info.matches.length : 1) === 1 ? '' : 'es'} (${info.matchLength} bytes each)? Later offsets will shift.`)) return;
    } else if (bytes.length !== info.matchLength && !allowLen) {
      this.host.msg(
        `Replacement is ${bytes.length} byte${bytes.length === 1 ? '' : 's'} but each match is ${info.matchLength}. Same-length is the default; tick "Allow length change" for inserts/deletes.`,
        true,
      );
      return;
    }
    const table = this.table!;
    const offsets = all
      ? info.matches.filter((o) => o >= 0 && o + info.matchLength <= table.length)
      : [info.matches[info.matchIndex >= 0 ? info.matchIndex : 0]!];
    const valid = offsets.filter((o) => o !== undefined && o >= 0 && o + info.matchLength <= table.length);
    if (!valid.length) {
      this.host.msg('The matches no longer fit the file; run Find again.', true);
      return;
    }
    try {
      if (bytes.length === info.matchLength) {
        table.replaceMany(valid, bytes);
      } else {
        table.applyHunks(valid.map((offset) => ({ offset, oldLength: info.matchLength, newBytes: bytes })));
      }
    } catch (e) {
      this.host.msg((e as Error)?.message ?? String(e), true);
      return;
    }
    this.pendingNibble = undefined;
    this.syncContent();
    this.clearSearch();
    this.previewReplace();
    this.host.msg(`Replaced ${valid.length} match${valid.length === 1 ? '' : 'es'}. Run Find again to search the edited bytes.`);
  }

  // ------------------------------------------------------------------ address map

  private parseBaseInput(raw: string): number | undefined {
    const text = raw.trim();
    if (!text) return undefined;
    const n = parseMagnitude(text);
    if (n === undefined || !Number.isSafeInteger(n) || n < 0) return undefined;
    return n;
  }

  private applyBaseInput(): void {
    const f = this.openFile();
    if (!f) {
      this.setStatus('hx-addr-status', 'Open a file first.', true);
      return;
    }
    const raw = this.q<HTMLInputElement>('hx-addr-base').value;
    const base = this.parseBaseInput(raw);
    if (base === undefined) {
      this.setStatus('hx-addr-status', `'${raw.trim()}' is not a base address. Try 0x08000000.`, true);
      return;
    }
    this.baseAddress = base;
    this.manualMap = manualAddressMap(base, f.length);
    this.applyAddressView();
    this.setStatus('hx-addr-status', `Manual base address set to ${hexWord(base)}.`);
    this.host.msg(`Base address set to ${hexWord(base)}; addresses are shown on the grid and in Strings/Findings.`);
    this.renderAddress();
    this.refreshEditUi();
  }

  private clearBase(): void {
    if (this.baseAddress === null) {
      this.setStatus('hx-addr-status', 'No manual base address is set.');
      return;
    }
    this.baseAddress = null;
    this.manualMap = undefined;
    this.q<HTMLInputElement>('hx-addr-base').value = '';
    this.q<HTMLSelectElement>('hx-addr-preset').value = '';
    this.applyAddressView();
    this.setStatus('hx-addr-status', this.autoMap ? `Manual base cleared; using ${this.autoMap.detail.toLowerCase()}.` : 'Manual base cleared; no address mapping.');
    this.renderAddress();
  }

  private renderAddress(): void {
    const f = this.openFile();
    const info = this.q('hx-addr-info');
    const map = this.effectiveMap();
    if (!f) {
      info.textContent = 'No file open.';
      this.q('hx-addr-cortex').replaceChildren();
      return;
    }
    const base = this.q<HTMLInputElement>('hx-addr-base');
    if (this.baseAddress !== null && document.activeElement !== base) base.value = hexWord(this.baseAddress);
    const q = this.q<HTMLInputElement>('hx-addr-show');
    q.checked = this.showAddress;
    if (map) {
      const count = map.segments.length;
      info.textContent = `Current mapping: ${map.detail} · ${count} segment${count === 1 ? '' : 's'}${map.arch ? ` · ${map.arch}` : ''} · ${this.showAddress ? 'address column shown' : 'address column hidden'}.`;
    } else {
      info.textContent = 'No address mapping: this file is not an ELF or PE file and no manual base is set. Bytes show an em dash.';
    }
    const box = this.q('hx-addr-cortex');
    box.replaceChildren();
    const s = this.cortex;
    if (!s) return;
    box.append(elex('div', 'hx-tools-sec', 'Cortex-M vector table suggestion (not applied)'));
    const reasons = elex('ul', 'hx-tools-reasons');
    for (const r of s.reasons) reasons.append(elex('li', undefined, r));
    box.append(reasons);
    const button = elex('button', 'hx-btn', `Use suggested base ${hexWord(s.base)}`);
    button.type = 'button';
    button.id = 'hx-addr-use-suggested';
    button.addEventListener('click', () => {
      this.q<HTMLInputElement>('hx-addr-base').value = hexWord(s.base);
      this.applyBaseInput();
    });
    const row = elex('div', 'hx-tools-row');
    row.append(button, elex('span', 'hx-meta', `${s.label} · reset handler ${hexWord(s.resetTarget)} maps to offset 0x${formatOffset(s.resetOffset, offsetDigits(f.length))}.`));
    box.append(row);
  }

  // ------------------------------------------------------------------ bookmarks

  private makeAndAdd(offset: number, length: number, name: string, note: string, colour: BookmarkColour): boolean {
    const f = this.openFile();
    if (!f) {
      this.setStatus('hx-bm-status', 'Open a file first.', true);
      return false;
    }
    if (this.bookmarks.length >= MAX_BOOKMARKS) {
      this.setStatus('hx-bm-status', `Bookmark limit reached (${MAX_BOOKMARKS}). Remove one first.`, true);
      return false;
    }
    try {
      const bm = makeBookmark(
        {
          offset,
          length,
          name: name.trim() || `Bookmark ${this.bookmarks.length + 1}`,
          note: note.trim(),
          colour,
          id: newBookmarkId(),
        },
        f.length,
      );
      this.bookmarks = addBookmark(this.bookmarks, bm);
      this.renderBookmarks();
      this.setStatus('hx-bm-status', `Added bookmark "${bm.name}" at 0x${formatOffset(bm.offset, offsetDigits(f.length))} (${bm.length} byte${bm.length === 1 ? '' : 's'}).`);
      return true;
    } catch (e) {
      this.setStatus('hx-bm-status', (e as Error)?.message ?? String(e), true);
      return false;
    }
  }

  private addBookmarkFromPanel(): void {
    const sel = this.host.grid.selection;
    const f = this.openFile();
    if (!f) {
      this.setStatus('hx-bm-status', 'Open a file first.', true);
      return;
    }
    const offset = sel ? sel.start : Math.min(this.host.grid.cursorOffset, Math.max(0, f.length - 1));
    const length = sel ? sel.end - sel.start + 1 : 1;
    const name = this.q<HTMLInputElement>('hx-bm-name').value;
    const note = this.q<HTMLInputElement>('hx-bm-note').value;
    const colour = this.q<HTMLSelectElement>('hx-bm-colour').value as BookmarkColour;
    if (this.makeAndAdd(offset, length, name, note, colour)) {
      this.q<HTMLInputElement>('hx-bm-name').value = '';
      this.q<HTMLInputElement>('hx-bm-note').value = '';
    }
  }

  bookmarkSelection(): void {
    const f = this.openFile();
    if (!f) {
      this.host.msg('Open a file first.', true);
      return;
    }
    const sel = this.host.grid.selection;
    const offset = sel ? sel.start : Math.min(this.host.grid.cursorOffset, Math.max(0, f.length - 1));
    const length = sel ? sel.end - sel.start + 1 : 1;
    this.addBookmarkRange(offset, length, undefined);
  }

  addBookmarkRange(offset: number, length: number, name?: string): void {
    const f = this.openFile();
    if (!f) return;
    const ok = this.makeAndAdd(offset, length, name ?? `Bookmark ${this.bookmarks.length + 1}`, '', 'yellow');
    if (ok) {
      const bm = this.bookmarks[this.bookmarks.length - 1];
      this.host.msg(`Bookmarked ${formatBytes(bm?.length ?? length)} at 0x${formatOffset(offset, offsetDigits(f.length))}${bm ? ` as "${bm.name}"` : ''}.`);
    } else {
      const el = this.q('hx-bm-status');
      this.host.msg(el.textContent || 'The bookmark could not be added.', true);
    }
  }

  private renderBookmarks(): void {
    const list = this.q('hx-bm-list');
    list.replaceChildren();
    const f = this.openFile();
    if (!f) return;
    const sorted = sortBookmarks(this.bookmarks);
    if (!sorted.length) {
      list.append(elex('div', 'hx-meta', 'No bookmarks yet. Select bytes and press Ctrl+B, or use Add for selection.'));
      return;
    }
    const digits = offsetDigits(f.length);
    for (const bm of sorted) {
      const row = elex('div', 'hx-bm-row');
      const swatch = elex('span', 'hx-bm-swatch');
      swatch.style.background = bookmarkColourHex(bm.colour);
      swatch.title = bm.colour;
      const info = elex('div', 'hx-bm-info');
      const title = elex('strong', undefined, bm.name);
      const range = elex(
        'span',
        'hx-meta',
        ` 0x${formatOffset(bm.offset, digits)}–0x${formatOffset(bm.offset + bm.length - 1, digits)} (${bm.length} byte${bm.length === 1 ? '' : 's'}) · ${bm.colour}`,
      );
      info.append(title, range);
      if (bm.note) info.append(elex('div', 'hx-meta', bm.note));
      const jump = elex('button', 'hx-btn', 'Jump');
      jump.type = 'button';
      jump.dataset.bm = bm.id;
      jump.dataset.act = 'jump';
      const del = elex('button', 'hx-btn', 'Delete');
      del.type = 'button';
      del.dataset.bm = bm.id;
      del.dataset.act = 'delete';
      row.append(swatch, info, jump, del);
      list.append(row);
    }
  }

  // ------------------------------------------------------------------ templates

  private importTemplate(): void {
    const raw = this.q<HTMLTextAreaElement>('hx-tpl-json').value;
    if (!raw.trim()) {
      this.setStatus('hx-tpl-status', 'Paste a template JSON or load a file first.', true);
      return;
    }
    if (raw.length > 256 * 1024) {
      this.setStatus('hx-tpl-status', 'The template JSON is too large (limit 256 KB).', true);
      return;
    }
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      this.setStatus('hx-tpl-status', `Template not added: invalid JSON (${(e as Error)?.message ?? 'parse error'}).`, true);
      return;
    }
    const parsed = parseTemplate(obj);
    if (!parsed.ok) {
      this.setStatus('hx-tpl-status', `Template not added: ${parsed.error}`, true);
      return;
    }
    if (this.templates.length >= 100) {
      this.setStatus('hx-tpl-status', 'Template limit reached (100). Remove one first.', true);
      return;
    }
    const tpl = parsed.template;
    const size = tpl.fields.reduce((n, f) => n + templateFieldSize(f), 0);
    const existing = this.templates.findIndex((t) => t.name === tpl.name);
    if (existing >= 0) this.templates.splice(existing, 1, tpl);
    else this.templates.push(tpl);
    this.renderTemplates();
    this.setStatus('hx-tpl-status', `${existing >= 0 ? 'Updated' : 'Added'} template "${tpl.name}" (${tpl.fields.length} field${tpl.fields.length === 1 ? '' : 's'}, ${formatBytes(size)}, ${tpl.endian}).`);
  }

  private renderTemplates(): void {
    const list = this.q('hx-tpl-list');
    list.replaceChildren();
    if (!this.templates.length) {
      list.append(elex('div', 'hx-meta', 'No templates for this file yet.'));
      return;
    }
    this.templates.forEach((tpl, index) => {
      const size = tpl.fields.reduce((n, f) => n + templateFieldSize(f), 0);
      const row = elex('div', 'hx-tpl-row');
      const info = elex('div', 'hx-tpl-info');
      info.append(elex('strong', undefined, tpl.name), elex('span', 'hx-meta', ` ${tpl.fields.length} fields · ${formatBytes(size)} · ${tpl.endian}`));
      const apply = elex('button', 'hx-btn', 'Apply');
      apply.type = 'button';
      apply.dataset.tpl = String(index);
      apply.dataset.act = 'apply';
      const del = elex('button', 'hx-btn', 'Remove');
      del.type = 'button';
      del.dataset.tpl = String(index);
      del.dataset.act = 'delete';
      row.append(info, apply, del);
      list.append(row);
    });
    if (this.lastApplied) this.renderTemplateOutput(this.lastApplied);
  }

  private async applyTemplateAt(tpl: StructureTemplate): Promise<void> {
    const f = this.openFile();
    if (!f) {
      this.setStatus('hx-tpl-status', 'Open a file first.', true);
      return;
    }
    const rawOffset = this.q<HTMLInputElement>('hx-tpl-offset').value.trim();
    let offset = this.host.grid.cursorOffset;
    if (rawOffset) {
      const parsed = parseOffset(rawOffset, { length: f.length, current: this.host.grid.cursorOffset });
      if (parsed === undefined) {
        this.setStatus('hx-tpl-status', `'${rawOffset}' is not an offset.`, true);
        return;
      }
      offset = parsed;
    }
    if (f.length <= 0) {
      this.setStatus('hx-tpl-status', 'This file is empty.', true);
      return;
    }
    if (offset < 0 || offset > f.length) {
      this.setStatus('hx-tpl-status', 'The offset is outside the file.', true);
      return;
    }
    const size = tpl.fields.reduce((n, field) => n + templateFieldSize(field), 0);
    try {
      const end = Math.min(f.length, offset + size);
      const bytes = await f.source.read(offset, end);
      const app = applyTemplate(bytes, tpl, offset);
      this.lastApplied = app;
      const annotations = app.fields
        .filter((field) => field.offset < f.length)
        .map((field, idx) => ({
          start: field.offset,
          end: Math.min(f.length - 1, field.offset + field.size - 1),
          label: `${field.name} (${field.type})`,
          shade: idx,
        }));
      this.host.grid.setAnnotations(annotations);
      this.renderTemplateOutput(app);
      const truncated = app.truncated ? ' Some fields run past the end of the file and show an em dash.' : '';
      this.setStatus(
        'hx-tpl-status',
        `Applied "${tpl.name}" at 0x${formatOffset(offset, offsetDigits(f.length))} (${formatBytes(app.size)} declared).${truncated}`,
      );
      this.host.msg(`Applied template "${tpl.name}" at 0x${formatOffset(offset, offsetDigits(f.length))}.${truncated}`);
    } catch (e) {
      this.setStatus('hx-tpl-status', (e as Error)?.message ?? String(e), true);
    }
  }

  private renderTemplateOutput(app: TemplateApplication): void {
    const out = this.q('hx-tpl-out');
    out.replaceChildren();
    const head = elex('div', 'hx-tools-sec', `${app.template} at 0x${app.offset.toString(16).toUpperCase()} · ${app.endian}${app.truncated ? ' · truncated' : ''}`);
    out.append(head);
    const table = elex('table', 'hx-tpl-table');
    const thead = elex('thead');
    const hr = elex('tr');
    for (const label of ['Field', 'Type', 'Offset', 'Size', 'Value']) hr.append(elex('th', undefined, label));
    thead.append(hr);
    const tbody = elex('tbody');
    for (const field of app.fields) {
      const tr = elex('tr');
      const cells = [
        field.name,
        field.type,
        `0x${field.offset.toString(16).toUpperCase()}`,
        String(field.size),
        field.display,
      ];
      for (const text of cells) tr.append(elex('td', undefined, text));
      if (field.hex) tr.title = `Raw bytes: ${field.hex}`;
      tbody.append(tr);
    }
    table.append(thead, tbody);
    out.append(table);
  }

  // ------------------------------------------------------------------ sessions

  private async refreshSessionList(): Promise<void> {
    const list = this.q('hx-session-list');
    if (this.layer.hidden || this.tab !== 'session') return;
    list.replaceChildren();
    const f = this.openFile();
    if (f) {
      this.q('hx-session-file-info').textContent = `${f.name} · ${formatBytes(f.length)}`;
      const nameInput = this.q<HTMLInputElement>('hx-session-name');
      if (!nameInput.value.trim()) nameInput.value = sessionFileNameFor(f.name);
    }
    let files: TabFileEntry[];
    try {
      files = await this.host.core.tabListFiles();
    } catch {
      files = [];
    }
    const sessions = files.filter((x) => x.name.toLowerCase().endsWith(SESSION_EXT));
    if (!sessions.length) {
      list.append(elex('div', 'hx-meta', 'No session files in XZvac yet. Save one to store bookmarks, templates and notes beside the file.'));
      return;
    }
    for (const s of sessions) {
      const row = elex('div', 'hx-ses-row');
      const info = elex('div');
      info.append(elex('strong', undefined, s.name), elex('span', 'hx-meta', ` ${formatBytes(s.size)} · ${s.path.replace(/^\/home\/user\/?/, '')}`));
      const load = elex('button', 'hx-btn', 'Load');
      load.type = 'button';
      load.dataset.ses = s.path;
      row.append(info, load);
      list.append(row);
    }
  }

  private async refreshSessionPanel(): Promise<void> {
    if (!this.layer.hidden) void this.refreshSessionList();
  }

  private async loadSessionFromXz(path: string): Promise<void> {
    try {
      const res = await this.host.core.tabOpenBinary(path);
      if (!res.ok) {
        this.setStatus('hx-session-status', res.error, true);
        return;
      }
      if (res.blob.size > MAX_SESSION_JSON) {
        this.setStatus('hx-session-status', 'The session file is too large.', true);
        return;
      }
      this.loadSessionText(await res.blob.text());
    } catch (e) {
      this.setStatus('hx-session-status', (e as Error)?.message ?? String(e), true);
    }
  }

  private loadSessionText(text: string): void {
    const f = this.openFile();
    if (!f) {
      this.setStatus('hx-session-status', 'Open the file the session belongs to first.', true);
      return;
    }
    if (text.length > MAX_SESSION_JSON) {
      this.setStatus('hx-session-status', 'The session file is too large.', true);
      return;
    }
    let obj: unknown;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      this.setStatus('hx-session-status', `Session not loaded: invalid JSON (${(e as Error)?.message ?? 'parse error'}).`, true);
      return;
    }
    const parsed = parseSession(obj);
    if (!parsed.ok) {
      this.setStatus('hx-session-status', `Session not loaded: ${parsed.error}`, true);
      return;
    }
    const session = parsed.session;
    void verifySessionFile(session, f.source).then(
      (check) => this.applyLoadedSession(parsed.session, check),
      () => this.applyLoadedSession(parsed.session, undefined),
    );
  }

  private applyLoadedSession(session: HexSession, check: SessionCheck | undefined): void {
    this.bookmarks = sortBookmarks(session.bookmarks.map((b) => ({ ...b })));
    this.templates = session.templates.map((t) => ({ ...t, fields: t.fields.map((f) => ({ ...f })) }));
    this.notes = session.notes;
    this.architecture = session.architecture;
    this.baseAddress = session.baseAddress;
    const f = this.openFile();
    if (this.baseAddress !== null && f) this.manualMap = manualAddressMap(this.baseAddress, f.length);
    else this.manualMap = undefined;
    this.q<HTMLTextAreaElement>('hx-session-notes').value = this.notes;
    this.q<HTMLInputElement>('hx-session-arch').value = this.architecture;
    this.q<HTMLInputElement>('hx-addr-base').value = this.baseAddress !== null ? hexWord(this.baseAddress) : '';
    this.q<HTMLSelectElement>('hx-addr-preset').value = '';
    this.restoreFindingsList(session.findings);
    this.applyAddressView();
    this.renderBookmarks();
    this.renderTemplates();
    this.renderAddress();
    const box = this.q('hx-session-warning');
    const mismatch = !check || !check.matches;
    if (mismatch) {
      const reason =
        check?.warning ??
        `Session was saved for ${session.file.name} (${formatBytes(session.file.size)}, SHA-256 ${session.file.sha256.slice(0, 16)}…) but this file is ${this.openFile()?.name ?? '?'} (${formatBytes(check?.actualSize ?? this.fileLength())}, SHA-256 ${(check?.actualSha256 ?? '?').slice(0, 16)}…).`;
      box.hidden = false;
      box.textContent = `Warning: file mismatch. ${reason} Bookmarks, templates and notes were still loaded.`;
      this.setStatus('hx-session-status', 'Session loaded with a file mismatch warning.', true);
      this.host.msg(`Session loaded, but the file does not match: ${reason}`, true);
    } else {
      box.hidden = true;
      box.textContent = '';
      this.setStatus('hx-session-status', 'Session loaded; size and SHA-256 match this file.');
      this.host.msg(`Session loaded: ${this.bookmarks.length} bookmark(s), ${this.templates.length} template(s), notes and findings.`);
    }
  }

  private async saveSession(): Promise<void> {
    const f = this.openFile();
    if (!f) {
      this.setStatus('hx-session-status', 'Open a file first.', true);
      return;
    }
    let name = this.q<HTMLInputElement>('hx-session-name').value.trim();
    if (!name) name = sessionFileNameFor(f.name);
    if (!name.toLowerCase().endsWith(SESSION_EXT)) name = sessionFileNameFor(name.replace(/\.json$/i, ''));
    if (name.length > 255) {
      this.setStatus('hx-session-status', 'The session file name is too long.', true);
      return;
    }
    this.notes = this.q<HTMLTextAreaElement>('hx-session-notes').value.slice(0, 100000);
    this.architecture = this.q<HTMLInputElement>('hx-session-arch').value.slice(0, 40);
    this.setStatus('hx-session-status', `Hashing ${f.name} for the session...`);
    let sha: string;
    try {
      sha = await sha256Source(f.source, undefined, (done, total) => {
        if (total > 0) {
          const pct = Math.min(100, Math.floor((done / total) * 100));
          this.setStatus('hx-session-status', `Hashing for the session: ${pct}%`);
        }
      });
    } catch (e) {
      this.setStatus('hx-session-status', `Could not hash the file: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    let text: string;
    try {
      const findings = this.host.findingsState.map(toSessionFinding);
      const session = buildSession({
        file: { name: f.name, size: f.length, sha256: sha },
        baseAddress: this.baseAddress,
        architecture: this.architecture,
        notes: this.notes,
        bookmarks: this.bookmarks,
        templates: this.templates,
        findings,
      });
      text = serializeSession(session);
    } catch (e) {
      this.setStatus('hx-session-status', `Session not saved: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    if (text.length > MAX_SESSION_JSON) {
      this.setStatus('hx-session-status', 'Session not saved: it is larger than 16 MB.', true);
      return;
    }
    let res: SaveFileResult;
    try {
      const files = await this.host.core.tabListFiles();
      const existing = files.find((x) => x.path === `/home/user/${name}`);
      res = await this.host.core.tabWriteText(existing ? existing.path : null, name, text, '\n', false);
    } catch (e) {
      res = { ok: false, error: (e as Error)?.message ?? String(e) };
    }
    if (!res.ok) {
      this.setStatus('hx-session-status', `Session not saved: ${res.error ?? 'write failed'}`, true);
      this.host.msg(`Session not saved: ${res.error ?? 'write failed'}`, true);
      return;
    }
    this.setStatus('hx-session-status', `Saved session ${res.name ?? name} (${formatBytes(res.size ?? text.length)}) in XZvac.`);
    this.host.msg(`Saved session ${res.name ?? name} in XZvac.`);
    void this.refreshSessionList();
  }

  // ------------------------------------------------------------------ goto

  async goTo(raw: string): Promise<void> {
    const f = this.openFile();
    if (!f) {
      this.host.msg('Open a file first.', true);
      return;
    }
    let map = this.effectiveMap();
    if (!map && this.baseAddress === null) {
      try {
        this.autoMap = await detectAddressMap(f.baseSource);
        this.applyAddressView();
      } catch {
        this.autoMap = undefined;
      }
      map = this.effectiveMap();
    }
    const res = parseGoTo(raw, map ? { length: f.length, current: this.host.grid.cursorOffset, map } : { length: f.length, current: this.host.grid.cursorOffset });
    if (!res.ok) {
      this.host.msg(res.error, true);
      return;
    }
    this.host.grid.goToOffset(res.offset);
    const addr = res.address !== undefined ? ` (${hexWord(res.address)})` : '';
    this.host.msg(`Jumped to 0x${formatOffset(res.offset, offsetDigits(f.length))}${addr}.`);
  }
}

export function createTools(host: HexToolsHost): HexToolsController {
  return new Tools(host);
}
