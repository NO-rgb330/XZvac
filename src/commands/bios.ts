import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import type { CheckResult } from '../shell/verify-format';
import { summarize } from '../shell/verify-format';
import { manifest } from '../shell/registry';
import { runtime } from '../shell/runtime';
import { writeVfsText } from './check';

function saveBiosLog(ctx: Ctx, results: CheckResult[]): Promise<void> {
  const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.2';
  const s = summarize(results);
  const lines = [
    `XZvac BIOS v${version} (simulated firmware) check log`,
    `Run at ${new Date().toISOString()}`,
    '',
    ...results.map(
      (r) =>
        `${r.status.toUpperCase().padEnd(4)} ${r.id.padEnd(12)} ${r.label}: ${r.value}${r.hint ? ` — ${r.hint}` : ''} (${r.ms.toFixed(1)} ms)`,
    ),
    '',
    `${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed`,
    '',
  ];
  return writeVfsText(ctx, '/system/logs/bios.log', lines.join('\n'), 'text/plain').catch(() => undefined);
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const quick = ctx.args.flags.quick === true;
    const themeRaw = typeof ctx.args.flags.theme === 'string' ? ctx.args.flags.theme.toLowerCase() : 'gray';
    if (themeRaw !== 'gray' && themeRaw !== 'blue') throw new CliError("Pick a BIOS theme: bios --theme gray  or  bios --theme blue");
    const theme = themeRaw;
    const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.2';
    const buildHash = typeof __BUILD_HASH__ !== 'undefined' ? __BUILD_HASH__ : 'dev';
    const buildDate = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '';
    const commands = manifest.map((m) => ({ name: m.name, aliases: [...(m.alias ?? [])], group: m.group, summary: m.summary }));

    // The full-screen BIOS (and `bios --quick` POST text) runs in the independent
    // verify worker. Plain `bios` opens the setup screen immediately: no POST gate.
    let res;
    try {
      res = await ctx.ui.runBios({
        mode: quick ? 'quick' : ctx.args.flags.setup === true ? 'setup' : 'full',
        theme,
        orphanAt: runtime.hooks?.lastOrphanScan ?? 0,
        version,
        buildHash,
        buildDate,
        commands,
      });
    } catch (e) {
      throw new CliError(`The BIOS could not run in the verify worker: ${(e as Error)?.message ?? String(e)}`);
    }
    if (!res.ok) throw new CliError(res.error ? `The BIOS could not run: ${res.error}` : 'The BIOS could not run.');
    if (res.text) ctx.out(res.text);
    if (res.wiped) {
      // The page reloads with a fresh vault; the old VFS no longer exists.
      ctx.out('All filesystem data was deleted. Reloading with a fresh slate...\n');
      return 0;
    }
    if (res.saveLog && res.results) await saveBiosLog(ctx, res.results);
    if (res.runAfter) return ctx.run(res.runAfter);
    return 0;
  },
};
