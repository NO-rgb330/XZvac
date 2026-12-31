/**
 * Random-access byte sources for the Hex Analyser. Everything here is pure logic
 * (no DOM) and runs in Node so it can be unit tested directly.
 */
import { Lru } from '../lib/lru';

export interface ByteSource {
  readonly length: number;
  /** Copy of bytes in [start, end). The range is clamped to the source. */
  read(start: number, end: number): Promise<Uint8Array>;
}

export class BlobSource implements ByteSource {
  constructor(private readonly blob: Blob) {}

  get length(): number {
    return this.blob.size;
  }

  async read(start: number, end: number): Promise<Uint8Array> {
    const a = Math.max(0, Math.min(start, this.length));
    const b = Math.max(a, Math.min(end, this.length));
    if (b <= a) return new Uint8Array(0);
    return new Uint8Array(await this.blob.slice(a, b).arrayBuffer());
  }
}

export const PAGE_SIZE = 64 * 1024;
export const PAGE_CACHE_BYTES = 32 * 1024 * 1024;

/**
 * 64 KB page cache over any ByteSource. The LRU is bounded in bytes (32 MB by
 * default); reads never keep a second full copy of the file, and a failed read
 * is never cached so the user can retry after the blob becomes readable again.
 */
export class PagedSource implements ByteSource {
  readonly length: number;
  private readonly pages: Lru<number, Uint8Array>;
  private readonly pending = new Map<number, Promise<Uint8Array>>();
  private generation = 0;

  constructor(
    private readonly source: ByteSource,
    cacheBytes = PAGE_CACHE_BYTES,
  ) {
    this.length = source.length;
    this.pages = new Lru(Math.max(PAGE_SIZE, Math.floor(cacheBytes)), () => undefined);
  }

  private page(index: number): Promise<Uint8Array> {
    const hit = this.pages.get(index);
    if (hit) return Promise.resolve(hit);
    const waiting = this.pending.get(index);
    if (waiting) return waiting;
    const start = index * PAGE_SIZE;
    const gen = this.generation;
    const request = this.source
      .read(start, Math.min(this.length, start + PAGE_SIZE))
      .then(
        (bytes) => {
          if (this.pending.get(index) === request) this.pending.delete(index);
          if (gen === this.generation) this.pages.set(index, bytes, bytes.length);
          return bytes;
        },
        (error: unknown) => {
          if (this.pending.get(index) === request) this.pending.delete(index);
          throw error;
        },
      );
    this.pending.set(index, request);
    return request;
  }

  async read(start: number, end: number): Promise<Uint8Array> {
    const a = Math.max(0, Math.min(start, this.length));
    const b = Math.max(a, Math.min(end, this.length));
    if (b <= a) return new Uint8Array(0);
    const first = Math.floor(a / PAGE_SIZE);
    const last = Math.floor((b - 1) / PAGE_SIZE);
    if (first === last) {
      const page = await this.page(first);
      const from = a - first * PAGE_SIZE;
      return page.slice(from, from + (b - a));
    }
    const out = new Uint8Array(b - a);
    let at = 0;
    for (let index = first; index <= last; index++) {
      const page = await this.page(index);
      const pageStart = index * PAGE_SIZE;
      const from = Math.max(a, pageStart) - pageStart;
      const to = Math.min(b, pageStart + page.length) - pageStart;
      if (to <= from) break;
      out.set(page.subarray(from, to), at);
      at += to - from;
    }
    return at === out.length ? out : out.slice(0, at);
  }

  /** Drop cached pages; in-flight reads from before this call are not cached. */
  invalidate(): void {
    this.generation++;
    this.pending.clear();
    this.pages.clear();
  }
}
