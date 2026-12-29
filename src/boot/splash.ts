import art from 'virtual:skull-art';

const COLOR: Record<string, string> = {
  '#': '#5a5a5a',
  $: '#e8e8e8',
  S: '#bdbdbd',
  I: '#8a8a8a',
};
const DEFAULT = '#cccccc';

export const COMPACT_ART = `    _______
  /$$$$$$$$$\\
 |$$$$$$$$$$SS|
 |$  $$$$  SSI|
 |$  $$$$  SSI|
  \\$$$ /\\ SSI/
    |||||||||
    '"""""""'
     XZvac
`;

/** Paint the skull with its colour layers, grouping runs of the same colour. */
export function paintSplash(host: HTMLElement, text: string): void {
  const frag = document.createDocumentFragment();
  let color = '';
  let run = '';
  const flush = () => {
    if (!run) return;
    const span = document.createElement('span');
    span.style.color = color;
    span.textContent = run;
    frag.append(span);
    run = '';
  };
  for (const ch of text) {
    const next = ch === ' ' || ch === '\n' ? color : (COLOR[ch] ?? DEFAULT);
    if (next !== color) {
      flush();
      color = next;
    }
    run += ch;
  }
  flush();
  host.replaceChildren(frag);
}

export function splashArt(): string {
  return art;
}

/** Rough test for whether the full 72-column art fits at the current splash font size. */
export function fitsWideArt(): boolean {
  const w = innerWidth;
  if (w <= 0) return true;
  const fontPx = Math.min(16, Math.max(8, (1.55 * w) / 100));
  const cols = Math.floor((w - 16) / (fontPx * 0.6));
  return cols >= 72;
}

export interface SplashController {
  readonly element: HTMLElement;
  setStep(text: string): void;
  hide(): void;
  showArt(): void;
  refreshArt(): void;
  showMessage(text: string): void;
  isHidden(): boolean;
  setMinHeight(px: number): void;
}

export function createSplash(): SplashController {
  const el = document.getElementById('splash') as HTMLElement;
  const artHost = document.getElementById('splash-art') as HTMLElement;
  const step = document.getElementById('splash-step') as HTMLElement;
  const msg = document.getElementById('splash-msg') as HTMLElement;

  const chooseArt = () => {
    artHost.textContent = '';
    paintSplash(artHost, fitsWideArt() ? art : COMPACT_ART);
  };
  if (!fitsWideArt()) chooseArt();
  addEventListener('resize', () => {
    if (!el.hidden && !artHost.hidden) chooseArt();
  });

  return {
    element: el,
    setStep(text: string) {
      step.hidden = !text;
      step.textContent = text;
    },
    hide() {
      el.hidden = true;
    },
    refreshArt() {
      if (!el.hidden && !artHost.hidden) chooseArt();
    },
    showArt() {
      msg.hidden = true;
      artHost.hidden = false;
      step.hidden = true;
      el.hidden = false;
      chooseArt();
    },
    showMessage(text: string) {
      el.hidden = false;
      artHost.hidden = true;
      step.hidden = true;
      msg.hidden = false;
      msg.textContent = text;
    },
    isHidden() {
      return el.hidden;
    },
    setMinHeight(px: number) {
      el.style.minHeight = `${px}px`;
    },
  };
}

/**
 * Wait until XZvac is ready, then hold the splash for the decorative minimum.
 * Any key or click skips the remaining minimum, but never delays readiness.
 */
export function holdSplash(ready: Promise<void>, minMs: number): Promise<void> {
  if (minMs <= 0) return ready;
  let skip: () => void = () => {};
  const skipped = new Promise<void>((resolve) => {
    skip = () => resolve();
    addEventListener('keydown', skip, { once: true });
    addEventListener('pointerdown', skip, { once: true });
  });
  const minimum = new Promise<void>((resolve) => setTimeout(resolve, minMs));
  return Promise.all([ready, Promise.race([minimum, skipped])]).then(() => {
    removeEventListener('keydown', skip);
    removeEventListener('pointerdown', skip);
  });
}
