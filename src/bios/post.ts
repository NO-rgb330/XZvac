import type { Ctx } from '../shell/context';
import { createChecks, postLine, runChecks, summarize, type CheckResult } from './checks';
import { ALT_ENTER, ALT_LEAVE, RESET, bg, fg } from './screen';

export const POST_TITLE = 'XZvac BIOS v1.0.0\n(simulated firmware for your browser)\n\n';

/** Print the POST lines into the normal terminal (`bios --quick`), one line per finished check. */
export async function printPostQuick(ctx: Ctx): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  ctx.out(POST_TITLE);
  for await (const r of runChecks(createChecks(ctx))) {
    out.push(r);
    ctx.out(postLine(r) + '\n');
  }
  const s = summarize(out);
  ctx.out(`\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n`);
  return out;
}

/**
 * POST on the alternate screen: black, white/grey text, each line when its real
 * check finishes (no artificial delay, no invented counts). Resolves with the
 * results and the key that dismissed the screen, or undefined if the user left.
 */
export async function postScreen(
  ctx: Ctx,
  opts: { title?: string; waitKey?: boolean; initial?: CheckResult[] } = {},
): Promise<{ results: CheckResult[]; key: string } | undefined> {
  const title = opts.title ?? POST_TITLE;
  const white = fg('#ffffff');
  const grey = fg('#aaaaaa');
  ctx.ui.write(ALT_ENTER + bg('#000000') + grey + `${title}${RESET}`);
  let results: CheckResult[] = [];
  if (opts.initial) {
    results = opts.initial;
    for (const r of opts.initial) ctx.ui.write(white + postLine(r) + '\n' + RESET);
  } else {
    for await (const r of runChecks(createChecks(ctx))) {
      if (ctx.signal.aborted) break;
      results.push(r);
      ctx.ui.write(white + postLine(r) + '\n' + RESET);
      if (results.length === 1) ctx.ui.write(grey);
    }
  }
  const s = summarize(results);
  ctx.ui.write(white + `\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n` + RESET);
  const stream = await ctx.ui.enterScreen('bios');
  try {
    if (!opts.waitKey) {
      ctx.ui.write(grey + '\nPress any key to continue\n' + RESET);
      const key = await stream.next();
      return { results, key };
    }
    ctx.ui.write(grey + '\nPress DEL or F2 to enter SETUP, or any other key to continue\n' + RESET);
    const key = await stream.next();
    if (ctx.signal.aborted || key === '' || key === 'q' || key === 'Q' || key === '\x1b' || key === '\x03') return undefined;
    return { results, key };
  } finally {
    stream.close();
    if (!opts.waitKey) ctx.ui.write(ALT_LEAVE);
  }
}

/** Clear the alternate screen and paint a black backdrop for the next full-screen frame. */
export function clearAltCanvas(): string {
  return ALT_ENTER + bg('#000000') + RESET;
}
