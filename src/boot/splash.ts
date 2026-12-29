import art from 'virtual:skull-art';

/** The word "XZvac" starts fading in this long after the skull appears (CSS matches). */
export const WORD_DELAY_MS = 2000;
/** How long the word takes to fade in fully. */
export const WORD_FADE_MS = 1500;
/** The whole intro - reveal, logo fade, all glitch/scan bursts and the hold - ends 5 s after it starts. */
export const SPLASH_TOTAL_MS = 5000;
/** If boot has not finished by now, the "Starting..." line is shown just before the splash closes. */
export const SPLASH_STEP_MS = 4200;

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
