/**
 * Lazy Analyze page for the Tools panel: histogram + digraph of the selection,
 * pointer finder, checksum finder, gzip-region decompressor, SquashFS listing,
 * split view and the editable custom signature file.
 */
import type { AddressMap } from '../../hex/address';
import type { ByteSource } from '../../hex/source';
import { parseMagnitude, parseOffset } from '../../hex/offset';
import { byteClass, formatOffset, hexByte, offsetDigits } from '../../hex/view';
import { byteHistogram, checksumValues, digraphCounts, findPointers, topDigraphs, valueBytes } from '../../hex/analysis';
import { findStringPointerXrefs } from '../../hex/disasm/analysis';
import { scanStrings } from '../../hex/strings';
import { decompressGzipLimited } from '../../hex/decompress';
import { listSquashFs, type SquashEntry } from '../../hex/squashfs';
import { formatHexdump } from '../../hex/terminal';
import { CUSTOM_SIGNATURES_FILE, CUSTOM_SIGNATURE_TEMPLATE, parseCustomSignatureText } from '../../hex/signatures/custom';

export interface AnalyzeHost {
  root: HTMLElement;
  getFile(): { name: string; length: number; source: ByteSource } | undefined;
  getSelection(): { start: number; end: number } | undefined;
  getCursorOffset(): number;
  getAddressMap(): AddressMap | undefined;
  jumpTo(offset: number, length?: number): void;
  saveBinaryAs(name: string, blob: Blob): Promise<{ ok: boolean; path?: string; error?: string }>;
  openPath(path: string): Promise<void>;
  readTextFile(name: string): Promise<string | undefined>;
  writeTextFile(name: string, text: string): Promise<{ ok: boolean; error?: string }>;
}

export interface HexAnalyze {
  onShow(): void;
  onFileChanged(): void;
  shutdown(): void;
}

const HIST_BYTES = 1024 * 1024;
const MAX_CHECK_RANGE = 8 * 1024 * 1024;
const MAX_GZIP_COMPRESSED = 64 * 1024 * 1024;
const MAX_POINTER_ROWS = 1000;

const HTML = `
<div class="hx-an">
  <div class="hx-tools-row">
    <button id="hx-an-refresh" class="hx-btn" type="button">Refresh selection</button>
    <span id="hx-an-sel" class="hx-meta"></span>
  </div>
  <div class="hx-an-grid">
    <section class="hx-an-box">
      <div class="hx-tools-sec">Histogram</div>
      <canvas id="hx-an-hist" class="hx-an-canvas" width="512" height="160" aria-label="Byte value histogram"></canvas>
      <div id="hx-an-hist-info" class="hx-meta"></div>
    </section>
    <section class="hx-an-box">
      <div class="hx-tools-sec">Byte pairs (digraph)</div>
      <canvas id="hx-an-digraph" class="hx-an-canvas hx-an-square" width="256" height="256" aria-label="Byte pair plot"></canvas>
      <div id="hx-an-digraph-info" class="hx-meta"></div>
    </section>
  </div>
  <section class="hx-an-box">
    <div class="hx-tools-sec">Pointer finder</div>
    <div class="hx-tools-row">
      <label class="hx-check"><input id="hx-an-ptr-aligned" type="checkbox" checked> aligned only</label>
      <label class="hx-field" for="hx-an-ptr-width">Width</label>
      <select id="hx-an-ptr-width" class="hx-select" aria-label="Pointer width"><option value="4">4 bytes</option><option value="8">8 bytes</option></select>
      <button id="hx-an-ptr-run" class="hx-btn hx-primary" type="button">Find pointers</button>
      <button id="hx-an-str-refs-run" class="hx-btn" type="button" title="Scan for pointer words that reference mapped strings">Find string refs</button>
      <button id="hx-an-ptr-cancel" class="hx-btn" type="button" hidden>Cancel</button>
      <span id="hx-an-ptr-status" class="hx-meta" role="status"></span>
    </div>
    <div id="hx-an-ptr-map" class="hx-meta"></div>
    <div id="hx-an-ptr-list" class="hx-an-list"></div>
  </section>
  <section class="hx-an-box">
    <div class="hx-tools-sec">Checksum finder</div>
    <div class="hx-tools-row">
      <label class="hx-field" for="hx-an-chk-start">Start</label>
      <input id="hx-an-chk-start" class="hx-goto hx-edit-small" type="text" spellcheck="false" autocomplete="off">
      <label class="hx-field" for="hx-an-chk-len">Length</label>
      <input id="hx-an-chk-len" class="hx-goto hx-edit-small" type="text" spellcheck="false" autocomplete="off">
      <label class="hx-field" for="hx-an-chk-target">Target hex</label>
      <input id="hx-an-chk-target" class="hx-goto" type="text" placeholder="e.g. 1A 2B 3C 4D" spellcheck="false" autocomplete="off">
      <button id="hx-an-chk-run" class="hx-btn hx-primary" type="button">Compute</button>
    </div>
    <div id="hx-an-chk-status" class="hx-meta" role="status"></div>
    <div id="hx-an-chk-list" class="hx-an-list"></div>
  </section>
  <section class="hx-an-box">
    <div class="hx-tools-sec">Gzip section</div>
    <div class="hx-tools-row">
      <button id="hx-an-gz-run" class="hx-btn hx-primary" type="button">Decompress selection</button>
      <label class="hx-field" for="hx-an-gz-max">Max MB</label>
      <input id="hx-an-gz-max" class="hx-goto hx-edit-small" type="text" value="16" spellcheck="false" autocomplete="off">
      <span id="hx-an-gz-status" class="hx-meta" role="status"></span>
    </div>
  </section>
  <section class="hx-an-box">
    <div class="hx-tools-sec">SquashFS listing</div>
    <div class="hx-tools-row">
      <button id="hx-an-sq-run" class="hx-btn hx-primary" type="button">List SquashFS</button>
      <span id="hx-an-sq-status" class="hx-meta" role="status"></span>
    </div>
    <div id="hx-an-sq-list" class="hx-an-list"></div>
  </section>
  <section class="hx-an-box">
    <div class="hx-tools-sec">Split view</div>
    <div class="hx-tools-row">
      <label class="hx-field" for="hx-an-split-a">Offset A</label>
      <input id="hx-an-split-a" class="hx-goto hx-edit-small" type="text" spellcheck="false" autocomplete="off">
      <label class="hx-field" for="hx-an-split-b">Offset B</label>
      <input id="hx-an-split-b" class="hx-goto hx-edit-small" type="text" spellcheck="false" autocomplete="off">
      <label class="hx-field" for="hx-an-split-len">Bytes</label>
      <input id="hx-an-split-len" class="hx-goto hx-edit-small" type="text" value="128" spellcheck="false" autocomplete="off">
      <button id="hx-an-split-run" class="hx-btn" type="button">Update</button>
    </div>
    <div class="hx-an-split">
      <pre id="hx-an-split-a-out" class="hx-an-pre" aria-label="Split view A"></pre>
      <pre id="hx-an-split-b-out" class="hx-an-pre" aria-label="Split view B"></pre>
    </div>
    <div id="hx-an-split-status" class="hx-meta" role="status"></div>
  </section>
  <section class="hx-an-box">
    <div class="hx-tools-sec">Custom signature file (C:\\home\\user\\${CUSTOM_SIGNATURES_FILE})</div>
    <p class="hx-meta">Strict JSON: format "xzvac-hex-signatures", version 1 or 2. v1: name, magic hex, optional magicOffset, headerBytes, confidence, minFileSize, maxFileSize. v2 adds ??/nibble wildcards, mask (byte bitmask, ANDed into magic), alignment (1-4096), additional [{offset, magic}], values [{offset, size 1/2/4/8, endian, value}], strings [{offset, text, encoding}], and checksum {type: crc32/adler32/fnv1a32/sum8/sum16le/sum16be, offset, length, valueOffset, size, endian}. No expressions or code. The Findings scanner and scan command read this file.</p>
    <textarea id="hx-an-sig-json" class="hx-tools-text" rows="8" spellcheck="false"></textarea>
    <div class="hx-tools-row">
      <button id="hx-an-sig-save" class="hx-btn hx-primary" type="button">Validate and save</button>
      <button id="hx-an-sig-clear" class="hx-btn" type="button">Reset template</button>
      <span id="hx-an-sig-status" class="hx-meta" role="status"></span>
    </div>
  </section>
</div>`;

const CLASS_COLOURS: Record<string, [number, number, number]> = {
  zero: [110, 110, 110],
  erased: [180, 180, 180],
  print: [97, 175, 239],
  space: [126, 198, 153],
  control: [224, 108, 117],
  high: [198, 120, 221],
};

function hexSpaced(hex: string): string {
  return (hex.match(/../g) ?? []).join(' ').toUpperCase();
}

class Analyze implements HexAnalyze {
  private readonly selEl: HTMLElement;
  private readonly histCanvas: HTMLCanvasElement;
  private readonly digraphCanvas: HTMLCanvasElement;
  private readonly histInfo: HTMLElement;
  private readonly digraphInfo: HTMLElement;
  private readonly ptrAligned: HTMLInputElement;
  private readonly ptrWidth: HTMLSelectElement;
  private readonly ptrStatus: HTMLElement;
  private readonly ptrMapEl: HTMLElement;
  private readonly ptrList: HTMLElement;
  private readonly ptrCancel: HTMLButtonElement;
  private readonly chkStart: HTMLInputElement;
  private readonly chkLen: HTMLInputElement;
  private readonly chkTarget: HTMLInputElement;
  private readonly chkStatus: HTMLElement;
  private readonly chkList: HTMLElement;
  private readonly gzMax: HTMLInputElement;
  private readonly gzStatus: HTMLElement;
  private readonly sqStatus: HTMLElement;
  private readonly sqList: HTMLElement;
  private readonly splitA: HTMLInputElement;
  private readonly splitB: HTMLInputElement;
  private readonly splitLen: HTMLInputElement;
  private readonly splitAOut: HTMLElement;
  private readonly splitBOut: HTMLElement;
  private readonly splitStatus: HTMLElement;
  private readonly sigJson: HTMLTextAreaElement;
  private readonly sigStatus: HTMLElement;

  private ptrAbort: AbortController | undefined;
  private analyzedRange: { start: number; end: number } | undefined;
  private sigLoaded = false;
  private splitSet = false;

  constructor(private readonly host: AnalyzeHost) {
    host.root.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => host.root.querySelector('#' + id) as T;
    this.selEl = q('hx-an-sel');
    this.histCanvas = q<HTMLCanvasElement>('hx-an-hist');
    this.digraphCanvas = q<HTMLCanvasElement>('hx-an-digraph');
    this.histInfo = q('hx-an-hist-info');
    this.digraphInfo = q('hx-an-digraph-info');
    this.ptrAligned = q<HTMLInputElement>('hx-an-ptr-aligned');
    this.ptrWidth = q<HTMLSelectElement>('hx-an-ptr-width');
    this.ptrStatus = q('hx-an-ptr-status');
    this.ptrMapEl = q('hx-an-ptr-map');
    this.ptrList = q('hx-an-ptr-list');
    this.ptrCancel = q<HTMLButtonElement>('hx-an-ptr-cancel');
    this.chkStart = q<HTMLInputElement>('hx-an-chk-start');
    this.chkLen = q<HTMLInputElement>('hx-an-chk-len');
    this.chkTarget = q<HTMLInputElement>('hx-an-chk-target');
    this.chkStatus = q('hx-an-chk-status');
    this.chkList = q('hx-an-chk-list');
    this.gzMax = q<HTMLInputElement>('hx-an-gz-max');
    this.gzStatus = q('hx-an-gz-status');
    this.sqStatus = q('hx-an-sq-status');
    this.sqList = q('hx-an-sq-list');
    this.splitA = q<HTMLInputElement>('hx-an-split-a');
    this.splitB = q<HTMLInputElement>('hx-an-split-b');
    this.splitLen = q<HTMLInputElement>('hx-an-split-len');
    this.splitAOut = q('hx-an-split-a-out');
    this.splitBOut = q('hx-an-split-b-out');
    this.splitStatus = q('hx-an-split-status');
    this.sigJson = q<HTMLTextAreaElement>('hx-an-sig-json');
    this.sigStatus = q('hx-an-sig-status');

    q('hx-an-refresh').addEventListener('click', () => void this.refreshSelection());
    q('hx-an-ptr-run').addEventListener('click', () => void this.runPointerScan());
    q('hx-an-str-refs-run').addEventListener('click', () => void this.runStringRefScan());
    this.ptrCancel.addEventListener('click', () => {
      this.ptrAbort?.abort();
    });
    q('hx-an-chk-run').addEventListener('click', () => void this.runChecksum());
    q('hx-an-gz-run').addEventListener('click', () => void this.runGunzip());
    q('hx-an-sq-run').addEventListener('click', () => void this.runSquashFs());
    q('hx-an-split-run').addEventListener('click', () => void this.runSplit());
    q('hx-an-sig-save').addEventListener('click', () => void this.saveSignatures());
    q('hx-an-sig-clear').addEventListener('click', () => {
      this.sigJson.value = CUSTOM_SIGNATURE_TEMPLATE;
      this.setSigStatus('Template loaded (not saved yet).');
    });
  }

  private setStatus(el: HTMLElement, text: string, err = false): void {
    el.textContent = text;
    el.classList.toggle('err', err);
  }

  private setSigStatus(text: string, err = false): void {
    this.setStatus(this.sigStatus, text, err);
  }

  onFileChanged(): void {
    this.analyzedRange = undefined;
    this.splitSet = false;
    this.ptrAbort?.abort();
    this.ptrAbort = undefined;
    this.ptrCancel.hidden = true;
    this.ptrList.replaceChildren();
    this.ptrStatus.textContent = '';
    this.chkList.replaceChildren();
    this.chkStatus.textContent = '';
    this.gzStatus.textContent = '';
    this.sqList.replaceChildren();
    this.sqStatus.textContent = '';
    this.splitA.value = '';
    this.splitB.value = '';
    this.splitAOut.textContent = '';
    this.splitBOut.textContent = '';
    this.splitStatus.textContent = '';
    this.histInfo.textContent = '';
    this.digraphInfo.textContent = '';
    for (const c of [this.histCanvas, this.digraphCanvas]) {
      const ctx = c.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, c.width, c.height);
    }
  }

  shutdown(): void {
    this.ptrAbort?.abort();
  }

  onShow(): void {
    const f = this.host.getFile();
    if (!f) {
      this.selEl.textContent = 'Open a file first.';
      return;
    }
    const map = this.host.getAddressMap();
    this.ptrMapEl.textContent = map
      ? `Address map: ${map.detail} · ${map.segments.length} segment(s). 4- or 8-byte LE/BE values that point inside the mapped file are listed.`
      : 'No address map: set a manual base in the Address page or open an ELF/PE image to find pointers.';
    if (!this.chkStart.value.trim()) this.chkStart.value = `0x${formatOffset(this.defaultStart(), offsetDigits(f.length))}`;
    if (!this.chkLen.value.trim()) this.chkLen.value = String(this.defaultLength());
    if (!this.splitA.value.trim()) this.splitA.value = '0';
    if (!this.splitB.value.trim()) this.splitB.value = String(Math.min(Math.max(0, f.length - 1), 256));
    void this.refreshSelection();
    if (!this.splitSet) {
      this.splitSet = true;
      void this.runSplit();
    }
    if (!this.sigLoaded) {
      this.sigLoaded = true;
      void this.loadSignatures();
    }
  }

  private defaultStart(): number {
    const f = this.host.getFile();
    const sel = this.host.getSelection();
    if (sel) return sel.start;
    return f ? Math.min(this.host.getCursorOffset(), Math.max(0, f.length - 1)) : 0;
  }

  private defaultLength(): number {
    const sel = this.host.getSelection();
    if (sel) return sel.end - sel.start + 1;
    return 16;
  }

  private rangeForAnalysis(): { start: number; end: number } | undefined {
    const f = this.host.getFile();
    if (!f || f.length === 0) return undefined;
    const sel = this.host.getSelection();
    if (sel && sel.end >= sel.start) {
      return { start: Math.max(0, Math.min(sel.start, f.length - 1)), end: Math.min(f.length, sel.end + 1) };
    }
    const start = Math.max(0, Math.min(this.host.getCursorOffset(), f.length - 1));
    return { start, end: Math.min(f.length, start + 4096) };
  }

  private async refreshSelection(): Promise<void> {
    const f = this.host.getFile();
    const range = this.rangeForAnalysis();
    if (!f || !range) {
      this.selEl.textContent = 'Open a file first.';
      return;
    }
    const sel = this.host.getSelection();
    const total = range.end - range.start;
    const take = Math.min(total, HIST_BYTES);
    this.analyzedRange = { start: range.start, end: range.start + take };
    this.selEl.textContent = `${sel ? 'Selection' : 'No selection: using 4 KB from cursor'} · 0x${formatOffset(range.start, offsetDigits(f.length))}..0x${formatOffset(range.end - 1, offsetDigits(f.length))} (${total.toLocaleString('en-US')} bytes${take < total ? `; analysing first ${take.toLocaleString('en-US')}` : ''})`;
    let bytes: Uint8Array;
    try {
      bytes = await f.source.read(range.start, range.start + take);
    } catch (e) {
      this.histInfo.textContent = `Could not read bytes: ${(e as Error)?.message ?? String(e)}`;
      return;
    }
    if (bytes.length === 0) {
      this.histInfo.textContent = 'No bytes to analyse.';
      this.digraphInfo.textContent = '';
      return;
    }
    this.drawHistogram(bytes);
    this.drawDigraph(bytes);
  }

  private drawHistogram(bytes: Uint8Array): void {
    const counts = byteHistogram(bytes);
    const canvas = this.histCanvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#0c0c0c';
    ctx.fillRect(0, 0, w, h);
    let max = 1;
    for (const c of counts) if (c > max) max = c;
    const pad = 10;
    const bw = (w - pad * 2) / 256;
    for (let i = 0; i < 256; i++) {
      const c = counts[i]!;
      if (!c) continue;
      const bh = Math.max(1, Math.round((Math.log1p(c) / Math.log1p(max)) * (h - 24)));
      ctx.fillStyle = '#61afef';
      ctx.fillRect(pad + i * bw, h - 12 - bh, Math.max(1, bw), bh);
    }
    ctx.fillStyle = '#8a8a8a';
    ctx.font = '12px monospace';
    ctx.fillText('00', pad, h - 1);
    ctx.fillText('7F', pad + 127 * bw, h - 1);
    ctx.fillText('FF', w - pad - 16, h - 1);
    let unique = 0;
    for (const c of counts) if (c) unique++;
    const top = Array.from(counts)
      .map((c, i) => ({ c, i }))
      .filter((x) => x.c > 0)
      .sort((a, b) => b.c - a.c || a.i - b.i)
      .slice(0, 5)
      .map((x) => `${hexByte(x.i)}=${x.c}`)
      .join(' ');
    this.histInfo.textContent = `${bytes.length.toLocaleString('en-US')} bytes · ${unique}/256 distinct values · top bytes: ${top}`;
  }

  private drawDigraph(bytes: Uint8Array): void {
    const counts = digraphCounts(bytes);
    const canvas = this.digraphCanvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = 256;
    const h = 256;
    let max = 1;
    for (const c of counts) if (c > max) max = c;
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let key = 0; key < 65536; key++) {
      const c = counts[key]!;
      if (!c) continue;
      const a = key >> 8;
      const b = key & 0xff;
      const cls = byteClass(a);
      const col = CLASS_COLOURS[cls] ?? CLASS_COLOURS.high!;
      const intensity = 0.25 + 0.75 * (Math.log1p(c) / Math.log1p(max));
      const x = a;
      const y = b;
      const off = (y * w + x) * 4;
      data[off] = Math.min(255, Math.round(col[0] * intensity));
      data[off + 1] = Math.min(255, Math.round(col[1] * intensity));
      data[off + 2] = Math.min(255, Math.round(col[2] * intensity));
      data[off + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const top = topDigraphs(counts, 6)
      .map((p) => `${hexByte(p.a)}→${hexByte(p.b)}×${p.count}`)
      .join(' ');
    this.digraphInfo.textContent = `Rows = first byte, columns = second byte; colour = first-byte class (printable blue, control red, high purple). Top pairs: ${top}`;
  }

  private async runPointerScan(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus(this.ptrStatus, 'Open a file first.', true);
      return;
    }
    const map = this.host.getAddressMap();
    if (!map || !map.segments.length) {
      this.setStatus(this.ptrStatus, 'No address mapping. Set a manual base in the Address page or open an ELF/PE image.', true);
      return;
    }
    this.ptrAbort?.abort();
    const abort = new AbortController();
    this.ptrAbort = abort;
    this.ptrCancel.hidden = false;
    this.ptrList.replaceChildren();
    this.setStatus(this.ptrStatus, 'Scanning for pointers...');
    const width: 4 | 8 = this.ptrWidth.value === '8' ? 8 : 4;
    const stride = this.ptrAligned.checked ? width : 1;
    try {
      const res = await findPointers(f.source, map, {
        stride,
        width,
        max: 2000,
        cancelled: () => abort.signal.aborted,
        onProgress: (done, total, hits) => {
          this.setStatus(this.ptrStatus, `Scanned ${done.toLocaleString('en-US')} / ${total.toLocaleString('en-US')} bytes · ${hits} pointer${hits === 1 ? '' : 's'}`);
        },
      });
      if (abort.signal.aborted) {
        this.setStatus(this.ptrStatus, 'Cancelled.');
        return;
      }
      if (!res.hits.length) {
        this.setStatus(this.ptrStatus, `No mapped pointers found (${res.scanned.toLocaleString('en-US')} bytes scanned).`);
        return;
      }
      const shown = res.hits.slice(0, MAX_POINTER_ROWS);
      const frag = document.createDocumentFragment();
      for (const hit of shown) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hx-an-row';
        btn.title = 'Jump to the target offset';
        btn.textContent = `at 0x${formatOffset(hit.offset, offsetDigits(f.length))}  ${hit.endian.toUpperCase()}  ${hexSpaced(hit.value.toString(16).padStart(8, '0'))}  →  0x${formatOffset(hit.targetOffset, offsetDigits(f.length))}`;
        btn.addEventListener('click', () => {
          this.host.jumpTo(hit.targetOffset, 4);
          this.setStatus(this.ptrStatus, `Jumped to target offset 0x${formatOffset(hit.targetOffset, offsetDigits(f.length))}.`);
        });
        frag.append(btn);
      }
      this.ptrList.replaceChildren(frag);
      const note = res.hits.length > MAX_POINTER_ROWS ? ` (showing first ${MAX_POINTER_ROWS})` : '';
      this.setStatus(
        this.ptrStatus,
        `Found ${res.hits.length} pointer${res.hits.length === 1 ? '' : 's'}${res.truncated ? ' (stopped at 2000)' : ''}${note} in ${res.scanned.toLocaleString('en-US')} bytes.`,
      );
    } catch (e) {
      this.setStatus(this.ptrStatus, `Pointer scan failed: ${(e as Error)?.message ?? String(e)}`, true);
    } finally {
      this.ptrCancel.hidden = true;
    }
  }

  private async runStringRefScan(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus(this.ptrStatus, 'Open a file first.', true);
      return;
    }
    const map = this.host.getAddressMap();
    if (!map || !map.segments.length) {
      this.setStatus(this.ptrStatus, 'No address mapping. Set a manual base in the Address page or open an ELF/PE image.', true);
      return;
    }
    this.ptrAbort?.abort();
    const abort = new AbortController();
    this.ptrAbort = abort;
    this.ptrCancel.hidden = false;
    this.ptrList.replaceChildren();
    this.setStatus(this.ptrStatus, 'Scanning strings and pointer references...');
    try {
      const scanLen = Math.min(f.length, 8 * 1024 * 1024);
      const win = {
        length: scanLen,
        read: async (start: number, end: number) => f.source.read(Math.min(start, scanLen), Math.min(end, scanLen)),
      };
      const strRes = await scanStrings(win, { minLength: 4, maxStrings: 2000, cancelled: () => abort.signal.aborted });
      if (abort.signal.aborted) {
        this.setStatus(this.ptrStatus, 'Cancelled.');
        return;
      }
      const strings = strRes.strings.map((st) => ({ offset: st.offset, length: st.length, text: st.text }));
      if (!strings.length) {
        this.setStatus(this.ptrStatus, 'No strings of at least 4 characters found in the scanned window.');
        return;
      }
      const width: 4 | 8 = this.ptrWidth.value === '8' ? 8 : 4;
      const stride = this.ptrAligned.checked ? width : 1;
      const res = await findStringPointerXrefs(f.source, map, strings, {
        stride,
        max: 1000,
        cancelled: () => abort.signal.aborted,
        onProgress: (done, total) => this.setStatus(this.ptrStatus, `Scanned ${done.toLocaleString('en-US')} / ${total.toLocaleString('en-US')} bytes for string refs...`),
      });
      if (abort.signal.aborted) {
        this.setStatus(this.ptrStatus, 'Cancelled.');
        return;
      }
      if (!res.hits.length) {
        this.setStatus(this.ptrStatus, `No pointer references to the ${strings.length} mapped string(s) were found.`);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const hit of res.hits.slice(0, MAX_POINTER_ROWS)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hx-an-row';
        btn.title = 'Jump to the referencing word';
        btn.textContent = `${hit.kind} at 0x${formatOffset(hit.fromOffset, offsetDigits(f.length))} -> string @ 0x${formatOffset(hit.stringOffset, offsetDigits(f.length))} "${hit.text.slice(0, 48)}"`;
        btn.addEventListener('click', () => {
          this.host.jumpTo(hit.fromOffset, width);
          this.setStatus(this.ptrStatus, `Jumped to reference at 0x${formatOffset(hit.fromOffset, offsetDigits(f.length))}.`);
        });
        frag.append(btn);
      }
      this.ptrList.replaceChildren(frag);
      this.setStatus(this.ptrStatus, `Found ${res.hits.length} string pointer reference${res.hits.length === 1 ? '' : 's'} in ${res.scanned.toLocaleString('en-US')} bytes (${strings.length} strings).`);
    } catch (e) {
      this.setStatus(this.ptrStatus, `String reference scan failed: ${(e as Error)?.message ?? String(e)}`, true);
    } finally {
      this.ptrCancel.hidden = true;
    }
  }

  private parseHexTarget(text: string): Uint8Array | undefined {
    const clean = text.replace(/[\s,:_-]+/g, '');
    if (!clean) return undefined;
    if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean) || clean.length > 64) return undefined;
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  private async runChecksum(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus(this.chkStatus, 'Open a file first.', true);
      return;
    }
    const startRaw = this.chkStart.value.trim() || '0';
    const start = parseOffset(startRaw, { length: f.length, current: this.host.getCursorOffset() });
    if (start === undefined) {
      this.setStatus(this.chkStatus, `'${startRaw}' is not an offset.`, true);
      return;
    }
    if (start < 0 || start >= f.length) {
      this.setStatus(this.chkStatus, `Start must be between 0 and ${f.length - 1}.`, true);
      return;
    }
    const lenRaw = this.chkLen.value.trim() || String(this.defaultLength());
    const length = parseMagnitude(lenRaw);
    if (length === undefined || length < 1) {
      this.setStatus(this.chkStatus, `'${lenRaw}' is not a positive length.`, true);
      return;
    }
    if (start + length > f.length) {
      this.setStatus(this.chkStatus, `Range ${start}+${length} extends past the end of the file (${f.length} bytes).`, true);
      return;
    }
    if (length > MAX_CHECK_RANGE) {
      this.setStatus(this.chkStatus, `Range is too large to checksum here (limit ${MAX_CHECK_RANGE / (1024 * 1024)} MB).`, true);
      return;
    }
    const targetRaw = this.chkTarget.value.trim();
    let target: Uint8Array | undefined;
    if (targetRaw) {
      target = this.parseHexTarget(targetRaw);
      if (!target) {
        this.setStatus(this.chkStatus, 'Target must be up to 64 hex digits (an even number of hex characters).', true);
        return;
      }
    }
    let bytes: Uint8Array;
    try {
      bytes = await f.source.read(start, start + length);
    } catch (e) {
      this.setStatus(this.chkStatus, `Could not read bytes: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    const values = checksumValues(bytes);
    const matches: string[] = [];
    const frag = document.createDocumentFragment();
    for (const v of values) {
      let matchText = '';
      if (target) {
        for (const endian of ['le', 'be'] as const) {
          const candidate = valueBytes(v.value, target.length, endian);
          if (candidate.length === target.length && candidate.every((b, i) => b === target[i])) {
            matches.push(`${v.label} ${endian.toUpperCase()}`);
            matchText += ` · match ${endian.toUpperCase()}`;
          }
        }
      }
      const row = document.createElement('div');
      row.className = 'hx-an-row-text' + (matchText ? ' hx-an-match' : '');
      const width = Math.ceil(v.bits / 4);
      row.textContent = `${v.label.padEnd(32)} 0x${v.value.toString(16).toUpperCase().padStart(width, '0')}${matchText}`;
      frag.append(row);
    }
    this.chkList.replaceChildren(frag);
    this.setStatus(
      this.chkStatus,
      target
        ? matches.length
          ? `Matches: ${matches.join(', ')}`
          : `No checksum match for target ${hexSpaced(Array.from(target, (b) => b.toString(16).padStart(2, '0')).join(''))} in ${length.toLocaleString('en-US')} bytes.`
        : `Computed ${values.length} checksums for 0x${formatOffset(start, offsetDigits(f.length))}..0x${formatOffset(start + length - 1, offsetDigits(f.length))} (${length.toLocaleString('en-US')} bytes).`,
      target ? matches.length === 0 : false,
    );
  }

  private async runGunzip(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus(this.gzStatus, 'Open a file first.', true);
      return;
    }
    const sel = this.host.getSelection();
    if (!sel || sel.end < sel.start) {
      this.setStatus(this.gzStatus, 'Select the gzip region in the grid first.', true);
      return;
    }
    const length = sel.end - sel.start + 1;
    if (length > MAX_GZIP_COMPRESSED) {
      this.setStatus(this.gzStatus, `Selection is too large (limit ${MAX_GZIP_COMPRESSED / (1024 * 1024)} MB).`, true);
      return;
    }
    const maxMB = parseMagnitude(this.gzMax.value.trim()) ?? 16;
    if (maxMB < 1 || maxMB > 64) {
      this.setStatus(this.gzStatus, 'Max MB must be from 1 to 64.', true);
      return;
    }
    this.setStatus(this.gzStatus, 'Decompressing gzip selection...');
    let bytes: Uint8Array;
    try {
      bytes = await f.source.read(sel.start, sel.end + 1);
    } catch (e) {
      this.setStatus(this.gzStatus, `Could not read selection: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    if (bytes.length < 3 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
      this.setStatus(this.gzStatus, 'The selected region does not start with the gzip magic 1F 8B.', true);
      return;
    }
    let out: Uint8Array;
    try {
      out = await decompressGzipLimited(bytes, maxMB * 1024 * 1024);
    } catch (e) {
      this.setStatus(this.gzStatus, `Decompression failed: ${(e as Error)?.message ?? String(e)}`, true);
      return;
    }
    const name = `${f.name}.gunzip.bin`;
    const saved = await this.host.saveBinaryAs(name, new Blob([out as unknown as BlobPart], { type: 'application/octet-stream' }));
    if (!saved.ok || !saved.path) {
      this.setStatus(this.gzStatus, `Decompressed ${out.length.toLocaleString('en-US')} bytes but could not save ${name}: ${saved.error ?? 'save failed'}`, true);
      return;
    }
    this.setStatus(this.gzStatus, `Decompressed ${bytes.length.toLocaleString('en-US')} -> ${out.length.toLocaleString('en-US')} bytes; saved as ${name}. Opening...`);
    this.host.jumpTo(sel.start, length);
    await this.host.openPath(saved.path);
  }

  private async runSquashFs(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus(this.sqStatus, 'Open a file first.', true);
      return;
    }
    this.setStatus(this.sqStatus, 'Reading SquashFS listing...');
    this.sqList.replaceChildren();
    try {
      const listing = await listSquashFs(f.source, { maxEntries: 5000 });
      const table = document.createElement('table');
      table.className = 'hx-an-table';
      const head = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const label of ['Path', 'Type', 'Size', 'Inode', 'Modified']) hr.append(Object.assign(document.createElement('th'), { textContent: label }));
      head.append(hr);
      const body = document.createElement('tbody');
      for (const e of listing.entries) {
        const tr = document.createElement('tr');
        const cells = [
          e.path,
          e.type === 'symlink' && e.target ? `${e.typeName} -> ${e.target}` : e.typeName,
          e.type === 'file' ? e.size.toLocaleString('en-US') : '',
          String(e.inode),
          e.mtime ? new Date(e.mtime * 1000).toISOString().replace('T', ' ').slice(0, 19) : '',
        ];
        for (const text of cells) tr.append(Object.assign(document.createElement('td'), { textContent: text }));
        body.append(tr);
      }
      table.append(head, body);
      this.sqList.append(table);
      this.setStatus(
        this.sqStatus,
        `${listing.compressor}, SquashFS ${listing.version}, block ${listing.blockSize} bytes, ${listing.entries.length} entries${listing.truncated ? ' (truncated at 5000)' : ''} of ${listing.inodeCount} inodes.`,
      );
    } catch (e) {
      this.setStatus(this.sqStatus, `SquashFS listing failed: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private async runSplit(): Promise<void> {
    const f = this.host.getFile();
    if (!f) {
      this.setStatus(this.splitStatus, 'Open a file first.', true);
      return;
    }
    const parseOne = (raw: string, label: string): number | undefined => {
      const text = raw.trim();
      if (!text) {
        this.setStatus(this.splitStatus, `Set ${label} first.`, true);
        return undefined;
      }
      const off = parseOffset(text, { length: f.length, current: this.host.getCursorOffset() });
      if (off === undefined) {
        this.setStatus(this.splitStatus, `'${text}' is not a valid ${label}.`, true);
        return undefined;
      }
      if (off < 0 || off >= f.length) {
        this.setStatus(this.splitStatus, `${label} must be between 0 and ${f.length - 1}.`, true);
        return undefined;
      }
      return off;
    };
    const a = parseOne(this.splitA.value, 'Offset A');
    if (a === undefined) return;
    const b = parseOne(this.splitB.value, 'Offset B');
    if (b === undefined) return;
    const length = parseMagnitude(this.splitLen.value.trim() || '128');
    if (length === undefined || length < 1 || length > 4096) {
      this.setStatus(this.splitStatus, 'Bytes must be a whole number from 1 to 4096.', true);
      return;
    }
    try {
      const [ab, bb] = await Promise.all([f.source.read(a, Math.min(f.length, a + length)), f.source.read(b, Math.min(f.length, b + length))]);
      this.splitAOut.textContent = `A @ 0x${formatOffset(a, offsetDigits(f.length))}\n` + formatHexdump(ab, a);
      this.splitBOut.textContent = `B @ 0x${formatOffset(b, offsetDigits(f.length))}\n` + formatHexdump(bb, b);
      this.setStatus(this.splitStatus, `Showing ${length} bytes from 0x${formatOffset(a, offsetDigits(f.length))} and 0x${formatOffset(b, offsetDigits(f.length))}.`);
    } catch (e) {
      this.setStatus(this.splitStatus, `Could not read split view: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private async loadSignatures(): Promise<void> {
    try {
      const text = await this.host.readTextFile(CUSTOM_SIGNATURES_FILE);
      if (text !== undefined) {
        this.sigJson.value = text;
        const parsed = parseCustomSignatureText(text);
        if (parsed.ok) this.setSigStatus(`${parsed.specs.length} custom signature${parsed.specs.length === 1 ? '' : 's'} loaded from ${CUSTOM_SIGNATURES_FILE}.`);
        else this.setSigStatus(`Loaded ${CUSTOM_SIGNATURES_FILE} but it is invalid: ${parsed.error}`, true);
      } else {
        this.sigJson.value = CUSTOM_SIGNATURE_TEMPLATE;
        this.setSigStatus('No custom signature file yet; the template is ready to edit and save.');
      }
    } catch (e) {
      this.sigJson.value = CUSTOM_SIGNATURE_TEMPLATE;
      this.setSigStatus(`Could not read ${CUSTOM_SIGNATURES_FILE}: ${(e as Error)?.message ?? String(e)}`, true);
    }
  }

  private async saveSignatures(): Promise<void> {
    const text = this.sigJson.value;
    const parsed = parseCustomSignatureText(text);
    if (!parsed.ok) {
      this.setSigStatus(`Not saved: ${parsed.error}`, true);
      return;
    }
    const normalized = JSON.stringify(
      { format: 'xzvac-hex-signatures', version: 2, signatures: parsed.specs },
      null,
      2,
    ) + '\n';
    const res = await this.host.writeTextFile(CUSTOM_SIGNATURES_FILE, normalized);
    if (!res.ok) {
      this.setSigStatus(`Not saved: ${res.error ?? 'write failed'}`, true);
      return;
    }
    this.sigJson.value = normalized;
    this.setSigStatus(`Saved ${parsed.specs.length} custom signature${parsed.specs.length === 1 ? '' : 's'} to ${CUSTOM_SIGNATURES_FILE}. Run Findings Scan or scan to use them.`);
  }
}

export function createAnalyze(host: AnalyzeHost): HexAnalyze {
  return new Analyze(host);
}
