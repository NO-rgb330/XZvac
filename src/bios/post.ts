import type { CheckResult } from '../shell/verify-format';
import { postLine, summarize } from '../shell/verify-format';

const VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '1.0.16';
export function postTitle(version = VERSION): string {
  return `XZvac BIOS v${version}\n(simulated firmware for your browser)\n\n`;
}
export const POST_TITLE = postTitle();

export interface QuickEnv {
  runChecks(): AsyncIterable<CheckResult>;
}

/** Collect the POST text for `bios --quick` without writing anything yet. */
export async function quickPostText(env: QuickEnv, version = VERSION): Promise<{ results: CheckResult[]; text: string }> {
  const results: CheckResult[] = [];
  let text = postTitle(version);
  for await (const r of env.runChecks()) {
    results.push(r);
    text += postLine(r) + '\n';
  }
  const s = summarize(results);
  text += `\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n`;
  return { results, text };
}
