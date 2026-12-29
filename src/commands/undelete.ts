import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { toDisplay } from '../shell/paths';
import { freeName } from '../vfs/names';
import type { Inode } from '../vfs/types';
import { requireArgs } from './helpers';
import { emptyTrash, trashFolder } from './trash';

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    if (f.purge === true) return emptyTrash(ctx, f.y === true);
    requireArgs(ctx, 1, 'undelete notes.txt');
    const input = ctx.args.rest.join(' ');
    const trash = trashFolder(ctx);
    const node = ctx.vfs.tree.childByName(trash.id, input);
    if (!node) {
      throw new XzError('notFound', input);
    }
    // Find the original folder, falling back to the home folder if it is gone.
    let destPath = node.trashedFrom && node.trashedFrom !== '/' ? node.trashedFrom : '/home/user';
    let dest = ctx.vfs.tree.lookup(destPath);
    if (!dest || dest.type !== 'dir') {
      destPath = '/home/user';
      dest = ctx.vfs.tree.lookup(destPath);
    }
    if (!dest || dest.type !== 'dir') throw new CliError('The home folder is missing. Run fsck.');
    const name = freeName(node.name, (n) => ctx.vfs.tree.has(dest.id, n));
    const { trashedFrom: _from, trashedAt: _at, ...rest } = node;
    void _from;
    void _at;
    const restored: Inode = { ...rest, parentId: dest.id, name, modifiedAt: Date.now() };
    await ctx.vfs.apply([{ op: 'put', node: restored }]);
    ctx.out(`Restored '${node.name}' to ${toDisplay(destPath === '/' ? `/${name}` : `${destPath}/${name}`)}${name !== node.name ? ` (renamed from '${node.name}')` : ''}.\n`);
    return 0;
  },
};
