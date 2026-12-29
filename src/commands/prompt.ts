import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { resolve } from '../shell/paths';
import { writeVfsText } from './check';

const PRESET_IDS = ['review', 'commit', 'pr', 'refactor', 'tests', 'dataflow', 'explain', 'security', 'perf', 'changelog', 'custom'];
const TOKEN_IDS = ['4k', '8k', '32k', '128k', 'unlimited'];

export default {
  async run(ctx: Ctx): Promise<number> {
    const tokens = ctx.rawTokens;
    let copy = false;
    let preset = 'review';
    let tokenBudget = '8k';
    let out: string | undefined;
    let base: string | undefined;
    let context = 3;
    let noRedact = false;
    const pos: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t === '--copy' || t === '-c') copy = true;
      else if (t === '--no-redact') noRedact = true;
      else if (t === '--preset' || t === '-p') preset = (tokens[++i] ?? '').toLowerCase();
      else if (t === '--tokens') tokenBudget = (tokens[++i] ?? '').toLowerCase();
      else if (t === '--out' || t === '-o') out = tokens[++i] ?? '';
      else if (t === '--base') base = tokens[++i] ?? '';
      else if (t === '--context') {
        const v = (tokens[++i] ?? '').toLowerCase();
        if (v === 'full') context = 0;
        else if (['1', '3', '5', '10'].includes(v)) context = Number(v);
        else throw new CliError('--context takes 1, 3, 5, 10 or full.');
      } else if (t.startsWith('--')) {
        throw new CliError(`Unknown flag '${t}'. Use: prompt [file] [--copy] [--preset review] [--tokens 8k] [--out file]`);
      } else pos.push(t);
    }
    if (!PRESET_IDS.includes(preset)) throw new CliError(`Pick a preset: ${PRESET_IDS.join(', ')}.`);
    if (!TOKEN_IDS.includes(tokenBudget)) throw new CliError(`Pick a token budget: ${TOKEN_IDS.join(', ')}.`);
    let path = '';
    if (pos.length) {
      const abs = resolve(ctx.cwd, pos.join(' '));
      if (!abs.startsWith('/home/user/')) throw new CliError('Prompt works on files under C:\\home\\user.');
      const node = ctx.vfs.tree.lookup(abs);
      if (!node) throw new CliError(`No file called '${pos.join(' ')}' here.`);
      if (node.type !== 'file') throw new CliError("'prompt' takes a file or no argument (the whole workspace).");
      path = abs;
    }
    const input = { path, ...(base ? { baseSnapshotId: base } : {}), contextLines: context, target: 'saved' as const };
    const core = await import('../shell/prompt-core');
    const res = await core.promptBuild(ctx.vfs, input, {
      preset,
      tokens: tokenBudget,
      includeSymbols: true,
      includeTokens: true,
      includeFullFile: false,
      redactSecrets: !noRedact,
    });
    let did = false;
    if (out) {
      const targetPath = resolve(ctx.cwd, out);
      if (!targetPath.startsWith('/home/user/')) throw new CliError("Can't write there: choose a file under C:\\home\\user.");
      await writeVfsText(ctx, targetPath, res.markdown, 'text/markdown');
      ctx.out(`Wrote ${out} (about ${res.tokens} tokens, ${res.chars} characters).\n`);
      did = true;
    }
    if (copy) {
      let ok = false;
      try {
        ok = await ctx.ui.copyText(res.markdown);
      } catch {
        ok = false;
      }
      ctx.out(ok ? `Copied the prompt (about ${res.tokens} tokens, ${res.chars} characters).\n` : "Could not copy to the clipboard. Use 'prompt --out file' instead.\n");
      did = true;
    }
    if (res.redacted) ctx.out(`Note: ${res.secrets.length} secret-like value${res.secrets.length === 1 ? ' was' : 's were'} redacted. Use --no-redact to include them.\n`);
    if (res.trimmed) ctx.out('The diff was trimmed to fit the token budget.\n');
    if (res.dropped.length) ctx.out(`Left out to fit the budget: ${res.dropped.join(', ')}.\n`);
    if (!did) {
      await ctx.ui.openPrompt({ input, preset, tokens: tokenBudget, view: 'split' });
      ctx.out(`Opening the Context Prompt Builder${path ? ` for ${pos.join(' ')}` : ' for the workspace'}.\n`);
    }
    return 0;
  },
};
