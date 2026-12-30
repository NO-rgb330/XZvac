/**
 * Notepad tab: smart file list, language detection, syntax highlighting and
 * find/replace. Small and medium files use the native textarea overlay editor;
 * files over 2 MB switch to the virtualised large-file editor.
 */
import type { CoreApi, TabTextFile } from '../../shell/protocol';
import { formatBytes } from '../../shell/format';
import { detectLanguage, languageLabel } from '../../lib/languages';
import type { NotepadController, PromptBufferState } from '../tool';
import { SmallEditor } from './small-editor';
import { LargeEditor } from './large-editor';
import { Gutter } from './util';
import './notepad.css';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const LARGE_THRESHOLD = 2 * 1024 * 1024;
const LANGUAGE_SAMPLE = 8192;

type EditorMode = 'small' | 'large';

export class NotepadTab implements NotepadController {
  readonly kind = 'notepad' as const;
  readonly title = 'Notepad';

  private readonly panel = byId('tab-notepad');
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
  private readonly langEl = byId('nt-lang');
  private readonly editorEl = byId('nt-editor');
  private readonly gutterEl = byId('nt-gutter');
  private readonly preEl = byId('nt-hl');
  private readonly largeEl = byId('nt-large');
  private readonly largeView = byId('nt-large-view');
  private readonly largeSizer = byId('nt-large-sizer');
  private readonly largeRows = byId('nt-large-rows');
  private readonly largeSels = byId('nt-large-sels');
  private readonly largeCaret = byId('nt-large-caret');
  private readonly findToggleBtn = byId<HTMLButtonElement>('nt-find-toggle');
  private readonly findbar = byId('nt-findbar');
  private readonly findInput = byId<HTMLInputElement>('nt-find');
  private readonly replaceInput = byId<HTMLInputElement>('nt-replace');
  private readonly findCaseBtn = byId<HTMLButtonElement>('nt-find-case');
  private readonly findPrevBtn = byId<HTMLButtonElement>('nt-find-prev');
  private readonly findNextBtn = byId<HTMLButtonElement>('nt-find-next');
  private readonly replaceOneBtn = byId<HTMLButtonElement>('nt-replace-one');
  private readonly replaceAllBtn = byId<HTMLButtonElement>('nt-replace-all');
  private readonly gotoInput = byId<HTMLInputElement>('nt-goto');
  private readonly gotoBtn = byId<HTMLButtonElement>('nt-goto-btn');
  private readonly findCountEl = byId('nt-find-count');
  private readonly findCloseBtn = byId<HTMLButtonElement>('nt-find-close');

  private readonly gutter: Gutter;
  private readonly small: SmallEditor;
  private readonly large: LargeEditor;

  private files: TabTextFile[] = [];
  private doc: { path: string; name: string; eol: '\n' | '\r\n'; bom: boolean; readOnly: boolean; language: string } | null = null;
  private mode: EditorMode = 'small';
  private language = 'text';
  private dirty = false;
  private busy = false;
  private caseSensitive = false;

  constructor(
    private readonly core: CoreApi,
    private readonly onDirty: (dirty: boolean) => void,
  ) {
    this.gutter = new Gutter(this.gutterEl);
    const callbacks = {
      onEdit: () => this.handleEdit(),
      onCursor: (line: number, col: number) => this.handleCursor(line, col),
    };
    this.small = new SmallEditor(this.textEl, this.preEl, this.gutter, callbacks);
    this.large = new LargeEditor(
      this.textEl,
      this.largeView,
      this.largeSizer,
      this.largeRows,
      this.largeSels,
      this.largeCaret,
      this.gutter,
      callbacks,
    );
    this.setMode('small');

    this.saveBtn.addEventListener('click', () => void this.save());
    this.reloadBtn.addEventListener('click', () => void this.reload());
    this.newBtn.addEventListener('click', () => this.newFile());
    this.textEl.addEventListener('keydown', (e) => this.onTabKeyDown(e));

    // Find / replace / go-to bar.
    this.findToggleBtn.addEventListener('click', () => {
      if (this.findbar.hidden) this.openFind('find');
      else this.closeFind();
    });
    this.findCloseBtn.addEventListener('click', () => this.closeFind());
    this.findInput.addEventListener('input', () => this.refreshFindCount());
    this.findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.findStep(!e.shiftKey);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.replaceOne();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });
    this.findCaseBtn.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive;
      this.findCaseBtn.setAttribute('aria-pressed', this.caseSensitive ? 'true' : 'false');
      this.refreshFindCount();
    });
    this.findPrevBtn.addEventListener('click', () => this.findStep(false));
    this.findNextBtn.addEventListener('click', () => this.findStep(true));
    this.replaceOneBtn.addEventListener('click', () => this.replaceOne());
    this.replaceAllBtn.addEventListener('click', () => this.replaceAll());
    this.gotoBtn.addEventListener('click', () => this.gotoFromInput());
    this.gotoInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.gotoFromInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });

    this.setLanguageLabel('text');
    this.updateState();
    this.updatePosText(1, 1);
  }

  // ------------------------------------------------------------------ status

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

  private handleEdit(): void {
    if (this.busy) return;
    this.setDirty(true);
    if (!this.findbar.hidden) this.refreshFindCount();
  }

  private handleCursor(line: number, col: number): void {
    this.updatePosText(line, col);
  }

  private updatePosText(line: number, col: number): void {
    this.posEl.textContent = `Ln ${line}, Col ${col}`;
  }

  private updateState(): void {
    this.stateEl.textContent = this.doc === null ? 'New file' : this.dirty ? 'Modified' : 'Saved';
    this.nameEl.readOnly = this.doc !== null;
    this.saveBtn.disabled = this.busy;
  }

  private updateEnc(): void {
    this.encEl.textContent = this.doc?.bom ? 'UTF-8 BOM' : 'UTF-8';
    this.eolEl.textContent = this.doc?.eol === '\r\n' ? 'CRLF' : 'LF';
  }

  private setLanguageLabel(id: string): void {
    this.language = id || 'text';
    const label = languageLabel(this.language);
    this.langEl.textContent = label;
    this.langEl.title = `Detected language: ${label}`;
  }

  private applyLanguage(id: string): void {
    const next = id || 'text';
    this.setLanguageLabel(next);
    if (this.mode === 'large') this.large.setLanguage(next);
    else this.small.setLanguage(next);
  }

  private setMode(mode: EditorMode): void {
    this.mode = mode;
    const large = mode === 'large';
    this.panel.dataset.mode = mode;
    this.editorEl.classList.toggle('nt-large-on', large);
    this.preEl.hidden = large;
    this.largeEl.hidden = !large;
    this.small.setActive(!large);
    this.large.setActive(large);
  }

  private currentText(): string {
    return this.mode === 'large' ? this.large.getText() : this.small.getText();
  }

  private loadIntoEditor(text: string, language: string): void {
    const lang = language || 'text';
    this.setLanguageLabel(lang);
    if (text.length > LARGE_THRESHOLD) {
      this.setMode('large');
      this.small.clear();
      this.large.setText(text, lang);
    } else {
      this.setMode('small');
      this.large.clearState();
      this.small.setText(text, lang);
    }
  }

  private clearEditor(): void {
    this.setMode('small');
    this.large.clearState();
    this.setLanguageLabel('text');
    this.small.setText('', 'text');
  }

  // ------------------------------------------------------------------ sidebar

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
      sub.textContent = `${rel} | ${formatBytes(f.size)} | `;
      const lang = document.createElement('span');
      lang.className = 'nt-file-lang';
      lang.textContent = languageLabel(f.language);
      sub.append(lang);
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
    if (this.mode === 'large') this.large.onShow();
    else this.small.onShow();
  }

  onHide(): void {
    /* edits stay in the editor buffers */
  }

  // ------------------------------------------------------------------ file actions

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
      this.doc = { path: res.path, name: res.name, eol: res.eol, bom: res.bom, readOnly: false, language: res.language };
      this.loadIntoEditor(res.text, res.language);
      this.nameEl.value = res.name;
      this.setDirty(false);
      this.updateState();
      this.updateEnc();
      this.renderList();
      this.msg(`Opened ${res.name} (${formatBytes(res.size)}).`);
      this.focus();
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
    this.clearEditor();
    this.nameEl.value = 'untitled.txt';
    this.setDirty(false);
    this.updateState();
    this.updateEnc();
    this.updatePosText(1, 1);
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
    const doc = this.doc;
    const name = doc ? doc.name : this.nameEl.value.trim();
    if (!doc && !name) {
      this.msg('Type a file name first.', true);
      this.nameEl.focus();
      return;
    }
    const eol = doc?.eol ?? '\n';
    const bom = doc?.bom ?? false;
    const text = this.currentText();
    this.busy = true;
    this.updateState();
    try {
      const res = await this.core.tabWriteText(doc ? doc.path : null, name, text, eol, bom);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      const detected = detectLanguage(res.name, text.slice(0, LANGUAGE_SAMPLE));
      if (detected.id !== this.language) this.applyLanguage(detected.id);
      this.doc = { path: res.path, name: res.name, eol, bom, readOnly: false, language: detected.id };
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
      this.focus();
    }
  }

  // ------------------------------------------------------------------ keyboard

  private onTabKeyDown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        e.stopPropagation();
        void this.save();
        return;
      }
      if (k === 'f') {
        e.preventDefault();
        e.stopPropagation();
        this.openFind('find');
        return;
      }
      if (k === 'h') {
        e.preventDefault();
        e.stopPropagation();
        this.openFind('replace');
        return;
      }
      if (k === 'g') {
        e.preventDefault();
        e.stopPropagation();
        this.openFind('goto');
        return;
      }
    }
  }

  // ------------------------------------------------------------------ find bar

  private openFind(focus: 'find' | 'replace' | 'goto'): void {
    this.findbar.hidden = false;
    if (focus === 'replace') {
      this.replaceInput.focus();
      this.replaceInput.select();
    } else if (focus === 'goto') {
      this.gotoInput.focus();
      this.gotoInput.select();
    } else {
      this.findInput.focus();
      this.findInput.select();
    }
    this.refreshFindCount();
  }

  private closeFind(): void {
    if (this.findbar.hidden) return;
    this.findbar.hidden = true;
    this.findCountEl.textContent = '';
    this.focus();
  }

  private refreshFindCount(): void {
    const q = this.findInput.value;
    if (!q) {
      this.findCountEl.textContent = '';
      return;
    }
    const n = this.mode === 'large' ? this.large.countMatches(q, this.caseSensitive) : this.small.countMatches(q, this.caseSensitive);
    this.findCountEl.textContent = n === 0 ? 'No matches' : `${n} match${n === 1 ? '' : 'es'}`;
  }

  private findStep(forward: boolean): void {
    const q = this.findInput.value;
    if (!q) return;
    const ok = this.mode === 'large' ? this.large.find(q, this.caseSensitive, forward) : this.small.find(q, this.caseSensitive, forward);
    if (!ok) this.findCountEl.textContent = 'No matches';
    else this.refreshFindCount();
  }

  private replaceOne(): void {
    const q = this.findInput.value;
    if (!q) return;
    const rep = this.replaceInput.value;
    const ok =
      this.mode === 'large'
        ? this.large.replaceOne(q, rep, this.caseSensitive)
        : this.small.replaceOne(q, rep, this.caseSensitive);
    if (!ok) this.findCountEl.textContent = 'No matches';
    else this.refreshFindCount();
  }

  private replaceAll(): void {
    const q = this.findInput.value;
    if (!q) return;
    const rep = this.replaceInput.value;
    const n =
      this.mode === 'large'
        ? this.large.replaceAll(q, rep, this.caseSensitive)
        : this.small.replaceAll(q, rep, this.caseSensitive);
    if (n === 0) {
      this.msg('No matches to replace.', true);
      this.findCountEl.textContent = 'No matches';
      return;
    }
    this.msg(`Replaced ${n} occurrence${n === 1 ? '' : 's'}.`);
    this.refreshFindCount();
  }

  private gotoFromInput(): void {
    const raw = this.gotoInput.value.trim();
    if (!/^\d+$/.test(raw)) {
      this.msg('Type a line number to go to.', true);
      this.gotoInput.focus();
      return;
    }
    const line = Math.max(1, Number(raw));
    if (this.mode === 'large') this.large.gotoLine(line);
    else this.small.gotoLine(line);
    this.closeFind();
  }

  // ------------------------------------------------------------------ close / prompt

  requestClose(): boolean {
    if (this.dirty && !confirm(`Close Notepad? Unsaved changes to '${this.doc?.name ?? this.nameEl.value}' will be lost.`)) {
      return false;
    }
    this.busy = false;
    this.doc = null;
    this.dirty = false;
    this.onDirty(false);
    this.findbar.hidden = true;
    this.findCountEl.textContent = '';
    this.clearEditor();
    this.nameEl.value = 'untitled.txt';
    this.msg('');
    this.updatePosText(1, 1);
    this.updateEnc();
    this.renderList();
    this.updateState();
    return true;
  }

  focus(): void {
    if (this.mode === 'large') this.large.focus();
    else this.small.focus();
  }

  /** Current buffer for the Context Prompt Builder; null when nothing is open. */
  promptState(): PromptBufferState | null {
    const text = this.currentText();
    if (this.doc === null && !text) return null;
    let cursorLine: number;
    if (this.mode === 'large') cursorLine = this.large.cursorLine1();
    else cursorLine = text.slice(0, this.textEl.selectionStart).split('\n').length;
    return { path: this.doc?.path ?? '', text, cursorLine };
  }

  shutdown(): void {
    this.large.shutdown();
  }
}
