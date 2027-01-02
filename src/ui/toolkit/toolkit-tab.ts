/**
 * Dedicated reverse-engineering Toolkit workspace tab. It hosts the binary
 * Info inspector, Containers browser, structure Templates, Analyze helpers,
 * Disasm workbench, Binary Diff and Case workspace with its own file picker,
 * so none of them require opening the Hex Analyser tab first.
 */
import type { CoreApi, TabFileEntry } from '../../shell/protocol';
import { formatBytes } from '../../shell/format';
import type { ToolController } from '../tool';
import { uploadsEnabled } from '../upload-gate';
import { BlobSource, type ByteSource } from '../../hex/source';
import { addressOf, detectAddressMap, formatAddress, type AddressMap } from '../../hex/address';
import { clampOffset, parseOffset } from '../../hex/offset';
import { formatOffset, offsetDigits } from '../../hex/view';
import type { Finding } from '../../hex/signatures/types';
import '../hex/hex.css';
import './toolkit.css';

type PageKey = 'info' | 'containers' | 'templates' | 'map' | 'analyze' | 'disasm' | 'diff' | 'case';

interface PageController {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
}

interface ToolkitTemplatesPage extends PageController {
  getTemplates(): import('../../hex/templates').StructureTemplate[];
}

interface ToolkitFile {
  name: string;
  path?: string;
  blob: Blob;
  source: ByteSource;
  length: number;
}

export interface ToolkitOpenOptions {
  /** Open a virtual path in the Hex Analyser tab at an optional offset. */
  openHex(path: string, offset?: number): void;
}

const PAGES: Array<{ key: PageKey; label: string }> = [
  { key: 'info', label: 'Info' },
  { key: 'containers', label: 'Containers' },
  { key: 'templates', label: 'Templates' },
  { key: 'map', label: 'Map' },
  { key: 'analyze', label: 'Analyze' },
  { key: 'disasm', label: 'Disasm' },
  { key: 'diff', label: 'Diff' },
  { key: 'case', label: 'Case' },
];

const HTML = `
<div class="tk">
  <div class="hx-toolbar tk-bar">
    <button id="tk-open" class="hx-btn hx-primary" type="button" title="Open a file already in XZvac">Open</button>
    <button id="tk-from-pc" class="hx-btn" type="button" title="Open a file from your computer in place">From PC</button>
    <input id="tk-file-input" type="file" hidden>
    <span id="tk-file" class="hx-file">No file open</span>
    <span id="tk-size" class="hx-meta"></span>
    <span class="spacer"></span>
    <button id="tk-open-hex" class="hx-btn" type="button" disabled title="Open this file in the Hex Analyser tab">Open in Hex</button>
  </div>
  <div class="hx-bar tk-offsetbar">
    <label class="hx-field" for="tk-offset">Offset</label>
    <input id="tk-offset" class="hx-goto tk-offset" type="text" value="0" spellcheck="false" autocomplete="off" placeholder="0, 0x80, 16K, end-16" aria-label="Toolkit cursor offset">
    <button id="tk-offset-go" class="hx-btn" type="button">Go</button>
    <span id="tk-cursor" class="hx-meta">Offset --</span>
    <span id="tk-addr" class="hx-meta"></span>
    <span class="hx-msg" id="tk-msg" role="status"></span>
  </div>
  <nav class="hx-tools-tabs tk-tabs" role="tablist" aria-label="Toolkit pages">
    ${PAGES.map((p, i) => `<button class="hx-tools-tab${i === 0 ? ' active' : ''}" type="button" role="tab" data-ktab="${p.key}" aria-selected="${i === 0 ? 'true' : 'false'}">${p.label}</button>`).join('')}
  </nav>
  <div class="tk-body">
    <section class="tk-pane" data-kpanel="info"><div id="tk-info-root"></div></section>
    <section class="tk-pane" data-kpanel="containers" hidden><div id="tk-containers-root"></div></section>
    <section class="tk-pane" data-kpanel="templates" hidden><div id="tk-templates-root"></div></section>
    <section class="tk-pane" data-kpanel="map" hidden><div id="tk-map-root"></div></section>
    <section class="tk-pane" data-kpanel="analyze" hidden><div id="tk-analyze-root"></div></section>
    <section class="tk-pane" data-kpanel="disasm" hidden><div id="tk-disasm-root"></div></section>
    <section class="tk-pane" data-kpanel="diff" hidden><div id="tk-diff-root"></div></section>
    <section class="tk-pane" data-kpanel="case" hidden><div id="tk-case-root"></div></section>
  </div>
  <div id="tk-picker" class="hx-picker tk-picker" hidden role="dialog" aria-modal="true" aria-label="Open a file from XZvac">
    <div class="hx-picker-box">
      <div class="hx-picker-head"><strong>Open a file from XZvac</strong><span id="tk-picker-count" class="hx-meta"></span><span class="spacer"></span><button id="tk-picker-close" class="hx-btn" type="button" aria-label="Close file picker">x</button></div>
      <input id="tk-picker-filter" class="hx-goto hx-picker-filter" type="search" placeholder="Filter files..." aria-label="Filter files" spellcheck="false" autocomplete="off">
      <div id="tk-picker-list" class="hx-picker-list" role="listbox" aria-label="Files in XZvac"></div>
    </div>
  </div>
</div>`;

export class ToolkitTab implements ToolController {
  readonly kind = 'toolkit' as const;
  readonly title = 'Toolkit';

  private readonly panel = document.getElementById('tab-toolkit') as HTMLElement;
  private readonly fileEl: HTMLElement;
  private readonly sizeEl: HTMLElement;
  private readonly openHexBtn: HTMLButtonElement;
  private readonly offsetEl: HTMLInputElement;
  private readonly cursorEl: HTMLElement;
  private readonly addrEl: HTMLElement;
  private readonly msgEl: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly pickerEl: HTMLElement;
  private readonly pickerListEl: HTMLElement;
  private readonly pickerFilterEl: HTMLInputElement;
  private readonly pickerCountEl: HTMLElement;
  private readonly pickerCloseBtn: HTMLButtonElement;

  private file: ToolkitFile | undefined;
  private map: AddressMap | undefined;
  private offset = 0;
  private mapSeq = 0;
  private openSeq = 0;
  private pickerSeq = 0;
  private pickerOpen = false;
  private pickerFiles: TabFileEntry[] = [];

  private activePage: PageKey = 'info';
  private readonly pages: Partial<Record<PageKey, PageController>> = {};
  private readonly loading: Partial<Record<PageKey, Promise<PageController | undefined>>> = {};

  constructor(
    private readonly core: CoreApi,
    private readonly opts: ToolkitOpenOptions,
  ) {
    this.panel.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => this.panel.querySelector('#' + id) as T;
    this.fileEl = q('tk-file');
    this.sizeEl = q('tk-size');
    this.openHexBtn = q<HTMLButtonElement>('tk-open-hex');
    this.offsetEl = q<HTMLInputElement>('tk-offset');
    this.cursorEl = q('tk-cursor');
    this.addrEl = q('tk-addr');
    this.msgEl = q('tk-msg');
    this.fileInput = q<HTMLInputElement>('tk-file-input');
    this.pickerEl = q('tk-picker');
    this.pickerListEl = q('tk-picker-list');
    this.pickerFilterEl = q<HTMLInputElement>('tk-picker-filter');
    this.pickerCountEl = q('tk-picker-count');
    this.pickerCloseBtn = q<HTMLButtonElement>('tk-picker-close');

    q('tk-open').addEventListener('click', () => void this.openPicker());
    q('tk-from-pc').addEventListener('click', () => {
      if (!uploadsEnabled()) {
        this.setMsg("File uploads are off. Type 'fileupload true' to open files from your computer.", true);
        return;
      }
      this.fileInput.click();
    });
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.openExternal(file);
    });
    this.openHexBtn.addEventListener('click', () => this.openInHex(this.offset));
    q('tk-offset-go').addEventListener('click', () => this.applyOffsetInput());
    this.offsetEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.applyOffsetInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.offsetEl.blur();
      }
    });
    for (const btn of Array.from(this.panel.querySelectorAll<HTMLButtonElement>('.tk-tabs [data-ktab]'))) {
      btn.addEventListener('click', () => void this.selectPage(btn.dataset.ktab as PageKey));
    }
    this.pickerCloseBtn.addEventListener('click', () => this.closePicker());
    this.pickerFilterEl.addEventListener('input', () => this.renderPicker());
    this.pickerFilterEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closePicker();
      }
    });
    this.pickerEl.addEventListener('click', (e) => {
      if (e.target === this.pickerEl) this.closePicker();
    });
    this.updateFileBar();
    window.addEventListener('xzvac:toolkit-page', (ev) => {
      const detail = String((ev as CustomEvent).detail ?? '');
      if (detail === 'pick') {
        void this.openPicker();
        return;
      }
      if (PAGES.some((p) => p.key === detail)) void this.selectPage(detail as PageKey);
    });
  }

  private setMsg(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
  }

  private updateFileBar(): void {
    const f = this.file;
    this.fileEl.textContent = f ? f.name : 'No file open';
    this.fileEl.title = f?.path ?? f?.name ?? '';
    this.sizeEl.textContent = f ? formatBytes(f.length) : '';
    this.openHexBtn.disabled = !f || !f.path;
    this.openHexBtn.title = f && !f.path
      ? 'Import the file or open it from XZvac to use Open in Hex'
      : 'Open this file in the Hex Analyser tab';
    this.updateOffsetDisplay();
  }

  private updateOffsetDisplay(): void {
    const f = this.file;
    if (!f) {
      this.cursorEl.textContent = 'Offset --';
      this.addrEl.textContent = '';
      this.addrEl.title = '';
      return;
    }
    const clamped = clampOffset(this.offset, f.length);
    this.offset = clamped;
    this.cursorEl.textContent = `Offset 0x${formatOffset(clamped, offsetDigits(f.length))} (${clamped})`;
    const map = this.map;
    const addr = map ? addressOf(map, clamped) : undefined;
    if (addr !== undefined) {
      this.addrEl.textContent = `Address ${formatAddress(addr)}`;
      this.addrEl.title = map?.detail ?? '';
    } else {
      this.addrEl.textContent = '';
      this.addrEl.title = '';
    }
  }

  private setOffset(offset: number): void {
    const f = this.file;
    if (!f) return;
    this.offset = clampOffset(offset, f.length);
    this.offsetEl.value = f.length > 0 ? `0x${formatOffset(this.offset, offsetDigits(f.length))}` : '0';
    this.updateOffsetDisplay();
  }

  private applyOffsetInput(): void {
    const f = this.file;
    if (!f) {
      this.setMsg('Open a file first.', true);
      return;
    }
    const raw = this.offsetEl.value.trim() || '0';
    const parsed = parseOffset(raw, { length: f.length, current: this.offset });
    if (parsed === undefined) {
      this.setMsg(`'${raw}' is not an offset (try 0x80, 64K or end-16).`, true);
      return;
    }
    this.setOffset(parsed);
    this.setMsg(`Offset set to 0x${formatOffset(this.offset, offsetDigits(f.length))}.`);
  }

  private openInHex(offset: number): void {
    const f = this.file;
    if (!f) {
      this.setMsg('Open a file first.', true);
      return;
    }
    if (!f.path) {
      this.setMsg('This PC file is open in place. Open it from XZvac to jump to the Hex Analyser.', true);
      return;
    }
    this.opts.openHex(f.path, offset);
    this.setMsg(`Opening ${f.name} in Hex Analyser at 0x${formatOffset(offset, offsetDigits(f.length))}.`);
  }

  private jumpTo(offset: number, _length?: number): void {
    const f = this.file;
    if (!f) return;
    this.setOffset(offset);
    if (f.path) {
      this.opts.openHex(f.path, this.offset);
      this.setMsg(`Opened ${f.name} in Hex Analyser at 0x${formatOffset(this.offset, offsetDigits(f.length))}.`);
    } else {
      this.setMsg(`Offset set to 0x${formatOffset(this.offset, offsetDigits(f.length))}.`);
    }
  }

  private pageRoot(kind: PageKey): HTMLElement {
    return this.panel.querySelector(`#tk-${kind}-root`) as HTMLElement;
  }

  private getFileView(): { name: string; length: number; source: ByteSource } | undefined {
    const f = this.file;
    return f ? { name: f.name, length: f.length, source: f.source } : undefined;
  }

  private async ensurePage(kind: PageKey): Promise<PageController | undefined> {
    const existing = this.pages[kind];
    if (existing) return existing;
    const pending = this.loading[kind];
    if (pending) return pending;
    const load = this.createPage(kind)
      .then((page) => {
        if (!page) return undefined;
        this.pages[kind] = page;
        return page;
      })
      .catch((e: unknown) => {
        this.setMsg(`The ${kind} page could not load: ${(e as Error)?.message ?? String(e)}`, true);
        return undefined;
      })
      .finally(() => {
        delete this.loading[kind];
      });
    this.loading[kind] = load;
    return load;
  }

  private async createPage(kind: PageKey): Promise<PageController | undefined> {
    const root = this.pageRoot(kind);
    const getFile = () => this.getFileView();
    const saveBinaryAs = async (name: string, blob: Blob): Promise<{ ok: boolean; path?: string; error?: string }> => {
      try {
        const res = await this.core.tabSaveBinaryAs(undefined, name, blob);
        return res.ok ? { ok: true, path: res.path } : { ok: false, error: res.error };
      } catch (e) {
        return { ok: false, error: (e as Error)?.message ?? String(e) };
      }
    };
    const saveBinaryBatch = async (folderName: string, files: Array<{ name: string; blob: Blob }>): Promise<{ ok: boolean; path?: string; saved?: number; skipped?: number; error?: string }> => {
      try {
        const res = await this.core.tabSaveBinaryBatch(folderName, files);
        return res.ok ? { ok: true, path: res.path, saved: res.saved, skipped: res.skipped } : { ok: false, error: res.error };
      } catch (e) {
        return { ok: false, error: (e as Error)?.message ?? String(e) };
      }
    };
    const openPath = async (path: string): Promise<void> => {
      this.opts.openHex(path);
    };
    if (kind === 'info') {
      const { createInfo } = await import('../hex/info');
      return createInfo({
        root,
        getFile,
        jumpTo: (offset, length) => this.jumpTo(offset, length),
        showDisasm: (offset) => {
          const old = this.pages.disasm;
          if (old) {
            old.shutdown();
            delete this.pages.disasm;
          }
          this.setOffset(offset);
          void this.selectPage('disasm');
        },
      });
    }
    if (kind === 'containers') {
      const { createContainers } = await import('../hex/containers');
      return createContainers({ root, getFile, jumpTo: (offset, length) => this.jumpTo(offset, length), saveBinaryAs, saveBinaryBatch, openPath });
    }
    if (kind === 'templates') {
      const { createToolkitTemplates } = await import('./templates');
      const page: ToolkitTemplatesPage = createToolkitTemplates({
        root,
        getFile,
        getCursorOffset: () => this.offset,
      });
      return page;
    }
    if (kind === 'map') {
      const { createToolkitMap } = await import('./map');
      return createToolkitMap({
        root,
        getFile,
        jumpTo: (offset, length) => this.jumpTo(offset, length),
      });
    }
    if (kind === 'analyze') {
      const { createAnalyze } = await import('../hex/analyze');
      return createAnalyze({
        root,
        getFile,
        getSelection: () => undefined,
        getCursorOffset: () => this.offset,
        getAddressMap: () => this.map,
        jumpTo: (offset, length) => this.jumpTo(offset, length),
        saveBinaryAs,
        openPath,
        readTextFile: async (name) => {
          try {
            const res = await this.core.tabReadText('/home/user/' + name);
            return res.ok ? res.text : undefined;
          } catch {
            return undefined;
          }
        },
        writeTextFile: async (name, text) => {
          try {
            const files = await this.core.tabListFiles();
            const existing = files.find((f) => f.path === '/home/user/' + name);
            const res = await this.core.tabWriteText(existing ? existing.path : null, name, text, '\n', false, '/home/user');
            return res.ok ? { ok: true } : { ok: false, error: res.error };
          } catch (e) {
            return { ok: false, error: (e as Error)?.message ?? String(e) };
          }
        },
      });
    }
    if (kind === 'disasm') {
      const { createDisasm } = await import('../hex/disasm');
      return createDisasm({
        root,
        getFile,
        getCursor: () => ({ offset: this.offset }),
        getAddressMap: () => this.map,
      });
    }
    if (kind === 'diff') {
      const { createDiff } = await import('../hex/diff');
      return createDiff({
        root,
        getFile: () => {
          const f = this.file;
          if (!f) return undefined;
          return f.path !== undefined
            ? { name: f.name, length: f.length, source: f.source, blob: f.blob, path: f.path }
            : { name: f.name, length: f.length, source: f.source, blob: f.blob };
        },
        listFiles: () => this.core.tabListFiles(),
        openBinary: async (path: string) => {
          const res = await this.core.tabOpenBinary(path);
          return res.ok ? { ok: true as const, name: res.name, path: res.path, blob: res.blob } : { ok: false as const, error: res.error };
        },
        getAddressMap: () => this.map,
        getFindings: (): Finding[] => [],
        msg: (text, err) => this.setMsg(text, err),
        saveBinaryAs,
      });
    }
    if (kind === 'case') {
      const { createCasePage } = await import('../hex/case');
      return createCasePage({
        root,
        getFile,
        getContext: () => ({
          notes: '',
          bookmarks: [],
          templates: (this.pages.templates as ToolkitTemplatesPage | undefined)?.getTemplates() ?? [],
          findings: [],
        }),
        listCaseFiles: async () => {
          try {
            return await this.core.tabListFiles();
          } catch {
            return [];
          }
        },
        readTextFile: async (path) => {
          try {
            const res = await this.core.tabReadText(path);
            return res.ok ? res.text : undefined;
          } catch {
            return undefined;
          }
        },
        writeTextFile: async (fileName, text) => {
          try {
            const files = await this.core.tabListFiles();
            const existing = files.find((f) => f.path === '/home/user/' + fileName);
            const res = await this.core.tabWriteText(existing ? existing.path : null, fileName, text, '\n', false, '/home/user');
            return res.ok ? { ok: true } : { ok: false, error: res.error };
          } catch (e) {
            return { ok: false, error: (e as Error)?.message ?? String(e) };
          }
        },
        openBinary: async (path) => {
          try {
            const res = await this.core.tabOpenBinary(path);
            return res.ok ? { ok: true as const, name: res.name, source: new BlobSource(res.blob) } : { ok: false as const, error: res.error };
          } catch (e) {
            return { ok: false as const, error: (e as Error)?.message ?? String(e) };
          }
        },
      });
    }
    return undefined;
  }

  private async showPage(kind: PageKey): Promise<void> {
    const page = await this.ensurePage(kind);
    if (this.activePage === kind) page?.onShow();
  }

  private async selectPage(kind: PageKey): Promise<void> {
    if (!PAGES.some((p) => p.key === kind)) return;
    this.activePage = kind;
    for (const btn of Array.from(this.panel.querySelectorAll<HTMLButtonElement>('.tk-tabs [data-ktab]'))) {
      const on = btn.dataset.ktab === kind;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const pane of Array.from(this.panel.querySelectorAll<HTMLElement>('.tk-pane'))) {
      pane.hidden = pane.dataset.kpanel !== kind;
    }
    await this.showPage(kind);
  }

  private async setFile(file: ToolkitFile, offset?: number): Promise<void> {
    const seq = ++this.openSeq;
    this.file = file;
    this.map = undefined;
    this.mapSeq++;
    this.offset = offset ?? 0;
    this.updateFileBar();
    const page = this.activePage;
    for (const key of PAGES.map((p) => p.key)) this.pages[key]?.onFileChanged();
    this.setOffset(this.offset);
    this.setMsg(`Opened ${file.name} (${formatBytes(file.length)}).`);
    const map = await detectAddressMap(file.source).catch(() => undefined);
    if (seq !== this.openSeq || this.file !== file) return;
    this.map = map;
    this.updateOffsetDisplay();
    if (this.activePage === page && this.file === file) await this.showPage(page);
  }

  private async openVfs(path: string, offset?: number): Promise<void> {
    const seq = ++this.openSeq;
    try {
      const res = await this.core.tabOpenBinary(path);
      if (seq !== this.openSeq) return;
      if (!res.ok) {
        this.setMsg(res.error, true);
        return;
      }
      const blob = res.blob;
      await this.setFile({ name: res.name, path: res.path, blob, source: new BlobSource(blob), length: blob.size }, offset);
    } catch (e) {
      if (seq !== this.openSeq) return;
      this.setMsg(`The file could not be opened: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private async openExternal(file: File, offset?: number): Promise<void> {
    if (file.size > 2 * 1024 * 1024 * 1024) {
      this.setMsg('That file is larger than the 2 GB in-place limit.', true);
      return;
    }
    await this.setFile({ name: file.name, blob: file, source: new BlobSource(file), length: file.size }, offset);
  }

  /** Open a virtual file in the Toolkit tab (used by workspace tab requests). */
  async openPath(path: string, offset?: number): Promise<void> {
    await this.openVfs(path, offset);
  }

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
      this.pickerFiles = files;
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
    const shown = filter
      ? this.pickerFiles.filter((f) => f.path.toLowerCase().includes(filter) || f.name.toLowerCase().includes(filter))
      : this.pickerFiles;
    this.pickerCountEl.textContent = `${shown.length} / ${this.pickerFiles.length}`;
    this.pickerListEl.replaceChildren();
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'hx-empty';
      empty.textContent = this.pickerFiles.length ? 'No matching files.' : 'No files in XZvac yet. Use import or From PC.';
      this.pickerListEl.append(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const f of shown) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-pick-item';
      btn.setAttribute('role', 'option');
      const name = document.createElement('span');
      name.className = 'hx-pick-name';
      name.textContent = f.name;
      const sub = document.createElement('small');
      sub.textContent = `${formatBytes(f.size)} - ${f.path}`;
      btn.append(name, sub);
      btn.addEventListener('click', () => {
        this.closePicker();
        void this.openVfs(f.path);
      });
      frag.append(btn);
    }
    this.pickerListEl.append(frag);
  }

  onShow(): void {
    void this.showPage(this.activePage);
  }

  onHide(): void {
    this.closePicker();
  }

  requestClose(): boolean {
    return true;
  }

  focus(): void {
    (this.file ? this.offsetEl : (this.panel.querySelector('#tk-open') as HTMLElement | null))?.focus();
  }

  shutdown(): void {
    this.openSeq++;
    this.mapSeq++;
    this.closePicker();
    for (const key of PAGES.map((p) => p.key)) {
      this.pages[key]?.shutdown();
      delete this.pages[key];
      delete this.loading[key];
    }
  }
}
