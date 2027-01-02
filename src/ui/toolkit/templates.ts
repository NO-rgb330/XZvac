/** Standalone structure Templates page for the Toolkit tab. */
import type { ByteSource } from '../../hex/source';
import { formatBytes } from '../../shell/format';
import { parseOffset } from '../../hex/offset';
import { formatOffset, offsetDigits } from '../../hex/view';
import {
  applyTemplate,
  parseTemplate,
  templateFieldSize,
  type StructureTemplate,
  type TemplateApplication,
} from '../../hex/templates';

export interface ToolkitTemplatesHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  getCursorOffset(): number;
}

export interface ToolkitTemplatesPage {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
  getTemplates(): StructureTemplate[];
}

const HTML = `
<div class="tk-tpl">
  <p class="hx-meta">Templates are strict JSON (no expressions or code). Version 1 uses name, endian and fields with name/type/length. Version 2 adds count, nested structs, bitfields, pointers with optional base, enum labels, string encodings and when conditions. Paste or load one, validate, then apply at the cursor or a chosen offset.</p>
  <textarea id="tk-tpl-json" class="hx-tools-text" rows="5" spellcheck="false" placeholder="Paste a template JSON here"></textarea>
  <input id="tk-tpl-file" type="file" accept=".json,application/json" hidden>
  <div class="hx-tools-row">
    <button id="tk-tpl-loadfile" class="hx-btn" type="button">Load file</button>
    <button id="tk-tpl-import" class="hx-btn hx-primary" type="button">Validate and add</button>
    <label class="hx-field" for="tk-tpl-offset">Apply at offset</label>
    <input id="tk-tpl-offset" class="hx-goto hx-edit-small" type="text" placeholder="cursor" spellcheck="false" autocomplete="off">
  </div>
  <div id="tk-tpl-list" class="hx-tpl-list"></div>
  <div id="tk-tpl-out" class="hx-tpl-out"></div>
  <div id="tk-tpl-status" class="hx-meta hx-tools-status" role="status"></div>
</div>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function createToolkitTemplates(host: ToolkitTemplatesHost): ToolkitTemplatesPage {
  let templates: StructureTemplate[] = [];
  let lastApplied: TemplateApplication | undefined;
  host.root.innerHTML = HTML;
  const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
  const jsonEl = q<HTMLTextAreaElement>('tk-tpl-json');
  const fileEl = q<HTMLInputElement>('tk-tpl-file');
  const offsetEl = q<HTMLInputElement>('tk-tpl-offset');
  const listEl = q('tk-tpl-list');
  const outEl = q('tk-tpl-out');
  const statusEl = q('tk-tpl-status');

  const setStatus = (text: string, err = false): void => {
    statusEl.textContent = text;
    statusEl.classList.toggle('err', err);
  };

  const renderOutput = (app: TemplateApplication): void => {
    outEl.replaceChildren();
    const head = el('div', 'hx-tools-sec', `${app.template} at 0x${app.offset.toString(16).toUpperCase()} - ${app.endian}${app.truncated ? ' - truncated' : ''}`);
    outEl.append(head);
    const table = el('table', 'hx-tpl-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const label of ['Field', 'Type', 'Offset', 'Size', 'Value']) hr.append(el('th', undefined, label));
    thead.append(hr);
    const tbody = el('tbody');
    for (const field of app.fields) {
      const tr = el('tr');
      for (const text of [field.name, field.type, `0x${field.offset.toString(16).toUpperCase()}`, String(field.size), field.display]) {
        tr.append(el('td', undefined, text));
      }
      if (field.hex) tr.title = `Raw bytes: ${field.hex}`;
      tbody.append(tr);
    }
    table.append(thead, tbody);
    outEl.append(table);
  };

  const renderList = (): void => {
    listEl.replaceChildren();
    if (!templates.length) {
      listEl.append(el('div', 'hx-meta', 'No templates yet. Paste JSON above and Validate and add.'));
      return;
    }
    templates.forEach((tpl, index) => {
      const size = tpl.fields.reduce((n, f) => n + templateFieldSize(f), 0);
      const row = el('div', 'hx-tpl-row');
      const info = el('div', 'hx-tpl-info');
      const name = el('strong', undefined, tpl.name);
      const meta = el('span', 'hx-meta', ` ${tpl.fields.length} field${tpl.fields.length === 1 ? '' : 's'} - ${formatBytes(size)} - ${tpl.endian}`);
      info.append(name, meta);
      const apply = el('button', 'hx-btn', 'Apply');
      apply.type = 'button';
      apply.dataset.tpl = String(index);
      apply.dataset.act = 'apply';
      const remove = el('button', 'hx-btn', 'Remove');
      remove.type = 'button';
      remove.dataset.tpl = String(index);
      remove.dataset.act = 'delete';
      row.append(info, apply, remove);
      listEl.append(row);
    });
    if (lastApplied) renderOutput(lastApplied);
  };

  const importTemplate = (): void => {
    const raw = jsonEl.value;
    if (!raw.trim()) {
      setStatus('Paste a template JSON or load a file first.', true);
      return;
    }
    if (raw.length > 256 * 1024) {
      setStatus('The template JSON is too large (limit 256 KB).', true);
      return;
    }
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      setStatus(`Template not added: invalid JSON (${(e as Error)?.message ?? 'parse error'}).`, true);
      return;
    }
    const parsed = parseTemplate(obj);
    if (!parsed.ok) {
      setStatus(`Template not added: ${parsed.error}`, true);
      return;
    }
    if (templates.length >= 100) {
      setStatus('Template limit reached (100). Remove one first.', true);
      return;
    }
    const tpl = parsed.template;
    const size = tpl.fields.reduce((n, f) => n + templateFieldSize(f), 0);
    const existing = templates.findIndex((t) => t.name === tpl.name);
    if (existing >= 0) templates.splice(existing, 1, tpl);
    else templates.push(tpl);
    renderList();
    setStatus(`${existing >= 0 ? 'Updated' : 'Added'} template "${tpl.name}" (${tpl.fields.length} field${tpl.fields.length === 1 ? '' : 's'}, ${formatBytes(size)}, ${tpl.endian}).`);
  };

  const applyAt = async (tpl: StructureTemplate): Promise<void> => {
    const f = host.getFile();
    if (!f) {
      setStatus('Open a file first.', true);
      return;
    }
    const rawOffset = offsetEl.value.trim();
    let offset = host.getCursorOffset();
    if (rawOffset) {
      const parsed = parseOffset(rawOffset, { length: f.length, current: host.getCursorOffset() });
      if (parsed === undefined) {
        setStatus(`'${rawOffset}' is not an offset.`, true);
        return;
      }
      offset = parsed;
    }
    if (f.length <= 0) {
      setStatus('This file is empty.', true);
      return;
    }
    if (offset < 0 || offset > f.length) {
      setStatus('The offset is outside the file.', true);
      return;
    }
    const size = tpl.fields.reduce((n, field) => n + templateFieldSize(field), 0);
    try {
      const end = Math.min(f.length, offset + size);
      const bytes = await f.source.read(offset, end);
      const app = applyTemplate(bytes, tpl, offset);
      lastApplied = app;
      renderOutput(app);
      const truncated = app.truncated ? ' Some fields run past the end of the file and show an em dash.' : '';
      setStatus(`Applied "${tpl.name}" at 0x${formatOffset(offset, offsetDigits(f.length))} (${formatBytes(app.size)} declared).${truncated}`);
    } catch (e) {
      setStatus((e as Error)?.message ?? String(e), true);
    }
  };

  q('tk-tpl-loadfile').addEventListener('click', () => fileEl.click());
  fileEl.addEventListener('change', () => {
    const file = fileEl.files?.[0];
    fileEl.value = '';
    if (!file) return;
    if (file.size > 256 * 1024) {
      setStatus('The template file is too large (limit 256 KB).', true);
      return;
    }
    void file.text().then((text) => {
      jsonEl.value = text;
      setStatus(`Loaded ${file.name}. Click Validate and add.`);
    });
  });
  q('tk-tpl-import').addEventListener('click', importTemplate);
  listEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
    if (!btn) return;
    const index = Number(btn.dataset.tpl);
    const tpl = templates[index];
    if (!tpl) return;
    if (btn.dataset.act === 'apply') {
      void applyAt(tpl);
      return;
    }
    templates.splice(index, 1);
    if (lastApplied?.template === tpl.name) lastApplied = undefined;
    renderList();
    setStatus(`Removed template "${tpl.name}".`);
  });
  listEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
      if (btn) {
        e.preventDefault();
        btn.click();
      }
    }
  });
  return {
    onShow() {
      renderList();
    },
    onFileChanged() {
      lastApplied = undefined;
      outEl.replaceChildren();
      setStatus('');
      renderList();
    },
    shutdown() {
      templates = [];
    },
    getTemplates() {
      return templates.map((t) => ({ ...t, fields: t.fields.map((f) => ({ ...f })) }));
    },
  };
}
