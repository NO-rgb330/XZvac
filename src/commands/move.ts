import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { basename, dirname, joinPath, resolve, toDisplay } from '../shell/paths';
import { validName } from '../vfs/names';
import { isLockedPath, type Inode } from '../vfs/types';
import { confirmYes, requireArgs } from './helpers';
import { copyOrMoveTarget } from './copy';

function hasWildcard(s: string): boolean {
  return s.includes('*') || s.includes('?');
}

async function planMove(ctx: Ctx, srcPath: string, src: Inode, targetPath: string, force: boolean): Promise<void> {
  if (isLockedPath(srcPath) || isLockedPath(targetPath)) throw new XzError('locked');
  if (targetPath === srcPath) throw new CliError('Source and destination are the same.');
  if (src.type === 'dir' && targetPath.startsWith(srcPath + '/')) {
    throw new CliError("Can't move a folder into itself.");
  }
  const name = basename(targetPath);
  if (!validName(name)) throw new XzError('badName', name);
  const parentPath = dirname(targetPath);
  const parent = ctx.vfs.tree.lookup(parentPath);
  if (!parent) throw new XzError('notFound', toDisplay(parentPath));
  if (parent.type !== 'dir') throw new XzError('notDir', basename(parentPath));
  const existing = ctx.vfs.tree.lookup(targetPath);
  if (existing && existing.id !== src.id) {
    if (existing.type === 'dir') throw new XzError('exists', name);
    if (!force) {
      const ok = await confirmYes(ctx, `Replace '${name}'? (y/N)`, false);
      if (!ok) throw new CliError('Move cancelled.');
    }
    await ctx.vfs.apply([{ op: 'del', id: existing.id }]);
  }
  const current = ctx.vfs.tree.get(src.id) ?? src;
  const freshParent = ctx.vfs.tree.get(parent.id) ?? parent;
  const moved: Inode = { ...current, parentId: freshParent.id, name };
  await ctx.vfs.apply([{ op: 'put', node: moved }]);
  // Keep the prompt valid when the current folder itself moved.
  if (ctx.cwd === srcPath || ctx.cwd.startsWith(srcPath + '/')) {
    ctx.setCwd(targetPath + ctx.cwd.slice(srcPath.length));
  }
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const force = ctx.args.flags.y === true;
    if (ctx.name === 'ren') {
      if (ctx.args.rest.length !== 2) throw new CliError("That's not quite right. Try: ren old.txt new.txt");
      const [oldName, newName] = ctx.args.rest as [string, string];
      if (/[\\/]/.test(newName)) throw new CliError("'ren' only renames. To move a file, use 'move'.");
      if (hasWildcard(oldName) || hasWildcard(newName)) {
        throw new CliError("Wildcards like '*' aren't supported yet. Use 'search' to find files.");
      }
      const srcPath = resolve(ctx.cwd, oldName);
      const src = ctx.vfs.tree.lookup(srcPath);
      if (!src) throw new XzError('notFound', oldName);
      if (!validName(newName) || newName === '.' || newName === '..') throw new XzError('badName', newName);
      const targetPath = joinPath(dirname(srcPath), newName);
      await planMove(ctx, srcPath, src, targetPath, force);
      ctx.out(`Renamed to ${newName}.\n`);
      return 0;
    }

    requireArgs(ctx, 2, 'move notes.txt documents');
    const [srcInput, ...rest] = ctx.args.rest;
    const destInput = rest.join(' ');
    if (hasWildcard(srcInput!) || hasWildcard(destInput)) {
      throw new CliError("Wildcards like '*' aren't supported yet. Use 'search' to find files.");
    }
    const { srcPath, src, targetPath } = await copyOrMoveTarget(ctx, srcInput!, destInput);
    await planMove(ctx, srcPath, src, targetPath, force);
    ctx.out(`Moved to ${toDisplay(targetPath)}.\n`);
    return 0;
  },
};
