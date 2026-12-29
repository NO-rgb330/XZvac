import type { EditRequest, EditResult } from '../shell/protocol';

const DRAFT_PREFIX = 'xzvac:draft:';

function draftKey(name: string): string {
  return DRAFT_PREFIX + (name || '(untitled)');
}

/**
 * The textarea-based Notepad overlay (section 16.2). Preserves line endings
 * and BOM by reporting the text back to the core, which encodes it again.
 * Drafts live in localStorage so an unexpected reload does not lose typing.
 */
export class Notepad {
  private readonly el = document.getElementById('notepad') as HTMLElement;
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

  private req: EditRequest | null = null;
  private resolver: ((r: EditResult) => void) | null = null;
  private dirty = false;
  private autosave: ReturnType<typeof setInterval> | undefined;
  private askResolve: ((value: string | null) => void) | null = null;
  private askMode: 'choice' | 'input' = 'choice';
  private saving = false;

  constructor(private readonly onDirtyChange: (dirty: boolean) => void) {
    document.getElementById('np-close')?.addEventListener('click', () => void this.requestClose());
    this.textarea.addEventListener('input', () => {
      this.setDirty(true);
      this.updateStatus();
    });
    for (const ev of ['keyup', 'click', 'select'] as const) this.textarea.addEventListener(ev, () => this.updateStatus());
    this.textarea.addEventListener('keydown', (e) => this.onTextareaKey(e));
    window.addEventListener('keydown', this.onWindowKey, true);
    this.askInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.finishAsk(this.askInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.finishAsk(null);
      }
    });
  }

  get isOpen(): boolean {
    return this.req !== null;
  }

  private onWindowKey = (e: KeyboardEvent): void => {
    if (!this.req) return;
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
    }
  };

  private onTextareaKey(e: KeyboardEvent): void {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      this.insertAtCursor('  ');
    }
  }

  private insertAtCursor(text: string): void {
    const ta = this.textarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    ta.setRangeText(text, start, end, 'end');
    this.setDirty(true);
    this.updateStatus();
  }

  private setDirty(v: boolean): void {
    this.dirty = v;
    this.onDirtyChange(v);
    this.updateTitle();
  }

  private updateTitle(): void {
    const name = this.req?.untitled || !this.req?.name ? 'Untitled' : this.req.name;
    const suffix = this.req?.readOnly ? ' (read-only)' : this.dirty ? ' *' : '';
    this.titleEl.textContent = `${name}${suffix} - XZvac Notepad`;
  }

  private updateStatus(): void {
    const ta = this.textarea;
    const before = ta.value.slice(0, ta.selectionStart);
    const line = before.split('\n').length;
    const lastNl = before.lastIndexOf('\n');
    const col = before.length - lastNl;
    this.posEl.textContent = `Ln ${line}, Col ${col}`;
  }

  private updateDraft(): void {
    if (!this.req || this.req.readOnly) return;
    try {
      localStorage.setItem(draftKey(this.req.untitled ? '' : this.req.name), this.textarea.value);
    } catch {
      /* storage may be full; drafts are best-effort */
    }
  }

  private clearDraft(): void {
    if (!this.req) return;
    try {
      localStorage.removeItem(draftKey(this.req.untitled ? '' : this.req.name));
    } catch {
      /* ignore */
    }
  }

  open(req: EditRequest): Promise<EditResult> {
    this.req = req;
    this.saving = false;
    this.textarea.readOnly = req.readOnly;
    this.textarea.value = req.text;
    this.textarea.classList.toggle('consolas', false);
    this.encEl.textContent = req.bom ? 'UTF-8 BOM' : 'UTF-8';
    this.eolEl.textContent = req.eol === '\r\n' ? 'CRLF' : 'LF';
    this.modeEl.textContent = req.readOnly ? 'Read-only  Esc Close' : 'Ctrl+S Save   Esc Close';
    this.askEl.hidden = true;
    this.el.hidden = false;
    document.body.classList.add('dimmed');
    this.setDirty(false);
    this.updateTitle();
    this.updateStatus();

    if (this.autosave !== undefined) clearInterval(this.autosave);
    this.autosave = setInterval(() => {
      if (this.dirty) this.updateDraft();
    }, 4000);

    return new Promise<EditResult>((resolve) => {
      this.resolver = resolve;
      const key = draftKey(req.untitled ? '' : req.name);
      let draft: string | null = null;
      try {
        draft = localStorage.getItem(key);
      } catch {
        draft = null;
      }
      const begin = () => {
        this.textarea.focus();
        this.textarea.setSelectionRange(0, 0);
        this.updateStatus();
      };
      if (draft !== null && draft !== req.text && !req.readOnly) {
        void this.askChoice(`A saved draft of '${req.untitled ? 'Untitled' : req.name}' was found. What should I do with it?`, [
          ['Restore draft', 'restore', true],
          ['Discard draft', 'discard'],
        ]).then((choice) => {
          if (!this.req) return;
          if (choice === 'restore') {
            this.textarea.value = draft!;
            this.setDirty(draft !== req.text);
          } else if (choice === 'discard') {
            this.clearDraft();
          }
          begin();
        });
      } else begin();
    });
  }

  private finish(result: EditResult): void {
    if (this.autosave !== undefined) {
      clearInterval(this.autosave);
      this.autosave = undefined;
    }
    this.el.hidden = true;
    document.body.classList.remove('dimmed');
    this.req = null;
    this.onDirtyChange(false);
    const r = this.resolver;
    this.resolver = null;
    r?.(result);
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
    if (this.req && !this.askResolve) this.textarea.focus();
  }

  private async requestClose(): Promise<void> {
    if (!this.req || this.askResolve) return;
    if (this.req.readOnly || !this.dirty) {
      this.finish({ saved: false });
      return;
    }
    const choice = await this.askChoice('Save changes?', [
      ['Yes', 'yes', true],
      ['No', 'no'],
      ['Cancel', 'cancel'],
    ]);
    if (!this.req) return;
    if (choice === 'yes') {
      await this.save();
    } else if (choice === 'no') {
      this.clearDraft();
      this.finish({ saved: false });
    }
  }

  private async save(): Promise<void> {
    const req = this.req;
    if (!req || req.readOnly || this.saving) return;
    let name = req.untitled ? '' : req.name;
    if (req.untitled) {
      const answer = await this.askInputPrompt('Save as (name in the current folder):', 'notes.txt');
      if (!this.req) return;
      if (answer === null || !answer.trim()) return;
      name = answer.trim();
    }
    this.saving = true;
    const text = this.textarea.value;
    if (this.autosave !== undefined) {
      clearInterval(this.autosave);
      this.autosave = undefined;
    }
    // Leave the overlay immediately; core writes the blob and reports success or failure.
    this.finish({ saved: true, text, name });
  }
}
