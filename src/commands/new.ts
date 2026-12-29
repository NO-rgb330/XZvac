import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { basename, dirname, resolve } from '../shell/paths';
import { isLockedPath, type Inode } from '../vfs/types';
import { requireArgs } from './helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 1, 'new notes.txt');
    for (const input of ctx.args.rest) {
      const path = resolve(ctx.cwd, input);
      if (isLockedPath(path)) throw new XzError('locked');
      const existing = ctx.vfs.tree.lookup(path);
      if (existing) {
        if (existing.type === 'dir') throw new CliError(`'${basename(path)}' is a folder, not a file.`);
        // touch: update the modified time, never truncate.
        const updated: Inode = { ...existing, modifiedAt: Date.now() };
        await ctx.vfs.apply([{ op: 'put', node: updated }]);
        continue;
      }
      const parent = ctx.vfs.tree.lookup(dirname(path));
      if (!parent) throw new XzError('notFound', dirname(path));
      if (parent.type !== 'dir') throw new XzError('notDir', basename(dirname(path)));
      await ctx.vfs.writeNewFile({
        dirId: parent.id,
        name: basename(path),
        source: new Blob([], { type: 'text/plain' }),
        mime: 'text/plain',
      });
    }
    return 0;
  },
};
