import type { EditRequest, EditResult } from '../shell/protocol';

const DRAFT_PREFIX = 'xzvac:draft:';

function draftKey(name: string): string {
  return DRAFT_PREFIX + (name || '(untitled)');
}

export interface NotepadHost {
  saveNew(name: string, text: string, eol: '\n' | '\r\n', bom: boolean): Promise<{ ok: true; name: string; path?: string } | { ok: false; error: string }>;
  saveExisting(path: string, text: string, eol: '\n' | '\r\n', bom: boolean): Promise<{ ok: true; name: string; path?: string } | { ok: false; error: string }>;
  openExisting(
    name: string,
  ): Promise<{ ok: true; name: string; path: string; text: string; eol: '\n' | '\r\n'; bom: boolean; readOnly: boolean } | { ok: false; error: string }>;
}

interface Doc {
  id: number;
  name: string;
  path?: string;
  untitled: boolean;
  readOnly: boolean;
  eol: '\n' | '\r\n';
  bom: boolean;
  text: string;
  dirty: boolean;
  resolver: ((r: EditResult) => void) | null;
  cursorStart: number;
  cursorEnd: number;
  scrollTop: number;
}

/**
 * The textarea-based Notepad overlay (section 16.2) with multiple document tabs.
 * Preserves line endings and BOM by reporting text back to the core, which
 * encodes it again. Drafts live in localStorage per document so an unexpected
 * reload does not lose typing.
 */
export class Notepad {
  private readonly el = document.getElementById('notepad') as HTMLElement;
  private readonly tabsEl = document.getElementById('np-tabs') as HTMLElement;
  private readonly textarea = document.getElementById('np-text') as HTMLTextAreaElement;
  private readonly titleEl = document.getElementById('np-title') as HTMLElement;
  private readonly modeEl = document.getElementById('np-mode') as HTMLElement;
  private readonly posEl = document.getElementById('np-pos') as HTMLElement;
  private readonly encEl = document.getElementById('np-enc') as HTMLElement;
  private readonly eolEl = document.getElementById('np-eol') as HTMLElement;
  private readonly askEl = document.getElementById('np-ask') as HTMLElement;
  private readonly askText = document.getElementById('np-ask-text') as HTMLElement;
  private readonly askInput = document.getElementById('np-ask-input') as HTMLInputElement;
  private readonly askButtons = document.querySelectorAll<HTMLButtonElement>('#np-ask .row button');

  private docs: Doc[] = [];
  private activeId: number | null = null;
  private nextId = 1;
  private autosave: ReturnType<typeof setInterval> | undefined;
  private askResolve: ((value: string | null) => void) | null = null;
  private askMode: 'choice' | 'input' = 'choice';
  private saving = false;

  constructor(
    private readonly onDirtyChange: (dirty: boolean) => void,
    private readonly host?: NotepadHost,
  ) {
    document.getElementById('np-close')?.addEventListener('click', () => void this.requestClose());
    this.tabsEl.addEventListener('click', (e) => this.onTabsClick(e));
    this.textarea.addEventListener('input', () => {
      const doc = this.activeDoc;
      if (!doc) return;
      doc.text = this.textarea.value;
      this.setDirty(doc, true);
      this.updateStatus();
    });
    this.textarea.addEventListener('scroll', () => {
      const doc = this.activeDoc;
      if (doc) doc.scrollTop = this.textarea.scrollTop;
    });
    for (const ev of ['keyup', 'click', 'select'] as const) {
      this.textarea.addEventListener(ev, () => {
        this.syncSelection();
        this.updateStatus();
      });
    }
    this.textarea.addEventListener('keydown', (e) => this.onTextareaKey(e));
    window.addEventListener('keydown', this.onWindowKey, true);
    this.askInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this.finishAsk(this.askInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.finishAsk(null);
      }
    });
  }

  get isOpen(): boolean {
    return this.docs.length > 0;
  }

  private get activeDoc(): Doc | undefined {
    return this.docs.find((d) => d.id === this.activeId);
  }

  private syncSelection(): void {
    const doc = this.activeDoc;
    if (!doc) return;
    doc.cursorStart = this.textarea.selectionStart;
    doc.cursorEnd = this.textarea.selectionEnd;
    doc.scrollTop = this.textarea.scrollTop;
  }

  private syncActive(): void {
    const doc = this.activeDoc;
    if (!doc) return;
    doc.text = this.textarea.value;
    this.syncSelection();
  }

  private emitDirty(): void {
    this.onDirtyChange(this.docs.some((d) => d.dirty));
  }

  private onTabsClick(e: MouseEvent): void {
    if (this.askResolve) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('.np-tab-add')) {
      this.addUntitled();
      return;
    }
    if (target.closest('.np-tab-open')) {
      void this.promptOpenExisting();
      return;
    }
    const close = target.closest<HTMLElement>('.np-tab-close');
    if (close) {
      const doc = this.docs.find((d) => d.id === Number(close.dataset.doc));
      if (doc) void this.requestClose(doc);
      return;
    }
    const main = target.closest<HTMLElement>('.np-tab-main');
    if (main) {
      const doc = this.docs.find((d) => d.id === Number(main.dataset.doc));
      if (doc && doc.id !== this.activeId) {
        this.activate(doc);
        this.focusActive();
      }
    }
  }

  private onWindowKey = (e: KeyboardEvent): void => {
    if (!this.activeDoc) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.askResolve) {
        this.finishAsk(null);
        return;
      }
      void this.requestClose();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      if (!this.askResolve) void this.save();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
      e.preventDefault();
      e.stopPropagation();
      if (!this.askResolve) this.addUntitled();
    }
  };

  private onTextareaKey(e: KeyboardEvent): void {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      this.insertAtCursor('  ');
    }
  }

  private insertAtCursor(text: string): void {
    const doc = this.activeDoc;
    if (!doc || doc.readOnly) return;
    const ta = this.textarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    ta.setRangeText(text, start, end, 'end');
    doc.text = ta.value;
    this.setDirty(doc, true);
    this.updateStatus();
  }

  private setDirty(doc: Doc, v: boolean): void {
    if (doc.dirty === v) {
      if (doc.id === this.activeId) this.updateTitle();
      return;
    }
    doc.dirty = v;
    this.updateTitle();
    this.renderTabs();
    this.emitDirty();
  }

  private updateTitle(): void {
    const doc = this.activeDoc;
    if (!doc) {
      this.titleEl.textContent = 'Untitled - XZvac Notepad';
      return;
    }
    const suffix = doc.readOnly ? ' (read-only)' : doc.dirty ? ' *' : '';
    const multi = this.docs.length > 1 ? ` [${this.docs.indexOf(doc) + 1}/${this.docs.length}]` : '';
    this.titleEl.textContent = `${doc.name || 'Untitled'}${suffix}${multi} - XZvac Notepad`;
  }

  private updateStatus(): void {
    const doc = this.activeDoc;
    if (!doc) return;
    const ta = this.textarea;
    const before = ta.value.slice(0, ta.selectionStart);
    const line = before.split('\n').length;
    const lastNl = before.lastIndexOf('\n');
    const col = before.length - lastNl;
    this.posEl.textContent = `Ln ${line}, Col ${col}`;
  }

  private updateDocUi(doc: Doc): void {
    this.encEl.textContent = doc.bom ? 'UTF-8 BOM' : 'UTF-8';
    this.eolEl.textContent = doc.eol === '\r\n' ? 'CRLF' : 'LF';
    this.modeEl.textContent = doc.readOnly
      ? 'Read-only  Esc Close'
      : 'Ctrl+S Save   Esc Close   Ctrl+T New tab';
  }

  private renderTabs(): void {
    const frag = document.createDocumentFragment();
    for (const doc of this.docs) {
      const wrap = document.createElement('div');
      wrap.className = 'np-tab' + (doc.id === this.activeId ? ' active' : '');
      wrap.setAttribute('role', 'presentation');
      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'np-tab-main';
      main.dataset.doc = String(doc.id);
      main.setAttribute('role', 'tab');
      main.setAttribute('aria-selected', doc.id === this.activeId ? 'true' : 'false');
      main.textContent = `${doc.name || 'Untitled'}${doc.dirty ? ' *' : ''}`;
      main.title = `${doc.path ?? doc.name}${doc.dirty ? ' (unsaved)' : ''}`;
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'np-tab-close';
      close.dataset.doc = String(doc.id);
      close.textContent = 'x';
      close.title = `Close ${doc.name || 'Untitled'}`;
      close.setAttribute('aria-label', `Close ${doc.name || 'Untitled'}`);
      wrap.append(main, close);
      frag.append(wrap);
    }
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'np-tab-open';
    open.textContent = 'Open';
    open.title = 'Open an existing file in a new tab';
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'np-tab-add';
    add.textContent = '+';
    add.title = 'New document tab (Ctrl+T)';
    add.setAttribute('aria-label', 'New document tab');
    frag.append(open, add);
    this.tabsEl.replaceChildren(frag);
  }

  private updateDraft(doc: Doc): void {
    if (doc.readOnly) return;
    try {
      const text = doc.id === this.activeId ? this.textarea.value : doc.text;
      localStorage.setItem(draftKey(doc.untitled ? '' : doc.name), text);
    } catch {
      /* storage may be full; drafts are best-effort */
    }
  }

  private clearDraftName(name: string, untitled: boolean): void {
    try {
      localStorage.removeItem(draftKey(untitled ? '' : name));
    } catch {
      /* ignore */
    }
  }

  private clearDraft(doc: Doc): void {
    this.clearDraftName(doc.name, doc.untitled);
  }

  private startAutosave(): void {
    if (this.autosave !== undefined) return;
    this.autosave = setInterval(() => {
      for (const doc of this.docs) if (doc.dirty) this.updateDraft(doc);
    }, 4000);
  }

  private stopAutosave(): void {
    if (this.autosave !== undefined) {
      clearInterval(this.autosave);
      this.autosave = undefined;
    }
  }

  private uniqueUntitled(): string {
    if (!this.docs.some((d) => d.name === 'Untitled')) return 'Untitled';
    let n = 2;
    while (this.docs.some((d) => d.name === `Untitled ${n}`)) n++;
    return `Untitled ${n}`;
  }

  private activate(doc: Doc): void {
    if (this.activeId !== null && this.activeId !== doc.id) this.syncActive();
    this.activeId = doc.id;
    this.textarea.readOnly = doc.readOnly;
    this.textarea.value = doc.text;
    this.askEl.hidden = true;
    this.updateDocUi(doc);
    this.updateTitle();
    this.updateStatus();
    this.renderTabs();
    try {
      this.textarea.scrollTop = doc.scrollTop;
      const len = this.textarea.value.length;
      this.textarea.setSelectionRange(Math.min(doc.cursorStart, len), Math.min(doc.cursorEnd, len));
    } catch {
      /* selection may fail while hidden */
    }
  }

  private focusActive(): void {
    if (!this.activeDoc || this.askResolve) return;
    this.textarea.focus();
  }

  private showOverlayIfNeeded(): void {
    if (this.docs.length === 1) {
      this.el.hidden = false;
      document.body.classList.add('dimmed');
      this.startAutosave();
    }
  }

  private addDoc(req: EditRequest, extra: Partial<Doc> = {}): Doc {
    const doc: Doc = {
      id: this.nextId++,
      name: req.name || 'Untitled',
      untitled: !!req.untitled,
      readOnly: req.readOnly,
      eol: req.eol,
      bom: req.bom,
      text: req.text,
      dirty: false,
      resolver: null,
      cursorStart: 0,
      cursorEnd: 0,
      scrollTop: 0,
      ...extra,
    };
    this.docs.push(doc);
    this.showOverlayIfNeeded();
    this.activate(doc);
    return doc;
  }

  open(req: EditRequest): Promise<EditResult> {
    const doc = this.addDoc(req, req.untitled ? { name: this.uniqueUntitled() } : {});
    const promise = new Promise<EditResult>((resolve) => {
      doc.resolver = resolve;
    });
    const key = draftKey(doc.untitled ? '' : doc.name);
    let draft: string | null = null;
    if (!doc.readOnly) {
      try {
        draft = localStorage.getItem(key);
      } catch {
        draft = null;
      }
    }
    if (draft !== null && draft !== req.text && !doc.readOnly) {
      void this.askChoice(`A saved draft of '${doc.untitled ? doc.name : doc.name}' was found. What should I do with it?`, [
        ['Restore draft', 'restore', true],
        ['Discard draft', 'discard'],
      ]).then((choice) => {
        if (!this.docs.includes(doc)) return;
        if (choice === 'restore') {
          doc.text = draft!;
          if (this.activeDoc === doc) this.textarea.value = doc.text;
          this.setDirty(doc, draft !== req.text);
        } else if (choice === 'discard') {
          this.clearDraft(doc);
        }
        this.focusActive();
        this.updateStatus();
      });
    } else {
      this.focusActive();
    }
    return promise;
  }

  private addUntitled(): void {
    const req: EditRequest = { name: 'Untitled', text: '', readOnly: false, eol: '\n', bom: false, untitled: true };
    this.addDoc(req, { name: this.uniqueUntitled() });
    this.focusActive();
    this.updateStatus();
  }

  private async promptOpenExisting(): Promise<void> {
    if (!this.host) return;
    const answer = await this.askInputPrompt('Open file (under /home/user):', '');
    if (answer === null || !answer.trim()) return;
    try {
      const res = await this.host.openExisting(answer.trim());
      if (!res.ok) {
        await this.askChoice(`Could not open '${answer.trim()}': ${res.error}`, [['OK', 'ok', true]]);
        return;
      }
      const existing = this.docs.find((d) => d.path === res.path);
      if (existing && !existing.dirty) {
        this.activate(existing);
        this.focusActive();
        return;
      }
      const req: EditRequest = {
        name: res.name,
        text: res.text,
        readOnly: res.readOnly,
        eol: res.eol,
        bom: res.bom,
      };
      this.addDoc(req, { path: res.path });
      this.focusActive();
    } catch (e) {
      await this.askChoice(`Could not open '${answer.trim()}': ${(e as Error)?.message ?? String(e)}`, [['OK', 'ok', true]]);
    }
  }

  private askChoice(text: string, buttons: Array<[label: string, value: string, primary?: boolean]>): Promise<string | null> {
    return new Promise((resolve) => {
      this.askMode = 'choice';
      this.askResolve = resolve;
      this.askText.textContent = text;
      this.askInput.hidden = true;
      this.askButtons.forEach((b, i) => {
        const spec = buttons[i];
        b.hidden = !spec;
        if (spec) {
          b.textContent = spec[0];
          b.classList.toggle('primary', !!spec[2]);
          b.onclick = () => this.finishAsk(spec[1]);
        }
      });
      this.askEl.hidden = false;
      this.askButtons[0]?.focus();
    });
  }

  private askInputPrompt(text: string, initial: string): Promise<string | null> {
    return new Promise((resolve) => {
      this.askMode = 'input';
      this.askResolve = resolve;
      this.askText.textContent = text;
      this.askInput.hidden = false;
      this.askInput.value = initial;
      this.askButtons.forEach((b, i) => {
        b.hidden = i > 1;
        if (i === 0) {
          b.textContent = 'Save';
          b.classList.add('primary');
          b.onclick = () => this.finishAsk(this.askInput.value);
        } else if (i === 1) {
          b.textContent = 'Cancel';
          b.classList.remove('primary');
          b.onclick = () => this.finishAsk(null);
        }
      });
      this.askEl.hidden = false;
      this.askInput.focus();
      this.askInput.select();
    });
  }

  private finishAsk(value: string | null): void {
    const r = this.askResolve;
    this.askResolve = null;
    this.askEl.hidden = true;
    r?.(value);
    if (this.activeDoc && !this.askResolve) this.focusActive();
  }

  private removeDoc(doc: Doc, result: EditResult): void {
    const idx = this.docs.indexOf(doc);
    if (idx < 0) return;
    this.docs.splice(idx, 1);
    const resolver = doc.resolver;
    doc.resolver = null;
    if (this.activeId === doc.id) {
      this.activeId = null;
      if (this.docs.length) {
        this.activate(this.docs[Math.min(idx, this.docs.length - 1)]!);
      } else {
        this.hideOverlay();
      }
    } else {
      this.renderTabs();
    }
    this.emitDirty();
    resolver?.(result);
  }

  private hideOverlay(): void {
    this.stopAutosave();
    this.el.hidden = true;
    this.askEl.hidden = true;
    document.body.classList.remove('dimmed');
    this.textarea.value = '';
    this.activeId = null;
    this.onDirtyChange(false);
    this.renderTabs();
  }

  private async requestClose(doc = this.activeDoc): Promise<void> {
    if (!doc || this.askResolve) return;
    if (doc.readOnly || !doc.dirty) {
      this.removeDoc(doc, { saved: false });
      return;
    }
    const choice = await this.askChoice('Save changes?', [
      ['Yes', 'yes', true],
      ['No', 'no'],
      ['Cancel', 'cancel'],
    ]);
    if (!this.docs.includes(doc)) return;
    if (choice === 'yes') {
      await this.saveDoc(doc);
    } else if (choice === 'no') {
      this.clearDraft(doc);
      this.removeDoc(doc, { saved: false });
    }
  }

  private async saveDoc(doc: Doc): Promise<boolean> {
    if (!doc || doc.readOnly || this.saving) return false;
    let name = doc.name;
    if (doc.untitled) {
      const answer = await this.askInputPrompt('Save as (name in the current folder):', 'notes.txt');
      if (!this.docs.includes(doc)) return false;
      if (answer === null || !answer.trim()) return false;
      name = answer.trim();
    }
    this.saving = true;
    try {
      const text = doc.id === this.activeId ? this.textarea.value : doc.text;
      if (doc.resolver) {
        const oldName = doc.name;
        const oldUntitled = doc.untitled;
        this.clearDraftName(oldName, oldUntitled);
        this.removeDoc(doc, { saved: true, text, name });
        return true;
      }
      if (!this.host) return false;
      const res = doc.path
        ? await this.host.saveExisting(doc.path, text, doc.eol, doc.bom)
        : await this.host.saveNew(name, text, doc.eol, doc.bom);
      if (!res.ok) {
        this.modeEl.textContent = `Save failed: ${res.error}`;
        return false;
      }
      this.clearDraft(doc);
      doc.name = res.name;
      if (res.path) doc.path = res.path;
      doc.untitled = false;
      doc.text = text;
      if (doc.id === this.activeId) doc.text = this.textarea.value;
      this.clearDraft(doc);
      this.setDirty(doc, false);
      this.updateTitle();
      this.updateStatus();
      this.renderTabs();
      return true;
    } catch (e) {
      this.modeEl.textContent = `Save failed: ${(e as Error)?.message ?? String(e)}`;
      return false;
    } finally {
      this.saving = false;
    }
  }

  private async save(): Promise<void> {
    const doc = this.activeDoc;
    if (!doc || doc.readOnly) return;
    await this.saveDoc(doc);
  }
}
