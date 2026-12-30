import { describe, expect, it } from 'vitest';
import { treeWindowRange } from '../../src/ui/notepad/util';

describe('virtualised tree window', () => {
  it('returns an empty range for an empty list or bad row height', () => {
    expect(treeWindowRange(0, 0, 500, 26)).toEqual({ start: 0, end: 0 });
    expect(treeWindowRange(10, 100, 500, 0)).toEqual({ start: 0, end: 0 });
  });

  it('renders only the visible rows plus overscan', () => {
    const r = treeWindowRange(10_000, 0, 520, 26, 4);
    expect(r.start).toBe(0);
    expect(r.end).toBe(24); // ceil(520 / 26) + 4 overscan
  });

  it('clamps near the end and handles deep scroll offsets', () => {
    const deep = treeWindowRange(10_000, 100_000, 520, 26, 6);
    expect(deep.start).toBe(Math.floor(100_000 / 26) - 6);
    expect(deep.end).toBe(Math.ceil((100_000 + 520) / 26) + 6);
    const end = treeWindowRange(100, 10_000, 520, 26, 4);
    expect(end.start).toBeLessThan(100);
    expect(end.end).toBe(100);
    const small = treeWindowRange(3, 0, 520, 26, 4);
    expect(small).toEqual({ start: 0, end: 3 });
  });
});
