import type { Ctx } from '../shell/context';
import { XzError } from '../shell/errors';
import { isLockedPath } from '../vfs/types';
import { resolvePath, requireArgs } from './helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 1, 'md photos');
    const input = ctx.args.rest.join(' ');
    const path = resolvePath(ctx, input);
    if (isLockedPath(path)) throw new XzError('locked');
    const existing = ctx.vfs.tree.lookup(path);
    if (existing) {
      if (existing.type === 'dir') throw new XzError('exists', input);
      throw new XzError('notDir', input);
    }
    await ctx.vfs.mkdirs(path);
    return 0;
  },
};
