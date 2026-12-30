import type { BiosRequest, BiosResult } from '../shell/verify-format';
import { quickPostText } from './post';
import { runSetup, type SetupEnv } from './setup';

export type BiosEnv = SetupEnv;

/**
 * Runs one BIOS mode inside the independent verify worker. `bios --quick` returns
 * POST text for the core command to print; every other mode opens the full-screen
 * setup immediately (no POST gate).
 */
export async function runBiosFlow(env: BiosEnv, req: BiosRequest): Promise<BiosResult> {
  try {
    if (req.mode === 'quick') {
      const quick = await quickPostText(env, req.version);
      return { ok: true, results: quick.results, text: quick.text, saveLog: true };
    }
    const res = await runSetup(env, { theme: req.theme });
    const out: BiosResult = { ok: true };
    if (res.checks && res.checks.length) {
      out.results = res.checks;
      out.saveLog = true;
    }
    if (res.runAfter !== undefined) out.runAfter = res.runAfter;
    if (res.saved !== undefined) out.saved = res.saved;
    if (res.wiped) out.wiped = true;
    return out;
  } catch (e) {
    env.render(null);
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}
