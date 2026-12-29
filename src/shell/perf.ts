import { Histogram } from '../lib/util';

/** Core-side measurements shown by `perf`. Nothing here is fabricated: an empty histogram reports "not measured yet". */
export const perf = {
  termWrite: new Histogram(512),
  vfsRead: new Histogram(512),
  vfsWrite: new Histogram(512),
  idbCommit: new Histogram(512),
  journalAppend: new Histogram(512),
  commandMs: new Map<string, Histogram>(),
  import: null as null | { bytes: number; files: number; ms: number; at: number },
  bench: null as null | { name: string; at: number; lines: string[] },
  lastIdleAt: 0,
};

export function recordCommand(name: string, ms: number): void {
  let h = perf.commandMs.get(name);
  if (!h) perf.commandMs.set(name, (h = new Histogram(128)));
  h.add(ms);
}

/** Simple timing wrapper for internal phases. */
export function timed<T>(name: string, budgetMs: number, run: () => Promise<T>, log: (msg: string) => void): Promise<T> {
  const t0 = performance.now();
  return run().finally(() => {
    const ms = performance.now() - t0;
    if (ms > budgetMs) log(`slow: ${name} took ${ms.toFixed(0)} ms (budget ${budgetMs})`);
  });
}
