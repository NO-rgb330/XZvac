/**
 * Data inspector + transform preview (Hex Analyser milestone 2). Lazy-loaded in
 * its own chunk so the main hex tab stays inside its gzip budget.
 */
import type { ByteSource } from '../../hex/source';
import {
  bitsOf,
  decodeDosDateTime,
  decodeSleb128,
  decodeUleb128,
  escapePreview,
  filetimeIso,
  formatFloat,
  formatIpv4,
  formatMac,
  previewUtf16,
  previewUtf8,
  readF16,
  readF32,
  readF64,
  readI8,
  readI16,
  readI24,
  readI32,
  readI64,
  readU8,
  readU16,
  readU24,
  readU32,
  readU64,
  unix32Iso,
  unix64Iso,
} from '../../hex/decode';
import {
  applyTransforms,
  rankSingleByteXor,
  TRANSFORM_OPS,
  validateTransformStep,
  type TransformOp,
  type TransformStep,
} from '../../hex/transform';
import { formatOffset, hexByte, offsetDigits, textChar } from '../../hex/view';

export interface HexSelection {
  start: number;
  end: number;
}

export interface HexInspectorCallbacks {
  /** Copy plain text to the clipboard; resolves false when blocked. */
  copy(text: string): Promise<boolean>;
  msg(text: string, err?: boolean): void;
  /** Write bytes at an offset (edit mode only). Omitted while read-only. */
  writeBytes?(offset: number, bytes: Uint8Array): Promise<{ ok: boolean; error?: string }>;
}

const HTML = `
<div class="hx-insp-head">
  <strong>Inspector</strong>
  <span id="hx-insp-range" class="hx-meta"></span>
  <span class="spacer"></span>
  <label class="hx-field" for="hx-insp-endian">Endian</label>
  <select id="hx-insp-endian" class="hx-select" aria-label="Inspector byte order">
    <option value="le">Little (LE)</option>
    <option value="be">Big (BE)</option>
  </select>
</div>
<div class="hx-insp-body">
  <section class="hx-insp-sec">
    <div class="hx-insp-title">Values at cursor</div>
    <div id="hx-insp-values" class="hx-insp-values"></div>
  </section>
  <section class="hx-insp-sec">
    <div class="hx-insp-title">Transform preview</div>
    <div id="hx-tr-info" class="hx-meta hx-tr-info">Select bytes to preview transforms.</div>
    <div class="hx-tr-row">
      <select id="hx-tr-op" class="hx-select" aria-label="Transform operation"></select>
      <input id="hx-tr-arg" class="hx-goto hx-tr-arg" type="text" spellcheck="false" autocomplete="off" aria-label="Transform value" placeholder="0x42 or key">
    </div>
    <div class="hx-tr-row">
      <button id="hx-tr-add" class="hx-btn" type="button">Add step</button>
      <button id="hx-tr-clear" class="hx-btn" type="button">Clear steps</button>
      <button id="hx-tr-xor" class="hx-btn" type="button" title="Try all 256 single-byte XOR keys and rank readable text">XOR finder (guess)</button>
    </div>
    <div id="hx-tr-steps" class="hx-tr-steps"></div>
    <pre id="hx-tr-preview" class="hx-tr-preview" tabindex="0" aria-label="Transform preview"></pre>
    <div id="hx-tr-xor-results" class="hx-tr-xor-results" aria-live="polite"></div>
  </section>
</div>`;

const PREVIEW_LIMIT = 64 * 1024;
const PREVIEW_SHOW = 4096;
const XOR_SHOW = 48;

const ENDIAN_KEY = 'xzvac:hex:endian';

function loadEndian(): 'le' | 'be' {
  try {
    return localStorage.getItem(ENDIAN_KEY) === 'be' ? 'be' : 'le';
  } catch {
    return 'le';
  }
}

function saveEndian(value: 'le' | 'be'): void {
  try {
    localStorage.setItem(ENDIAN_KEY, value);
  } catch {
    /* preference is optional */
  }
}

function escText(s: string): string {
  return `"${escapePreview(s)}"`;
}

export class HexInspector {
  private readonly valuesEl: HTMLElement;
  private readonly rangeEl: HTMLElement;
  private readonly endianSel: HTMLSelectElement;
  private readonly trInfo: HTMLElement;
  private readonly trOp: HTMLSelectElement;
  private readonly trArg: HTMLInputElement;
  private readonly trSteps: HTMLElement;
  private readonly trPreview: HTMLElement;
  private readonly trXorResults: HTMLElement;

  private source: ByteSource | undefined;
  private cursor = 0;
  private fileLength = 0;
  private endian: 'le' | 'be';
  private selection: HexSelection | undefined;
  private selectedBytes: Uint8Array | undefined;
  private selectedTotal = 0;
  private steps: TransformStep[] = [];
  private valueSeq = 0;
  private selSeq = 0;
  private editMode = false;
  private lastBytes: Uint8Array | undefined;

  constructor(
    root: HTMLElement,
    private readonly callbacks: HexInspectorCallbacks,
  ) {
    root.innerHTML = HTML;
    const q = <T extends HTMLElement>(id: string): T => root.querySelector('#' + id) as T;
    this.valuesEl = q('hx-insp-values');
    this.rangeEl = q('hx-insp-range');
    this.endianSel = q<HTMLSelectElement>('hx-insp-endian');
    this.trInfo = q('hx-tr-info');
    this.trOp = q<HTMLSelectElement>('hx-tr-op');
    this.trArg = q<HTMLInputElement>('hx-tr-arg');
    this.trSteps = q('hx-tr-steps');
    this.trPreview = q('hx-tr-preview');
    this.trXorResults = q('hx-tr-xor-results');
    this.endian = loadEndian();
    this.endianSel.value = this.endian;

    for (const op of TRANSFORM_OPS) {
      const opt = document.createElement('option');
      opt.value = op.op;
      opt.textContent = op.label;
      this.trOp.append(opt);
    }
    this.syncOpArg();

    this.endianSel.addEventListener('change', () => {
      this.endian = this.endianSel.value === 'be' ? 'be' : 'le';
      saveEndian(this.endian);
      this.refreshValues();
    });
    this.trOp.addEventListener('change', () => this.syncOpArg());
    q<HTMLButtonElement>('hx-tr-add').addEventListener('click', () => {
      const op = this.trOp.value as TransformOp;
      const arg = this.trArg.value;
      const err = validateTransformStep(op, arg);
      if (err) {
        this.callbacks.msg(err, true);
        return;
      }
      this.steps.push({ op, arg: op === 'xor' || op === 'add' || op === 'sub' || op === 'rol' || op === 'ror' ? arg.trim() : '' });
      this.trArg.value = '';
      this.renderTransforms();
    });
    q<HTMLButtonElement>('hx-tr-clear').addEventListener('click', () => {
      this.steps = [];
      this.trXorResults.replaceChildren();
      this.renderTransforms();
    });
    q<HTMLButtonElement>('hx-tr-xor').addEventListener('click', () => this.findXor());
    this.trSteps.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-action]') as HTMLButtonElement | null;
      if (!btn) return;
      const index = Number(btn.dataset.index);
      if (!Number.isInteger(index) || index < 0 || index >= this.steps.length) return;
      const action = btn.dataset.action;
      if (action === 'up' && index > 0) {
        [this.steps[index - 1], this.steps[index]] = [this.steps[index]!, this.steps[index - 1]!];
      } else if (action === 'down' && index < this.steps.length - 1) {
        [this.steps[index + 1], this.steps[index]] = [this.steps[index]!, this.steps[index + 1]!];
      } else if (action === 'remove') {
        this.steps.splice(index, 1);
      } else return;
      this.renderTransforms();
    });
    this.valuesEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-copy]') as HTMLButtonElement | null;
      if (!btn || btn.dataset.copy === undefined) return;
      const text = btn.dataset.copy;
      void this.callbacks.copy(text).then(
        (ok) => {
          if (ok) this.callbacks.msg(`Copied ${text}.`);
          else this.callbacks.msg('The clipboard is blocked by the browser.', true);
        },
        () => this.callbacks.msg('The clipboard is blocked by the browser.', true),
      );
    });
    this.trXorResults.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest('button[data-key]') as HTMLButtonElement | null;
      if (!btn?.dataset.key) return;
      const arg = btn.dataset.key;
      this.steps.push({ op: 'xor', arg });
      this.trOp.value = 'xor';
      this.syncOpArg();
      this.callbacks.msg(`Added XOR key ${arg} from the guess list.`);
      this.renderTransforms();
    });
  }

  /** Switch the values area between read-only copy buttons and editable fields. */
  setEditMode(on: boolean): void {
    if (this.editMode === on) return;
    this.editMode = on;
    this.renderValues(this.lastBytes ?? new Uint8Array(0));
  }

  /** New file or tab closed: clear transforms and cached selection. */
  reset(): void {
    this.lastBytes = undefined;
    this.source = undefined;
    this.selection = undefined;
    this.selectedBytes = undefined;
    this.selectedTotal = 0;
    this.steps = [];
    this.trXorResults.replaceChildren();
    this.valuesEl.replaceChildren();
    this.trSteps.replaceChildren();
    this.trPreview.textContent = '';
    this.trInfo.textContent = 'Select bytes to preview transforms.';
    this.rangeEl.textContent = '';
  }

  /**
   * Update the inspector for the current file/cursor/selection. Selection is
   * cached separately so cursor moves do not re-read or clear transform state.
   */
  update(source: ByteSource | undefined, cursor: number, fileLength: number, selection: HexSelection | undefined): void {
    const sourceChanged = source !== this.source;
    if (sourceChanged) {
      this.steps = [];
      this.trXorResults.replaceChildren();
      this.selectedBytes = undefined;
      this.selectedTotal = 0;
    }
    this.source = source;
    this.cursor = cursor;
    this.fileLength = fileLength;
    this.rangeEl.textContent = source && fileLength > 0 ? `Cursor 0x${formatOffset(cursor, offsetDigits(fileLength))}` : '';
    this.refreshValues();
    const selChanged =
      sourceChanged ||
      selection?.start !== this.selection?.start ||
      selection?.end !== this.selection?.end ||
      (selection === undefined) !== (this.selection === undefined);
    this.selection = selection;
    if (selChanged) this.refreshSelection();
    else this.renderTransforms();
  }

  private refreshValues(): void {
    const token = ++this.valueSeq;
    const source = this.source;
    if (!source) {
      this.valuesEl.replaceChildren();
      return;
    }
    const end = Math.min(this.fileLength, this.cursor + 16);
    if (this.cursor >= this.fileLength || end <= this.cursor) {
      this.renderValues(new Uint8Array(0));
      return;
    }
    source.read(this.cursor, end).then(
      (bytes) => {
        if (token !== this.valueSeq) return;
        this.renderValues(bytes);
      },
      () => {
        if (token !== this.valueSeq) return;
        this.renderValues(new Uint8Array(0));
      },
    );
  }

  private renderValues(bytes: Uint8Array): void {
    this.lastBytes = bytes;
    this.valuesEl.replaceChildren();
    if (!bytes.length) {
      const empty = document.createElement('div');
      empty.className = 'hx-meta';
      empty.textContent = 'No bytes at the cursor.';
      this.valuesEl.append(empty);
      return;
    }
    const little = this.endian === 'le';
    const rows: Array<[string, string | undefined, string | undefined]> = [];
    const add = (label: string, value: string | undefined, copy?: string): void => {
      rows.push([label, value, copy]);
    };
    const num = (n: number | bigint | undefined): string | undefined => (n === undefined ? undefined : n.toString());

    add('u8', num(readU8(bytes, 0)));
    add('i8', num(readI8(bytes, 0)));
    add('u16', num(readU16(bytes, 0, little)));
    add('i16', num(readI16(bytes, 0, little)));
    add('u24', num(readU24(bytes, 0, little)));
    add('i24', num(readI24(bytes, 0, little)));
    add('u32', num(readU32(bytes, 0, little)));
    add('i32', num(readI32(bytes, 0, little)));
    add('u64', num(readU64(bytes, 0, little)));
    add('i64', num(readI64(bytes, 0, little)));
    const f16 = readF16(bytes, 0, little);
    add('f16', f16 === undefined ? undefined : formatFloat(f16));
    const f32 = readF32(bytes, 0, little);
    add('f32', f32 === undefined ? undefined : formatFloat(f32));
    const f64 = readF64(bytes, 0, little);
    add('f64', f64 === undefined ? undefined : formatFloat(f64));

    const b0 = readU8(bytes, 0)!;
    add('bits', bitsOf(b0));

    const u32 = readU32(bytes, 0, little);
    if (u32 === undefined) add('Unix time 32', undefined);
    else {
      const iso = unix32Iso(u32);
      add('Unix time 32', iso ?? `${u32} (implausible date)`, iso ?? String(u32));
    }
    const u64 = readU64(bytes, 0, little);
    if (u64 === undefined) add('Unix time 64', undefined);
    else {
      const iso = unix64Iso(u64);
      add('Unix time 64', iso ?? `${u64} (implausible date)`, iso ?? String(u64));
    }
    if (u64 === undefined) add('Windows FILETIME', undefined);
    else {
      const iso = filetimeIso(u64);
      add('Windows FILETIME', iso ?? `${u64} (implausible date)`, iso ?? String(u64));
    }
    if (bytes.length < 4) add('DOS date/time', undefined);
    else {
      const time = readU16(bytes, 0, true)!;
      const date = readU16(bytes, 2, true)!;
      const text = decodeDosDateTime(time, date);
      add('DOS date/time', text ?? `time 0x${time.toString(16)} / date 0x${date.toString(16)} (implausible date)`);
    }

    const utf8 = escapePreview(previewUtf8(bytes, 8));
    add('UTF-8', escText(utf8), utf8);
    const u16le = previewUtf16(bytes, true, 8);
    add('UTF-16 LE', u16le === undefined ? undefined : escText(escapePreview(u16le)), u16le);
    const u16be = previewUtf16(bytes, false, 8);
    add('UTF-16 BE', u16be === undefined ? undefined : escText(escapePreview(u16be)), u16be);
    add('IPv4', formatIpv4(bytes));
    add('MAC', formatMac(bytes));
    const uleb = decodeUleb128(bytes);
    add('ULEB128', uleb ? `${uleb.value}` : undefined);
    const sleb = decodeSleb128(bytes);
    add('SLEB128', sleb ? `${sleb.value}` : undefined);

    const frag = document.createDocumentFragment();
    for (const [label, value, copy] of rows) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'hx-insp-val' + (value === undefined ? ' hx-na' : '');
      const l = document.createElement('span');
      l.className = 'hx-insp-k';
      l.textContent = label;
      const v = document.createElement('span');
      v.className = 'hx-insp-v';
      v.textContent = value === undefined ? '—' : value;
      row.append(l, v);
      if (value !== undefined) {
        row.dataset.copy = copy ?? value;
        row.title = `Click to copy ${copy ?? value}`;
      } else {
        row.disabled = true;
        row.title = 'Not enough bytes at the cursor';
      }
      frag.append(row);
    }
    this.valuesEl.append(frag);
    if (this.editMode && this.callbacks.writeBytes) this.renderEdit(bytes);
  }

  private renderEdit(bytes: Uint8Array): void {
    const box = document.createElement('div');
    box.className = 'hx-insp-edit';
    const title = document.createElement('div');
    title.className = 'hx-insp-title';
    title.textContent = this.editMode ? 'Edit bytes at cursor' : '';
    box.append(title);
    const little = this.endian === 'le';

    const bitsRow = document.createElement('div');
    bitsRow.className = 'hx-bits-row';
    const b0 = bytes[0]!;
    for (let bit = 7; bit >= 0; bit--) {
      const on = (b0 & (1 << bit)) !== 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-bit' + (on ? ' on' : '');
      btn.textContent = String(bit);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = `Toggle bit ${bit} (mask 0x${(1 << bit).toString(16)})`;
      btn.addEventListener('click', () => {
        void this.writeCursor(new Uint8Array([b0 ^ (1 << bit)]));
      });
      bitsRow.append(btn);
    }
    box.append(bitsRow);

    const specs: Array<[string, number, number, number]> = [
      ['u8', 1, 255, 0],
      ['i8', 1, 127, -128],
      ['u16', 2, 0xffff, 0],
      ['i16', 2, 0x7fff, -0x8000],
      ['u32', 4, 0xffffffff, 0],
      ['i32', 4, 0x7fffffff, -0x80000000],
    ];
    for (const [label, size, max, min] of specs) {
      if (bytes.length < size) continue;
      let current = 0n;
      for (let i = 0; i < size; i++) {
        const b = bytes[little ? i : size - 1 - i]!;
        current = (current << 8n) | BigInt(b);
      }
      const signed = min < 0;
      let value = current;
      if (signed && (value & (1n << BigInt(size * 8 - 1))) !== 0n) value -= 1n << BigInt(size * 8);
      const row = document.createElement('div');
      row.className = 'hx-insp-edit-row';
      const k = document.createElement('span');
      k.className = 'hx-insp-k';
      k.textContent = label;
      const input = document.createElement('input');
      input.className = 'hx-goto hx-insp-edit-in';
      input.type = 'text';
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.value = value.toString();
      input.setAttribute('aria-label', `Write ${label} value at cursor`);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-btn';
      btn.textContent = 'Write';
      btn.addEventListener('click', () => {
        const raw = input.value.trim();
        let n: bigint;
        try {
          if (/^[+-]?0x[0-9a-f]+$/i.test(raw)) {
            const neg = raw.startsWith('-');
            n = BigInt(raw.replace(/^[+-]/, ''));
            if (neg) n = -n;
          } else if (/^[+-]?\d+$/.test(raw)) {
            n = BigInt(raw);
          } else {
            this.callbacks.msg(`${label} needs a whole number (decimal or 0x hex).`, true);
            return;
          }
        } catch {
          this.callbacks.msg(`${label} value is not valid.`, true);
          return;
        }
        if (n > BigInt(max) || n < BigInt(min)) {
          this.callbacks.msg(`${label} must be from ${min} to ${max}.`, true);
          return;
        }
        if (n < 0n) n += 1n << BigInt(size * 8);
        const out = new Uint8Array(size);
        for (let i = 0; i < size; i++) out[little ? i : size - 1 - i] = Number((n >> BigInt(i * 8)) & 0xffn);
        void this.writeCursor(out);
      });
      row.append(k, input, btn);
      box.append(row);
    }
    this.valuesEl.append(box);
  }

  private async writeCursor(bytes: Uint8Array): Promise<void> {
    const write = this.callbacks.writeBytes;
    if (!write) {
      this.callbacks.msg('Switch edit mode on to change bytes.', true);
      return;
    }
    let result: { ok: boolean; error?: string };
    try {
      result = await write(this.cursor, bytes);
    } catch (e) {
      result = { ok: false, error: (e as Error)?.message ?? String(e) };
    }
    if (!result.ok) this.callbacks.msg(result.error ?? 'The bytes could not be written.', true);
  }

  // ------------------------------------------------------------------ transforms

  private syncOpArg(): void {
    const info = TRANSFORM_OPS.find((o) => o.op === this.trOp.value);
    this.trArg.disabled = !info?.needsArg;
    if (!info?.needsArg) this.trArg.value = '';
    else if (this.trOp.value === 'xor') this.trArg.placeholder = '0x42 or text key';
    else if (this.trOp.value === 'rol' || this.trOp.value === 'ror') this.trArg.placeholder = 'bits 1-7';
    else this.trArg.placeholder = '0-255 or 0x hex';
  }

  private refreshSelection(): void {
    const token = ++this.selSeq;
    const source = this.source;
    const sel = this.selection;
    if (!source || !sel) {
      this.selectedBytes = undefined;
      this.selectedTotal = 0;
      this.renderTransforms();
      return;
    }
    const start = Math.max(0, Math.min(sel.start, sel.end));
    const last = Math.min(this.fileLength - 1, Math.max(sel.start, sel.end));
    if (last < start) {
      this.selectedBytes = undefined;
      this.selectedTotal = 0;
      this.renderTransforms();
      return;
    }
    const total = last - start + 1;
    const end = Math.min(this.fileLength, start + Math.min(total, PREVIEW_LIMIT));
    source.read(start, end).then(
      (bytes) => {
        if (token !== this.selSeq) return;
        this.selectedBytes = bytes;
        this.selectedTotal = total;
        this.trXorResults.replaceChildren();
        this.renderTransforms();
      },
      () => {
        if (token !== this.selSeq) return;
        this.selectedBytes = undefined;
        this.selectedTotal = total;
        this.renderTransforms();
      },
    );
  }

  private stepLabel(step: TransformStep): string {
    return step.arg ? `${step.op} ${step.arg}` : step.op;
  }

  private renderSteps(): void {
    this.trSteps.replaceChildren();
    if (!this.steps.length) {
      const none = document.createElement('div');
      none.className = 'hx-meta';
      none.textContent = 'No steps; the preview shows the selected bytes.';
      this.trSteps.append(none);
      return;
    }
    this.steps.forEach((step, index) => {
      const row = document.createElement('div');
      row.className = 'hx-tr-step';
      const label = document.createElement('span');
      label.className = 'hx-tr-step-label';
      label.textContent = `${index + 1}. ${this.stepLabel(step)}`;
      const btn = (text: string, action: string, title: string): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hx-mini';
        b.textContent = text;
        b.title = title;
        b.dataset.action = action;
        b.dataset.index = String(index);
        return b;
      };
      row.append(label, btn('Up', 'up', 'Move step earlier'), btn('Dn', 'down', 'Move step later'), btn('x', 'remove', 'Remove step'));
      this.trSteps.append(row);
    });
  }

  private renderTransforms(): void {
    this.renderSteps();
    const sel = this.selection;
    const bytes = this.selectedBytes;
    if (!sel) {
      this.trInfo.textContent = 'Select bytes to preview transforms.';
      this.trPreview.textContent = '';
      return;
    }
    const from = Math.min(sel.start, sel.end);
    const to = Math.max(sel.start, sel.end);
    if (this.selectedTotal <= 0) {
      this.trInfo.textContent = 'Selection is empty.';
      this.trPreview.textContent = '';
      return;
    }
    const digits = offsetDigits(this.fileLength);
    const capped = this.selectedTotal > PREVIEW_LIMIT;
    this.trInfo.textContent =
      `Selection 0x${formatOffset(from, digits)}-0x${formatOffset(to, digits)} (${this.selectedTotal.toLocaleString('en-US')} bytes)` +
      (capped ? '; preview uses the first 64 KB' : '');
    if (!bytes) return;
    let out: Uint8Array;
    try {
      out = applyTransforms(bytes, this.steps);
    } catch {
      this.trPreview.textContent = 'The transform could not be applied.';
      return;
    }
    const show = Math.min(out.length, PREVIEW_SHOW);
    const lines: string[] = [];
    for (let i = 0; i < show; i += 16) {
      const slice = out.subarray(i, Math.min(show, i + 16));
      const off = formatOffset(from + i, digits);
      let hx = '';
      let tx = '';
      for (let j = 0; j < 16; j++) {
        const b = j < slice.length ? slice[j] : undefined;
        hx += b === undefined ? '   ' : `${hexByte(b)} `;
        tx += b === undefined ? ' ' : textChar(b);
        if (j === 7) hx += ' ';
      }
      lines.push(`${off}  ${hx} ${tx}`);
    }
    if (out.length > PREVIEW_SHOW) lines.push(`... showing first ${PREVIEW_SHOW} of ${out.length} output bytes ...`);
    if (!out.length) lines.push('(no output bytes)');
    this.trPreview.textContent = lines.join('\n');
  }

  private findXor(): void {
    const bytes = this.selectedBytes;
    if (!bytes || !this.selection) {
      this.callbacks.msg('Select bytes first, then use the XOR finder.', true);
      return;
    }
    const top = rankSingleByteXor(bytes, 5);
    this.trXorResults.replaceChildren();
    const head = document.createElement('div');
    head.className = 'hx-meta';
    head.textContent = 'Guess only: trying all 256 keys and ranking readable text does not prove the key.';
    this.trXorResults.append(head);
    for (const cand of top) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hx-btn hx-xor-item';
      btn.dataset.key = `0x${cand.key.toString(16).toUpperCase().padStart(2, '0')}`;
      btn.title = 'Add this guessed XOR key as a step';
      const preview = cand.preview.length > XOR_SHOW ? cand.preview.slice(0, XOR_SHOW) + '...' : cand.preview;
      btn.textContent = `0x${cand.key.toString(16).toUpperCase().padStart(2, '0')}  score ${cand.score}  ${preview}`;
      this.trXorResults.append(btn);
    }
  }
}

// Re-exported for tests or future modules without pulling in DOM code at import time.
export { PREVIEW_LIMIT, PREVIEW_SHOW };
