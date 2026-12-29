import art from 'virtual:skull-art';

/** The word "XZvac" starts fading in this long after the skull appears (CSS matches). */
export const WORD_DELAY_MS = 2000;
/** How long the word takes to fade in fully. */
export const WORD_FADE_MS = 1500;
/** Minimum time the splash stays up once it has started, so the whole reveal is seen. */
export const SPLASH_REVEAL_MS = WORD_DELAY_MS + WORD_FADE_MS + 100;

const ART = art.replace(/\r\n?/g, '\n').replace(/\n+$/, '');

/** Paint the skull text (and its two glitch copies) as plain monochrome text. */
export function paintSplash(hosts: Iterable<HTMLElement>, text = ART): void {
  for (const host of hosts) host.textContent = text;
}

export function splashArt(): string {
  return ART;
}

export interface SplashController {
  readonly element: HTMLElement;
  setStep(text: string): void;
  hide(): void;
  refreshArt(): void;
  showMessage(text: string): void;
  isHidden(): boolean;
}

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function createSplash(): SplashController {
  const el = byId('splash');
  const stage = byId('splash-stage');
  const artHost = byId('splash-art');
  const glitchRed = byId('splash-g1');
  const glitchCyan = byId('splash-g2');
  const step = byId('splash-step');
  const msg = byId('splash-msg');

  paintSplash([artHost, glitchRed, glitchCyan]);
  let hidden = false;

  // The .go class starts every CSS animation at the same moment, so the 2 second
  // delay of the word is measured from the skull appearing, not from page parse.
  if (!el.hidden) {
    void el.offsetWidth; // commit the initial (hidden) animation frame
    el.classList.add('go');
  }

  return {
    element: el,
    setStep(text: string) {
      step.hidden = !text;
      step.textContent = text;
    },
    hide() {
      if (hidden) return;
      hidden = true;
      el.classList.add('leaving');
      setTimeout(() => {
        el.hidden = true;
        el.classList.remove('leaving');
      }, 240);
    },
    refreshArt() {
      paintSplash([artHost, glitchRed, glitchCyan]);
    },
    showMessage(text: string) {
      el.hidden = false;
      el.classList.remove('go', 'leaving');
      stage.hidden = true;
      step.hidden = true;
      msg.hidden = false;
      msg.textContent = text;
    },
    isHidden() {
      return hidden || el.hidden;
    },
  };
}

/**
 * Hold the splash until the reveal animation has played and (if the app is not ready
 * yet) until `ready` resolves. The reveal is never cut short by a key press: keys and
 * clicks during it are buffered / ignored, so the skull and the word are always seen.
 */
export function holdSplash(ready: Promise<void>, minMs: number, shownAt = performance.now()): Promise<void> {
  if (minMs <= 0) return ready;
  const remaining = Math.max(0, minMs - (performance.now() - shownAt));
  const wait = new Promise<void>((resolve) => setTimeout(resolve, remaining));
  return Promise.all([ready, wait]).then(() => undefined);
}
