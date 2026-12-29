/** Helpers shared by full-screen commands (BIOS, POST). All output goes through the main writer. */

export const ALT_ENTER = '\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H';
export const ALT_LEAVE = '\x1b[0m\x1b[?25h\x1b[?1049l';

export function fg(hex: string): string {
  const [r, g, b] = rgb(hex);
  return `\x1b[38;2;${r};${g};${b}m`;
}

export function bg(hex: string): string {
  const [r, g, b] = rgb(hex);
  return `\x1b[48;2;${r};${g};${b}m`;
}

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

export const RESET = '\x1b[0m';

/** Truncate or pad plain text to an exact terminal-cell width (ASCII-safe for our UI strings). */
export function fit(text: string, width: number): string {
  const t = text.length > width ? text.slice(0, width) : text;
  return t + ' '.repeat(Math.max(0, width - t.length));
}

/** Centre plain text in `width` cells. */
export function center(text: string, width: number): string {
  const t = text.length > width ? text.slice(0, width) : text;
  const left = Math.floor((width - t.length) / 2);
  return ' '.repeat(left) + t + ' '.repeat(Math.max(0, width - t.length - left));
}
