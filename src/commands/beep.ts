import type { Ctx } from '../shell/context';

export default {
  async run(ctx: Ctx): Promise<number> {
    const sound = await ctx.vfs.getSetting<string>('sound', 'off');
    if (sound !== 'on') {
      ctx.out("Sound is off. Type 'settings sound on' first.\n");
      return 1;
    }
    ctx.ui.beep(880, 120);
    return 0;
  },
};
