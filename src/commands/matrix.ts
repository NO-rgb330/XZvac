import type { Ctx } from '../shell/context';

const GLYPHS = '01<>[]{}()/\\|=+-*#%&$@!?;:';

/** Character rain on a screen bridge; any key stops. Respects reduced motion. */
export default {
  async run(ctx: Ctx): Promise<number> {
    const info = await ctx.ui.clientInfo();
    let frame = '';
    const drawFrame = (): string => {
      const cols = Math.max(20, ctx.cols);
      const rows = Math.max(5, ctx.rows - 1);
      const grid: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '));
      for (let c = 0; c < cols; c += 2) {
        const head = Math.floor(Math.random() * rows);
        const len = 3 + Math.floor(Math.random() * Math.max(2, rows - 4));
        for (let k = 0; k < len; k++) {
          const r = head - k;
          if (r < 0) break;
          grid[r]![c] = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
        }
      }
      let s = '\x1b[H';
      for (let r = 0; r < rows; r++) s += `\x1b[38;2;80;220;120m${grid[r]!.join('')}\x1b[K\r\n`;
      s += '\x1b[2mAny key stops\x1b[0m';
      return s;
    };
    if (info.reducedMotion) {
      ctx.out('Reduced motion is on, so the rain runs as one still frame.\n');
      ctx.out(drawFrame().replace('\x1b[H', ''));
      return 0;
    }
    const keys = await ctx.ui.enterScreen('pager');
    ctx.out('\x1b[?1049h\x1b[?25l\x1b[2J');
    const timer = setInterval(() => {
      ctx.out(drawFrame());
    }, 90);
    try {
      frame = drawFrame();
      ctx.out(frame);
      await keys.next();
    } finally {
      clearInterval(timer);
      keys.close();
      ctx.out('\x1b[?25h\x1b[?1049l');
    }
    return 0;
  },
};
