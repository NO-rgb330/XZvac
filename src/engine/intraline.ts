import type { Op, Span } from './types';
import { diffOps } from './diff';

/** Words, runs of whitespace, or one punctuation mark each. */
export const tokens = (line: string): string[] => line.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) ?? [];

/** Dice similarity over token COUNTS (a multiset), so repeated tokens are not lost. */
export function similarity(a: string[], b: string[]): number {
  const count = new Map<string, number>();
  let na = 0;
  let nb = 0;
  let shared = 0;
  for (const t of a) {
    if (t.trim()) {
      count.set(t, (count.get(t) ?? 0) + 1);
      na++;
    }
  }
  for (const t of b) {
    if (t.trim()) {
      nb++;
      const c = count.get(t) ?? 0;
      if (c > 0) {
        shared++;
        count.set(t, c - 1);
      }
    }
  }
  return na + nb ? (2 * shared) / (na + nb) : 0;
}

/**
 * Pair delete and insert lines inside a changed block (best match within a small
 * forward window, pairs never cross) and attach token-level spans to both.
 */
export function annotate(ops: Op[], threshold = 0.55, maxLine = 1000): void {
  for (let i = 0; i < ops.length; ) {
    if (ops[i]!.type === 'equal') {
      i++;
      continue;
    }
    const dels: Op[] = [];
    const inss: Op[] = [];
    for (; i < ops.length && ops[i]!.type !== 'equal'; i++) (ops[i]!.type === 'delete' ? dels : inss).push(ops[i]!);
    const insTokens = new Map<number, string[]>();
    let next = 0; // pairs never cross
    for (const d of dels) {
      if (d.text.length > maxLine) continue;
      const dt = tokens(d.text);
      let best = -1;
      let score = threshold;
      for (let j = next; j < Math.min(inss.length, next + 8); j++) {
        let it = insTokens.get(j);
        if (!it) {
          it = tokens(inss[j]!.text);
          insTokens.set(j, it);
        }
        const s = similarity(dt, it);
        if (s >= score) {
          best = j;
          score = s;
        }
      }
      if (best < 0) continue;
      const ins = inss[best]!;
      next = best + 1;
      const inner = diffOps(dt, tokens(ins.text), { patience: false }).ops;
      const spans = (keep: 'delete' | 'insert'): Span[] =>
        inner
          .filter((o) => o.type === 'equal' || o.type === keep)
          .reduce<Span[]>((acc, o) => {
            const changed = o.type !== 'equal';
            const last = acc[acc.length - 1];
            if (last && last.changed === changed) last.text += o.text;
            else acc.push({ text: o.text, changed });
            return acc;
          }, []);
      d.spans = spans('delete');
      ins.spans = spans('insert');
    }
  }
}
