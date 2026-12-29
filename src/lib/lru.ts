export class Lru<K, V> {
  private map = new Map<K, { v: V; size: number }>();
  private total = 0;

  constructor(
    private max: number,
    private readonly dispose: (v: V) => void = () => {},
  ) {}

  get size(): number {
    return this.total;
  }

  get limit(): number {
    return this.max;
  }

  /** Trim the cache to a new byte budget (used by the idle governor). */
  setLimit(max: number): void {
    this.max = max;
    this.trim();
  }

  get(k: K): V | undefined {
    const e = this.map.get(k);
    if (!e) return undefined;
    this.map.delete(k);
    this.map.set(k, e);
    return e.v;
  }

  set(k: K, v: V, size: number): void {
    this.delete(k);
    if (size > this.max) return;
    this.map.set(k, { v, size });
    this.total += size;
    this.trim();
  }

  keys(): IterableIterator<K> {
    return this.map.keys();
  }

  delete(k: K): void {
    const e = this.map.get(k);
    if (!e) return;
    this.map.delete(k);
    this.total -= e.size;
    this.dispose(e.v);
  }

  clear(): void {
    for (const k of [...this.map.keys()]) this.delete(k);
  }

  private trim(): void {
    for (const oldest of this.map.keys()) {
      if (this.total <= this.max) break;
      this.delete(oldest);
    }
  }
}
