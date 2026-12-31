import { describe, expect, it } from 'vitest';
import { guideLines } from '../../src/commands/guide';
import { hexGuideLines } from '../../src/commands/hex-guide';

describe('user guide', () => {
  it('covers every major area of the app', () => {
    const text = guideLines(100).join('\n');
    for (const heading of [
      'XZvac USER GUIDE',
      '1. WHAT XZVAC IS',
      '2. FIRST STEPS AND THE TERMINAL',
      '3. PATHS, FOLDERS AND STORAGE',
      '4. FILES AND FOLDERS: EVERY FILE COMMAND',
      '5. EDITING: NOTEPAD OVERLAY, NANO AND THE PLUS MENU',
      '6. THE IDE TAB: A LOCAL GITHUB-STYLE WORKSPACE',
      '7. THE MEDIA PLAYER TAB',
      '8. THE SUMMARISER TAB AND DETERMINISTIC ENGINE',
      '9. PROMPT BUILDER AND APPLY PATCH',
      '10. CHECKPOINTS, BACKUP, RESTORE, IMPORT AND SHARE',
      '11. SYSTEM, VERIFY, BIOS, SETTINGS AND SAVED BUILDS',
      '12. MEDIA COMMANDS',
      '13. DEVELOPER AND SCRIPT COMMANDS',
      '14. OFFLINE, PERSISTENCE, LIMITS AND TROUBLESHOOTING',
    ]) {
      expect(text).toContain(heading);
    }
    const hexText = hexGuideLines(100).join('\n');
    const hexFlat = hexText.replace(/\s+/g, ' ');
    expect(hexText).toContain('15. HEX ANALYSER TAB');
    expect(hexFlat).toContain('launch newtab hex analyser');
    expect(hexFlat).toContain('hex <file> [offset]');
    expect(hexFlat).toContain('Copy as');
    expect(hexText).toContain('INSPECTOR');
    expect(hexText).toContain('SEARCH');
    expect(hexText).toContain('MINIMAP');
    expect(hexText).toContain('STRINGS DRAWER');
    expect(hexFlat).toContain('compressed OR encrypted');
    expect(hexText).toContain('END OF XZVAC GUIDE');
    expect(text + '\n' + hexText).toContain('start guide');
    expect(text).toContain('launch newtab media player');
    expect(text).toContain('launch newtab summariser');
  });

  it('wraps long lines to the terminal width, capped at 100 columns', () => {
    const narrow = guideLines(80);
    expect(narrow.length).toBeGreaterThan(500);
    expect(narrow.every((line) => line.length <= 80)).toBe(true);
    const capped = guideLines(200);
    expect(capped.every((line) => line.length <= 100)).toBe(true);
    expect(guideLines(10).every((line) => line.length <= 80)).toBe(true);
    expect(hexGuideLines(80).every((line) => line.length <= 80)).toBe(true);
    expect(hexGuideLines(200).every((line) => line.length <= 100)).toBe(true);
    expect(hexGuideLines(10).every((line) => line.length <= 80)).toBe(true);
  });
});
