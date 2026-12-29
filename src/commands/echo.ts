import type { Ctx } from '../shell/context';

export default {
  async run(ctx: Ctx): Promise<number> {
    // Raw: exactly what was typed after the command, minus surrounding whitespace.
    ctx.out(ctx.rawTokens.join(' ') + '\n');
    return 0;
  },
};
