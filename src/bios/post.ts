import type { KeyStream } from '../shell/protocol';
import type { CheckResult } from '../shell/verify-format';
import { postLine, summarize } from '../shell/verify-format';
import { ALT_ENTER, ALT_LEAVE, RESET, bg, fg } from './screen';

export const POST_TITLE = 'XZvac BIOS v1.0.0\n(simulated firmware for your browser)\n\n';

/** What POST and the setup utility need from the host (the verify worker builds it). */
export interface BiosIo {
  write(text: string): void;
  enterScreen(kind: 'bios'): Promise<KeyStream>;
  runChecks(): AsyncIterable<CheckResult>;
  aborted(): boolean;
}

/** Collect the POST text for `bios --quick` without writing anything yet. */
export async function quickPostText(env: BiosIo): Promise<{ results: CheckResult[]; text: string }> {
  const results: CheckResult[] = [];
  let text = POST_TITLE;
  for await (const r of env.runChecks()) {
    results.push(r);
    text += postLine(r) + '\n';
  }
  const s = summarize(results);
  text += `\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n`;
  return { results, text };
}

/**
 * POST on the alternate screen: black, white/grey text, each line when its real
 * check finishes (no artificial delay, no invented counts). Resolves with the
 * results and the key that dismissed the screen, or undefined if the user left.
 */
export async function postScreen(
  env: BiosIo,
  opts: { title?: string; waitKey?: boolean; initial?: CheckResult[] } = {},
): Promise<{ results: CheckResult[]; key: string } | undefined> {
  const title = opts.title ?? POST_TITLE;
  const white = fg('#ffffff');
  const grey = fg('#aaaaaa');
  env.write(ALT_ENTER + bg('#000000') + grey + `${title}${RESET}`);
  let results: CheckResult[] = [];
  if (opts.initial) {
    results = opts.initial;
    for (const r of opts.initial) env.write(white + postLine(r) + '\n' + RESET);
  } else {
    for await (const r of env.runChecks()) {
      if (env.aborted()) break;
      results.push(r);
      env.write(white + postLine(r) + '\n' + RESET);
      if (results.length === 1) env.write(grey);
    }
  }
  const s = summarize(results);
  env.write(white + `\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n` + RESET);
  const stream = await env.enterScreen('bios');
  try {
    if (!opts.waitKey) {
      env.write(grey + '\nPress any key to continue\n' + RESET);
      const key = await stream.next();
      return { results, key };
    }
    env.write(grey + '\nPress DEL or F2 to enter SETUP, or any other key to continue\n' + RESET);
    const key = await stream.next();
    if (env.aborted() || key === '' || key === 'q' || key === 'Q' || key === '\x1b' || key === '\x03') return undefined;
    return { results, key };
  } finally {
    stream.close();
    if (!opts.waitKey) env.write(ALT_LEAVE);
  }
}
