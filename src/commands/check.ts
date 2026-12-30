import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import type { CheckResult } from '../shell/verify-format';
import { formatCheckLines, summarize } from '../shell/verify-format';
import { isLockedPath, SYS_IDS } from '../vfs/types';
import { resolve } from '../shell/paths';
import { validName } from '../vfs/names';

/** Write a text file into the VFS, replacing an existing file in place. Used for logs and reports. */
export async function writeVfsText(ctx: Ctx, path: string, text: string, mime = 'application/json'): Promise<void> {
  const existing = ctx.vfs.tree.lookup(path);
  const blob = new Blob([text], { type: mime });
  if (existing && existing.type === 'file') {
    await ctx.vfs.replaceContent(existing, blob, { mime });
    return;
  }
  const dirPath = path.slice(0, path.lastIndexOf('/')) || '/';
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (!validName(name)) throw new CliError(`'${name}' can't be used as a file name.`);
  const parent = await ctx.vfs.mkdirs(dirPath);
  await ctx.vfs.writeNewFile({ dirId: parent.id, name, source: blob, mime });
}

export function checkReport(results: CheckResult[], version: string): Record<string, unknown> {
  return {
    schema: 1,
    version,
    at: new Date().toISOString(),
    summary: summarize(results),
    results: results.map((r) => ({ id: r.id, label: r.label, status: r.status, value: r.value, ms: Math.round(r.ms * 100) / 100 })),
  };
}

export async function saveCheckReport(ctx: Ctx, results: CheckResult[]): Promise<void> {
  const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.2';
  const text = JSON.stringify(checkReport(results, version), null, 2) + '\n';
  const logs = ctx.vfs.tree.get(SYS_IDS.logs) ?? ctx.vfs.tree.lookup('/system/logs');
  const path = logs ? `${ctx.vfs.tree.pathOf(logs.id)}/syscheck.json` : '/system/logs/syscheck.json';
  await writeVfsText(ctx, path, text);
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const asJson = ctx.args.flags.json === true;
    const outFlag = typeof ctx.args.flags.out === 'string' ? ctx.args.flags.out : undefined;
    let results: CheckResult[];
    try {
      // The checks run in the independent verify worker, not in the core worker.
      results = await ctx.ui.runChecks();
    } catch (e) {
      throw new CliError(`The verify worker could not run the checks: ${(e as Error)?.message ?? String(e)}`);
    }
    const sum = summarize(results);
    const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.2';
    const jsonText = JSON.stringify(checkReport(results, version), null, 2) + '\n';

    try {
      await saveCheckReport(ctx, results);
    } catch (e) {
      ctx.err(`Note: the latest report could not be saved to C:\\system\\logs\\syscheck.json (${(e as Error).message}).\n`);
    }
    if (outFlag) {
      const target = resolve(ctx.cwd, outFlag);
      if (isLockedPath(target)) throw new CliError("Can't write there: C:\\system and C:\\bin are locked.");
      await writeVfsText(ctx, target, jsonText);
    }

    if (asJson) {
      ctx.out(jsonText);
    } else {
      ctx.out(formatCheckLines(results).join('\n') + '\n');
      ctx.out(
        `${sum.ok} passed, ${sum.warn} warning${sum.warn === 1 ? '' : 's'}, ${sum.fail} failed\n`,
      );
    }
    return sum.fail === 0 ? 0 : 1;
  },
};
