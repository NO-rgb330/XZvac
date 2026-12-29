import type { BiosRequest, BiosResult, CheckResult } from '../shell/verify-format';
import { postLine, summarize } from '../shell/verify-format';
import { ALT_LEAVE } from './screen';
import { POST_TITLE, postScreen, quickPostText } from './post';
import { runSetup, type SetupEnv } from './setup';

export type BiosEnv = SetupEnv;

async function fallbackQuick(env: BiosEnv, results?: CheckResult[]): Promise<{ text: string; results: CheckResult[] }> {
  if (results) {
    let text = POST_TITLE;
    for (const r of results) text += postLine(r) + '\n';
    const s = summarize(results);
    text += `\n${s.ok} passed, ${s.warn} warning${s.warn === 1 ? '' : 's'}, ${s.fail} failed\n`;
    return { text, results };
  }
  const quick = await quickPostText(env);
  return { text: quick.text, results: quick.results };
}

/**
 * Runs one BIOS mode inside the independent verify worker. Quick and fallback text is
 * returned for the core command to print; the interactive POST/setup screens write
 * straight to the terminal through the host.
 */
export async function runBiosFlow(env: BiosEnv, req: BiosRequest): Promise<BiosResult> {
  try {
    if (req.mode === 'quick') {
      const quick = await quickPostText(env);
      return { ok: true, results: quick.results, text: quick.text, saveLog: true };
    }
    if (req.mode === 'setup') {
      const res = await runSetup(env, { theme: req.theme });
      if (res === undefined) {
        const fb = await fallbackQuick(env);
        return {
          ok: true,
          text: 'The window is too small for the BIOS setup screen (it needs 80x25 even at the smallest font). Showing the checks instead:\n\n' + fb.text,
          results: fb.results,
          saveLog: true,
        };
      }
      const setupOut: BiosResult = { ok: true, saveLog: false };
      if (res.runAfter !== undefined) setupOut.runAfter = res.runAfter;
      if (res.saved !== undefined) setupOut.saved = res.saved;
      return setupOut;
    }
    // Full flow: POST on the alternate screen, then the setup utility.
    const post = await postScreen(env, {
      waitKey: true,
      title: `XZvac BIOS v${req.version}\n(simulated firmware for your browser)\n\n`,
    });
    if (!post) {
      // Left at the POST prompt: hand the normal screen back before returning.
      env.write(ALT_LEAVE);
      return { ok: true, saveLog: false };
    }
    const res = await runSetup(env, { theme: req.theme });
    if (res === undefined) {
      env.write(ALT_LEAVE);
      const fb = await fallbackQuick(env, post.results);
      return {
        ok: true,
        text: 'The window is too small for the BIOS setup screen (it needs 80x25). Showing the POST results instead.\n\n' + fb.text,
        results: fb.results,
        saveLog: true,
      };
    }
    const fullOut: BiosResult = { ok: true, saveLog: true, results: post.results };
    if (res.runAfter !== undefined) fullOut.runAfter = res.runAfter;
    if (res.saved !== undefined) fullOut.saved = res.saved;
    return fullOut;
  } catch (e) {
    if (req.mode !== 'quick') env.write(ALT_LEAVE);
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}
