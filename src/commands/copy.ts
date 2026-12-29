import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { basename, dirname, joinPath, resolve, toDisplay } from '../shell/paths';
import { isLockedPath, type Inode } from '../vfs/types';
import { confirmYes, requireArgs } from './helpers';
import { fallbackCwd } from './del';

function hasWildcard(s: string): boolean {
  return s.includes('*') || s.includes('?');
}

async function replaceExisting(ctx: Ctx, existing: Inode, force: boolean): Promise<void> {
  if (existing.type === 'dir') throw new XzError('exists', existing.name);
  if (!force) {
    const ok = await confirmYes(ctx, `Replace '${existing.name}'? (y/N)`, false);
    if (!ok) throw new CliError('Copy cancelled.');
  }
  await ctx.vfs.apply([{ op: 'del', id: existing.id }]);
}

async function copyFile(ctx: Ctx, src: Inode, targetPath: string, force: boolean): Promise<void> {
  if (isLockedPath(targetPath)) throw new XzError('locked');
  const existing = ctx.vfs.tree.lookup(targetPath);
  if (existing?.id === src.id) throw new CliError('Source and destination are the same.');
  const parentPath = dirname(targetPath);
  const parent = ctx.vfs.tree.lookup(parentPath);
  if (!parent) throw new XzError('notFound', toDisplay(parentPath));
  if (parent.type !== 'dir') throw new XzError('notDir', basename(parentPath));
  if (existing) await replaceExisting(ctx, existing, force);
  const fresh = ctx.vfs.tree.get(parent.id) ?? parent;
  await ctx.vfs.cloneFile(src, fresh.id, basename(targetPath));
}

async function copyNode(ctx: Ctx, src: Inode, targetPath: string, force: boolean): Promise<void> {
  if (isLockedPath(targetPath)) throw new XzError('locked');
  if (src.type === 'file') {
    await copyFile(ctx, src, targetPath, force);
    return;
  }
  const existing = ctx.vfs.tree.lookup(targetPath);
  if (existing && existing.type === 'file') {
    await replaceExisting(ctx, existing, force);
  }
  if (!ctx.vfs.tree.lookup(targetPath)) await ctx.vfs.mkdirs(targetPath);
  const destDir = ctx.vfs.tree.lookup(targetPath);
  if (!destDir || destDir.type !== 'dir') throw new XzError('notDir', basename(targetPath));
  for (const child of [...ctx.vfs.tree.children(src.id)]) {
    await copyNode(ctx, child, joinPath(targetPath, child.name), force);
  }
}

export async function copyOrMoveTarget(
  ctx: Ctx,
  srcInput: string,
  destInput: string,
): Promise<{ srcPath: string; src: Inode; targetPath: string }> {
  const srcPath = resolve(ctx.cwd, srcInput);
  const src = ctx.vfs.tree.lookup(srcPath);
  if (!src) throw new XzError('notFound', srcInput);
  const destPath = resolve(ctx.cwd, destInput);
  const destNode = ctx.vfs.tree.lookup(destPath);
  let targetPath: string;
  if (destNode && destNode.type === 'dir') targetPath = joinPath(destPath, src.name);
  else if (destInput.endsWith('/') || destInput.endsWith('\\')) {
    // A trailing slash means "into this folder", which must already exist.
    throw new XzError('notFound', destInput);
  } else targetPath = destPath;
  return { srcPath, src, targetPath };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const force = ctx.args.flags.y === true;
    const recursive = ctx.args.flags.r === true;
    requireArgs(ctx, 2, 'copy report.txt backup');
    const [srcInput, ...rest] = ctx.args.rest;
    const destInput = rest.join(' ');
    if (hasWildcard(srcInput!) || hasWildcard(destInput)) {
      throw new CliError("Wildcards like '*' aren't supported yet. Use 'search' to find files.");
    }
    const { srcPath, src, targetPath } = await copyOrMoveTarget(ctx, srcInput!, destInput);
    if (src.type === 'dir' && !recursive) throw new XzError('isDir', srcInput!);
    if (src.type === 'dir' && (targetPath === srcPath || targetPath.startsWith(srcPath + '/'))) {
      throw new CliError("Can't copy a folder into itself.");
    }
    void fallbackCwd;
    await copyNode(ctx, src, targetPath, force);
    ctx.out(`Copied to ${toDisplay(targetPath)}.\n`);
    return 0;
  },
};
