import type { Ctx } from '../shell/context';
import { sanitize } from '../shell/format';

export default {
  async run(ctx: Ctx): Promise<number> {
    const text = sanitize(ctx.rawTokens.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 100);
    ctx.ui.setTitle(text);
    if (!text) ctx.out('Window title reset.\n');
    return 0;
  },
};
