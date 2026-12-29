import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { resolve, toDisplay } from '../shell/paths';
import { isLockedPath } from '../vfs/types';
import { dryRun, optimizeFolder } from './optimize-lib';

export default {
  async run(ctx: Ctx): Promise<number> {
    const dry = ctx.args.flags['dry-run'] === true;
    const yes = ctx.args.flags.y === true;
    const folderInput = ctx.args.rest[0];
    if (ctx.args.rest.length > 1) throw new CliError("That's not quite right. Try: optimize [--dry-run] [folder]");
    const folder = folderInput === undefined ? ctx.cwd : resolve(ctx.cwd, folderInput);
    const node = ctx.vfs.tree.lookup(folder);
    if (!node) throw new XzError('notFound', folderInput ?? folder);
    if (node.type !== 'dir') throw new XzError('notDir', folderInput ?? folder);
    if (!dry && isLockedPath(folder)) throw new XzError('locked');
    if (dry) {
      if (folder !== ctx.cwd) ctx.out(`Checking ${toDisplay(folder)} without changing anything...\n`);
      return dryRun(ctx, folder);
    }
    return optimizeFolder(ctx, folder, { yes });
  },
};
