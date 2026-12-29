import type { Ctx } from '../shell/context';

export default {
  async run(ctx: Ctx): Promise<number> {
    ctx.out('\x1b[2J\x1b[3J\x1b[H');
    return 0;
  },
};
