import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';

const MIN = 8;
const MAX = 40;

export default {
  async run(ctx: Ctx): Promise<number> {
    const size = await ctx.vfs.getSetting<number>('font.size', 16);
    const family = await ctx.vfs.getSetting<string>('font.family', 'vga');
    const arg = ctx.rawTokens[0]?.toLowerCase();
    if (arg === undefined) {
      ctx.out(`Font size is ${size} px, family is ${family}.\nUse 'font +2', 'font -1', 'font 18', 'font consolas' or 'font vga'.\n`);
      return 0;
    }
    const rel = /^([+-])(\d+)$/.exec(arg);
    if (rel) {
      const delta = Number(rel[2]) * (rel[1] === '-' ? -1 : 1);
      const next = Math.max(MIN, Math.min(MAX, size + delta));
      if (next === size) {
        ctx.out(`Font size is already at the limit (${MIN} to ${MAX}).\n`);
        return 0;
      }
      await ctx.vfs.setSetting('font.size', next);
      ctx.ui.applySetting('font.size', next);
      ctx.out(`Font size is now ${next}.\n`);
      return 0;
    }
    if (/^\d+$/.test(arg)) {
      const n = Number(arg);
      if (n < MIN || n > MAX) throw new CliError(`Font size must be between ${MIN} and ${MAX}.`);
      await ctx.vfs.setSetting('font.size', n);
      ctx.ui.applySetting('font.size', n);
      ctx.out(`Font size is now ${n}.\n`);
      return 0;
    }
    if (arg === 'vga' || arg === 'consolas') {
      await ctx.vfs.setSetting('font.family', arg);
      ctx.ui.applySetting('font.family', arg);
      ctx.out(`Font family set to ${arg}.\n`);
      return 0;
    }
    throw new CliError("Use 'font +2', 'font -1', 'font 18', 'font consolas' or 'font vga'.");
  },
};
