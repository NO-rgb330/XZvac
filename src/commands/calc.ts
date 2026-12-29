import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { calc } from '../lib/calc';

export default {
  async run(ctx: Ctx): Promise<number> {
    const src = ctx.rawTokens.join(' ').trim();
    if (!src) throw new CliError("What should I calculate? Try: calc 12*7+3");
    try {
      // calc() is a hand-written parser; it never uses eval or Function.
      const value = calc(src);
      const shown = Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(12)));
      ctx.out(`${shown}\n`);
      return 0;
    } catch (e) {
      throw new CliError((e as Error).message);
    }
  },
};
