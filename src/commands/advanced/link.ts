import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { basename, dirname, resolve, toDisplay } from '../../shell/paths';
import { validName } from '../../vfs/names';
import { isLockedPath } from '../../vfs/types';
import { requireArgs, requireFile } from '../helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 2, 'link report.txt report-copy.txt');
    const [srcInput, dstInput] = ctx.args.rest as [string, string];
    const { node } = requireFile(ctx, srcInput);
    const dstPath = resolve(ctx.cwd, dstInput);
    if (isLockedPath(dstPath)) throw new XzError('locked');
    const name = basename(dstPath);
    if (!validName(name)) throw new XzError('badName', name);
    const parent = ctx.vfs.tree.lookup(dirname(dstPath));
    if (!parent) throw new XzError('notFound', dirname(dstPath));
    if (parent.type !== 'dir') throw new XzError('notDir', basename(dirname(dstPath)));
    if (ctx.vfs.tree.lookup(dstPath)) throw new XzError('exists', name);
    const linked = await ctx.vfs.cloneFile(node, parent.id, name);
    ctx.out(`Linked ${toDisplay(dstPath)} to ${node.name}.\n`);
    ctx.out(`Both names share one blob (${linked.blobId}) until one of them is saved; that is a copy-on-write link, not a real OPFS hard link.\n`);
    return 0;
  },
};
