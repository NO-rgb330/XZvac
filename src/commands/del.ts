import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { basename, dirname, isInsidePath, resolve, toDisplay } from '../shell/paths';
import { formatBytes } from '../shell/format';
import { isLockedPath, ROOT_ID, type Inode } from '../vfs/types';
import type { Op } from '../vfs/types';
import { confirmYes, requireArgs } from './helpers';

function hasWildcard(s: string): boolean {
  return s.includes('*') || s.includes('?');
}

export function fallbackCwd(ctx: Ctx, deletedPath: string): void {
  if (!isInsidePath(ctx.cwd, deletedPath)) return;
  let p = dirname(deletedPath);
  while (p !== '/' && !ctx.vfs.tree.get(ctx.vfs.tree.lookup(p)?.id ?? '')) p = dirname(p);
  // Always land in an existing folder.
  let cur = ctx.cwd;
  while (cur !== '/') {
    cur = dirname(cur);
    const n = ctx.vfs.tree.lookup(cur);
    if (n && n.type === 'dir') {
      ctx.setCwd(cur);
      return;
    }
  }
  ctx.setCwd('/home/user');
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    const force = f.y === true || f.q === true;
    const recursive = f.r === true;
    requireArgs(ctx, 1, 'del old.txt');
    if (ctx.args.rest.some(hasWildcard)) {
      throw new CliError("Wildcards like '*' aren't supported yet. Use 'search' to find files.");
    }

    const targets: Array<{ input: string; path: string; node: Inode }> = [];
    for (const input of ctx.args.rest) {
      const path = resolve(ctx.cwd, input);
      if (isLockedPath(path)) throw new XzError('locked');
      if (path === '/' || path === '/home' || path === '/home/user' || path === '/lost+found') {
        throw new CliError(`XZvac won't delete ${toDisplay(path)}. That's a system folder.`);
      }
      const node = ctx.vfs.tree.lookup(path);
      if (!node) throw new XzError('notFound', input);
      if (node.id === ROOT_ID) throw new XzError('locked');
      if (node.type === 'dir' && !recursive) throw new XzError('isDir', input);
      targets.push({ input, path, node });
    }

    // Expand folders into the full set of inodes that will disappear.
    let fileCount = 0;
    let dirCount = 0;
    let bytes = 0;
    for (const t of targets) {
      if (t.node.type === 'file') {
        fileCount++;
        bytes += t.node.size;
      } else {
        dirCount++;
        for (const d of ctx.vfs.tree.descendants(t.node.id)) {
          if (d.type === 'file') {
            fileCount++;
            bytes += d.size;
          } else dirCount++;
        }
      }
    }

    const singleFile = targets.length === 1 && targets[0]!.node.type === 'file';
    if (!singleFile && !force) {
      const label =
        targets.length === 1 && targets[0]!.node.type === 'dir'
          ? `Delete the folder '${targets[0]!.input}' and its ${fileCount} file${fileCount === 1 ? '' : 's'} (${formatBytes(bytes)})?`
          : `Delete ${targets.length} items (${fileCount} file${fileCount === 1 ? '' : 's'}, ${formatBytes(bytes)})?`;
      const ok = await confirmYes(ctx, `${label} (y/N)`, false);
      if (!ok) {
        ctx.out('Nothing was deleted.\n');
        return 0;
      }
    }

    const ops: Op[] = [];
    for (const t of targets) ops.push(...ctx.vfs.deleteOps(t.node));
    await ctx.vfs.apply(ops);

    for (const t of targets) fallbackCwd(ctx, t.path);

    if (singleFile) ctx.out(`Deleted ${basename(targets[0]!.path)}.\n`);
    else if (targets.length === 1) ctx.out('Deleted.\n');
    else ctx.out(`Deleted ${targets.length} items.\n`);
    return 0;
  },
};
