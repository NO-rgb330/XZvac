import { describe, expect, it } from 'vitest';
import {
  ParseError,
  parseArgs,
  rawTail,
  tokenize,
  translateSwitches,
  unsupportedOperator,
} from '../../src/shell/parser';

const values = (line: string) => tokenize(line).map((t) => t.value);

describe('tokenize', () => {
  it('splits on whitespace and keeps quoted text together', () => {
    expect(values('copy "my notes.txt" "C:\\home\\user\\a b"')).toEqual([
      'copy',
      'my notes.txt',
      'C:\\home\\user\\a b',
    ]);
  });

  it('treats an apostrophe inside a word as a character', () => {
    expect(values("echo don't stop")).toEqual(['echo', "don't", 'stop']);
  });

  it('supports ^ as an escape', () => {
    expect(values('echo ^|not^| a pipe')).toEqual(['echo', '|not|', 'a', 'pipe']);
  });

  it('treats # at the start of a word as a comment', () => {
    expect(values('echo hi # this is ignored')).toEqual(['echo', 'hi']);
    expect(values('echo a#b')).toEqual(['echo', 'a#b']);
  });

  it('marks tokens that came from quotes', () => {
    const tokens = tokenize('sort "--reverse" -r');
    expect(tokens[1]).toEqual({ value: '--reverse', quoted: true });
    expect(tokens[2]).toEqual({ value: '-r', quoted: false });
  });

  it('rejects an unclosed quote', () => {
    expect(() => tokenize('echo "oops')).toThrow(ParseError);
    expect(() => tokenize("echo 'oops")).toThrow(ParseError);
  });

  it('returns nothing for blank lines', () => {
    expect(tokenize('   ')).toEqual([]);
    expect(tokenize('# just a comment')).toEqual([]);
  });
});

describe('parseArgs', () => {
  const spec = { n: 'number', r: 'bool', reverse: 'bool', name: 'string' } as const;

  it('parses long, short, combined and inline flags', () => {
    const args = parseArgs(tokenize('--name=report.txt -r -n 5 file.txt'), spec);
    expect(args.flags).toEqual({ name: 'report.txt', r: true, n: 5 });
    expect(args.rest).toEqual(['file.txt']);
  });

  it('does not treat a quoted dash word as a flag', () => {
    const args = parseArgs(tokenize('"-r" -- -n'), spec);
    expect(args.flags).toEqual({});
    expect(args.rest).toEqual(['-r', '-n']);
  });

  it('rejects unknown options and missing or non-numeric values', () => {
    expect(() => parseArgs(tokenize('--bogus'), spec)).toThrow("I don't understand the option '--bogus'.");
    expect(() => parseArgs(tokenize('--name'), spec)).toThrow("The option 'name' needs a value.");
    expect(() => parseArgs(tokenize('-n abc'), spec)).toThrow("'abc' is not a number.");
  });

  it('expands single-dash long names used by XZvac commands', () => {
    const args = parseArgs(tokenize('-y file'), { yes: 'bool', y: 'bool' }, { y: 'yes' });
    expect(args.flags).toEqual({ yes: true });
    expect(args.rest).toEqual(['file']);
  });
});

describe('rawTail', () => {
  it('keeps text, quotes and spacing after the command word', () => {
    expect(rawTail('eval fetch("https://example.com/a b")')).toBe('fetch("https://example.com/a b")');
    expect(rawTail('  trace   echo   "hi there"  ')).toBe('echo   "hi there"');
    expect(rawTail('echo')).toBe('');
  });

  it('does not treat the command word as part of the tail', () => {
    expect(rawTail('echo don\'t "stop"')).toBe('don\'t "stop"');
  });
});

describe('cmd switches', () => {
  it('translates /a, /b and /s to flags when no such file exists', () => {
    const out = translateSwitches('dir', tokenize('dir /a /b /s'), () => false);
    expect(out.map((t) => t.value)).toEqual(['dir', '-a', '-1', '-r']);
  });

  it('leaves a switch alone when a file with that name exists', () => {
    const out = translateSwitches('dir', tokenize('dir /a'), (p) => p === '/a');
    expect(out.map((t) => t.value)).toEqual(['dir', '/a']);
  });
});

describe('unsupportedOperator', () => {
  it('explains pipes, redirection and variables', () => {
    expect(unsupportedOperator(tokenize('dir | findstr x'))).toContain("pipes '|'");
    expect(unsupportedOperator(tokenize('echo hi > a.txt'))).toContain("'>'");
    expect(unsupportedOperator(tokenize('echo %PATH%'))).toContain('Variables');
    expect(unsupportedOperator(tokenize('echo a && echo b'))).toContain("'&&'");
  });

  it('ignores operators inside quotes', () => {
    expect(unsupportedOperator(tokenize('echo "a | b > c"'))).toBeUndefined();
  });
});
