import { describe, expect, it } from 'vitest';
import {
  blobMap,
  changedFiles,
  diffLines,
  diffStat,
  fallbackMessage,
  formatCounts,
  possibleIssues,
  ruleSummary,
  tidyMessage,
  unifiedDiff,
} from '../../src/lib/diff';

describe('diffLines / diffStat', () => {
  it('returns no hunks for equal files', () => {
    expect(diffLines(['a', 'b'], ['a', 'b'])).toEqual([]);
    expect(diffStat([])).toEqual({ added: 0, removed: 0, ranges: '' });
  });

  it('reports an added line and a removed line', () => {
    const hunks = diffLines(['a', 'b', 'c'], ['a', 'B', 'c', 'd']);
    const stat = diffStat(hunks);
    expect(stat.added).toBe(2);
    expect(stat.removed).toBe(1);
    expect(hunks.length).toBeGreaterThanOrEqual(1);
    expect(formatCounts(stat)).toBe('+2 -1');
  });

  it('handles a file that only grows', () => {
    const hunks = diffLines(['a'], ['a', 'b', 'c']);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toEqual({ start: 2, added: ['b', 'c'], removed: [] });
    expect(diffStat(hunks)).toEqual({ added: 2, removed: 0, ranges: '2-3' });
  });

  it('handles a file that only shrinks', () => {
    const hunks = diffLines(['a', 'b', 'c'], ['a']);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.removed).toEqual(['b', 'c']);
    expect(diffStat(hunks).removed).toBe(2);
  });

  it('keeps identical context out of the hunks', () => {
    const a = ['1', '2', '3', '4', '5', '6'];
    const b = ['1', '2', '3', 'x', '5', '6'];
    const hunks = diffLines(a, b);
    expect(hunks).toEqual([{ start: 4, added: ['x'], removed: ['4'] }]);
  });

  it('skips the LCS table for huge middles but still reports the change', () => {
    const a = Array.from({ length: 2500 }, (_, i) => `old ${i}`);
    const b = Array.from({ length: 2500 }, (_, i) => `new ${i}`);
    const hunks = diffLines(a, b);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.removed).toHaveLength(2500);
    expect(hunks[0]!.added).toHaveLength(2500);
  });
});

describe('unifiedDiff', () => {
  it('produces headers, a hunk header and context', () => {
    const out = unifiedDiff('a/notes.txt', 'b/notes.txt', ['one', 'two', 'three'], ['one', 'TWO', 'three'], 1);
    expect(out).toContain('--- a/notes.txt');
    expect(out).toContain('+++ b/notes.txt');
    expect(out).toContain('@@ -1,3 +1,3 @@');
    expect(out.split('\n')).toEqual(
      expect.arrayContaining([' one', '-two', '+TWO', ' three']),
    );
  });

  it('is empty when nothing changed', () => {
    expect(unifiedDiff('a', 'b', ['x'], ['x'])).toBe('');
  });
});

describe('changedFiles', () => {
  it('classifies added, deleted, modified and renamed files', () => {
    const before = { 'a.txt': '1', 'b.txt': '2', 'old.txt': '3', 'gone.txt': '4' };
    const after = { 'a.txt': '1', 'b.txt': '9', 'new.txt': '3', 'fresh.txt': '5' };
    const changes = changedFiles(before, after);
    expect(changes).toEqual([
      { path: 'b.txt', kind: 'modified' },
      { path: 'fresh.txt', kind: 'added' },
      { path: 'gone.txt', kind: 'deleted' },
      { path: 'new.txt', kind: 'renamed', from: 'old.txt' },
    ]);
  });

  it('treats identical content under the same path as unchanged', () => {
    expect(changedFiles({ 'a.txt': 'x' }, { 'a.txt': 'x' })).toEqual([]);
  });
});

describe('possibleIssues', () => {
  it('reports added TODO/FIXME markers and debug leftovers with new-file line numbers', () => {
    const diff = unifiedDiff('a/code.ts', 'b/code.ts', ['const a = 1;', 'export { a };'], ['const a = 1;', '// TODO: handle zero', 'console.log(a);', 'debugger;', 'export { a };'], 1);
    const issues = possibleIssues([{ path: 'code.ts', kind: 'modified', diff }]);
    expect(issues).toEqual([
      'code.ts:2  added line contains a TODO/FIXME marker',
      'code.ts:3  added line contains console.log',
      'code.ts:4  added line contains a debugger statement',
    ]);
  });

  it('does not flag markers that were only removed or left untouched', () => {
    const diff = unifiedDiff('a/code.ts', 'b/code.ts', ['// TODO: old', 'x', '// FIXME: untouched'], ['x', '// FIXME: untouched'], 1);
    expect(possibleIssues([{ path: 'code.ts', kind: 'modified', diff }])).toEqual([]);
  });

  it('reports deletions, renames, binary and oversized files', () => {
    const issues = possibleIssues([
      { path: 'old.txt', kind: 'deleted' },
      { path: 'new.txt', kind: 'renamed', from: 'old2.txt' },
      { path: 'photo.jpg', kind: 'modified', binary: true },
      { path: 'huge.log', kind: 'modified', tooLarge: true },
    ]);
    expect(issues).toHaveLength(4);
    expect(issues[0]).toContain('old.txt was deleted');
    expect(issues[1]).toContain('old2.txt was renamed to new.txt');
    expect(issues[2]).toContain('binary file');
    expect(issues[3]).toContain('too large');
  });
});

describe('map helper and messages', () => {
  it('blobMap reads either snapshot shape', () => {
    expect(blobMap({ a: { blobId: 'b1' }, b: 'b2' })).toEqual({ a: 'b1', b: 'b2' });
  });

  it('formatCounts prints +added -removed', () => {
    expect(formatCounts({ added: 0, removed: 0 })).toBe('+0 -0');
    expect(formatCounts({ added: 12, removed: 3 })).toBe('+12 -3');
  });

  it('tidyMessage keeps only the first useful line within 72 characters', () => {
    expect(tidyMessage('```\n"Add a test for the parser."\nmore\n```')).toBe('Add a test for the parser');
    expect(tidyMessage('x'.repeat(200))).toHaveLength(72);
    expect(tidyMessage('')).toBe('');
  });

  it('fallbackMessage names a single file or counts files', () => {
    expect(fallbackMessage([])).toBe('chore: no changes');
    expect(fallbackMessage([{ path: 'docs/notes.txt', kind: 'added' }])).toBe('chore: add notes.txt');
    expect(
      fallbackMessage([
        { path: 'a.txt', kind: 'added' },
        { path: 'b.txt', kind: 'deleted' },
      ]),
    ).toBe('chore: update 2 files');
  });

  it('ruleSummary describes each change and caps the list', () => {
    const stats = new Map([
      ['b.txt', { added: 1, removed: 1, ranges: '2' }],
      ['new.txt', { added: 0, removed: 0, ranges: '' }],
    ]);
    const lines = ruleSummary(
      [
        { path: 'b.txt', kind: 'modified' },
        { path: 'c.txt', kind: 'added' },
        { path: 'new.txt', kind: 'renamed', from: 'old.txt' },
        { path: 'gone.txt', kind: 'deleted' },
      ],
      stats,
    );
    expect(lines).toEqual([
      'Edited b.txt: +1 -1 in lines 2.',
      'Added c.txt.',
      'Renamed old.txt to new.txt.',
      'Removed gone.txt.',
    ]);
  });
});
