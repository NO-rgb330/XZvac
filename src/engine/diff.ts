import type { Op } from './types';
import { intern, myers, type Marks } from './myers';
import { anchors } from './patience';

/** Edit script for two line arrays. Patience anchors split the problem; Myers fills the gaps. */
export function diffOps(a: string[], b: string[], opts: { patience?: boolean; maxD?: number } = {}): { ops: Op[]; approximate: boolean } {
  const [ia, ib] = intern(a, b);
  const marks: Marks = { del: new Uint8Array(a.length), ins: new Uint8Array(b.length), approximate: false };
  let x = 0;
  let y = 0;
  const points = opts.patience === false ? [] : anchors(a, b);
  for (const [i, j] of [...points, [a.length, b.length] as [number, number]]) {
    if (i > x || j > y) myers(ia, ib, marks, x, i, y, j, opts.maxD);
    x = i + 1;
    y = j + 1;
  }
  const ops: Op[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && marks.del[i]) {
      ops.push({ type: 'delete', oldLine: i + 1, text: a[i++]! });
    } else if (j < b.length && marks.ins[j]) {
      ops.push({ type: 'insert', newLine: j + 1, text: b[j++]! });
    } else {
      ops.push({ type: 'equal', oldLine: i + 1, newLine: j + 1, text: a[i]! });
      i++;
      j++;
    }
  }
  return { ops, approximate: marks.approximate };
}
