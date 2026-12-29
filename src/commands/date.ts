import type { Ctx } from '../shell/context';

export default {
  async run(ctx: Ctx): Promise<number> {
    ctx.out(new Date().toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'medium' }) + '\n');
    return 0;
  },
};
