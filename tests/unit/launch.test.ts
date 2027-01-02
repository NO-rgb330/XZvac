import { describe, expect, it } from 'vitest';
import { parseLaunch } from '../../src/commands/launch';

describe('launch', () => {
  it('understands the addable tab names after newtab (IDE with notepad kept as an alias)', () => {
    expect(parseLaunch(['newtab', 'ide'])).toBe('notepad');
    expect(parseLaunch(['newtab', 'IDE'])).toBe('notepad');
    expect(parseLaunch(['newtab', 'notepad'])).toBe('notepad');
    expect(parseLaunch(['newtab', 'media', 'player'])).toBe('media');
    expect(parseLaunch(['newtab', 'media-player'])).toBe('media');
    expect(parseLaunch(['newtab', 'mediaplayer'])).toBe('media');
    expect(parseLaunch(['newtab', 'summariser'])).toBe('summariser');
    expect(parseLaunch(['newtab', 'summarizer'])).toBe('summariser');
    expect(parseLaunch(['newtab', 'SUMMARY'])).toBe('summariser');
    expect(parseLaunch(['newtab', 'Notepad'])).toBe('notepad');
    expect(parseLaunch(['newtab', 'hex'])).toBe('hex');
    expect(parseLaunch(['newtab', 'HEX'])).toBe('hex');
    expect(parseLaunch(['newtab', 'hex analyser'])).toBe('hex');
    expect(parseLaunch(['newtab', 'hex analyzer'])).toBe('hex');
    expect(parseLaunch(['newtab', 'hexanalyser'])).toBe('hex');
    expect(parseLaunch(['newtab', 'hex-analyser'])).toBe('hex');
    expect(parseLaunch(['newtab', 'toolkit'])).toBe('toolkit');
    expect(parseLaunch(['newtab', 'ToolKit'])).toBe('toolkit');
    expect(parseLaunch(['newtab', 'tools'])).toBe('toolkit');
    expect(parseLaunch(['newtab', 're', 'toolkit'])).toBe('toolkit');
    expect(parseLaunch(['newtab', 'reverse', 'engineering', 'toolkit'])).toBe('toolkit');
  });

  it('accepts tab/new-tab as the keyword and rejects a missing one', () => {
    expect(parseLaunch(['tab', 'notepad'])).toBe('notepad');
    expect(parseLaunch(['new-tab', 'media', 'player'])).toBe('media');
    expect(() => parseLaunch(['notepad'])).toThrow('Use: launch newtab <ide | media player | summariser | hex analyser | toolkit>');
    expect(() => parseLaunch([])).toThrow('Use: launch newtab <ide | media player | summariser | hex analyser | toolkit>');
  });

  it('explains what is missing or unknown instead of guessing', () => {
    expect(() => parseLaunch(['newtab'])).toThrow(
      'Say what to open: launch newtab ide, launch newtab media player, launch newtab summariser, launch newtab hex analyser or launch newtab toolkit',
    );
    expect(() => parseLaunch(['newtab', 'calculator'])).toThrow(
      "I can open IDE, media player, summariser, hex analyser or toolkit in a new tab, not 'calculator'.",
    );
    expect(() => parseLaunch(['newtab', 'ide', 'extra'])).toThrow("not 'ide extra'");
    expect(() => parseLaunch(['newtab', 'notepad', 'extra'])).toThrow("not 'notepad extra'");
  });

  it('refuses launch help in the normal command prompt', () => {
    // `launch help` belongs to the recovery box only; it must never be a command here.
    expect(() => parseLaunch(['help'])).toThrow('not a command prompt command');
    expect(() => parseLaunch(['HELP'])).toThrow('not a command prompt command');
    expect(() => parseLaunch(['newtab', 'help'])).toThrow('not a command prompt command');
    expect(() => parseLaunch(['tab', 'help'])).toThrow('not a command prompt command');
    expect(() => parseLaunch(['help', 'me'])).toThrow('Use: launch newtab <ide | media player | summariser | hex analyser | toolkit>');
  });
});
