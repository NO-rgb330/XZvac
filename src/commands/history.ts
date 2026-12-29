import type { Ctx } from '../shell/context';

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    if (f.c === true) {
      ctx.history.length = 0;
      ctx.state.suppressHistory = true;
      await ctx.persistHistory();
      ctx.out('History cleared.\n');
      return 0;
    }
    const all = ctx.history.slice();
    const n = typeof f.n === 'number' ? Math.max(0, Math.floor(f.n)) : all.length;
    const start = Math.max(0, all.length - n);
    if (!all.length) {
      ctx.out('No history yet.\n');
      return 0;
    }
    let out = '';
    for (let i = start; i < all.length; i++) out += `${String(i + 1).padStart(4)}  ${all[i]}\n`;
    ctx.out(out);
    return 0;
  },
};
