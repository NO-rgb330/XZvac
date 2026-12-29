import type { MovedBlock, Op } from './types';

/** Blocks of at least `min` lines that were removed in one place and added in another. */
export function movedBlocks(ops: Op[], min = 3): MovedBlock[] {
  const added = new Map<string, number[]>();
  ops.forEach((o, i) => {
    if (o.type !== 'insert') return;
    const key = o.text.trim();
    if (!key) return;
    const list = added.get(key);
    if (list) list.push(i);
    else added.set(key, [i]);
  });
  const used = new Set<number>();
  const out: MovedBlock[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.type !== 'delete') continue;
    for (const j of added.get(ops[i]!.text.trim()) ?? []) {
      let n = 0;
      while (
        ops[i + n]?.type === 'delete' &&
        ops[j + n]?.type === 'insert' &&
        !used.has(j + n) &&
        ops[i + n]!.text.trim() === ops[j + n]!.text.trim() &&
        ops[i + n]!.text.trim() !== ''
      ) {
        n++;
      }
      if (n >= min) {
        for (let k = 0; k < n; k++) used.add(j + k);
        const oldLine = ops[i]!.oldLine ?? 1;
        const newLine = ops[j]!.newLine ?? 1;
        out.push({ oldLine, newLine, length: n });
        i += n - 1;
        break;
      }
    }
  }
  return out;
}
