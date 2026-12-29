import { describe, expect, it } from 'vitest';
import { blobMap, changedFiles, formatCounts, tidyMessage } from '../../src/lib/diff';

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

describe('helpers', () => {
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
});
