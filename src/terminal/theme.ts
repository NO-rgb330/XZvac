import type { ITheme } from '@xterm/xterm';
export type { ITheme };

export const themes: Record<string, ITheme> = {
  cmd: {
    background: '#0c0c0c', foreground: '#cccccc', cursor: '#cccccc',
    selectionBackground: '#ffffff55',
    black: '#0c0c0c', red: '#c50f1f', green: '#13a10e', yellow: '#c19c00',
    blue: '#0037da', magenta: '#881798', cyan: '#3a96dd', white: '#cccccc',
    brightBlack: '#767676', brightRed: '#e74856', brightGreen: '#16c60c', brightYellow: '#f9f1a5',
    brightBlue: '#3b78ff', brightMagenta: '#b4009e', brightCyan: '#61d6d6', brightWhite: '#f2f2f2',
  },
  light: { background: '#ffffff', foreground: '#1b1b1b', cursor: '#1b1b1b', selectionBackground: '#264f7855' },
  amber: { background: '#120a00', foreground: '#ffb000', cursor: '#ffb000', selectionBackground: '#ffb00044' },
  green: { background: '#001000', foreground: '#33ff66', cursor: '#33ff66', selectionBackground: '#33ff6644' },
};

export const THEME_NAMES = Object.keys(themes);

export function themeFor(name: unknown): ITheme {
  const raw = String(name ?? 'cmd').toLowerCase();
  const key = raw === 'dark' ? 'cmd' : raw;
  return themes[key] ?? themes.cmd!;
}

/**
 * cmd `color XY`: background digit then foreground digit. Only the 16 standard
 * cmd colours are reproduced; the page chrome (title bar) is left alone.
 */
const CMD_COLORS = ['#0c0c0c', '#0037da', '#13a10e', '#3a96dd', '#c50f1f', '#881798', '#c19c00', '#cccccc',
  '#767676', '#3b78ff', '#16c60c', '#61d6d6', '#e74856', '#b4009e', '#f9f1a5', '#f2f2f2'];

export function colorCommand(bgDigit: number, fgDigit: number): ITheme {
  const background = CMD_COLORS[bgDigit] ?? '#0c0c0c';
  const foreground = CMD_COLORS[fgDigit] ?? '#cccccc';
  return { ...themes.cmd!, background, foreground, cursor: foreground, selectionBackground: foreground + '55' };
}
