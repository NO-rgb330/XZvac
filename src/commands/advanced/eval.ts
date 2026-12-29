import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';

export default {
  async run(ctx: Ctx): Promise<number> {
    if (!ctx.state.debug) {
      throw new CliError("'eval' is a developer command. Type 'debug on' first.");
    }
    if (ctx.state.replayDepth > 0) {
      throw new CliError("'eval' never runs from a replay script.");
    }
    const code = ctx.rawLine;
    if (!code.trim()) throw new CliError("Give it some JavaScript: eval 1 + 1");
    if (/[\r\n]/.test(code)) {
      throw new CliError("'eval' runs a single line only; pasted multi-line code is not run.");
    }
    if (!ctx.state.evalConfirmed) {
      const ok = await ctx.ui.confirm('This code can read and delete every file in XZvac. Run it? (y/N)');
      if (!ok) {
        ctx.out('Not run.\n');
        return 1;
      }
      ctx.state.evalConfirmed = true;
    }
    // The main thread starts a fresh worker (served with its own CSP) and terminates it after 5 s.
    const result = await ctx.ui.runEval(code, 5000);
    ctx.out(result + (result.endsWith('\n') ? '' : '\n'));
    return 0;
  },
};
