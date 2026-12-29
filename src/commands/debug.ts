import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';

export default {
  async run(ctx: Ctx): Promise<number> {
    const arg = ctx.rawTokens[0]?.toLowerCase();
    if (arg === undefined) {
      ctx.out(`Developer mode is ${ctx.state.debug ? 'on' : 'off'}.\n`);
      return 0;
    }
    if (arg !== 'on' && arg !== 'off' && arg !== 'true' && arg !== 'false') {
      throw new CliError("Use 'debug on' or 'debug off'.");
    }
    ctx.state.debug = arg === 'on' || arg === 'true';
    await ctx.vfs.setSetting('debug', ctx.state.debug);
    ctx.out(`Developer mode is ${ctx.state.debug ? 'on' : 'off'}.\n`);
    if (ctx.state.debug) ctx.out("Developer commands like 'eval' and 'replay' are available.\n");
    return 0;
  },
};
