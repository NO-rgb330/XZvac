import type { CheckResult } from '../shell/verify-format';
import { postLine, summarize } from '../shell/verify-format';

export const POST_TITLE = 'XZvac BIOS v1.0.0\n(simulated firmware for your browser)\n\n';

export interface QuickEnv {
  runChecks(): AsyncIterable<CheckResult>;
}

/** Collect the POST text for `bios --quick` without writing anything yet. */
export async function quickPostText(env: QuickEnv): Promise<{ results: CheckResult[]; text: string }> {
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
