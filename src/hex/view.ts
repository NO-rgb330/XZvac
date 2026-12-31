/** Pure formatting and scrolling maths for the Hex grid. */
export type ByteClass = 'zero' | 'erased' | 'print' | 'space' | 'control' | 'high';

export function byteClass(byte: number): ByteClass {
  if (byte === 0) return 'zero';
  if (byte === 0xff) return 'erased';
  if (byte >= 0x20 && byte <= 0x7e) return 'print';
  if (byte === 0x09 || byte === 0x0a || byte === 0x0d) return 'space';
  if (byte < 0x20 || byte === 0x7f) return 'control';
  return 'high';
}

export function hexByte(byte: number): string {
  return byte.toString(16).toUpperCase().padStart(2, '0');
}

export function textChar(byte: number): string {
  return byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.';
}

/** Offset column width: 8 hex digits, widening in pairs only when the file needs it. */
export function offsetDigits(length: number): number {
  const max = length > 0 ? length - 1 : 0;
  return Math.max(8, Math.ceil(max.toString(16).length / 2) * 2);
}

export function formatOffset(offset: number, digits: number): string {
  return offset.toString(16).toUpperCase().padStart(digits, '0');
}

export function hexRowCount(length: number, bytesPerRow: number): number {
  if (length <= 0 || bytesPerRow <= 0) return 0;
  return Math.ceil(length / bytesPerRow);
}

/**
 * Map a proportional scrollbar position to a row. The scrollbar is a fixed-height
 * proxy (browsers cap element heights), so a 1 GB file never needs a tall spacer.
 */
export function scrollToRow(
  scrollTop: number,
  scrollMax: number,
  totalRows: number,
  visibleRows: number,
): number {
  const lastTop = Math.max(0, totalRows - visibleRows);
  if (scrollMax <= 0 || lastTop <= 0) return 0;
  const f = Math.min(1, Math.max(0, scrollTop / scrollMax));
  return Math.round(f * lastTop);
}

/** Inverse of scrollToRow: where the scrollbar sits for a given top row. */
export function rowToScroll(
  row: number,
  scrollMax: number,
  totalRows: number,
  visibleRows: number,
): number {
  const lastTop = Math.max(0, totalRows - visibleRows);
  if (scrollMax <= 0 || lastTop <= 0) return 0;
  const f = Math.min(1, Math.max(0, row / lastTop));
  return Math.round(f * scrollMax);
}

/** Pixel height for one grid row (matches CSS). */
export const ROW_HEIGHT = 20;
