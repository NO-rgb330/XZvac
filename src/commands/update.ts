import type { Ctx } from '../shell/context';

export default {
  async run(ctx: Ctx): Promise<number> {
    ctx.out('Checking for an update that is ready to use...\n');
    const ok = await ctx.ui.applyUpdate();
    if (!ok) {
      ctx.out("There's no new version waiting. XZvac checks again in the background.\n");
      return 0;
    }
    ctx.out('Restarting with the new version...\n');
    return 0;
  },
};
