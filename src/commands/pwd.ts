import type { Ctx } from '../shell/context';
import { toDisplay } from '../shell/paths';

export default {
  async run(ctx: Ctx): Promise<number> {
    ctx.out(toDisplay(ctx.cwd) + '\n');
    return 0;
  },
};
