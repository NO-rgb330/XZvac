import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { resolve } from '../shell/paths';
import { loadText } from './textutil';

export default {
  async run(ctx: Ctx): Promise<number> {
    const target = ctx.rawTokens.join(' ').trim();
    if (!target) throw new CliError('Use: apply <reply.txt>  (a saved chat reply with a ```diff block or a plain unified diff)');
    const abs = resolve(ctx.cwd, target);
    const node = ctx.vfs.tree.lookup(abs);
    if (!node) throw new XzError('notFound', target);
    if (node.type !== 'file') throw new CliError(`'${target}' is a folder.`);
    if (node.size > 2 * 1024 * 1024) throw new CliError('The reply file is over 2 MB. Save just the relevant diff in a smaller file.');
    const tf = await loadText(ctx.vfs, node, { maxBytes: 2 * 1024 * 1024 });
    const core = await import('../shell/prompt-core');
    const preview = await core.replyPreview(ctx.vfs, tf.text);
    if (!preview.files.length) {
      const why = preview.errors.join('\n') || 'No unified diff found.';
      throw new CliError(`${why}\nNothing was changed.`);
    }
    ctx.out(`Patch plan from ${target}:\n`);
    for (const f of preview.files) {
      const tag = f.ok ? (f.isNew ? 'new file' : f.isDelete ? 'delete' : 'modify') : 'cannot apply';
      ctx.out(`  ${f.path.padEnd(32)} +${String(f.added).padStart(3)} -${String(f.removed).padStart(3)}  ${tag}\n`);
      for (const e of f.errors) ctx.out(`      ${e}\n`);
    }
    for (const e of preview.errors) ctx.out(`  error: ${e}\n`);
    if (!preview.ok) {
      ctx.out('\nNothing was changed: every hunk must match exactly before anything is written.\n');
      return 1;
    }
    const ok = await ctx.ui.confirm(
      `Save a checkpoint first, then apply ${preview.files.length} file${preview.files.length === 1 ? '' : 's'} (+${preview.added} -${preview.removed})? (y/N)`,
    );
    if (!ok) {
      ctx.out('Nothing was changed.\n');
      return 0;
    }
    const res = await core.replyApply(ctx.vfs, tf.text);
    if (res.checkpoint) ctx.out(`[checkpoint ${res.checkpoint.id.slice(0, 7)}] ${res.checkpoint.message}\n`);
    for (const e of res.errors) ctx.out(`  error: ${e}\n`);
    if (!res.ok) {
      ctx.out(`Applied ${res.applied.length} of ${preview.files.length} file(s) before an error. The checkpoint above has the state before the patch.\n`);
      return 1;
    }
    ctx.out(`Applied ${res.applied.length} file${res.applied.length === 1 ? '' : 's'}: ${res.applied.join(', ')}.\n`);
    return 0;
  },
};
