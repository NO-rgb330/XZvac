import { describe, expect, it } from 'vitest';
import {
  Buffer_,
  TAB_WIDTH,
  advanceVisual,
  graphemeWidth,
  graphemes,
  nextBoundary,
  prevBoundary,
  visualColumn,
} from '../../src/terminal/nano-buffer';

describe('graphemes and widths', () => {
  it('keeps combining sequences and emoji together', () => {
    expect(graphemes('e\u0301a').map((g) => g.s)).toEqual(['e\u0301', 'a']);
    expect(graphemes('👍🏽!').map((g) => g.s)).toEqual(['👍🏽', '!']);
    expect(graphemes('e\u0301a').map((g) => g.i)).toEqual([0, 2]);
    expect(graphemes('')).toEqual([]);
  });

  it('measures ASCII, wide characters, tabs and combining marks', () => {
    expect(graphemeWidth('a')).toBe(1);
    expect(graphemeWidth('你')).toBe(2);
    expect(graphemeWidth('👍')).toBe(2);
    expect(graphemeWidth('\t')).toBe(TAB_WIDTH);
    expect(graphemeWidth('e\u0301')).toBe(1);
    expect(graphemeWidth('\u0301')).toBe(0);
  });

  it('advances visual columns with tab stops', () => {
    expect(advanceVisual(0, '\t')).toBe(4);
    expect(advanceVisual(1, '\t')).toBe(4);
    expect(advanceVisual(4, '\t')).toBe(8);
    expect(advanceVisual(advanceVisual(advanceVisual(0, 'a'), '\t'), 'b')).toBe(5);
  });

  it('converts a string index to a visual column', () => {
    const line = 'a\t你b';
    expect(visualColumn(line, 0)).toBe(0);
    expect(visualColumn(line, 1)).toBe(1);
    expect(visualColumn(line, 2)).toBe(4);
    expect(visualColumn(line, 3)).toBe(6);
  });

  it('moves over whole graphemes in both directions', () => {
    const line = 'ae\u0301b👍c';
    // a | e◌́ | b | 👍 | c
    expect(nextBoundary(line, 0)).toBe(1);
    expect(nextBoundary(line, 1)).toBe(3);
    expect(nextBoundary(line, 3)).toBe(4);
    expect(nextBoundary(line, 4)).toBe(6);
    expect(prevBoundary(line, 6)).toBe(4);
    expect(prevBoundary(line, 4)).toBe(3);
    expect(prevBoundary(line, 3)).toBe(1);
    expect(prevBoundary('abc', 2)).toBe(1);
  });
});

describe('Buffer_ editing', () => {
  it('starts from text, normalising CRLF and remembering the line ending', () => {
    const b = new Buffer_('one\r\ntwo\r\n', '\r\n');
    expect(b.lines).toEqual(['one', 'two', '']);
    expect(b.eol).toBe('\r\n');
    expect(b.text()).toBe('one\r\ntwo\r\n');
    const lf = new Buffer_('a\nb');
    expect(lf.eol).toBe('\n');
    expect(lf.text()).toBe('a\nb');
  });

  it('inserts at the cursor, splits lines and joins them again', () => {
    const b = new Buffer_('hello world');
    b.goto(0, 5);
    b.insert(',');
    expect(b.line()).toBe('hello, world');
    b.newline();
    expect(b.lines).toEqual(['hello,', ' world']);
    expect(b.row).toBe(1);
    expect(b.col).toBe(0);
    b.backspace();
    expect(b.lines).toEqual(['hello, world']);
    expect(b.row).toBe(0);
    expect(b.col).toBe(6);
    expect(b.dirty).toBe(true);
  });

  it('splits pasted multi-line text into lines', () => {
    const b = new Buffer_('ab');
    b.goto(0, 1);
    b.insert('1\n2\n3');
    expect(b.lines).toEqual(['a1', '2', '3b']);
    expect(b.row).toBe(2);
    expect(b.col).toBe(1);
  });

  it('strips control characters from inserted text', () => {
    const b = new Buffer_('');
    b.insert('a\u0007b\u001bc');
    expect(b.line()).toBe('abc');
  });

  it('deletes forward and joins the next line at end of line', () => {
    const b = new Buffer_('abc\ndef\nghi');
    b.goto(0, 1);
    b.del();
    expect(b.line()).toBe('ac');
    b.end();
    b.del();
    expect(b.lines).toEqual(['acdef', 'ghi']);
    expect(b.col).toBe(2);
    b.goto(0, 1);
    b.del();
    expect(b.lines).toEqual(['adef', 'ghi']);
    // Delete at the very end of the last line does nothing.
    b.goto(1, 3);
    b.del();
    expect(b.lines).toEqual(['adef', 'ghi']);
    expect(b.col).toBe(3);
  });

  it('removes a whole grapheme on backspace and delete', () => {
    const b = new Buffer_('ae\u0301b');
    b.goto(0, 3);
    b.backspace();
    expect(b.line()).toBe('ab');
    const w = new Buffer_('a👍b');
    w.goto(0, 1);
    w.del();
    expect(w.line()).toBe('ab');
  });
});

describe('Buffer_ cut, paste, undo and redo', () => {
  it('cuts a line, pastes it back and can undo both', () => {
    const b = new Buffer_('one\ntwo\nthree');
    b.goto(1, 0);
    expect(b.cutLine()).toBe('two');
    expect(b.lines).toEqual(['one', 'three']);
    expect(b.row).toBe(1);
    expect(b.paste()).toBe(true); // pastes above the current line, bringing it back in place
    expect(b.lines).toEqual(['one', 'two', 'three']);
    expect(b.row).toBe(1);
    expect(b.line()).toBe('two');
    expect(b.undo()).toBe(true); // undo paste
    expect(b.lines).toEqual(['one', 'three']);
    expect(b.undo()).toBe(true); // undo cut
    expect(b.lines).toEqual(['one', 'two', 'three']);
    expect(b.row).toBe(1);
    expect(b.redo()).toBe(true); // redo cut
    expect(b.lines).toEqual(['one', 'three']);
  });

  it('cutting the only line leaves an empty line and paste returns it', () => {
    const b = new Buffer_('only');
    b.cutLine();
    expect(b.lines).toEqual(['']);
    expect(b.paste()).toBe(true);
    expect(b.lines).toEqual(['only', '']);
  });

  it('paste returns false before anything was cut', () => {
    const b = new Buffer_('x');
    expect(b.paste()).toBe(false);
  });

  it('undoes and redoes inserts, newlines and deletes with cursor restoration', () => {
    const b = new Buffer_('start');
    b.goto(0, 5);
    b.insert(' more');
    b.newline();
    b.insert('second');
    expect(b.lines).toEqual(['start more', 'second']);
    expect(b.text()).toBe('start more\nsecond');
    const after = b.text();
    while (b.canUndo) expect(b.undo()).toBe(true);
    expect(b.text()).toBe('start');
    expect(b.canUndo).toBe(false);
    while (b.canRedo) expect(b.redo()).toBe(true);
    expect(b.text()).toBe(after);
    expect(b.canRedo).toBe(false);
  });

  it('a new edit clears the redo stack', () => {
    const b = new Buffer_('');
    b.insert('a');
    b.undo();
    expect(b.canRedo).toBe(true);
    b.insert('b');
    expect(b.canRedo).toBe(false);
    expect(b.redo()).toBe(false);
    expect(b.text()).toBe('b');
  });

  it('undo works when cutting the last line shortens the document', () => {
    const b = new Buffer_('one\ntwo');
    b.goto(1, 0);
    b.cutLine();
    expect(b.lines).toEqual(['one']);
    expect(b.undo()).toBe(true);
    expect(b.lines).toEqual(['one', 'two']);
    expect(b.redo()).toBe(true);
    expect(b.lines).toEqual(['one']);
  });
});

describe('Buffer_ movement and search', () => {
  it('moves by grapheme, line, home, end and page', () => {
    const b = new Buffer_('a👍b\nsecond\nthird\nfourth');
    b.goto(0, 0);
    b.right();
    expect(b.col).toBe(1);
    b.right();
    expect(b.col).toBe(3); // the emoji is two UTF-16 units
    b.left();
    expect(b.col).toBe(1);
    b.end();
    expect(b.col).toBe(4);
    b.home();
    expect(b.col).toBe(0);
    b.left();
    expect(b.row).toBe(0);
    b.down();
    expect(b.row).toBe(1);
    b.up();
    expect(b.row).toBe(0);
    b.pageDown(2);
    expect(b.row).toBe(2);
    b.pageUp(2);
    expect(b.row).toBe(0);
  });

  it('finds text forwards with wraparound and backwards', () => {
    const b = new Buffer_('alpha beta\ngamma beta\ndelta');
    b.goto(0, 0);
    expect(b.find('beta')).toBe(true);
    expect(b.row).toBe(0);
    expect(b.col).toBe(6);
    expect(b.find('beta', b.row, b.col + 1)).toBe(true);
    expect(b.row).toBe(1);
    expect(b.col).toBe(6);
    // Searching from the start wraps around to the first occurrence.
    expect(b.find('alpha')).toBe(true);
    expect(b.row).toBe(0);
    expect(b.col).toBe(0);
    expect(b.find('missing')).toBe(false);
    expect(b.find('beta', 2, 0, true)).toBe(true);
    expect(b.row).toBe(1);
  });
});
