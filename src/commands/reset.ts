import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { runtime } from '../shell/runtime';
import { SYS_IDS } from '../vfs/types';

export default {
  async run(ctx: Ctx): Promise<number> {
    const home = ctx.vfs.tree.get(SYS_IDS.user) ?? ctx.vfs.tree.lookup('/home/user');
    let files = 0;
    let bytes = 0;
    if (home) {
      for (const d of ctx.vfs.tree.descendants(home.id)) {
        if (d.type === 'file') {
          files++;
          bytes += d.size;
        }
      }
    }
    ctx.out(`This permanently deletes ALL ${files.toLocaleString('en-US')} files (${formatBytes(bytes)}) in XZvac. It cannot be undone.\n`);
    ctx.out("Tip: run 'backup' first.\n");
    const answer = await ctx.ui.promptLine('Type ERASE to continue: ');
    // -y deliberately does not bypass this. Only the exact word works.
    if (answer.trim() !== 'ERASE') {
      throw new CliError('Nothing was deleted.');
    }
    if (!runtime.hooks) throw new CliError('XZvac is still starting. Try again in a moment.');
    ctx.ui.setUploads(false);
    ctx.out('Erasing everything XZvac stores...\n');
    await runtime.hooks.resetAll();
    ctx.out('Done. Reloading...\n');
    ctx.ui.reload();
    return 0;
  },
};
