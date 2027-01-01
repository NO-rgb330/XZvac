/**
 * Virtualised hex grid. Only the visible rows plus four rows of overscan exist
 * in the DOM. A fixed-height scrollbar proxy maps proportionally to rows for
 * multi-GB files (browsers cap element heights); wheel and keyboard movement
 * update the top row by exact amounts and never go through that mapping.
 */
import type { ByteSource } from '../../hex/source';
import { clampOffset, clampTopRow } from '../../hex/offset';
import {
  ROW_HEIGHT,
  byteClass,
  formatOffset,
  hexByte,
  hexRowCount,
  offsetDigits,
  rowToScroll,
  scrollToRow,
  textChar,
} from '../../hex/view';

const OVERSCAN = 4;
const SCROLL_HEIGHT = 10_000_000;

export interface HexSelection {
  start: number;
  end: number;
}

export interface GridAnnotation {
  start: number;
  end: number;
  label: string;
  shade?: number;
}

export interface HexGridEvents {
  onCursor(offset: number): void;
  onSelection(selection: HexSelection | undefined): void;
  onView(start: number, end: number): void;
  onError(message: string): void;
}

interface RowCells {
  el: HTMLDivElement;
  off: HTMLSpanElement;
  addr: HTMLSpanElement;
  hex: HTMLSpanElement[];
  text: HTMLSpanElement[];
}

function gapClass(col: number): string {
  return col > 0 && col % 8 === 0 ? ' hx-gap' : '';
}

export class HexGrid {
  readonly host: HTMLElement;
  private readonly rowsEl: HTMLDivElement;
  private readonly sizerEl: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver | undefined;
  private readonly onWindowResize = (): void => this.queueResize();
  private readonly onWindowMouseUp = (): void => this.endDrag();

  private source: ByteSource | undefined;
  private fileLength = 0;
  private bytesPerRow = 16;
  private rowCount = 0;
  private topRow = 0;
  private cursor = 0;
  private visibleRows = 1;
  private viewportHeight = ROW_HEIGHT * 16;
  private rowPool: RowCells[] = [];
  private poolBpr = 0;
  private renderToken = 0;
  private expectedScroll = 0;
  private wheelAcc = 0;
  private resizeQueued = false;
  private renderRaf = 0;
  private destroyed = false;
  private selectionAnchor: number | undefined;
  private dragAnchor: number | undefined;
  private dragging = false;
  private column: 'hex' | 'text' = 'hex';
  private jumpHistory: number[] = [];
  private jumpIndex = -1;
  private annotations: GridAnnotation[] = [];
  private modified: Array<{ start: number; end: number }> = [];
  private addressVisible = false;
  private addressOf: ((offset: number) => string) | undefined;

  constructor(host: HTMLElement, private readonly events: HexGridEvents) {
    this.host = host;
    this.host.classList.add('hx-grid');
    this.host.tabIndex = 0;
    this.host.setAttribute('role', 'grid');
    this.host.setAttribute('aria-label', 'Hex bytes');
    this.host.dataset.column = this.column;
    this.rowsEl = document.createElement('div');
    this.rowsEl.className = 'hx-rows';
    this.sizerEl = document.createElement('div');
    this.sizerEl.className = 'hx-sizer';
    this.host.replaceChildren(this.rowsEl, this.sizerEl);

    this.host.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.host.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.host.addEventListener('keydown', (event) => this.onKey(event));
    this.host.addEventListener('mousedown', (event) => this.onMouseDown(event));
    this.host.addEventListener('mousemove', (event) => this.onMouseMove(event));
    this.host.addEventListener('mouseup', () => this.endDrag());
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.queueResize());
      this.resizeObserver.observe(this.host);
    }
    window.addEventListener('resize', this.onWindowResize);
    window.addEventListener('mouseup', this.onWindowMouseUp);
    this.layout();
  }

  get cursorOffset(): number {
    return this.cursor;
  }

  get bytes(): number {
    return this.bytesPerRow;
  }

  /** Inclusive selected byte range, or undefined when nothing is selected. */
  get selection(): HexSelection | undefined {
    if (this.selectionAnchor === undefined || this.fileLength <= 0) return undefined;
    return {
      start: Math.min(this.selectionAnchor, this.cursor),
      end: Math.max(this.selectionAnchor, this.cursor),
    };
  }

  /** Point the grid at a new ByteSource (or clear it with undefined). */
  setSource(source: ByteSource | undefined, bytesPerRow = this.bytesPerRow, initialOffset = 0): void {
    if (this.destroyed) return;
    this.source = source;
    this.fileLength = source?.length ?? 0;
    this.bytesPerRow = bytesPerRow;
    this.rowCount = hexRowCount(this.fileLength, this.bytesPerRow);
    this.cursor = clampOffset(initialOffset, this.fileLength);
    this.selectionAnchor = undefined;
    this.dragAnchor = undefined;
    this.dragging = false;
    this.annotations = [];
    this.host.removeAttribute('title');
    this.jumpHistory = [this.cursor];
    this.jumpIndex = 0;
    this.wheelAcc = 0;
    this.renderToken++;
    this.layout();
    this.topRow = clampTopRow(Math.floor(this.cursor / this.bytesPerRow), this.rowCount, this.visibleRows);
    // Reuse the existing row elements when the layout has not changed.
    if (this.poolBpr !== this.bytesPerRow || this.rowPool.length !== this.visibleRows + OVERSCAN) this.rebuildPool();
    this.syncScroll();
    this.render();
    this.emitCursor();
    this.emitSelection();
  }

  setBytesPerRow(bytesPerRow: number): void {
    if (this.destroyed || bytesPerRow === this.bytesPerRow) return;
    if (![8, 16, 32].includes(bytesPerRow)) return;
    const at = this.cursor;
    this.bytesPerRow = bytesPerRow;
    this.rowCount = hexRowCount(this.fileLength, this.bytesPerRow);
    this.topRow = clampTopRow(Math.floor(at / bytesPerRow), this.rowCount, this.visibleRows);
    this.layout();
    this.rebuildPool();
    this.syncScroll();
    this.render();
  }

  /** Recompute dimensions after the tab becomes visible or the panel is resized. */
  refreshLayout(): void {
    if (this.destroyed) return;
    const oldVisible = this.visibleRows;
    const oldTop = this.topRow;
    this.layout();
    if (this.visibleRows !== oldVisible || this.rowPool.length !== this.visibleRows + OVERSCAN) this.rebuildPool();
    if (this.visibleRows !== oldVisible || this.topRow !== oldTop) {
      this.syncScroll();
      this.render();
    } else {
      this.syncScroll();
    }
  }

  /** Jump the cursor to an absolute offset and bring that row to the top of the view. */
  goToOffset(offset: number): void {
    if (this.destroyed) return;
    this.recordJump(this.cursor);
    this.cursor = clampOffset(offset, this.fileLength);
    this.recordJump(this.cursor);
    this.selectionAnchor = undefined;
    const row = Math.floor(this.cursor / this.bytesPerRow);
    this.topRow = clampTopRow(row, this.rowCount, this.visibleRows);
    this.syncScroll();
    this.render();
    this.emitCursor();
    this.emitSelection();
  }

  /** Select an inclusive byte range and reveal its first byte. */
  selectRange(start: number, end: number): void {
    if (this.destroyed || this.fileLength <= 0) return;
    this.recordJump(this.cursor);
    const s = clampOffset(Math.min(start, end), this.fileLength);
    const e = clampOffset(Math.max(start, end), this.fileLength);
    this.cursor = s;
    this.selectionAnchor = e;
    this.recordJump(s);
    this.topRow = clampTopRow(Math.floor(s / this.bytesPerRow), this.rowCount, this.visibleRows);
    this.syncScroll();
    this.render();
    this.emitCursor();
    this.emitSelection();
  }

  private recordJump(offset: number): void {
    if (this.jumpHistory[this.jumpIndex] === offset) return;
    this.jumpHistory = this.jumpHistory.slice(0, this.jumpIndex + 1);
    this.jumpHistory.push(offset);
    if (this.jumpHistory.length > 200) this.jumpHistory.shift();
    this.jumpIndex = this.jumpHistory.length - 1;
  }

  private applyJump(delta: -1 | 1): void {
    const next = this.jumpIndex + delta;
    if (next < 0 || next >= this.jumpHistory.length) return;
    this.jumpIndex = next;
    this.cursor = clampOffset(this.jumpHistory[next]!, this.fileLength);
    this.selectionAnchor = undefined;
    this.topRow = clampTopRow(Math.floor(this.cursor / this.bytesPerRow), this.rowCount, this.visibleRows);
    this.syncScroll();
    this.render();
    this.emitCursor();
    this.emitSelection();
  }

  clearSelection(): void {
    if (this.selectionAnchor === undefined) return;
    this.selectionAnchor = undefined;
    this.applySelection();
    this.emitSelection();
  }

  /** Named header field ranges for the selected finding (hover shows the label). */
  setAnnotations(annotations: GridAnnotation[]): void {
    this.annotations = annotations;
    this.applyAnnotations();
    if (!annotations.length) this.host.removeAttribute('title');
  }

  /** Highlight edited byte ranges (current document offsets). */
  setModifiedRanges(ranges: Array<{ start: number; end: number }>): void {
    this.modified = ranges;
    this.applyModified();
  }

  /** Show or hide the optional address column; the formatter comes from the address map. */
  setAddressColumn(visible: boolean, format?: (offset: number) => string): void {
    this.addressVisible = visible;
    this.addressOf = format;
    this.host.classList.toggle('hx-show-addr', visible);
    this.render();
  }

  /**
   * Point the grid at changed content without resetting scroll history or focus.
   * Used after edits and undo/redo where only the length and bytes changed.
   */
  updateContent(source: ByteSource | undefined, length: number, cursor = this.cursor): void {
    if (this.destroyed) return;
    this.source = source;
    this.fileLength = length;
    this.rowCount = hexRowCount(length, this.bytesPerRow);
    this.cursor = clampOffset(cursor, length);
    if (this.selectionAnchor !== undefined) this.selectionAnchor = clampOffset(this.selectionAnchor, length);
    if (!this.jumpHistory.length) this.jumpHistory = [this.cursor];
    this.jumpIndex = Math.min(this.jumpIndex, this.jumpHistory.length - 1);
    this.layout();
    this.syncScroll();
    this.render();
    this.emitCursor();
    this.emitSelection();
  }

  /** Enable or disable keyboard byte entry styling. */
  setEditMode(on: boolean): void {
    this.host.classList.toggle('hx-edit-mode', on);
  }

  /** Move the cursor without adding a jump-history entry (used after typing a byte). */
  moveCursor(offset: number): void {
    if (this.destroyed) return;
    this.selectionAnchor = undefined;
    this.setCursor(clampOffset(offset, this.fileLength));
  }

  focus(): void {
    if (!this.destroyed) this.host.focus();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.renderRaf) cancelAnimationFrame(this.renderRaf);
    this.renderRaf = 0;
    this.renderToken++;
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    window.removeEventListener('mouseup', this.onWindowMouseUp);
    this.rowPool = [];
    this.rowsEl.replaceChildren();
    this.source = undefined;
  }

  // ------------------------------------------------------------------ dimensions

  private layout(): void {
    const measured = this.host.clientHeight;
    this.viewportHeight = Math.max(ROW_HEIGHT, measured > 0 ? measured : ROW_HEIGHT * 16);
    this.rowsEl.style.height = `${this.viewportHeight}px`;
    this.visibleRows = Math.max(1, Math.floor(this.viewportHeight / ROW_HEIGHT));
    this.sizerEl.style.height = `${this.rowCount > this.visibleRows ? SCROLL_HEIGHT : 0}px`;
    this.topRow = clampTopRow(this.topRow, this.rowCount, this.visibleRows);
  }

  private queueResize(): void {
    if (this.resizeQueued || this.destroyed) return;
    this.resizeQueued = true;
    requestAnimationFrame(() => {
      this.resizeQueued = false;
      if (!this.destroyed) this.refreshLayout();
    });
  }

  private scrollMax(): number {
    return Math.max(0, this.host.scrollHeight - this.host.clientHeight);
  }

  private syncScroll(): void {
    const target = rowToScroll(this.topRow, this.scrollMax(), this.rowCount, this.visibleRows);
    if (Math.abs(this.host.scrollTop - target) >= 1) this.host.scrollTop = target;
    this.expectedScroll = this.host.scrollTop;
  }

  // ------------------------------------------------------------------ pool and rendering

  private rebuildPool(): void {
    const need = this.visibleRows + OVERSCAN;
    const frag = document.createDocumentFragment();
    const pool: RowCells[] = [];
    this.poolBpr = this.bytesPerRow;
    for (let i = 0; i < need; i++) {
      const el = document.createElement('div');
      el.className = 'hx-row';
      const off = document.createElement('span');
      off.className = 'hx-off';
      const addr = document.createElement('span');
      addr.className = 'hx-addr';
      const hexWrap = document.createElement('span');
      hexWrap.className = 'hx-hex';
      const textWrap = document.createElement('span');
      textWrap.className = 'hx-text';
      const hex: HTMLSpanElement[] = [];
      const text: HTMLSpanElement[] = [];
      for (let col = 0; col < this.bytesPerRow; col++) {
        const h = document.createElement('span');
        h.className = `hx-byte hx-empty${gapClass(col)}`;
        h.textContent = '   ';
        hexWrap.append(h);
        hex.push(h);
        const t = document.createElement('span');
        t.className = `hx-char hx-empty${gapClass(col)}`;
        t.textContent = ' ';
        textWrap.append(t);
        text.push(t);
      }
      el.append(off, addr, hexWrap, textWrap);
      frag.append(el);
      pool.push({ el, off, addr, hex, text });
    }
    this.rowsEl.replaceChildren(frag);
    this.rowPool = pool;
  }

  /** Coalesce rapid wheel/scroll/keyboard moves into one DOM update per frame. */
  private scheduleRender(): void {
    if (this.renderRaf || this.destroyed) return;
    this.renderRaf = requestAnimationFrame(() => {
      this.renderRaf = 0;
      if (!this.destroyed) this.render();
    });
  }

  private render(): void {
    if (this.destroyed) return;
    if (this.renderRaf) {
      cancelAnimationFrame(this.renderRaf);
      this.renderRaf = 0;
    }
    const token = ++this.renderToken;
    const need = this.visibleRows + OVERSCAN;
    if (this.poolBpr !== this.bytesPerRow || this.rowPool.length !== need) this.rebuildPool();
    const digits = offsetDigits(this.fileLength);
    const pool = this.rowPool;
    for (let i = 0; i < pool.length; i++) {
      const row = pool[i]!;
      const rowIndex = this.topRow + i;
      if (rowIndex >= this.rowCount) {
        row.el.hidden = true;
        continue;
      }
      row.el.hidden = false;
      const base = rowIndex * this.bytesPerRow;
      row.off.textContent = formatOffset(base, digits);
      row.addr.textContent = this.addressVisible && this.addressOf ? this.addressOf(base) : '';
      for (let col = 0; col < this.bytesPerRow; col++) {
        const byteIndex = base + col;
        const h = row.hex[col]!;
        const t = row.text[col]!;
        const gap = gapClass(col);
        if (byteIndex >= this.fileLength) {
          h.textContent = '   ';
          h.className = `hx-byte hx-empty${gap}`;
          t.textContent = ' ';
          t.className = `hx-char hx-empty${gap}`;
        } else {
          // Clear immediately: never leave bytes from another offset visible while loading.
          h.textContent = '·· ';
          h.className = `hx-byte hx-loading${gap}`;
          t.textContent = '·';
          t.className = `hx-char hx-loading${gap}`;
        }
      }
    }
    this.applySelection();
    this.applyAnnotations();
    this.applyModified();
    this.host.dataset.topRow = String(this.topRow);
    this.host.dataset.cursor = String(this.cursor);
    this.events.onView(
      Math.min(this.fileLength, this.topRow * this.bytesPerRow),
      Math.min(this.fileLength, (this.topRow + this.visibleRows) * this.bytesPerRow),
    );
    if (!this.source || this.rowCount === 0 || this.topRow >= this.rowCount) return;

    const rows = Math.min(pool.length, this.rowCount - this.topRow);
    const start = this.topRow * this.bytesPerRow;
    const end = Math.min(this.fileLength, (this.topRow + rows) * this.bytesPerRow);
    this.source.read(start, end).then(
      (bytes) => {
        if (token !== this.renderToken || this.destroyed) return;
        for (let i = 0; i < rows; i++) {
          const row = pool[i]!;
          const base = (this.topRow + i) * this.bytesPerRow;
          for (let col = 0; col < this.bytesPerRow; col++) {
            const byteIndex = base + col;
            if (byteIndex >= this.fileLength) continue;
            const value = bytes[byteIndex - start];
            if (value === undefined) continue;
            const cls = byteClass(value);
            const gap = gapClass(col);
            const cur = byteIndex === this.cursor ? ' hx-cursor' : '';
            const h = row.hex[col]!;
            const t = row.text[col]!;
            h.textContent = `${hexByte(value)} `;
            h.className = `hx-byte hx-${cls}${gap}${cur}`;
            t.textContent = textChar(value);
            t.className = `hx-char hx-${cls}${gap}${cur}`;
          }
        }
        this.applySelection();
        this.applyAnnotations();
        this.applyModified();
      },
      (error: unknown) => {
        if (token !== this.renderToken || this.destroyed) return;
        this.events.onError((error as Error)?.message ?? String(error));
      },
    );
  }

  private applyCursor(): void {
    const pool = this.rowPool;
    for (let i = 0; i < pool.length; i++) {
      const row = pool[i]!;
      if (row.el.hidden) continue;
      const base = (this.topRow + i) * this.bytesPerRow;
      for (let col = 0; col < this.bytesPerRow; col++) {
        const on = base + col === this.cursor;
        row.hex[col]!.classList.toggle('hx-cursor', on);
        row.text[col]!.classList.toggle('hx-cursor', on);
      }
    }
    this.host.dataset.cursor = String(this.cursor);
  }

  private applySelection(): void {
    const sel = this.selection;
    const pool = this.rowPool;
    for (let i = 0; i < pool.length; i++) {
      const row = pool[i]!;
      if (row.el.hidden) continue;
      const base = (this.topRow + i) * this.bytesPerRow;
      for (let col = 0; col < this.bytesPerRow; col++) {
        const byteIndex = base + col;
        const on = sel !== undefined && byteIndex >= sel.start && byteIndex <= sel.end && byteIndex < this.fileLength;
        row.hex[col]!.classList.toggle('hx-sel', on);
        row.text[col]!.classList.toggle('hx-sel', on);
      }
    }
  }

  private applyAnnotations(): void {
    const pool = this.rowPool;
    for (let i = 0; i < pool.length; i++) {
      const row = pool[i]!;
      if (row.el.hidden) continue;
      const base = (this.topRow + i) * this.bytesPerRow;
      for (let col = 0; col < this.bytesPerRow; col++) {
        const byteIndex = base + col;
        const ann = this.annotations.find((a) => byteIndex >= a.start && byteIndex <= a.end);
        const n = ann ? ((ann.shade ?? 0) & 1) + 1 : 0;
        for (const cell of [row.hex[col]!, row.text[col]!]) {
          cell.classList.toggle('hx-field-1', n === 1);
          cell.classList.toggle('hx-field-2', n === 2);
        }
      }
    }
  }

  private applyModified(): void {
    if (!this.modified.length) {
      for (const row of this.rowPool) {
        for (let col = 0; col < this.bytesPerRow; col++) {
          row.hex[col]?.classList.remove('hx-mod');
          row.text[col]?.classList.remove('hx-mod');
        }
      }
      return;
    }
    const isMod = (idx: number): boolean => {
      let lo = 0;
      let hi = this.modified.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const r = this.modified[mid]!;
        if (idx < r.start) hi = mid - 1;
        else if (idx >= r.end) lo = mid + 1;
        else return true;
      }
      return false;
    };
    const pool = this.rowPool;
    for (let i = 0; i < pool.length; i++) {
      const row = pool[i]!;
      if (row.el.hidden) continue;
      const base = (this.topRow + i) * this.bytesPerRow;
      for (let col = 0; col < this.bytesPerRow; col++) {
        const on = base + col < this.fileLength && isMod(base + col);
        row.hex[col]!.classList.toggle('hx-mod', on);
        row.text[col]!.classList.toggle('hx-mod', on);
      }
    }
  }

  private emitCursor(): void {
    this.host.dataset.cursor = String(this.cursor);
    this.events.onCursor(this.cursor);
  }

  private emitSelection(): void {
    this.events.onSelection(this.selection);
  }

  // ------------------------------------------------------------------ navigation

  private setCursor(offset: number): void {
    const next = clampOffset(offset, this.fileLength);
    this.cursor = next;
    const row = Math.floor(this.cursor / this.bytesPerRow);
    let top = this.topRow;
    if (row < top) top = row;
    else if (row >= top + this.visibleRows && this.visibleRows > 0) top = row - this.visibleRows + 1;
    top = clampTopRow(top, this.rowCount, this.visibleRows);
    if (top !== this.topRow) {
      this.topRow = top;
      this.syncScroll();
      this.scheduleRender();
    } else {
      this.applyCursor();
      this.applySelection();
    }
    this.emitCursor();
    this.emitSelection();
  }

  private moveTopRows(delta: number): void {
    const next = clampTopRow(this.topRow + delta, this.rowCount, this.visibleRows);
    if (next === this.topRow) return;
    this.topRow = next;
    this.syncScroll();
    this.scheduleRender();
  }

  private onScroll(): void {
    if (this.destroyed) return;
    const top = this.host.scrollTop;
    if (Math.abs(top - this.expectedScroll) < 1.5) return;
    const row = scrollToRow(top, this.scrollMax(), this.rowCount, this.visibleRows);
    this.expectedScroll = top;
    if (row === this.topRow) return;
    this.topRow = row;
    this.scheduleRender();
  }

  private onWheel(event: WheelEvent): void {
    if (event.ctrlKey || this.destroyed) return;
    event.preventDefault();
    let dy = event.deltaY;
    if (event.deltaMode === 1) dy *= ROW_HEIGHT;
    else if (event.deltaMode === 2) dy *= ROW_HEIGHT * this.visibleRows;
    this.wheelAcc += dy;
    const steps = Math.trunc(this.wheelAcc / ROW_HEIGHT);
    if (!steps) return;
    this.wheelAcc -= steps * ROW_HEIGHT;
    this.moveTopRows(steps);
  }

  private onKey(event: KeyboardEvent): void {
    const key = event.key;
    const mod = event.ctrlKey || event.metaKey;
    if (key === 'Escape') {
      if (this.selectionAnchor !== undefined) {
        event.preventDefault();
        this.clearSelection();
      }
      return;
    }
    if (key === 'Tab') {
      event.preventDefault();
      this.column = this.column === 'hex' ? 'text' : 'hex';
      this.host.dataset.column = this.column;
      return;
    }
    if (event.altKey && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      event.preventDefault();
      this.applyJump(key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    const nav = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];
    if (!nav.includes(key)) return;
    event.preventDefault();
    if (this.fileLength === 0) return;
    const bpr = this.bytesPerRow;
    const row = Math.floor(this.cursor / bpr);
    const col = this.cursor % bpr;
    let target = this.cursor;
    switch (key) {
      case 'ArrowLeft':
        target = this.cursor - 1;
        break;
      case 'ArrowRight':
        target = this.cursor + 1;
        break;
      case 'ArrowUp':
        target = (row - 1) * bpr + col;
        break;
      case 'ArrowDown':
        target = (row + 1) * bpr + col;
        break;
      case 'PageUp':
        target = (row - this.visibleRows) * bpr + col;
        break;
      case 'PageDown':
        target = (row + this.visibleRows) * bpr + col;
        break;
      case 'Home':
        target = mod ? 0 : row * bpr;
        break;
      case 'End':
        target = mod ? this.fileLength - 1 : Math.min(this.fileLength - 1, row * bpr + bpr - 1);
        break;
      default:
        return;
    }
    if (event.shiftKey) {
      if (this.selectionAnchor === undefined) this.selectionAnchor = this.cursor;
    } else {
      this.selectionAnchor = undefined;
    }
    this.setCursor(target);
  }

  private cellAt(target: EventTarget | null): number | undefined {
    const el = target as HTMLElement | null;
    if (!el) return undefined;
    const rowEl = el.closest('.hx-row') as HTMLElement | null;
    if (!rowEl) return undefined;
    const index = this.rowPool.findIndex((r) => r.el === rowEl);
    if (index < 0) return undefined;
    const cell = el.closest('.hx-byte, .hx-char') as HTMLElement | null;
    if (!cell) return undefined;
    const row = this.rowPool[index]!;
    const col = row.hex.indexOf(cell as HTMLSpanElement);
    const textCol = col >= 0 ? col : row.text.indexOf(cell as HTMLSpanElement);
    if (textCol < 0) return undefined;
    const byteIndex = (this.topRow + index) * this.bytesPerRow + textCol;
    return byteIndex >= 0 && byteIndex < this.fileLength ? byteIndex : undefined;
  }

  private onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    const byte = this.cellAt(event.target);
    if (byte === undefined) return;
    event.preventDefault();
    this.host.focus();
    if (event.shiftKey) {
      if (this.selectionAnchor === undefined) this.selectionAnchor = this.cursor;
      this.setCursor(byte);
      return;
    }
    this.dragging = true;
    this.dragAnchor = byte;
    this.selectionAnchor = undefined;
    this.setCursor(byte);
    this.emitSelection();
  }

  private onMouseMove(event: MouseEvent): void {
    if (!this.dragging || this.dragAnchor === undefined || (event.buttons & 1) === 0) {
      const byte = this.cellAt(event.target);
      const ann = byte === undefined ? undefined : this.annotations.find((a) => byte >= a.start && byte <= a.end);
      if (ann) this.host.title = ann.label;
      else this.host.removeAttribute('title');
      return;
    }
    const byte = this.cellAt(event.target);
    if (byte === undefined || byte === this.cursor) return;
    this.selectionAnchor = this.dragAnchor;
    this.setCursor(byte);
  }

  private endDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.dragAnchor = undefined;
    if (this.selectionAnchor === this.cursor) this.selectionAnchor = undefined;
    this.applySelection();
    this.emitSelection();
  }
}
