import { describe, expect, it } from 'vitest';
import {
  MAX_REPOS,
  diffSnapshots,
  lineDiffStats,
  repoLimitReached,
  validateBranchName,
  validateRepoName,
} from '../../src/shell/ide-core';

describe('GitHub-style IDE helpers', () => {
  it('validates repository names', () => {
    expect(validateRepoName('my-project')).toBe('my-project');
    expect(validateRepoName('  Repo_1.2  ')).toBe('Repo_1.2');
    expect(() => validateRepoName('')).toThrow(/Type a repository name/);
    expect(() => validateRepoName('home')).toThrow(/reserved/);
    expect(() => validateRepoName('bad name')).toThrow(/letters, numbers/);
    expect(() => validateRepoName('-leading')).toThrow(/letters, numbers/);
    expect(() => validateRepoName('trailing.')).toThrow(/letters, numbers/);
    expect(() => validateRepoName('a..b')).toThrow(/letters, numbers/);
    expect(() => validateRepoName('x'.repeat(65))).toThrow(/under 64/);
  });

  it('validates branch names', () => {
    expect(validateBranchName('feature/x-1')).toBe('feature/x-1');
    expect(() => validateBranchName('')).toThrow(/Type a branch name/);
    expect(() => validateBranchName('/leading')).toThrow(/can't be used/);
    expect(() => validateBranchName('bad branch')).toThrow(/can't be used/);
    expect(() => validateBranchName('a..b')).toThrow(/can't be used/);
    expect(() => validateBranchName('HEAD')).toThrow(/reserved/);
  });

  it('enforces the 1000 repository cap', () => {
    expect(MAX_REPOS).toBe(1000);
    expect(repoLimitReached(0)).toBe(false);
    expect(repoLimitReached(999)).toBe(false);
    expect(repoLimitReached(1000)).toBe(true);
    expect(repoLimitReached(1001)).toBe(true);
  });

  it('computes line diff stats and snapshot changes', () => {
    expect(lineDiffStats('a\nb\nc\n', 'a\nB\nc\n')).toEqual({ added: 1, removed: 1 });
    expect(lineDiffStats('', 'a\nb\n')).toEqual({ added: 2, removed: 0 });
    expect(lineDiffStats('a\nb\n', '')).toEqual({ added: 0, removed: 2 });
    expect(lineDiffStats('same\n', 'same\n')).toEqual({ added: 0, removed: 0 });
    const before = {
      'old.txt': { size: 4, modifiedAt: 1, text: 'one\ntwo\n' },
      'gone.txt': { size: 3, modifiedAt: 1, text: 'bye\n' },
      'same.txt': { size: 3, modifiedAt: 1, text: 'x\ny\n' },
      'big.bin': { size: 10, modifiedAt: 1, truncated: true },
    };
    const after = {
      'old.txt': { size: 6, modifiedAt: 2, text: 'one\nTWO\nthree\n' },
      'new.txt': { size: 5, modifiedAt: 2, text: 'hi\nthere\n' },
      'same.txt': { size: 3, modifiedAt: 1, text: 'x\ny\n' },
      'big.bin': { size: 12, modifiedAt: 2, truncated: true },
    };
    const diff = diffSnapshots(before, after);
    const byPath = Object.fromEntries(diff.changes.map((c) => [c.path, c]));
    expect(byPath['old.txt']).toMatchObject({ status: 'modified', added: 2, removed: 1 });
    expect(byPath['new.txt']).toMatchObject({ status: 'added', added: 2, removed: 0 });
    expect(byPath['gone.txt']).toMatchObject({ status: 'deleted', added: 0, removed: 1 });
    expect(byPath['big.bin']).toMatchObject({ status: 'modified', truncated: true });
    expect(byPath['same.txt']).toBeUndefined();
    expect(diff.files).toBe(4);
    expect(diff.files).toBe(diff.changes.length);
    expect(diff.diffs.find((d) => d.path === 'new.txt')?.after).toBe('hi\nthere\n');
    expect(diff.diffs.find((d) => d.path === 'gone.txt')?.before).toBe('bye\n');
  });

  it('clips very large diffs in commit details', () => {
    const big = 'x'.repeat(20000);
    const diff = diffSnapshots({}, { 'big.txt': { size: big.length, modifiedAt: 1, text: big } });
    expect(diff.changes[0]).toMatchObject({ path: 'big.txt', status: 'added', truncated: true });
    expect(diff.diffs[0]?.after?.length).toBe(16000);
    expect(diff.diffs[0]?.truncated).toBe(true);
  });
});
