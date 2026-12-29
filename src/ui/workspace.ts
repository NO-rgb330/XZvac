import type {
  CoreApi,
  TabMediaFile,
  TabOpenResult,
  TabSummaryResult,
  TabTextFile,
  ToolTabKind,
} from '../shell/protocol';
import { formatBytes } from '../shell/format';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

interface ToolController {
  readonly kind: ToolTabKind;
  readonly title: string;
  onShow(): void;
  onHide(): void;
  /** Clean up and return false when the user cancels closing. */
  requestClose(): boolean;
  focus(): void;
  shutdown(): void;
}

const TOOL_META: Record<ToolTabKind, { title: string }> = {
  notepad: { title: 'Notepad' },
  media: { title: 'Media player' },
  summariser: { title: 'Summariser' },
};

export interface WorkspaceOptions {
  core: CoreApi;
  onDirtyChange(dirty: boolean): void;
  /** Called when the command line tab becomes active: refit xterm and focus it. */
  onShowCmd(): void;
}

export interface Workspace {
  open(kind: ToolTabKind): Promise<TabOpenResult>;
  toggleMenu(): void;
  closeMenu(): void;
  activeTab(): string;
  tabs(): string[];
  shutdown(): void;
}

// ---------------------------------------------------------------------------- Notepad tab

class NotepadTab implements ToolController {
  readonly kind = 'notepad' as const;
  readonly title = 'Notepad';

  private readonly filesEl = byId('nt-files');
  private readonly emptyEl = byId('nt-empty');
  private readonly nameEl = byId<HTMLInputElement>('nt-name');
  private readonly stateEl = byId('nt-state');
  private readonly textEl = byId<HTMLTextAreaElement>('nt-text');
  private readonly saveBtn = byId<HTMLButtonElement>('nt-save');
  private readonly reloadBtn = byId<HTMLButtonElement>('nt-reload');
  private readonly newBtn = byId<HTMLButtonElement>('nt-new');
  private readonly msgEl = byId('nt-msg');
  private readonly posEl = byId('nt-pos');
  private readonly encEl = byId('nt-enc');
  private readonly eolEl = byId('nt-eol');

  private files: TabTextFile[] = [];
  private doc: { path: string; name: string; eol: '\n' | '\r\n'; bom: boolean; readOnly: boolean } | null = null;
  private dirty = false;
  private busy = false;

  constructor(
    private readonly core: CoreApi,
    private readonly onDirty: (dirty: boolean) => void,
  ) {
    this.saveBtn.addEventListener('click', () => void this.save());
    this.reloadBtn.addEventListener('click', () => void this.reload());
    this.newBtn.addEventListener('click', () => this.newFile());
    this.textEl.addEventListener('input', () => {
      if (this.doc?.readOnly) return;
      this.setDirty(true);
      this.updatePos();
    });
    for (const ev of ['keyup', 'click', 'select'] as const) this.textEl.addEventListener(ev, () => this.updatePos());
    this.textEl.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.updateState();
    this.updatePos();
  }

  private msg(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
  }

  private setDirty(v: boolean): void {
    if (this.dirty === v) return;
    this.dirty = v;
    this.onDirty(v);
    this.updateState();
  }

  private readOnly(): boolean {
    return this.doc?.readOnly === true;
  }

  private updateState(): void {
    this.stateEl.textContent = this.doc === null ? 'New file' : this.doc.readOnly ? 'Read only' : this.dirty ? 'Modified' : 'Saved';
    this.nameEl.readOnly = this.doc !== null;
    this.textEl.readOnly = this.readOnly();
    this.saveBtn.disabled = this.readOnly() || this.busy;
  }

  private updatePos(): void {
    const ta = this.textEl;
    const before = ta.value.slice(0, ta.selectionStart);
    const line = before.split('\n').length;
    const lastNl = before.lastIndexOf('\n');
    this.posEl.textContent = `Ln ${line}, Col ${before.length - lastNl}`;
  }

  private updateEnc(): void {
    this.encEl.textContent = this.doc?.bom ? 'UTF-8 BOM' : 'UTF-8';
    this.eolEl.textContent = this.doc?.eol === '\r\n' ? 'CRLF' : 'LF';
  }

  private onKeyDown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      void this.save();
      return;
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey && !this.readOnly()) {
      e.preventDefault();
      const ta = this.textEl;
      ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
      this.setDirty(true);
      this.updatePos();
    }
  }

  private renderList(): void {
    this.filesEl.replaceChildren();
    this.emptyEl.hidden = this.files.length > 0;
    for (const f of this.files) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tool-item';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', this.doc?.path === f.path ? 'true' : 'false');
      if (this.doc?.path === f.path) item.classList.add('active');
      const name = document.createElement('span');
      name.textContent = f.name;
      const rel = f.path.replace(/^\/home\/user\//, '');
      const sub = document.createElement('small');
      sub.textContent = `${rel} | ${formatBytes(f.size)}${f.readOnly ? ' | read-only' : ''}`;
      item.append(name, sub);
      item.addEventListener('click', () => void this.openFile(f.path));
      this.filesEl.append(item);
    }
  }

  async refreshList(): Promise<void> {
    try {
      this.files = await this.core.tabListText();
    } catch {
      this.files = [];
      this.msg('Could not list your text files.', true);
    }
    this.renderList();
  }

  onShow(): void {
    void this.refreshList();
    this.updateState();
  }

  onHide(): void {
    /* nothing to pause; edits stay in the textarea */
  }

  private async openFile(path: string): Promise<void> {
    if (this.busy) return;
    if (this.dirty && !confirm('Discard the unsaved changes in this tab?')) return;
    this.busy = true;
    try {
      const res = await this.core.tabReadText(path);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.doc = { path: res.path, name: res.name, eol: res.eol, bom: res.bom, readOnly: res.readOnly };
      this.textEl.value = res.text;
      this.nameEl.value = res.name;
      this.textEl.scrollTop = 0;
      this.textEl.setSelectionRange(0, 0);
      this.setDirty(false);
      this.updateState();
      this.updateEnc();
      this.updatePos();
      this.renderList();
      this.msg(res.readOnly ? `Opened ${res.name} (over 2 MB, so it opens read-only).` : `Opened ${res.name} (${formatBytes(res.size)}).`);
      this.textEl.focus();
    } catch {
      this.msg('The file could not be opened.', true);
    } finally {
      this.busy = false;
      this.updateState();
    }
  }

  private newFile(): void {
    if (this.dirty && !confirm('Discard the unsaved changes in this tab?')) return;
    this.doc = null;
    this.textEl.value = '';
    this.nameEl.value = 'untitled.txt';
    this.setDirty(false);
    this.updateState();
    this.updateEnc();
    this.updatePos();
    this.renderList();
    this.msg('New file. Type a name, then Save (Ctrl+S).');
    this.nameEl.focus();
    this.nameEl.select();
  }

  private async reload(): Promise<void> {
    if (!this.doc) {
      this.msg('Nothing to reload: this is a new file.');
      return;
    }
    if (this.dirty && !confirm('Reload the file and lose your unsaved changes?')) return;
    this.setDirty(false);
    await this.openFile(this.doc.path);
  }

  private async save(): Promise<void> {
    if (this.busy) return;
    if (this.readOnly()) {
      this.msg('This file is over 2 MB, so it opens read-only.', true);
      return;
    }
    const doc = this.doc;
    const name = doc ? doc.name : this.nameEl.value.trim();
    if (!doc && !name) {
      this.msg('Type a file name first.', true);
      this.nameEl.focus();
      return;
    }
    const eol = doc?.eol ?? '\n';
    const bom = doc?.bom ?? false;
    this.busy = true;
    this.updateState();
    try {
      const res = await this.core.tabWriteText(doc ? doc.path : null, name, this.textEl.value, eol, bom);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.doc = { path: res.path, name: res.name, eol, bom, readOnly: false };
      this.nameEl.value = res.name;
      this.setDirty(false);
      this.msg(`Saved ${res.name} (${formatBytes(res.size)}).`);
      await this.refreshList();
    } catch {
      this.msg('The file could not be saved.', true);
    } finally {
      this.busy = false;
      this.updateState();
      this.updateEnc();
      this.textEl.focus();
    }
  }

  requestClose(): boolean {
    if (this.dirty && !confirm(`Close Notepad? Unsaved changes to '${this.doc?.name ?? this.nameEl.value}' will be lost.`)) {
      return false;
    }
    this.busy = false;
    this.doc = null;
    this.dirty = false;
    this.onDirty(false);
    this.textEl.value = '';
    this.nameEl.value = 'untitled.txt';
    this.msg('');
    this.renderList();
    this.updateState();
    return true;
  }

  focus(): void {
    this.textEl.focus();
  }

  shutdown(): void {
    /* nothing global to release */
  }
}

// ---------------------------------------------------------------------------- Media player tab

class MediaTab implements ToolController {
  readonly kind = 'media' as const;
  readonly title = 'Media player';

  private readonly filesEl = byId('mp-files');
  private readonly emptyEl = byId('mp-empty');
  private readonly refreshBtn = byId<HTMLButtonElement>('mp-refresh');
  private readonly prevBtn = byId<HTMLButtonElement>('mp-prev');
  private readonly nextBtn = byId<HTMLButtonElement>('mp-next');
  private readonly titleEl = byId('mp-title');
  private readonly infoEl = byId('mp-info');
  private readonly statusEl = byId('mp-status');
  private readonly idleEl = byId('mp-idle');
  private readonly video = byId<HTMLVideoElement>('mp-video');
  private readonly audio = byId<HTMLAudioElement>('mp-audio');
  private readonly image = byId<HTMLImageElement>('mp-image');

  private files: TabMediaFile[] = [];
  private index = -1;
  private url: string | undefined;
  private requestSeq = 0;

  constructor(private readonly core: CoreApi) {
    this.refreshBtn.addEventListener('click', () => void this.refresh());
    this.prevBtn.addEventListener('click', () => void this.step(-1));
    this.nextBtn.addEventListener('click', () => void this.step(1));
    for (const [el, label] of [
      [this.video, 'video'],
      [this.audio, 'audio'],
    ] as const) {
      el.addEventListener('play', () => this.status(`Playing ${label}.`));
      el.addEventListener('pause', () => {
        if (this.url && !el.ended && el.currentSrc) this.status('Paused.');
      });
      el.addEventListener('ended', () => {
        if (!this.url) return;
        if (this.files.length > 1) void this.step(1);
        else this.status('Finished.');
      });
      el.addEventListener('error', () => {
        if (this.url) this.status("This format can't be played here. Try 'download' to open it on your computer.");
      });
    }
    this.image.addEventListener('error', () => {
      if (this.url) this.status("This image couldn't be decoded by your browser.");
    });
  }

  private status(text: string): void {
    this.statusEl.textContent = text;
  }

  private renderList(): void {
    this.filesEl.replaceChildren();
    this.emptyEl.hidden = this.files.length > 0;
    this.files.forEach((f, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tool-item';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', i === this.index ? 'true' : 'false');
      if (i === this.index) item.classList.add('active');
      const name = document.createElement('span');
      name.textContent = f.name;
      const sub = document.createElement('small');
      const rel = f.path.replace(/^\/home\/user\//, '');
      sub.textContent = `${f.kind} | ${formatBytes(f.size)} | ${rel}`;
      item.append(name, sub);
      item.addEventListener('click', () => void this.select(i));
      this.filesEl.append(item);
    });
    this.prevBtn.disabled = this.files.length < 2;
    this.nextBtn.disabled = this.files.length < 2;
  }

  async refresh(): Promise<void> {
    try {
      this.files = await this.core.tabListMedia();
    } catch {
      this.files = [];
      this.status('Could not list your media files.');
    }
    const activePath = this.currentPath;
    this.index = activePath ? this.files.findIndex((f) => f.path === activePath) : -1;
    if (this.index < 0 && this.url) this.resetPlayer(false);
    this.renderList();
  }

  private currentPath: string | undefined;
  private currentFile: TabMediaFile | undefined;

  onShow(): void {
    void this.refresh();
  }

  onHide(): void {
    this.video.pause();
    this.audio.pause();
  }

  private hideMedia(): void {
    this.video.hidden = true;
    this.audio.hidden = true;
    this.image.hidden = true;
    this.image.removeAttribute('src');
  }

  private pauseAndClear(): void {
    try {
      this.video.pause();
      this.audio.pause();
    } catch {
      /* ignore */
    }
    this.video.removeAttribute('src');
    this.audio.removeAttribute('src');
    this.image.removeAttribute('src');
    try {
      this.video.load();
      this.audio.load();
    } catch {
      /* ignore */
    }
  }

  private releaseUrl(): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  private resetPlayer(resetList: boolean): void {
    this.requestSeq++;
    this.releaseUrl();
    this.pauseAndClear();
    this.hideMedia();
    this.currentPath = undefined;
    this.currentFile = undefined;
    this.index = -1;
    this.idleEl.hidden = false;
    this.idleEl.textContent = 'Choose a file from the list to play it.';
    this.titleEl.textContent = 'Nothing playing';
    this.infoEl.textContent = '';
    this.status('Ready.');
    if (resetList) this.renderList();
  }

  private async select(i: number): Promise<void> {
    const file = this.files[i];
    if (!file) return;
    const seq = ++this.requestSeq;
    this.releaseUrl();
    this.pauseAndClear();
    this.hideMedia();
    this.index = i;
    this.currentPath = file.path;
    this.currentFile = file;
    this.renderList();
    this.titleEl.textContent = file.name;
    this.infoEl.textContent = `${file.kind} | ${formatBytes(file.size)}`;
    this.idleEl.hidden = true;
    this.status('Opening...');
    let res;
    try {
      res = await this.core.tabOpenMedia(file.path);
    } catch {
      if (seq === this.requestSeq) this.status('The file could not be opened.');
      return;
    }
    if (seq !== this.requestSeq) return;
    if (!res.ok) {
      this.titleEl.textContent = file.name;
      this.idleEl.hidden = false;
      this.idleEl.textContent = res.error;
      this.status(res.error);
      return;
    }
    this.url = URL.createObjectURL(res.blob);
    this.infoEl.textContent = `${res.kind} | ${formatBytes(file.size)} | ${res.mime}`;
    if (res.kind === 'video') {
      this.video.src = this.url;
      this.video.hidden = false;
      this.video.load();
      this.tryPlay(this.video);
    } else if (res.kind === 'audio') {
      this.audio.src = this.url;
      this.audio.hidden = false;
      this.audio.load();
      this.tryPlay(this.audio);
    } else {
      this.image.src = this.url;
      this.image.hidden = false;
      this.status('Image loaded.');
    }
  }

  private tryPlay(el: HTMLMediaElement): void {
    this.status('Ready. Press play to start.');
    try {
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          if (this.url && el.currentSrc === this.url) this.status('Ready. Press play to start.');
        });
      }
    } catch {
      /* autoplay blocked: the controls still work */
    }
  }

  private async step(delta: number): Promise<void> {
    if (!this.files.length) return;
    const n = this.files.length;
    const next = this.index < 0 ? 0 : (this.index + delta + n) % n;
    await this.select(next);
  }

  requestClose(): boolean {
    this.resetPlayer(true);
    return true;
  }

  focus(): void {
    if (!this.video.hidden) this.video.focus();
    else if (!this.audio.hidden) this.audio.focus();
    else if (!this.image.hidden) this.image.focus();
    else {
      const item = this.filesEl.querySelector<HTMLElement>('.tool-item');
      if (item) item.focus();
      else this.refreshBtn.focus();
    }
  }

  shutdown(): void {
    this.pauseAndClear();
    this.releaseUrl();
  }
}

// ---------------------------------------------------------------------------- Summariser tab

class SummariserTab implements ToolController {
  readonly kind = 'summariser' as const;
  readonly title = 'Summariser';

  private readonly snapsEl = byId('sm-snaps');
  private readonly emptyEl = byId('sm-empty');
  private readonly metaEl = byId('sm-meta');
  private readonly textEl = byId('sm-text');
  private readonly messageEl = byId<HTMLInputElement>('sm-message');
  private readonly saveBtn = byId<HTMLButtonElement>('sm-save');
  private readonly refreshBtn = byId<HTMLButtonElement>('sm-refresh');
  private readonly refresh2Btn = byId<HTMLButtonElement>('sm-refresh2');
  private readonly msgEl = byId('sm-msg');

  private busy = false;

  constructor(private readonly core: CoreApi) {
    this.refreshBtn.addEventListener('click', () => void this.load(false));
    this.refresh2Btn.addEventListener('click', () => void this.load(false));
    this.saveBtn.addEventListener('click', () => void this.commit());
    this.messageEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commit();
      }
    });
    this.textEl.textContent = 'Loading...';
  }

  private msg(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
  }

  private setBusy(b: boolean): void {
    this.busy = b;
    this.saveBtn.disabled = b;
    this.refreshBtn.disabled = b;
    this.refresh2Btn.disabled = b;
  }

  private renderSnaps(res: TabSummaryResult): void {
    this.snapsEl.replaceChildren();
    this.emptyEl.hidden = res.snapshots.length > 0;
    for (const s of res.snapshots) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tool-item';
      item.setAttribute('role', 'option');
      item.title = 'Show this checkpoint message in the message box';
      const head = document.createElement('span');
      head.textContent = `${s.id.slice(0, 7)}  ${s.message}`;
      const sub = document.createElement('small');
      sub.textContent = `${new Date(s.at).toLocaleString()} | ${s.files} file${s.files === 1 ? '' : 's'}`;
      item.append(head, sub);
      item.addEventListener('click', () => {
        this.messageEl.value = s.message;
        this.msg(`Checkpoint ${s.id.slice(0, 7)}: ${s.message}`);
      });
      this.snapsEl.append(item);
    }
  }

  private async load(keepMessage: boolean): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const res = await this.core.tabSummary();
      this.textEl.textContent = res.text;
      const files = `${res.filesChanged} file${res.filesChanged === 1 ? '' : 's'} changed, +${res.added} -${res.removed}`;
      this.metaEl.textContent = res.ok ? (res.hasChanges ? files : 'No changes') : 'Error';
      if (!keepMessage || !this.messageEl.value) this.messageEl.value = res.ok ? res.draft : '';
      this.renderSnaps(res);
      if (!keepMessage) {
        this.msg(res.ok ? 'Rule-based summary; works without a model.' : res.text.trim() || 'Could not build the summary.', !res.ok);
      }
      this.textEl.scrollTop = 0;
    } catch {
      this.textEl.textContent = 'The summariser could not reach the core worker.';
      this.metaEl.textContent = 'Error';
      this.msg('The summariser could not reach the core worker.', true);
    } finally {
      this.setBusy(false);
    }
  }

  private async commit(): Promise<void> {
    if (this.busy) return;
    const message = this.messageEl.value.trim();
    if (!message) {
      this.msg('Type a message for the checkpoint.', true);
      this.messageEl.focus();
      return;
    }
    this.setBusy(true);
    try {
      const res = await this.core.tabCommit(message);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.setBusy(false);
      await this.load(true);
      this.msg(`[checkpoint ${res.id.slice(0, 7)}] ${res.message} - Saved. ${res.files} file${res.files === 1 ? '' : 's'}. ${res.kept} checkpoints kept (the last 50 are kept).`);
    } catch {
      this.msg('The checkpoint could not be saved.', true);
    } finally {
      this.busy = false;
      this.setBusy(false);
    }
  }

  onShow(): void {
    void this.load(false);
  }

  onHide(): void {
    /* nothing to pause */
  }

  requestClose(): boolean {
    return true;
  }

  focus(): void {
    this.textEl.focus();
  }

  shutdown(): void {
    /* nothing global to release */
  }
}

// ---------------------------------------------------------------------------- workspace

class WorkspaceImpl implements Workspace {
  private readonly tabsEl = byId('tabs');
  private readonly addWrap = byId('tab-add-wrap');
  private readonly addBtn = byId<HTMLButtonElement>('tab-add');
  private readonly menu = byId('tab-menu');
  private readonly cmdTab = byId<HTMLButtonElement>('tab-btn-cmd');

  private readonly panels: Record<'cmd' | ToolTabKind, HTMLElement> = {
    cmd: byId('tab-cmd'),
    notepad: byId('tab-notepad'),
    media: byId('tab-media'),
    summariser: byId('tab-summariser'),
  };
  private readonly tools: Record<ToolTabKind, ToolController>;
  private readonly toolTabEls: Partial<Record<ToolTabKind, HTMLElement>> = {};
  private readonly toolTabButtons: Partial<Record<ToolTabKind, HTMLButtonElement>> = {};
  private order: Array<'cmd' | ToolTabKind> = ['cmd'];
  private active: 'cmd' | ToolTabKind = 'cmd';

  constructor(private readonly opts: WorkspaceOptions) {
    document.body.dataset.tab = 'cmd';
    this.tools = {
      notepad: new NotepadTab(opts.core, opts.onDirtyChange),
      media: new MediaTab(opts.core),
      summariser: new SummariserTab(opts.core),
    };
    this.cmdTab.addEventListener('click', () => this.activate('cmd'));
    for (const btn of Array.from(this.menu.querySelectorAll<HTMLButtonElement>('button[data-tab]'))) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const kind = btn.dataset.tab as ToolTabKind | undefined;
        this.closeMenu();
        if (kind === 'notepad' || kind === 'media' || kind === 'summariser') void this.open(kind);
      });
    }
    document.addEventListener('click', (e) => {
      if (this.menu.hidden) return;
      if (!this.addWrap.contains(e.target as Node)) this.closeMenu();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.menu.hidden) {
        e.preventDefault();
        e.stopPropagation();
        this.closeMenu();
        this.addBtn.focus();
      }
    }, true);
  }

  private tabButtonFor(kind: ToolTabKind): HTMLButtonElement {
    const existing = this.toolTabButtons[kind];
    if (existing) return existing;
    const meta = TOOL_META[kind];
    const wrap = document.createElement('div');
    wrap.className = 'tab tool';
    wrap.dataset.tab = kind;
    wrap.setAttribute('role', 'presentation');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'tab-main';
    main.setAttribute('role', 'tab');
    main.setAttribute('aria-selected', 'false');
    main.title = meta.title;
    main.append(span('tab-label', meta.title));
    main.addEventListener('click', () => this.activate(kind));

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-x';
    close.setAttribute('aria-label', `Close ${meta.title}`);
    close.title = `Close ${meta.title}`;
    close.textContent = 'x';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close(kind);
    });
    wrap.append(main, close);
    this.tabsEl.append(wrap);
    this.toolTabEls[kind] = wrap;
    this.toolTabButtons[kind] = main;
    return main;
  }

  private activate(kind: 'cmd' | ToolTabKind): void {
    if (kind !== 'cmd' && !this.order.includes(kind)) return;
    if (this.active === kind) {
      if (kind === 'cmd') this.opts.onShowCmd();
      return;
    }
    const prev = this.active;
    if (prev !== 'cmd') this.tools[prev].onHide();
    this.active = kind;
    (Object.keys(this.panels) as Array<'cmd' | ToolTabKind>).forEach((id) => {
      this.panels[id].hidden = id !== kind;
    });
    this.cmdTab.classList.toggle('active', kind === 'cmd');
    this.cmdTab.setAttribute('aria-selected', kind === 'cmd' ? 'true' : 'false');
    for (const k of ['notepad', 'media', 'summariser'] as const) {
      const btn = this.toolTabButtons[k];
      const wrap = this.toolTabEls[k];
      if (!btn || !wrap) continue;
      const on = kind === k;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      wrap.classList.toggle('active', on);
    }
    document.body.dataset.tab = kind;
    if (kind === 'cmd') {
      this.opts.onShowCmd();
    } else {
      this.tools[kind].onShow();
      this.tools[kind].focus();
    }
  }

  open(kind: ToolTabKind): Promise<TabOpenResult> {
    const meta = TOOL_META[kind];
    if (!meta) return Promise.resolve({ ok: false, opened: false, title: '', error: `There is no '${String(kind)}' tab to open.` });
    const opened = !this.order.includes(kind);
    if (opened) {
      this.tabButtonFor(kind);
      this.order.push(kind);
    }
    this.activate(kind);
    return Promise.resolve({ ok: true, opened, title: meta.title });
  }

  private close(kind: ToolTabKind): void {
    if (!this.order.includes(kind)) return;
    if (!this.tools[kind].requestClose()) return;
    this.tools[kind].shutdown();
    const i = this.order.indexOf(kind);
    this.order.splice(i, 1);
    this.toolTabEls[kind]?.remove();
    delete this.toolTabEls[kind];
    delete this.toolTabButtons[kind];
    if (this.active === kind) {
      const next = this.order[Math.min(i, this.order.length - 1)] ?? 'cmd';
      // Keep `active` on the closed tab so activate() does not take its "already active" shortcut.
      this.active = kind;
      this.activate(next);
    } else if (this.active === 'cmd') {
      // Closing a background tab with the mouse should leave the command line ready for typing.
      this.opts.onShowCmd();
    } else {
      this.tools[this.active].focus();
    }
  }

  toggleMenu(): void {
    if (this.menu.hidden) {
      this.menu.hidden = false;
      this.addBtn.setAttribute('aria-expanded', 'true');
      this.menu.querySelector<HTMLButtonElement>('button[data-tab]')?.focus();
    } else {
      this.closeMenu();
    }
  }

  closeMenu(): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.addBtn.setAttribute('aria-expanded', 'false');
  }

  activeTab(): string {
    return this.active;
  }

  tabs(): string[] {
    return [...this.order];
  }

  shutdown(): void {
    for (const kind of ['notepad', 'media', 'summariser'] as const) this.tools[kind].shutdown();
  }
}

export function createWorkspace(opts: WorkspaceOptions): Workspace {
  return new WorkspaceImpl(opts);
}
