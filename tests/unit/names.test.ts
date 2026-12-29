import { describe, expect, it } from 'vitest';
import { cleanName, freeName, key, normaliseName, validName } from '../../src/vfs/names';

describe('validName', () => {
  it('accepts ordinary names including spaces, dots and unicode', () => {
    for (const name of ['notes.txt', 'My File (2).txt', 'résumé.pdf', '日本語.txt', '.gitignore', 'a']) {
      expect(validName(name), name).toBe(true);
    }
  });

  it('rejects path separators, reserved characters, dot names and blanks', () => {
    for (const bad of ['', ' ', '  ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'bad\u0001', 'bad\u007f']) {
      expect(validName(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(validName('x'.repeat(256))).toBe(false);
    expect(validName('x'.repeat(255))).toBe(true);
  });
});

describe('freeName', () => {
  it('returns the wanted name when it is free', () => {
    expect(freeName('photo.jpg', () => false)).toBe('photo.jpg');
  });

  it('adds a number before the extension', () => {
    const taken = new Set(['photo.jpg', 'photo (2).jpg']);
    expect(freeName('photo.jpg', (n) => taken.has(n))).toBe('photo (3).jpg');
  });

  it('handles names without an extension and leading-dot names', () => {
    const taken = new Set(['README']);
    expect(freeName('README', (n) => taken.has(n))).toBe('README (2)');
    const dots = new Set(['.gitignore']);
    expect(freeName('.gitignore', (n) => dots.has(n))).toBe('.gitignore (2)');
  });

  it('matches case-insensitively when the caller compares with key()', () => {
    const taken = new Set(['notes.txt', 'notes (2).txt']);
    expect(freeName('Notes.txt', (n) => taken.has(key(n)))).toBe('Notes (3).txt');
  });
});

describe('cleanName', () => {
  it('replaces forbidden characters and keeps the extension on long names', () => {
    expect(cleanName('a/b\\c:d*e?.txt')).toBe('a_b_c_d_e_.txt');
    const long = cleanName('x'.repeat(300) + '.txt');
    expect(long.length).toBe(255);
    expect(long.endsWith('.txt')).toBe(true);
  });

  it('never returns an empty or dot name', () => {
    expect(cleanName('   ')).toBe('file');
    expect(cleanName('..')).toBe('file');
    expect(cleanName('...')).toBe('...');
    expect(cleanName('bad\u0000name')).toBe('bad_name');
  });
});

describe('normaliseName', () => {
  it('returns valid names in NFC form and undefined for invalid ones', () => {
    const decomposed = 'e\u0301.txt';
    expect(normaliseName(decomposed)).toBe('é.txt');
    expect(normaliseName('a/b')).toBeUndefined();
    expect(normaliseName('')).toBeUndefined();
  });
});
