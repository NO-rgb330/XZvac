/** Anchors: lines that occur exactly once on each side, kept in the longest increasing order. */
export function anchors(a: string[], b: string[]): Array<[number, number]> {
  const once = (lines: string[]) => {
    const seen = new Map<string, number>();
    lines.forEach((l, i) => seen.set(l, seen.has(l) ? -1 : i));
    return seen;
  };
  const inA = once(a);
  const inB = once(b);
  const pairs: Array<[number, number]> = [];
  for (const [line, i] of inA) {
    const j = inB.get(line);
    if (i >= 0 && j !== undefined && j >= 0 && /[\p{L}\p{N}]/u.test(line)) pairs.push([i, j]);
  }
  pairs.sort((p, q) => p[0] - q[0]);

  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, j], i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < j) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  });
  const out: Array<[number, number]> = [];
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) out.push(pairs[i]!);
  return out.reverse();
}
