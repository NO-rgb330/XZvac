import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { themeFor, type ITheme } from './theme';

export const VGA_FAMILY = '"XZ VGA", Consolas, monospace';
export const CONSOLAS_FAMILY = 'Consolas, "Cascadia Mono", monospace';

export interface TerminalHandle {
  term: Terminal;
  fit: () => void;
  renderer: 'webgl' | 'dom';
  setTheme: (theme: ITheme) => void;
  setFont: (size: number, family: 'vga' | 'consolas') => void;
  dispose: () => void;
}

export function createTerminal(host: HTMLElement, opts: { fontSize?: number; family?: 'vga' | 'consolas'; theme?: ITheme } = {}): TerminalHandle {
  const fontSize = opts.fontSize ?? 16;
  const family = opts.family ?? 'vga';
  const term = new Terminal({
    fontFamily: family === 'consolas' ? CONSOLAS_FAMILY : VGA_FAMILY,
    fontSize,
    cursorBlink: true,
    cursorStyle: 'underline',
    scrollback: 5000,
    theme: opts.theme ?? themeFor('cmd'),
    allowProposedApi: false,
    screenReaderMode: false,
    convertEol: false,
    allowTransparency: false,
    fontWeight: 'normal',
    fontWeightBold: 'bold',
    letterSpacing: 0,
    lineHeight: 1.0,
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(host);

  let renderer: 'webgl' | 'dom' = 'dom';
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      try {
        webgl.dispose();
      } catch {
        /* already disposed */
      }
    });
    term.loadAddon(webgl);
    renderer = 'webgl';
  } catch {
    // DOM renderer stays active.
  }

  let pending = 0;
  const doFit = () => {
    try {
      fitAddon.fit();
    } catch {
      /* host not laid out yet */
    }
  };
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(doFit);
  });
  ro.observe(host);
  doFit();

  return {
    term,
    fit: doFit,
    get renderer() {
      return renderer;
    },
    setTheme(theme) {
      term.options.theme = theme;
    },
    setFont(size, fam) {
      term.options.fontSize = size;
      term.options.fontFamily = fam === 'consolas' ? CONSOLAS_FAMILY : VGA_FAMILY;
      requestAnimationFrame(() => {
        doFit();
        requestAnimationFrame(doFit);
      });
    },
    dispose() {
      ro.disconnect();
      disconnectRenderer(term, renderer);
      term.dispose();
    },
  };
}

function disconnectRenderer(term: Terminal, _r: 'webgl' | 'dom'): void {
  // Addons are disposed with the terminal.
  void term;
}

/** The font must be loaded before term.open(), or the WebGL glyph cache bakes the fallback. */
export async function loadVgaFont(): Promise<boolean> {
  try {
    if (!('fonts' in document)) return false;
    const face = new FontFace('XZ VGA', 'url(./fonts/IBM_VGA_8x16.woff)', { display: 'block' });
    document.fonts.add(await face.load());
    await document.fonts.ready;
    return document.fonts.check('16px "XZ VGA"');
  } catch {
    return false;
  }
}
