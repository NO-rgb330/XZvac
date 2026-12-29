import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import type { CheckResult } from '../bios/checks';
import { postLine, summarize } from '../bios/checks';
import { POST_TITLE, postScreen, printPostQuick } from '../bios/post';
import { runSetup } from '../bios/setup';
import { writeVfsText } from './check';

function saveBiosLog(ctx: Ctx, results: CheckResult[]): Promise<void> {
  const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.0';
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

async function fallbackQuick(ctx: Ctx, results?: CheckResult[]): Promise<number> {
  const list = results ?? (await printPostQuick(ctx));
  if (results) {
    ctx.out(POST_TITLE);
    for (const r of results) ctx.out(postLine(r) + '\n');
    const s = summarize(results);
    ctx.out(`\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n`);
  }
  await saveBiosLog(ctx, list);
  return 0;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const quick = ctx.args.flags.quick === true;
    const setupOnly = ctx.args.flags.setup === true;
    const themeRaw = typeof ctx.args.flags.theme === 'string' ? ctx.args.flags.theme.toLowerCase() : 'gray';
    if (themeRaw !== 'gray' && themeRaw !== 'blue') throw new CliError("Pick a BIOS theme: bios --theme gray  or  bios --theme blue");
    const theme = themeRaw;

    if (quick) return fallbackQuick(ctx);

    if (setupOnly) {
      const res = await runSetup(ctx, { theme });
      if (res === undefined) {
        ctx.out("The window is too small for the BIOS setup screen (it needs 80x25 even at the smallest font). Showing the checks instead:\n\n");
        return fallbackQuick(ctx);
      }
      if (res.runAfter) return ctx.run(res.runAfter);
      return 0;
    }

    // Full flow: POST on the alternate screen, then the setup utility.
    const version = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.0';
    const post = await postScreen(ctx, {
      waitKey: true,
      title: `XZvac BIOS v${version}\n(simulated firmware for your browser)\n\n`,
    });
    if (!post) return 0;
    await saveBiosLog(ctx, post.results);
    const res = await runSetup(ctx, { theme });
    if (res === undefined) {
      ctx.out('The window is too small for the BIOS setup screen (it needs 80x25). Showing the POST results instead.\n\n');
      return fallbackQuick(ctx, post.results);
    }
    if (res.runAfter) return ctx.run(res.runAfter);
    return 0;
  },
};
