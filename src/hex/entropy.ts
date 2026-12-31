/**
 * Shannon entropy and progressive whole-file map data (pure, no DOM).
 * Windows are at least 1024 bytes and normally 4096 so random/compressed
 * windows reach the high band; windows are aggregated into at most 1024 bins
 * (mean + max) and byte-class counts so the canvas never needs a tall element.
 */
import type { ByteSource } from './source';

export interface EntropyMapData {
  windowSize: number;
  bins: number;
  windows: number;
  /** Windows processed so far. */
  computed: number;
  /** Mean entropy per bin (0 when binWindows is 0). */
  mean: number[];
  /** Maximum window entropy per bin. */
  max: number[];
  /** Six byte-class totals per bin: zero, erased, printable, space, control, high. */
  classes: number[];
  /** Number of windows aggregated into each bin so far. */
  binWindows: number[];
}

export interface EntropyOptions {
  windowSize?: number;
  bins?: number;
  chunkSize?: number;
  onProgress?: (done: number, total: number, computed: number) => void;
  onMap?: (map: EntropyMapData, final: boolean) => void;
  cancelled?: () => boolean;
}

export interface EntropyOutcome {
  map: EntropyMapData;
  cancelled: boolean;
  scanned: number;
  total: number;
}

export const MIN_WINDOW = 1024;
export const DEFAULT_WINDOW = 4096;
export const MAX_BINS = 1024;

/** Shannon entropy in bits per byte. */
export function entropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const count = new Uint32Array(256);
  for (const v of bytes) count[v]!++;
  let h = 0;
  for (const c of count) {
    if (c === 0) continue;
    const p = c / bytes.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export type EntropyLabel = 'padding or very repetitive' | 'structured data or text' | 'often machine code' | 'compressed or encrypted';

/** Honest entropy hint; it cannot tell compression from encryption. */
export function entropyLabel(value: number): EntropyLabel {
  if (value < 1) return 'padding or very repetitive';
  if (value < 5) return 'structured data or text';
  if (value <= 7.2) return 'often machine code';
  return 'compressed or encrypted';
}

export const BYTE_CLASS_NAMES = ['zero', 'erased', 'printable', 'whitespace', 'control', 'high'] as const;
export type MapByteClass = (typeof BYTE_CLASS_NAMES)[number];

/** Accumulate a 256-entry histogram into the six map byte classes. */
function classCounts(counts: Uint32Array): [number, number, number, number, number, number] {
  let printable = 0;
  for (let i = 0x20; i <= 0x7e; i++) printable += counts[i]!;
  const space = counts[9]! + counts[10]! + counts[13]!;
  let control = 0;
  for (let i = 1; i < 0x20; i++) {
    if (i !== 9 && i !== 10 && i !== 13) control += counts[i]!;
  }
  control += counts[0x7f]!;
  let high = 0;
  for (let i = 0x80; i <= 0xfe; i++) high += counts[i]!;
  return [counts[0]!, counts[0xff]!, printable, space, control, high];
}

function mapSnapshot(
  windowSize: number,
  bins: number,
  windows: number,
  computed: number,
  sums: Float64Array,
  maxes: Float64Array,
  classes: Float64Array,
  binWindows: Uint32Array,
): EntropyMapData {
  const mean = new Array<number>(bins);
  const max = new Array<number>(bins);
  const cls = new Array<number>(bins * 6);
  const bw = new Array<number>(bins);
  for (let i = 0; i < bins; i++) {
    const n = binWindows[i]!;
    bw[i] = n;
    mean[i] = n ? sums[i]! / n : 0;
    max[i] = maxes[i]!;
    for (let k = 0; k < 6; k++) cls[i * 6 + k] = classes[i * 6 + k]!;
  }
  return { windowSize, bins, windows, computed, mean, max, classes: cls, binWindows: bw };
}

/** Stream the file in aligned chunks and build the entropy/byte-class map. */
export async function computeEntropyMap(source: ByteSource, opts: EntropyOptions = {}): Promise<EntropyOutcome> {
  const total = source.length;
  const windowSize = Math.max(MIN_WINDOW, Math.floor(opts.windowSize ?? DEFAULT_WINDOW));
  const windows = total > 0 ? Math.ceil(total / windowSize) : 0;
  const bins = windows > 0 ? Math.min(windows, Math.max(1, Math.min(MAX_BINS, Math.floor(opts.bins ?? MAX_BINS)))) : 0;
  const sums = new Float64Array(bins);
  const maxes = new Float64Array(bins);
  const classes = new Float64Array(bins * 6);
  const binWindows = new Uint32Array(bins);
  const counts = new Uint32Array(256);
  const chunkWindows = Math.max(1, Math.floor((opts.chunkSize ?? 2 * 1024 * 1024) / windowSize));
  const step = chunkWindows * windowSize;
  let computed = 0;
  let scanned = 0;
  let cancelled = false;
  let lastMap = 0;

  const snapshot = (): EntropyMapData => mapSnapshot(windowSize, bins, windows, computed, sums, maxes, classes, binWindows);

  for (let offset = 0; offset < total; offset += step) {
    if (opts.cancelled?.()) {
      cancelled = true;
      break;
    }
    const end = Math.min(total, offset + step);
    const chunk = await source.read(offset, end);
    if (!chunk.length) break;
    for (let pos = 0; pos < chunk.length; pos += windowSize) {
      if (opts.cancelled?.()) {
        cancelled = true;
        break;
      }
      const slice = chunk.subarray(pos, Math.min(chunk.length, pos + windowSize));
      const len = slice.length;
      counts.fill(0);
      for (let i = 0; i < len; i++) {
        const b = slice[i]!;
        counts[b] = counts[b]! + 1;
      }
      let h = 0;
      for (let i = 0; i < 256; i++) {
        const c = counts[i]!;
        if (c === 0) continue;
        const p = c / len;
        h -= p * Math.log2(p);
      }
      const windowIndex = computed;
      const bin = windows > 0 ? Math.min(bins - 1, Math.floor((windowIndex * bins) / windows)) : 0;
      sums[bin] = sums[bin]! + h;
      if (h > maxes[bin]!) maxes[bin] = h;
      binWindows[bin] = binWindows[bin]! + 1;
      const cls = classCounts(counts);
      for (let k = 0; k < 6; k++) classes[bin * 6 + k] = classes[bin * 6 + k]! + cls[k]!;
      computed++;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (opts.onMap && (computed === windows || now - lastMap >= 100)) {
        lastMap = now;
        opts.onMap(snapshot(), computed === windows);
      }
      if (cancelled) break;
    }
    scanned = Math.min(total, offset + chunk.length);
    opts.onProgress?.(scanned, total, computed);
    if (cancelled) break;
  }
  if (opts.cancelled?.()) cancelled = true;
  const map = snapshot();
  if (opts.onMap) opts.onMap(map, true);
  return { map, cancelled, scanned, total };
}
