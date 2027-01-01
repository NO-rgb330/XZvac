import { describe, expect, it } from 'vitest';
import { revertHunkText, RevertHunkError } from '../../src/engine/revert';
import type { Hunk } from '../../src/engine/types';

const hunk = (over: Partial<Hunk> & Pick<Hunk, 'ops'>): Hunk => ({
  oldStart: 1,
  oldCount: 0,
  newStart: 1,
  newCount: 0,
  scopes: [],
  ...over,
});

describe('revertHunkText', () => {
  it('reverts a changed line with surrounding context and preserves final newline', () => {
    const h = hunk({
      oldStart: 1,
      oldCount: 3,
      newStart: 1,
      newCount: 3,
      ops: [
        { type: 'equal', oldLine: 1, newLine: 1, text: 'a' },
        { type: 'delete', oldLine: 2, text: 'old' },
        { type: 'insert', newLine: 2, text: 'new' },
        { type: 'equal', oldLine: 3, newLine: 3, text: 'z' },
      ],
    });
    expect(revertHunkText('a\nnew\nz\n', h)).toBe('a\nold\nz\n');
    expect(revertHunkText('a\nnew\nz', h)).toBe('a\nold\nz');
  });

  it('restores a deleted line (newCount = 0) and removes an inserted line', () => {
    const deleted = hunk({
      oldStart: 2,
      oldCount: 1,
      newStart: 1,
      newCount: 0,
      ops: [{ type: 'delete', oldLine: 2, text: 'gone' }],
    });
    expect(revertHunkText('a\nz\n', deleted)).toBe('a\ngone\nz\n');
    const inserted = hunk({
      oldStart: 1,
      oldCount: 0,
      newStart: 2,
      newCount: 1,
      ops: [{ type: 'insert', newLine: 2, text: 'extra' }],
    });
    expect(revertHunkText('a\nextra\nz\n', inserted)).toBe('a\nz\n');
  });

  it('handles insertions inside a context hunk without touching context lines', () => {
    const h = hunk({
      oldStart: 1,
      oldCount: 2,
      newStart: 1,
      newCount: 3,
      ops: [
        { type: 'equal', oldLine: 1, newLine: 1, text: 'top' },
        { type: 'insert', newLine: 2, text: 'inserted' },
        { type: 'equal', oldLine: 2, newLine: 3, text: 'bottom' },
      ],
    });
    expect(revertHunkText('top\ninserted\nbottom\n', h)).toBe('top\nbottom\n');
  });

  it('rejects hunks outside the current text', () => {
    const bad = hunk({
      newStart: 9,
      newCount: 2,
      oldCount: 2,
      ops: [{ type: 'delete', oldLine: 9, text: 'x' }],
    });
    expect(() => revertHunkText('a\n', bad)).toThrow(RevertHunkError);
  });

  it('handles empty files and deleting the only line', () => {
    const only = hunk({
      oldStart: 1,
      oldCount: 1,
      newStart: 1,
      newCount: 0,
      ops: [{ type: 'delete', oldLine: 1, text: 'only' }],
    });
    expect(revertHunkText('', only)).toBe('only');
    const add = hunk({
      oldStart: 0,
      oldCount: 0,
      newStart: 1,
      newCount: 1,
      ops: [{ type: 'insert', newLine: 1, text: 'only' }],
    });
    expect(revertHunkText('only\n', add)).toBe('');
  });
});
