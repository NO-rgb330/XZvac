/**
 * Offset expressions used by `hex <file> [offset]` and the Go to field:
 * decimal, 0x hex, suffixes (64K, 2M, 1G, 512KB, 2MiB), relative (+32, -16),
 * `end`, `end-16` and `end+8`. Values are returned unclamped so callers can
 * distinguish an explicit offset from EOF; clampOffset() maps it to a byte.
 */
const UNITS: Record<string, number> = {
  '': 1,
  b: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
};

const DECIMAL = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i;
const HEX = /^0x([0-9a-f]+)$/i;

/** Parse a non-negative magnitude such as 1024, 0x400, 64K or 2M. */
export function parseMagnitude(text: string): number | undefined {
  const clean = text.trim();
  const hex = HEX.exec(clean);
  if (hex) {
    const value = Number.parseInt(hex[1]!, 16);
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  const dec = DECIMAL.exec(clean);
  if (!dec) return undefined;
  const unit = (dec[2] ?? '').toLowerCase();
  const mult = UNITS[unit];
  if (mult === undefined) return undefined;
  const raw = Number(dec[1]) * mult;
  if (!Number.isFinite(raw) || raw < 0) return undefined;
  const value = Math.round(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export interface OffsetOptions {
  /** File length; `end` resolves to this value. */
  length: number;
  /** Cursor offset for relative expressions (default 0). */
  current?: number;
}

/** Parse a go-to / command-line offset expression. Returns undefined on bad input. */
export function parseOffset(text: string, opts: OffsetOptions): number | undefined {
  const raw = text.trim().replace(/\s+/g, ' ');
  if (!raw) return undefined;
  const end = /^end(?:\s*([+-])\s*(.+))?$/i.exec(raw);
  if (end) {
    if (!end[1]) return opts.length;
    const mag = parseMagnitude(end[2]!);
    if (mag === undefined) return undefined;
    const value = end[1] === '-' ? opts.length - mag : opts.length + mag;
    return Number.isSafeInteger(value) ? value : undefined;
  }
  const rel = /^([+-])\s*(.+)$/.exec(raw);
  if (rel) {
    const mag = parseMagnitude(rel[2]!);
    if (mag === undefined) return undefined;
    const value = (opts.current ?? 0) + (rel[1] === '-' ? -mag : mag);
    return Number.isSafeInteger(value) ? value : undefined;
  }
  return parseMagnitude(raw);
}

/** Clamp an offset to a valid byte position; an empty file resolves to 0. */
export function clampOffset(offset: number, length: number): number {
  if (!Number.isFinite(offset)) return 0;
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, Math.trunc(offset)));
}

/** Clamp a row to the scrollable top range (last page can start at 0). */
export function clampTopRow(row: number, totalRows: number, visibleRows: number): number {
  return Math.min(Math.max(0, totalRows - visibleRows), Math.max(0, row));
}
