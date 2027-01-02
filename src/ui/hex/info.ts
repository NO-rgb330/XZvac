/** Binary Structure Inspector (Info) lazy Tools page. */
import type { ByteSource } from '../../hex/source';
import { inspectBinary, type BinaryReport } from '../../hex/formats';

export interface InfoHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  jumpTo(offset: number, length?: number): void;
  /** Optional cross-link: open the offset in the Disassembly view (Toolkit tab). */
  showDisasm?(offset: number): void;
}

export interface HexInfo {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
}

const HTML = `
<div class="hx-info">
  <div class="hx-tools-row">
    <button id="hx-info-refresh" class="hx-btn hx-primary" type="button">Inspect structure</button>
    <button id="hx-info-export" class="hx-btn" type="button" disabled>Export JSON</button>
    <span id="hx-info-status" class="hx-meta hx-tools-status" role="status"></span>
  </div>
  <div id="hx-info-body" class="hx-info-body">
    <p class="hx-meta">Parses ELF, PE/.NET, Mach-O, WebAssembly, Java class, DEX, Flattened Device Tree, MBR/GPT partition tables and Intel HEX / Motorola S-record files. Archives and firmware containers are on the Containers page.</p>
  </div>
</div>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function createInfo(host: InfoHost): HexInfo {
  let report: BinaryReport | undefined;
  let seq = 0;
  host.root.innerHTML = HTML;
  const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
  const body = q('hx-info-body');
  const status = q('hx-info-status');
  const exportBtn = q<HTMLButtonElement>('hx-info-export');
  const refreshBtn = q<HTMLButtonElement>('hx-info-refresh');

  const setStatus = (text: string, err = false): void => {
    status.textContent = text;
    status.classList.toggle('err', err);
  };

  const render = (): void => {
    body.replaceChildren();
    const r = report;
    if (!r) {
      body.append(el('p', 'hx-meta', 'No structured format detected in this file.'));
      return;
    }
    const head = el('div', 'hx-info-head');
    head.append(el('strong', 'hx-info-title', r.title), el('span', 'hx-meta', r.format));
    body.append(head);

    if (r.summary.length) {
      const grid = el('div', 'hx-info-grid');
      for (const f of r.summary) {
        const row = el('div', 'hx-info-field');
        const k = el('span', 'hx-info-k', f.name);
        const v = el('span', 'hx-info-v', f.value);
        if (f.offset !== undefined) {
          v.classList.add('hx-info-jump');
          v.title = 'Jump to offset';
          v.addEventListener('click', () => host.jumpTo(f.offset!, f.length));
        }
        row.append(k, v);
        grid.append(row);
      }
      body.append(grid);
    }
    if (r.hints?.length) {
      const hints = el('div', 'hx-info-hints');
      hints.append(el('strong', undefined, 'Heuristics / hints'));
      const ul = el('ul');
      for (const h of r.hints) ul.append(el('li', undefined, h));
      hints.append(ul);
      body.append(hints);
    }
    if (r.notes.length) {
      const notes = el('div', 'hx-info-notes');
      for (const n of r.notes) notes.append(el('div', 'hx-meta', n));
      body.append(notes);
    }
    if (r.sections.length) {
      const sec = el('section', 'hx-info-section');
      sec.append(el('div', 'hx-tools-sec', `Sections / regions (${r.sections.length})`));
      const list = el('div', 'hx-info-sections');
      for (const s of r.sections.slice(0, 1000)) {
        const btn = el('button', 'hx-info-row');
        btn.type = 'button';
        btn.textContent = `${s.name}  [${s.kind}]  offset 0x${s.offset.toString(16).toUpperCase()}  size ${s.size}${s.address !== undefined ? `  addr 0x${s.address.toString(16).toUpperCase()}` : ''}${s.details ? `  ${s.details}` : ''}`;
        btn.title = 'Select this region in the grid';
        btn.addEventListener('click', () => host.jumpTo(s.offset, s.size));
        list.append(btn);
      }
      sec.append(list);
      body.append(sec);
    }
    if (r.entries?.length) {
      const sec = el('section', 'hx-info-section');
      sec.append(el('div', 'hx-tools-sec', `Tree entries (${r.entries.length})`));
      const list = el('div', 'hx-info-sections');
      for (const e of r.entries.slice(0, 1200)) {
        const btn = el('button', 'hx-info-row');
        btn.type = 'button';
        btn.style.paddingLeft = `${6 + (e.depth ?? 0) * 14}px`;
        btn.textContent = `${e.path}${e.kind === 'property' ? ` = ${e.details ?? ''}` : ''}${e.kind === 'property' ? ` (${e.size} B)` : ''}`;
        btn.title = `Offset 0x${e.offset.toString(16).toUpperCase()}`;
        btn.addEventListener('click', () => host.jumpTo(e.offset, Math.max(1, e.size)));
        list.append(btn);
      }
      sec.append(list);
      body.append(sec);
    }
    for (const t of r.tables) {
      if (!t.rows.length) continue;
      const sec = el('section', 'hx-info-section');
      sec.append(el('div', 'hx-tools-sec', `${t.title}${t.note ? ` - ${t.note}` : ''}`));
      const wrap = el('div', 'hx-info-table-wrap');
      const table = el('table', 'hx-info-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const c of t.columns) hr.append(el('th', undefined, c));
      thead.append(hr);
      const tbody = el('tbody');
      const limit = Math.min(t.rows.length, 800);
      for (let i = 0; i < limit; i++) {
        const row = t.rows[i]!;
        const tr = el('tr');
        const symbolTable = /^(?:Symbols|Exports|Imports)\b/i.test(t.title);
        if (row.offset !== undefined) {
          tr.classList.add('hx-info-jump');
          tr.title = symbolTable && host.showDisasm
            ? `Jump to 0x${row.offset.toString(16).toUpperCase()} in Disassembly`
            : 'Jump to offset 0x' + row.offset.toString(16).toUpperCase();
          tr.addEventListener('click', () => {
            if (symbolTable && host.showDisasm) host.showDisasm(row.offset!);
            else host.jumpTo(row.offset!, row.length);
          });
        }
        for (const cell of row.cells) tr.append(el('td', undefined, cell));
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      sec.append(wrap);
      if (t.rows.length > limit) sec.append(el('div', 'hx-meta', `Showing first ${limit} of ${t.rows.length} rows; export JSON for all rows.`));
      body.append(sec);
    }
  };

  const load = async (): Promise<void> => {
    const my = ++seq;
    const f = host.getFile();
    report = undefined;
    exportBtn.disabled = true;
    if (!f) {
      body.replaceChildren(el('p', 'hx-meta', 'Open a file first.'));
      setStatus('');
      return;
    }
    if (f.length === 0) {
      body.replaceChildren(el('p', 'hx-meta', 'This file is empty (0 bytes).'));
      setStatus('');
      return;
    }
    setStatus('Inspecting binary structure...');
    const start = performance.now();
    try {
      const res = await inspectBinary(f.source);
      if (my !== seq) return;
      report = res;
      if (!res) {
        body.replaceChildren(el('p', 'hx-meta', `${f.name}: no ELF, PE, Mach-O, WASM, Java class, DEX, FDT, partition table or HEX/SREC format was recognised.`));
        setStatus('No structured format recognised.');
        return;
      }
      exportBtn.disabled = false;
      render();
      setStatus(`${res.title}: ${res.sections.length} section(s), ${res.tables.reduce((n, t) => n + t.rows.length, 0)} row(s) in ${(performance.now() - start).toFixed(1)} ms.`);
    } catch (e) {
      if (my !== seq) return;
      body.replaceChildren(el('p', 'hx-meta', `Structure inspection failed: ${(e as Error)?.message ?? String(e)}`));
      setStatus('Inspection failed.', true);
    }
  };

  refreshBtn.addEventListener('click', () => void load());
  exportBtn.addEventListener('click', () => {
    const r = report;
    const f = host.getFile();
    if (!r || !f) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2) + '\n'], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${f.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_') || 'file'}.structure.json`;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${a.download}.`);
  });

  return {
    onShow() {
      void load();
    },
    onFileChanged() {
      seq++;
      report = undefined;
      exportBtn.disabled = true;
      body.replaceChildren(el('p', 'hx-meta', 'Open a file and click Inspect structure.'));
      setStatus('');
    },
    shutdown() {
      seq++;
    },
  };
}
