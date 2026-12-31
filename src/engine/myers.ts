/**
 * Myers O(ND) diff in linear space (the "middle snake" method).
 * Works on integer line IDs and only MARKS changed lines, so memory is O(N + M).
 */
export interface Marks {
  del: Uint8Array;
  ins: Uint8Array;
  approximate: boolean;
}

export function intern(a: string[], b: string[]): [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const map = (lines: string[]) =>
    Int32Array.from(lines, (l) => {
      let id = ids.get(l);
      if (id === undefined) ids.set(l, (id = ids.size));
      return id;
    });
  return [map(a), map(b)];
}

export function myers(
  a: Int32Array,
  b: Int32Array,
  marks: Marks,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  maxD = 4000,
): void {
  if (a0 >= a1) {
    if (b0 < b1) marks.ins.fill(1, b0, b1);
    return;
  }
  if (b0 >= b1) {
    marks.del.fill(1, a0, a1);
    return;
  }
  const size = 2 * (a.length + b.length) + 3;
  const vf = new Int32Array(size);
  const vb = new Int32Array(size);
  const off = a.length + b.length + 1;
  const stack: number[] = [a0, a1, b0, b1];

  while (stack.length) {
    let yEnd = stack.pop()!;
    let yStart = stack.pop()!;
    let xEnd = stack.pop()!;
    let xStart = stack.pop()!;
    while (xStart < xEnd && yStart < yEnd && a[xStart] === b[yStart]) {
      xStart++;
      yStart++;
    }
    while (xStart < xEnd && yStart < yEnd && a[xEnd - 1] === b[yEnd - 1]) {
      xEnd--;
      yEnd--;
    }
    if (xStart === xEnd) {
      marks.ins.fill(1, yStart, yEnd);
      continue;
    }
    if (yStart === yEnd) {
      marks.del.fill(1, xStart, xEnd);
      continue;
    }

    const n = xEnd - xStart;
    const m = yEnd - yStart;
    const delta = n - m;
    const odd = (delta & 1) !== 0;
    const limit = Math.min(Math.ceil((n + m) / 2), maxD);
    vf[off + 1] = 0;
    vb[off + 1] = 0;
    let split: [number, number] | undefined;

    search: for (let d = 0; d <= limit; d++) {
      for (let k = -d; k <= d; k += 2) {
        let x =
          k === -d || (k !== d && vf[off + k - 1]! < vf[off + k + 1]!)
            ? vf[off + k + 1]!
            : vf[off + k - 1]! + 1;
        let y = x - k;
        while (x < n && y < m && a[xStart + x] === b[yStart + y]) {
          x++;
          y++;
        }
        vf[off + k] = x;
        const rk = delta - k;
        if (odd && rk >= -(d - 1) && rk <= d - 1 && x + vb[off + rk]! >= n) {
          split = [x, y];
          break search;
        }
      }
      for (let k = -d; k <= d; k += 2) {
        let x =
          k === -d || (k !== d && vb[off + k - 1]! < vb[off + k + 1]!)
            ? vb[off + k + 1]!
            : vb[off + k - 1]! + 1;
        let y = x - k;
        while (x < n && y < m && a[xEnd - 1 - x] === b[yEnd - 1 - y]) {
          x++;
          y++;
        }
        vb[off + k] = x;
        const fk = delta - k;
        if (!odd && fk >= -d && fk <= d && x + vf[off + fk]! >= n) {
          split = [n - x, m - y];
          break search;
        }
      }
    }

    const [x, y] = split ?? [0, 0];
    if (!split || (x <= 0 && y <= 0) || (x >= n && y >= m)) {
      // Gave up: replace the block, and flag the report as approximate.
      marks.del.fill(1, xStart, xEnd);
      marks.ins.fill(1, yStart, yEnd);
      marks.approximate = true;
      continue;
    }
    stack.push(xStart, xStart + x, yStart, yStart + y, xStart + x, xEnd, yStart + y, yEnd);
  }
}
