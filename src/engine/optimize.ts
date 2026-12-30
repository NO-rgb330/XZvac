/** Small deterministic performance helpers: hashing, caches, sampling and timing. */
export function hashText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  h1 ^= len;
  h2 ^= len;
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + len.toString(36);
}

export function byteLengthUtf8(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** Least-recently-used cache with an optional size accounting function. */
export class LruCache<K, V> {
  private map = new Map<K, { value: V; weight: number }>();
  private total = 0;
  private readonly maxEntries: number;
  private readonly maxWeight: number;
  private readonly weigh: (value: V) => number;
  hits = 0;
  misses = 0;

  constructor(maxEntries = 64, maxWeight = Infinity, weigh: (value: V) => number = () => 1) {
    this.maxEntries = maxEntries;
    this.maxWeight = maxWeight;
    this.weigh = weigh;
  }

  get(key: K): V | undefined {
    const hit = this.map.get(key);
    if (!hit) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: K, value: V): void {
    const weight = this.weigh(value);
    const existing = this.map.get(key);
    if (existing) {
      this.total -= existing.weight;
      this.map.delete(key);
    }
    this.map.set(key, { value, weight });
    this.total += weight;
    while (this.map.size > this.maxEntries || this.total > this.maxWeight) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      const k = oldest.value;
      const v = this.map.get(k);
      if (!v) break;
      this.map.delete(k);
      this.total -= v.weight;
    }
  }

  clear(): void {
    this.map.clear();
    this.total = 0;
  }

  size(): number {
    return this.map.size;
  }

  stats(): { entries: number; weight: number; hits: number; misses: number } {
    return { entries: this.map.size, weight: this.total, hits: this.hits, misses: this.misses };
  }
}

export interface TimingRecord {
  [key: string]: number;
}

/** Collects named timings around synchronous phases. */
export class Timer {
  private last = performance.now();
  private marks: Record<string, number> = {};

  lap(name: string): number {
    const now = performance.now();
    const ms = Math.round((now - this.last) * 100) / 100;
    this.marks[name] = (this.marks[name] ?? 0) + ms;
    this.last = now;
    return ms;
  }

  record(): TimingRecord {
    return { ...this.marks };
  }
}

/** Bound work on large inputs: keep the head and tail of a long text for heuristics. */
export function sampleText(text: string, maxChars = 64_000): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const head = Math.floor(maxChars * 0.62);
  const tail = maxChars - head - 40;
  return { text: `${text.slice(0, head)}\n/* ...sampled... */\n${text.slice(Math.max(head, text.length - tail))}`, truncated: true };
}

/** Decide whether full parsing is affordable; very large files get a bounded sample. */
export function parseBudgetFor(text: string): { text: string; truncated: boolean; reason?: string } {
  if (text.length <= 400_000) return { text, truncated: false };
  if (text.length <= 2_000_000) {
    const s = sampleText(text, 380_000);
    return { ...s, ...(s.truncated ? { reason: 'file over 400 KB: heuristics sampled head and tail' } : {}) };
  }
  const s = sampleText(text, 240_000);
  return { ...s, ...(s.truncated ? { reason: 'file over 2 MB: heuristics sampled head and tail' } : {}) };
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) return [[...items]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function uniqSorted(items: Iterable<string>): string[] {
  return [...new Set(items)].sort((a, b) => a.localeCompare(b));
}

export function take<T>(items: readonly T[], limit: number): T[] {
  return items.length <= limit ? [...items] : items.slice(0, limit);
}

/** A tiny deterministic string interning pool to cut duplicate strings in large graphs. */
export class StringPool {
  private set = new Set<string>();

  intern(s: string): string {
    if (this.set.has(s)) return s;
    this.set.add(s);
    return s;
  }

  size(): number {
    return this.set.size;
  }
}

/** Sort object keys deterministically into a new object. */
export function sortedRecord<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(record).sort((a, b) => a.localeCompare(b))) out[k] = record[k]!;
  return out;
}

/** Compare two path lists and classify additions/removals/changes by companion hash map. */
export function diffFileSets(oldPaths: string[], newPaths: string[]): { added: string[]; removed: string[]; unchanged: string[] } {
  const a = new Set(oldPaths);
  const b = new Set(newPaths);
  return {
    added: newPaths.filter((p) => !a.has(p)).sort(),
    removed: oldPaths.filter((p) => !b.has(p)).sort(),
    unchanged: newPaths.filter((p) => a.has(p)).sort(),
  };
}

/** Running statistics helper for deterministic severity scoring. */
export function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[pos]!;
}

/** Memoise a pure function by its string arguments (bounded). */
export function memoizeByArgs<A extends string[], R>(fn: (...args: A) => R, maxEntries = 24): (...args: A) => R {
  const cache = new LruCache<string, R>(maxEntries);
  return (...args: A): R => {
    const key = args.join('\u0001');
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const value = fn(...args);
    cache.set(key, value);
    return value;
  };
}

/** Parse integer budget strings like "8k", "1.5m" or plain numbers. */
export function parseSize(text: string, fallback: number): number {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmg]?)b?\s*$/i.exec(text);
  if (!m) return fallback;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  const mult = unit === 'k' ? 1024 : unit === 'm' ? 1024 * 1024 : unit === 'g' ? 1024 * 1024 * 1024 : 1;
  return Math.round(n * mult);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Normalise line endings while keeping track of the dominant style. */
export function lineEndingStyle(text: string): 'lf' | 'crlf' | 'mixed' | 'none' {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
  if (!crlf && !lf) return 'none';
  if (crlf && lf) return 'mixed';
  return crlf ? 'crlf' : 'lf';
}

/** Safe cap helper with explicit reason reporting. */
export function capped<T>(items: T[], max: number, label: string, limits: string[]): T[] {
  if (items.length <= max) return items;
  limits.push(`${label} capped at ${max} of ${items.length}`);
  return items.slice(0, max);
}
