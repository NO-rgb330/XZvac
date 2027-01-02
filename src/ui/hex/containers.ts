/** Firmware/archive Container Browser lazy Tools page. */
import type { ByteSource } from '../../hex/source';
import { containerEntryFileName, extractContainerEntry, listContainer, type ContainerEntry, type ContainerListing } from '../../hex/containers';

export interface ContainersHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  jumpTo(offset: number, length?: number): void;
  saveBinaryAs(name: string, blob: Blob): Promise<{ ok: boolean; path?: string; error?: string }>;
  saveBinaryBatch?(folderName: string, files: Array<{ name: string; blob: Blob }>): Promise<{ ok: boolean; path?: string; saved?: number; skipped?: number; error?: string }>;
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
    <button id="hx-cont-extract-all" class="hx-btn" type="button" disabled title="Recover every extractable entry into a folder in XZvac">Extract all</button>
    <button id="hx-cont-refs" class="hx-btn" type="button" disabled title="Extract the selected raw entry, find its printable strings and scan for pointer references">String refs</button>
    <button id="hx-cont-open" class="hx-btn" type="button" disabled>Open extracted</button>
    <span id="hx-cont-status" class="hx-meta hx-tools-status" role="status"></span>
  </div>
  <div id="hx-cont-summary" class="hx-info-grid"></div>
  <div id="hx-cont-notes" class="hx-info-notes"></div>
  <div id="hx-cont-refs-out" class="hx-an-list"></div>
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
  const extractAllBtn = q<HTMLButtonElement>('hx-cont-extract-all');
  const refsBtn = q<HTMLButtonElement>('hx-cont-refs');
  const refsOut = q('hx-cont-refs-out');
  const openBtn = q<HTMLButtonElement>('hx-cont-open');
  const refreshBtn = q<HTMLButtonElement>('hx-cont-refresh');
  let fileSource: ByteSource | undefined;
  let extracting = false;

  const setStatus = (text: string, err = false): void => {
    statusEl.textContent = text;
    statusEl.classList.toggle('err', err);
  };

  const updateButtons = (): void => {
    extractBtn.disabled = extracting || !selected || !selected.extractable || !listing;
    extractAllBtn.disabled = extracting || !listing || !listing.entries.some((e) => e.extractable);
    refsBtn.disabled = extracting || !selected || !selected.extractable || !listing;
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
  extractAllBtn.addEventListener('click', () => void (async () => {
    const l = listing;
    const src = fileSource;
    const f = host.getFile();
    if (!l || !src || !f || extracting) return;
    const maxMB = parseMaxMB(maxEl.value);
    if (maxMB === undefined) {
      setStatus('Max MB must be a whole number from 1 to 128.', true);
      return;
    }
    const entries = l.entries.filter((e) => e.extractable).slice(0, 500);
    if (!entries.length) {
      setStatus('This listing has no extractable entries.', true);
      return;
    }
    if (!host.saveBinaryBatch) {
      setStatus('Batch extraction is not available in this host.', true);
      return;
    }
    extracting = true;
    updateButtons();
    try {
      const files: Array<{ name: string; blob: Blob }> = [];
      let failed = 0;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]!;
        setStatus(`Extracting ${i + 1} / ${entries.length}: ${e.path}...`);
        try {
          const bytes = await extractContainerEntry(src, l, e, { maxBytes: maxMB * 1024 * 1024 });
          files.push({ name: containerEntryFileName(e), blob: new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }) });
        } catch {
          failed++;
        }
      }
      if (!files.length) {
        setStatus(`Extraction failed for all ${entries.length} entries.`, true);
        return;
      }
      const base = f.name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.[^.]+$/, '').slice(0, 40) || 'container';
      const res = await host.saveBinaryBatch(`recovered-${base}`, files);
      if (!res.ok) {
        setStatus(`Extracted ${files.length} entries, but could not save: ${res.error ?? 'write failed'}.`, true);
        return;
      }
      lastExtractedPath = res.path;
      const skipped = (res.skipped ?? 0) + failed;
      setStatus(`Recovered ${res.saved ?? files.length} extractable entr${(res.saved ?? files.length) === 1 ? 'y' : 'ies'} to ${res.path}${skipped ? ` (${skipped} skipped/failed)` : ''}.`);
    } catch (err) {
      setStatus(`Extract all failed: ${(err as Error)?.message ?? String(err)}`, true);
    } finally {
      extracting = false;
      updateButtons();
    }
  })());
  refsBtn.addEventListener('click', () => void (async () => {
    const l = listing;
    const e = selected;
    const src = fileSource;
    const f = host.getFile();
    if (!l || !e || !src || !f) return;
    refsOut.replaceChildren();
    setStatus(`Finding string references for ${e.path}...`);
    try {
      const bytes = await extractContainerEntry(src, l, e, { maxBytes: Math.min(1024 * 1024, Math.max(1, e.size)) });
      if (!bytes.length || e.offset + bytes.length > f.length || e.offset < 0) {
        setStatus('Extracted entry is not a raw file slice; it has no direct file-offset mapping for pointer references.', true);
        return;
      }
      const compareLen = Math.min(bytes.length, 64);
      const orig = await src.read(e.offset, e.offset + compareLen);
      let same = orig.length === compareLen;
      for (let i = 0; same && i < compareLen; i++) if (orig[i] !== bytes[i]) same = false;
      if (!same) {
        setStatus('Extracted entry differs from the file bytes at its offset (compressed or transformed); pointer references cannot be mapped.', true);
        return;
      }
      const { scanStrings } = await import('../../hex/strings');
      const { detectAddressMap } = await import('../../hex/address');
      const { findStringPointerXrefs } = await import('../../hex/disasm/analysis');
      const windowLen = Math.min(f.length, 8 * 1024 * 1024);
      if (e.offset >= windowLen) {
        setStatus('Selected entry is past the 8 MB string-reference scan window.', true);
        return;
      }
      const win = {
        length: windowLen,
        read: async (start: number, end: number) => f.source.read(Math.max(0, Math.min(start, windowLen)), Math.max(0, Math.min(end, windowLen))),
      };
      const strRes = await scanStrings(win, { minLength: 4, maxStrings: 2000 });
      const inEntry = strRes.strings
        .filter((st) => st.offset >= e.offset && st.offset + st.length <= e.offset + bytes.length)
        .slice(0, 80)
        .map((st) => ({ offset: st.offset, length: st.length, text: st.text }));
      if (!inEntry.length) {
        setStatus(`No printable strings of 4+ characters were found in ${e.path}.`, true);
        return;
      }
      const map = await detectAddressMap(win);
      if (!map) {
        setStatus('No address map for this file; set a manual base or open an ELF/PE/raw mapped image to resolve pointer references.', true);
        return;
      }
      const refs = await findStringPointerXrefs(win, map, inEntry, { stride: 4, max: 500 });
      if (!refs.hits.length) {
        setStatus(`Found ${inEntry.length} string(s) in ${e.path}, but no 4/8-byte pointer references at 4-byte alignment.`, true);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const hit of refs.hits.slice(0, 200)) {
        const btn = el('button', 'hx-an-row');
        btn.type = 'button';
        btn.textContent = `${hit.kind} at 0x${hit.fromOffset.toString(16).toUpperCase().padStart(8, '0')} -> "${hit.text.slice(0, 48)}" @ 0x${hit.stringOffset.toString(16).toUpperCase().padStart(8, '0')}`;
        btn.title = 'Jump to the pointer referencing this string';
        btn.addEventListener('click', () => host.jumpTo(hit.fromOffset, hit.kind.includes('8') ? 8 : 4));
        frag.append(btn);
      }
      refsOut.append(frag);
      setStatus(`Found ${refs.hits.length} pointer reference(s) to ${inEntry.length} string(s) in ${e.path}.`);
    } catch (err) {
      setStatus(`String reference scan failed: ${(err as Error)?.message ?? String(err)}`, true);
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
      refsOut.replaceChildren();
      listWrap.replaceChildren(el('p', 'hx-meta', 'Open a file and click Detect / list.'));
      updateButtons();
      setStatus('');
    },
    shutdown() {
      seq++;
    },
  };
}
