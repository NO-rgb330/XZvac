import type { CoreApi, TabOpenRequest, TabOpenResult, TabSummaryResult, ToolTabKind } from '../shell/protocol';
import type { HexController, NotepadController, PromptBufferState, ToolController, ToolkitController } from './tool';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

const TOOL_META: Record<ToolTabKind, { title: string }> = {
  notepad: { title: 'IDE' },
  media: { title: 'Media player' },
  summariser: { title: 'Summariser' },
  hex: { title: 'Hex Analyser' },
  toolkit: { title: 'Toolkit' },
};
const TOOL_KINDS = Object.keys(TOOL_META) as ToolTabKind[];

export interface WorkspaceOptions {
  core: CoreApi;
  onDirtyChange(dirty: boolean): void;
  /** Called when the command line tab becomes active: refit xterm and focus it. */
  onShowCmd(): void;
}

export interface Workspace {
  open(kind: ToolTabKind, request?: TabOpenRequest): Promise<TabOpenResult>;
  toggleMenu(): void;
  closeMenu(): void;
  activeTab(): string;
  tabs(): string[];
  shutdown(): void;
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
  private readonly baseSel = byId<HTMLSelectElement>('sm-base');
  private readonly promptBtn = byId<HTMLButtonElement>('sm-prompt');
  private readonly scopeSel = byId<HTMLSelectElement>('sm-scope');
  private readonly restoreTargetEl = byId<HTMLInputElement>('sm-restore-target');
  private readonly msgEl = byId('sm-msg');

  private busy = false;
  private scopesLoaded = false;

  constructor(
    private readonly core: CoreApi,
    private readonly notepadState: () => PromptBufferState | null,
    private readonly applyBufferText: (path: string, text: string) => boolean,
  ) {
    this.refreshBtn.addEventListener('click', () => void this.load(false));
    this.refresh2Btn.addEventListener('click', () => void this.load(false));
    this.saveBtn.addEventListener('click', () => void this.commit());
    this.promptBtn.addEventListener('click', () => void this.openPrompt());
    this.baseSel.addEventListener('change', () => void this.load(false));
    this.messageEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commit();
      }
    });
    this.textEl.textContent = 'Loading...';
  }

  private renderBases(sel: string, snaps: TabSummaryResult['snapshots']): void {
    const keep = this.baseSel.value || sel;
    this.baseSel.innerHTML = '';
    const last = document.createElement('option');
    last.value = '';
    last.textContent = 'Last checkpoint';
    this.baseSel.append(last);
    for (const s of snaps) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = `${s.id.slice(0, 7)} ${s.message.slice(0, 34)} (${s.files} file${s.files === 1 ? '' : 's'})`;
      this.baseSel.append(o);
    }
    this.baseSel.value = [...this.baseSel.options].some((o) => o.value === keep) ? keep : '';
  }

  private async openPrompt(): Promise<void> {
    const note = this.notepadState();
    const baseId = this.baseSel.value;
    const input = {
      path: note?.path ?? '',
      ...(note ? { buffer: note.text, cursorLine: note.cursorLine } : {}),
      ...(baseId ? { baseSnapshotId: baseId } : {}),
    };
    try {
      const { openPromptDrawer } = await import('./prompt-drawer');
      await openPromptDrawer(this.core, { input }, { setBufferText: (path, text) => this.applyBufferText(path, text) });
    } catch (e) {
      this.msg(`Could not open the Prompt Builder: ${(e as Error)?.message ?? String(e)}`, true);
    }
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

  private async loadScopes(): Promise<void> {
    if (this.scopesLoaded) return;
    let files: Array<{ path: string; name: string }> = [];
    try {
      files = await this.core.tabListFiles();
    } catch {
      return;
    }
    if (!files.length) return;
    this.scopesLoaded = true;
    const keep = this.scopeSel.value;
    const folders = new Set<string>();
    const filePaths: string[] = [];
    for (const f of files) {
      const rel = f.path.replace(/^\/home\/user\/?/, '');
      if (!rel) continue;
      filePaths.push(rel);
      const parts = rel.split('/');
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/') + '/');
    }
    const opts: HTMLOptionElement[] = [];
    const all = document.createElement('option');
    all.value = '';
    all.textContent = 'All files';
    opts.push(all);
    for (const folder of [...folders].sort().slice(0, 160)) {
      const o = document.createElement('option');
      o.value = folder.replace(/\/$/, '');
      o.textContent = `folder: ${folder}`;
      opts.push(o);
    }
    for (const rel of filePaths.sort().slice(0, 160)) {
      const o = document.createElement('option');
      o.value = rel;
      o.textContent = `file: ${rel}`;
      opts.push(o);
    }
    this.scopeSel.replaceChildren(...opts);
    if (keep && [...this.scopeSel.options].some((o) => o.value === keep)) this.scopeSel.value = keep;
  }

  private renderSnaps(res: TabSummaryResult): void {
    this.snapsEl.replaceChildren();
    this.emptyEl.hidden = res.snapshots.length > 0;
    for (const s of res.snapshots) {
      const row = document.createElement('div');
      row.className = 'sm-snap-row';
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tool-item';
      item.setAttribute('role', 'option');
      item.title = 'Show this checkpoint message in the message box';
      const head = document.createElement('span');
      head.textContent = `${s.id.slice(0, 7)}  ${s.message}`;
      const sub = document.createElement('small');
      const scopeTxt = s.scope?.length ? ` | partial: ${s.scope.map((p) => p.replace(/^\/home\/user\/?/, '')).join(', ')}` : '';
      sub.textContent = `${new Date(s.at).toLocaleString()} | ${s.files} file${s.files === 1 ? '' : 's'}${scopeTxt}`;
      item.append(head, sub);
      item.addEventListener('click', () => {
        this.messageEl.value = s.message;
        this.msg(`Checkpoint ${s.id.slice(0, 7)}: ${s.message}${scopeTxt}`);
      });
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'sm-restore-btn';
      restore.textContent = 'Restore';
      restore.title = `Restore checkpoint ${s.id.slice(0, 7)} (uses the restore target if filled)`;
      restore.addEventListener('click', () => void this.restore(s));
      row.append(item, restore);
      this.snapsEl.append(row);
    }
  }

  private async restore(s: TabSummaryResult['snapshots'][number]): Promise<void> {
    if (this.busy) return;
    const target = this.restoreTargetEl.value.trim();
    this.setBusy(true);
    try {
      const res = await this.core.tabRestore(s.id, target || undefined);
      if (!res.ok) {
        this.msg(`Restore failed: ${res.error}`, true);
        return;
      }
      const where = target ? `'${target}'` : res.scopes.map((p) => p.replace(/^\/home\/user\/?/, '') || 'whole workspace').join(', ');
      this.msg(`Restored ${where} from checkpoint ${res.snapshotId.slice(0, 7)}: ${res.restored} file${res.restored === 1 ? '' : 's'} written, ${res.deleted} removed, ${res.unchanged} already matched.`);
    } catch {
      this.msg('The checkpoint could not be restored.', true);
    } finally {
      this.busy = false;
      this.setBusy(false);
      await this.load(true);
    }
  }

  private async load(keepMessage: boolean): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const baseId = this.baseSel.value;
      const res = await this.core.tabSummary(baseId || undefined);
      this.renderBases(baseId, res.snapshots);
      this.textEl.textContent = res.text;
      const files = `${res.filesChanged} file${res.filesChanged === 1 ? '' : 's'} changed, +${res.added} -${res.removed}`;
      this.metaEl.textContent = res.ok ? (res.hasChanges ? files : 'No changes') : 'Error';
      if (!keepMessage || !this.messageEl.value) this.messageEl.value = res.ok ? res.draft : '';
      this.renderSnaps(res);
      if (!keepMessage) {
        this.msg(res.ok ? 'Rule-based summary; works without a model.' : res.text.trim() || 'Could not build the summary.', !res.ok);
      }
      void this.loadScopes();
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
      const scope = this.scopeSel.value;
      const res = await this.core.tabCommit(message, scope || undefined);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.setBusy(false);
      await this.load(true);
      const part = res.scope?.length ? ` Partial checkpoint (${res.scope.map((p) => p.replace(/^\/home\/user\/?/, '') || '/home/user').join(', ')}).` : '';
      this.msg(`[checkpoint ${res.id.slice(0, 7)}] ${res.message} - Saved. ${res.files} file${res.files === 1 ? '' : 's'}.${part} ${res.kept} checkpoints kept (the last 50 are kept).`);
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
    hex: byId('tab-hex'),
    toolkit: byId('tab-toolkit'),
  };
  private readonly tools: Partial<Record<ToolTabKind, ToolController>>;
  private notepad: NotepadController | undefined;
  private readonly toolTabEls: Partial<Record<ToolTabKind, HTMLElement>> = {};
  private readonly toolTabButtons: Partial<Record<ToolTabKind, HTMLButtonElement>> = {};
  private order: Array<'cmd' | ToolTabKind> = ['cmd'];
  private active: 'cmd' | ToolTabKind = 'cmd';

  constructor(private readonly opts: WorkspaceOptions) {
    document.body.dataset.tab = 'cmd';
    this.tools = {
      summariser: new SummariserTab(
        opts.core,
        () => this.notepad?.promptState() ?? null,
        (path, text) => this.notepad?.applyBufferText(path, text) ?? false,
      ),
    };
    this.cmdTab.addEventListener('click', () => this.activate('cmd'));
    for (const btn of Array.from(this.menu.querySelectorAll<HTMLButtonElement>('button[data-tab]'))) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const kind = btn.dataset.tab as ToolTabKind | undefined;
        this.closeMenu();
        if (kind && TOOL_KINDS.includes(kind)) void this.open(kind);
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
    window.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog[open]')) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && key === 'p') {
        e.preventDefault();
        this.openPalette();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Digit[1-6]$/.test(e.code)) {
        e.preventDefault();
        const kinds: Array<'cmd' | ToolTabKind> = ['cmd', 'notepad', 'media', 'summariser', 'hex', 'toolkit'];
        const kind = kinds[Number(e.code.slice(5)) - 1]!;
        if (kind === 'cmd') this.activate('cmd');
        else void this.open(kind);
        return;
      }
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && /^Digit[1-8]$/.test(e.code)) {
        e.preventDefault();
        const pages = ['info', 'containers', 'templates', 'map', 'analyze', 'disasm', 'diff', 'case'];
        const page = pages[Number(e.code.slice(5)) - 1]!;
        void this.open('toolkit').then(() => window.dispatchEvent(new CustomEvent('xzvac:toolkit-page', { detail: page })));
      }
    }, true);
  }

  private openPalette(): void {
    void import('./command-palette')
      .then(({ openCommandPalette }) => openCommandPalette({
        core: this.opts.core,
        openTab: async (kind, path) => { await this.open(kind, path ? { path } : undefined); },
        showCmd: () => this.activate('cmd'),
        openToolkitPage: async (page) => {
          await this.open('toolkit');
          window.dispatchEvent(new CustomEvent('xzvac:toolkit-page', { detail: page }));
        },
        runCommand: async (line) => {
          this.activate('cmd');
          try {
            await this.opts.core.exec(line);
          } catch {
            /* the command's own error is shown in the terminal */
          }
        },
        currentTab: () => this.active,
      }))
      .catch(() => undefined);
  }

  /** The IDE and media player live in their own lazy chunks (code + CSS) and load on first use. */
  private async ensureTool(kind: ToolTabKind): Promise<ToolController | undefined> {
    const existing = this.tools[kind];
    if (existing) return existing;
    if (kind === 'notepad') {
      const { NotepadTab } = await import('./notepad/notepad-tab');
      const already = this.tools.notepad;
      if (already) return already;
      const tool = new NotepadTab(this.opts.core, this.opts.onDirtyChange, (path) => {
        void this.open('hex', { path });
      });
      this.tools.notepad = tool;
      this.notepad = tool;
      return tool;
    }
    if (kind === 'media') {
      const { MediaTab } = await import('./media-tab');
      const already = this.tools.media;
      if (already) return already;
      const tool = new MediaTab(this.opts.core);
      this.tools.media = tool;
      return tool;
    }
    if (kind === 'hex') {
      const { HexTab } = await import('./hex/hex-tab');
      const already = this.tools.hex;
      if (already) return already;
      const tool = new HexTab(this.opts.core);
      this.tools.hex = tool;
      return tool;
    }
    if (kind === 'toolkit') {
      const { ToolkitTab } = await import('./toolkit/toolkit-tab');
      const already = this.tools.toolkit;
      if (already) return already;
      const tool = new ToolkitTab(this.opts.core, {
        openHex: (path, offset) => {
          void this.open('hex', { path, ...(offset !== undefined ? { offset } : {}) });
        },
      });
      this.tools.toolkit = tool;
      return tool;
    }
    return undefined;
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
    if (prev !== 'cmd') this.tools[prev]?.onHide();
    this.active = kind;
    (Object.keys(this.panels) as Array<'cmd' | ToolTabKind>).forEach((id) => {
      this.panels[id].hidden = id !== kind;
    });
    this.cmdTab.classList.toggle('active', kind === 'cmd');
    this.cmdTab.setAttribute('aria-selected', kind === 'cmd' ? 'true' : 'false');
    for (const k of TOOL_KINDS) {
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
      const tool = this.tools[kind];
      tool?.onShow();
      tool?.focus();
    }
  }

  async open(kind: ToolTabKind, request?: TabOpenRequest): Promise<TabOpenResult> {
    const meta = TOOL_META[kind];
    if (!meta) return { ok: false, opened: false, title: '', error: `There is no '${String(kind)}' tab to open.` };
    const tool = await this.ensureTool(kind);
    if (!tool) return { ok: false, opened: false, title: '', error: `The ${meta.title} tab could not be loaded.` };
    const opened = !this.order.includes(kind);
    if (opened) {
      this.tabButtonFor(kind);
      this.order.push(kind);
    }
    this.activate(kind);
    if (kind === 'hex' && request?.path) {
      const hex = tool as HexController;
      void hex.openPath(request.path, request.offset);
    }
    if (kind === 'toolkit' && request?.path) {
      const toolkit = tool as ToolkitController;
      void toolkit.openPath(request.path, request.offset);
    }
    return { ok: true, opened, title: meta.title };
  }

  private close(kind: ToolTabKind): void {
    if (!this.order.includes(kind)) return;
    const tool = this.tools[kind];
    if (!tool || !tool.requestClose()) return;
    tool.shutdown();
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
      this.tools[this.active]?.focus();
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
    for (const kind of TOOL_KINDS) this.tools[kind]?.shutdown();
  }
}

export function createWorkspace(opts: WorkspaceOptions): Workspace {
  return new WorkspaceImpl(opts);
}
