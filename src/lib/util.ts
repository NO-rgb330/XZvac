/** Serialise async work through a promise chain (a tiny mutex). */
export function mutex(): <T>(fn: () => Promise<T> | T) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T> | T): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };
}

/** Run async work over an iterable with bounded concurrency. */
export async function mapLimit<T>(
  items: Iterable<T>,
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const it = items[Symbol.iterator]();
  let index = 0;
  const lane = async () => {
    for (let n = it.next(); !n.done; n = it.next()) {
      signal?.throwIfAborted();
      await fn(n.value, index++);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, 64)) }, lane));
}

export class Batcher<T> {
  private items: T[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly sink: (batch: T[]) => Promise<void>,
    private readonly max = 50,
    private readonly ms = 100,
  ) {}

  add(item: T): void {
    this.items.push(item);
    if (this.items.length >= this.max) void this.flush();
    else this.timer ??= setTimeout(() => void this.flush(), this.ms);
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.items.splice(0);
    if (batch.length) {
      this.chain = this.chain
        .then(() => this.sink(batch))
        .catch((e) => {
          console.error('batcher sink failed', e);
        });
    }
    return this.chain;
  }
}

export class Histogram {
  private ring: number[] = [];
  private i = 0;

  constructor(private readonly size = 1024) {}

  add(value: number): void {
    this.ring[this.i++ % this.size] = value;
  }

  /** Number of samples currently kept (bounded by the ring size). */
  get count(): number {
    return this.ring.length;
  }

  percentile(p: number): number | undefined {
    if (!this.ring.length) return undefined;
    const sorted = [...this.ring].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  }

  mean(): number | undefined {
    if (!this.ring.length) return undefined;
    return this.ring.reduce((a, b) => a + b, 0) / this.ring.length;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function nowIso(): string {
  return new Date().toISOString();
}
