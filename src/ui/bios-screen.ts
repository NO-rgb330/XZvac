/**
 * Full-screen BIOS overlay: renders coloured 80x25 frames from the verify worker
 * over the whole viewport (tab strip included) and forwards every key to it.
 * The overlay is a DOM grid filled to the window with the IBM VGA font.
 */
import type { BiosFrame } from '../shell/verify-format';
import './bios-screen.css';

const PALETTE = [
  '#000000', '#0000aa', '#00aa00', '#00aaaa', '#aa0000', '#aa00aa', '#aa5500', '#aaaaaa',
  '#555555', '#5555ff', '#55ff55', '#55ffff', '#ff5555', '#ff55ff', '#ffff55', '#ffffff',
];

let root: HTMLDivElement | undefined;
let grid: HTMLDivElement | undefined;
let visible = false;
let sink: ((key: string) => void) | undefined;

function ensure(): void {
  if (root) return;
  root = document.createElement('div');
  root.id = 'bios-full';
  root.hidden = true;
  root.setAttribute('role', 'application');
  root.setAttribute('aria-label', 'XZvac BIOS setup');
  grid = document.createElement('div');
  grid.id = 'bios-grid';
  root.append(grid);
  document.body.append(root);
  window.addEventListener('resize', () => {
    if (visible) fitFont();
  });
  window.addEventListener('keydown', onKeyDown, true);
}

function fitFont(): void {
  if (!grid) return;
  // VGA cells are 8x16: 80 columns are 40em wide and 25 rows are 25em tall.
  const size = Math.max(6, Math.min(window.innerWidth / 40, window.innerHeight / 25) * 0.995);
  grid.style.fontSize = `${size}px`;
  grid.style.lineHeight = `${size}px`;
}

function keyData(e: KeyboardEvent): string | null {
  switch (e.key) {
    case 'ArrowUp':
      return '\x1b[A';
    case 'ArrowDown':
      return '\x1b[B';
    case 'ArrowRight':
      return '\x1b[C';
    case 'ArrowLeft':
      return '\x1b[D';
    case 'Enter':
      return '\r';
    case 'Escape':
      return '\x1b';
    case 'Tab':
      return e.shiftKey ? '\x1b[Z' : '\t';
    case 'Backspace':
      return '\x7f';
    case 'Delete':
      return '\x1b[3~';
    case 'Home':
      return '\x1b[H';
    case 'End':
      return '\x1b[F';
    case 'PageUp':
      return '\x1b[5~';
    case 'PageDown':
      return '\x1b[6~';
    case 'F1':
      return '\x1bOP';
    case 'F2':
      return '\x1bOQ';
    case 'F5':
      return '\x1b[15~';
    case 'F9':
      return '\x1b[20~';
    case 'F10':
      return '\x1b[21~';
    default:
      break;
  }
  if (e.ctrlKey && !e.altKey && !e.metaKey) {
    const c = e.key.toLowerCase();
    if (c.length === 1 && c >= 'a' && c <= 'z') return String.fromCharCode(c.charCodeAt(0) - 96);
    return null;
  }
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  return e.key.length === 1 ? e.key : null;
}

function onKeyDown(e: KeyboardEvent): void {
  if (!visible) return;
  // The BIOS owns every key while it is on screen: the terminal and shortcuts never see it.
  e.preventDefault();
  e.stopPropagation();
  const k = keyData(e);
  if (k !== null) sink?.(k);
}

/** Render a frame full-screen, or hide the overlay with null. */
export function renderBios(frame: BiosFrame | null, sendKey?: (key: string) => void): void {
  ensure();
  if (!root || !grid) return;
  if (sendKey) sink = sendKey;
  if (!frame) {
    visible = false;
    root.hidden = true;
    grid.replaceChildren();
    return;
  }
  visible = true;
  root.hidden = false;
  root.style.background = PALETTE[frame.bg] ?? '#000000';
  fitFont();
  const frag = document.createDocumentFragment();
  for (const line of frame.lines) {
    const rowEl = document.createElement('div');
    rowEl.className = 'bios-row';
    for (const run of line.runs) {
      const span = document.createElement('span');
      span.className = 'bios-run';
      span.textContent = run.t;
      span.style.color = PALETTE[run.fg] ?? '#cccccc';
      span.style.background = PALETTE[run.bg] ?? '#000000';
      if (run.bold) span.style.fontWeight = 'bold';
      rowEl.append(span);
    }
    frag.append(rowEl);
  }
  grid.replaceChildren(frag);
}

export function hideBios(): void {
  if (!root) return;
  visible = false;
  root.hidden = true;
}
