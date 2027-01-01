import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { formatVerifyReport } from '../shell/verify-format';
import { isLockedPath, SYS_IDS } from '../vfs/types';
import { resolve } from '../shell/paths';
import { writeVfsText } from './check';

export default {
  async run(ctx: Ctx): Promise<number> {
    const asJson = ctx.args.flags.json === true;
    const deep = ctx.args.flags.deep === true;
    const outFlag = typeof ctx.args.flags.out === 'string' ? ctx.args.flags.out : undefined;
    let report;
    try {
      report = await ctx.ui.runVerify(deep);
    } catch (e) {
      throw new CliError(`The verify worker could not run: ${(e as Error)?.message ?? String(e)}`);
    }
    const jsonText = JSON.stringify(report, null, 2) + '\n';
    try {
      const logs = ctx.vfs.tree.get(SYS_IDS.logs) ?? ctx.vfs.tree.lookup('/system/logs');
      const path = logs ? `${ctx.vfs.tree.pathOf(logs.id)}/verify.json` : '/system/logs/verify.json';
      await writeVfsText(ctx, path, jsonText);
    } catch (e) {
      ctx.err(`Note: the latest report could not be saved to C:\\system\\logs\\verify.json (${(e as Error).message}).\n`);
    }
    if (outFlag) {
      const target = resolve(ctx.cwd, outFlag);
      if (isLockedPath(target)) throw new CliError("Can't write there: C:\\system and C:\\bin are locked.");
      await writeVfsText(ctx, target, jsonText);
    }
    if (asJson) ctx.out(jsonText);
    else ctx.out(formatVerifyReport(report));
    return report.ok ? 0 : 1;
  },
};
