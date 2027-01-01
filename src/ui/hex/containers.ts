/** Firmware/archive Container Browser lazy Tools page. */
import type { ByteSource } from '../../hex/source';
import { containerEntryFileName, extractContainerEntry, listContainer, type ContainerEntry, type ContainerListing } from '../../hex/containers';

export interface ContainersHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  jumpTo(offset: number, length?: number): void;
  saveBinaryAs(name: string, blob: Blob): Promise<{ ok: boolean; path?: string; error?: string }>;
  openPath?(path: string): Promise<void>;
}

export interface HexContainers {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
}

const HTML = `
<div class="hx-cont">
  <div class="hx-tools-row">
    <button id="hx-cont-refresh" class="hx-btn hx-primary" type="button">Detect / list</button>
    <input id="hx-cont-filter" class="hx-goto" type="search" placeholder="Filter entries..." spellcheck="false" autocomplete="off" aria-label="Filter container entries">
    <label class="hx-field" for="hx-cont-max">Max MB</label>
    <input id="hx-cont-max" class="hx-goto hx-edit-small" type="text" value="16" spellcheck="false" autocomplete="off">
    <label class="hx-field" for="hx-cont-name">Save as</label>
    <input id="hx-cont-name" class="hx-goto hx-edit-small" type="text" placeholder="extracted file name" spellcheck="false" autocomplete="off">
    <button id="hx-cont-extract" class="hx-btn hx-primary" type="button" disabled>Extract selected</button>
    <button id="hx-cont-open" class="hx-btn" type="button" disabled>Open extracted</button>
    <span id="hx-cont-status" class="hx-meta hx-tools-status" role="status"></span>
  </div>
  <div id="hx-cont-summary" class="hx-info-grid"></div>
  <div id="hx-cont-notes" class="hx-info-notes"></div>
  <div id="hx-cont-list-wrap" class="hx-cont-list-wrap">
    <p class="hx-meta">Reads archives, firmware images, device trees, partition tables, Intel HEX/S-record and flash filesystem headers. Extraction is bounded and saves a new file in XZvac; nothing is mounted or executed.</p>
  </div>
</div>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function parseMaxMB(raw: string): number | undefined {
  const v = Number(raw.trim());
  return Number.isFinite(v) && v >= 1 && v <= 128 ? Math.floor(v) : undefined;
}

export function createContainers(host: ContainersHost): HexContainers {
  let seq = 0;
  let listing: ContainerListing | undefined;
  let selected: ContainerEntry | undefined;
  let lastExtractedPath: string | undefined;
  host.root.innerHTML = HTML;
  const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
  const summaryEl = q('hx-cont-summary');
  const notesEl = q('hx-cont-notes');
  const listWrap = q('hx-cont-list-wrap');
  const statusEl = q('hx-cont-status');
  const filterEl = q<HTMLInputElement>('hx-cont-filter');
  const maxEl = q<HTMLInputElement>('hx-cont-max');
  const nameEl = q<HTMLInputElement>('hx-cont-name');
  const extractBtn = q<HTMLButtonElement>('hx-cont-extract');
  const openBtn = q<HTMLButtonElement>('hx-cont-open');
  const refreshBtn = q<HTMLButtonElement>('hx-cont-refresh');
  let fileSource: ByteSource | undefined;

  const setStatus = (text: string, err = false): void => {
    statusEl.textContent = text;
    statusEl.classList.toggle('err', err);
  };

  const updateButtons = (): void => {
    extractBtn.disabled = !selected || !selected.extractable || !listing;
    openBtn.disabled = !lastExtractedPath;
  };

  const renderList = (): void => {
    listWrap.replaceChildren();
    const l = listing;
    if (!l) {
      listWrap.append(el('p', 'hx-meta', 'No recognised container, archive, firmware image or partition table in this file.'));
      return;
    }
    if (!l.entries.length) {
      listWrap.append(el('p', 'hx-meta', `${l.label} recognised, but it lists no entries.`));
      return;
    }
    const filter = filterEl.value.trim().toLowerCase();
    const visible = filter ? l.entries.filter((e) => e.path.toLowerCase().includes(filter) || (e.details ?? '').toLowerCase().includes(filter)) : l.entries;
    const info = el('div', 'hx-meta', `${visible.length} of ${l.entries.length} entr${l.entries.length === 1 ? 'y' : 'ies'}${l.truncated ? ' (listing truncated)' : ''}`);
    const table = el('table', 'hx-info-table hx-cont-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const c of ['', 'Path', 'Kind', 'Size', 'Offset', 'Details', 'Jump']) hr.append(el('th', undefined, c));
    thead.append(hr);
    const tbody = el('tbody');
    const limit = 2000;
    for (const e of visible.slice(0, limit)) {
      const tr = el('tr');
      tr.classList.add('hx-cont-row');
      if (selected === e) tr.classList.add('selected');
      const radio = el('td');
      const r = el('input');
      r.type = 'radio';
      r.name = 'hx-cont-sel';
      r.checked = selected === e;
      r.addEventListener('change', () => {
        selected = e;
        nameEl.value = containerEntryFileName(e);
        lastExtractedPath = undefined;
        updateButtons();
        renderList();
      });
      radio.append(r);
      tr.append(radio);
      const path = el('td', 'hx-cont-path');
      path.style.paddingLeft = `${6 + (e.depth ?? 0) * 14}px`;
      path.textContent = e.path;
      tr.append(path, el('td', undefined, e.kind), el('td', undefined, e.size.toLocaleString('en-US')), el('td', undefined, '0x' + e.offset.toString(16).toUpperCase()), el('td', undefined, e.details ?? ''));
      if (e.offset > 0) {
        tr.classList.add('hx-info-jump');
        tr.title = 'Click the radio to select; use Jump below for offsets';
      }
      const jumpBtn = el('button', 'hx-mini', 'Jump');
      jumpBtn.type = 'button';
      jumpBtn.title = `Jump to file offset 0x${e.offset.toString(16).toUpperCase()}`;
      jumpBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        host.jumpTo(e.offset, Math.max(1, Math.min(e.size, 4096)));
      });
      tr.append(jumpBtn);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    listWrap.append(info, table);
    if (visible.length > limit) listWrap.append(el('div', 'hx-meta', `Showing the first ${limit} filtered rows.`));
  };

  const render = (): void => {
    summaryEl.replaceChildren();
    notesEl.replaceChildren();
    const l = listing;
    if (l) {
      for (const f of l.summary) {
        const row = el('div', 'hx-info-field');
        row.append(el('span', 'hx-info-k', f.name), el('span', 'hx-info-v', f.value));
        summaryEl.append(row);
      }
      for (const n of l.notes) notesEl.append(el('div', 'hx-meta', n));
    }
    renderList();
    updateButtons();
  };

  const load = async (): Promise<void> => {
    const my = ++seq;
    listing = undefined;
    selected = undefined;
    lastExtractedPath = undefined;
    fileSource = undefined;
    const f = host.getFile();
    if (!f || f.length === 0) {
      render();
      setStatus(f ? 'The file is empty.' : 'Open a file first.');
      return;
    }
    fileSource = f.source;
    setStatus('Detecting container...');
    try {
      const res = await listContainer(f.source);
      if (my !== seq) return;
      listing = res;
      render();
      setStatus(res ? `${res.label}: ${res.entries.length} entr${res.entries.length === 1 ? 'y' : 'ies'}.` : 'No container or firmware format recognised.');
    } catch (e) {
      if (my !== seq) return;
      setStatus(`Container detection failed: ${(e as Error)?.message ?? String(e)}`, true);
    }
  };

  refreshBtn.addEventListener('click', () => void load());
  filterEl.addEventListener('input', () => renderList());
  extractBtn.addEventListener('click', () => void (async () => {
    const l = listing;
    const e = selected;
    if (!l || !e || !fileSource) return;
    const maxMB = parseMaxMB(maxEl.value);
    if (maxMB === undefined) {
      setStatus('Max MB must be a whole number from 1 to 128.', true);
      return;
    }
    let name = nameEl.value.trim();
    if (!name) name = containerEntryFileName(e);
    name = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
    if (!name) {
      setStatus('Type a name to save the extracted file as.', true);
      return;
    }
    extractBtn.disabled = true;
    setStatus(`Extracting ${e.path}...`);
    try {
      const bytes = await extractContainerEntry(fileSource, l, e, { maxBytes: maxMB * 1024 * 1024 });
      const res = await host.saveBinaryAs(name, new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }));
      if (!res.ok || !res.path) {
        setStatus(`Extracted ${bytes.length.toLocaleString('en-US')} bytes, but could not save '${name}': ${res.error ?? 'save failed'}. Change Save as and try again.`, true);
        return;
      }
      lastExtractedPath = res.path;
      nameEl.value = name;
      updateButtons();
      setStatus(`Extracted ${bytes.length.toLocaleString('en-US')} bytes from ${e.path} to ${res.path}.`);
    } catch (err) {
      setStatus(`Extraction failed: ${(err as Error)?.message ?? String(err)}`, true);
    } finally {
      extractBtn.disabled = !selected || !selected.extractable || !listing;
    }
  })());
  openBtn.addEventListener('click', () => {
    const p = lastExtractedPath;
    if (!p) return;
    if (host.openPath) void host.openPath(p);
    else setStatus(`Saved to ${p}; open it from the Hex tab file picker.`);
  });

  return {
    onShow() {
      void load();
    },
    onFileChanged() {
      seq++;
      listing = undefined;
      selected = undefined;
      lastExtractedPath = undefined;
      fileSource = undefined;
      summaryEl.replaceChildren();
      notesEl.replaceChildren();
      listWrap.replaceChildren(el('p', 'hx-meta', 'Open a file and click Detect / list.'));
      updateButtons();
      setStatus('');
    },
    shutdown() {
      seq++;
    },
  };
}
