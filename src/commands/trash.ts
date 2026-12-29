import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes, relativeTime, sanitize } from '../shell/format';
import { basename, isInsidePath, resolve, toDisplay } from '../shell/paths';
import { freeName } from '../vfs/names';
import { isLockedPath, SYS_IDS, type Inode } from '../vfs/types';
import { fallbackCwd } from './del';
import { confirmYes } from './helpers';

export function trashFolder(ctx: Ctx): Inode {
  const dir = ctx.vfs.tree.get(SYS_IDS.trash) ?? ctx.vfs.tree.lookup('/system/trash');
  if (!dir) throw new CliError('The trash folder is missing. Run fsck.');
  return dir;
}

export async function emptyTrash(ctx: Ctx, force: boolean): Promise<number> {
  const trash = trashFolder(ctx);
  const kids = ctx.vfs.tree.children(trash.id);
  if (!kids.length) {
    ctx.out('The trash is already empty.\n');
    return 0;
  }
  let bytes = 0;
  let count = 0;
  for (const k of kids) {
    if (k.type === 'file') {
      bytes += k.size;
      count++;
    } else {
      for (const d of ctx.vfs.tree.descendants(k.id)) {
        if (d.type === 'file') {
          bytes += d.size;
          count++;
        }
      }
    }
  }
  if (!force) {
    const ok = await confirmYes(ctx, `Permanently delete ${count} file${count === 1 ? '' : 's'} (${formatBytes(bytes)}) from the trash? (y/N)`, false);
    if (!ok) {
      ctx.out('Nothing was deleted.\n');
      return 0;
    }
  }
  const ops = kids.flatMap((k) => ctx.vfs.deleteOps(k));
  await ctx.vfs.apply(ops);
  ctx.out(`Emptied the trash (${count} file${count === 1 ? '' : 's'}, ${formatBytes(bytes)}).\n`);
  return 0;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const trash = trashFolder(ctx);
    const first = ctx.args.rest[0];
    if (first === undefined) {
      const kids = ctx.vfs.tree.children(trash.id);
      if (!kids.length) {
        ctx.out('The trash is empty.\n');
        return 0;
      }
      let out = '';
      for (const k of kids) {
        let size = k.size;
        if (k.type === 'dir') {
          size = 0;
          for (const d of ctx.vfs.tree.descendants(k.id)) if (d.type === 'file') size += d.size;
        }
        const from = k.trashedFrom ? toDisplay(k.trashedFrom) : '(unknown)';
        out += `  ${sanitize(k.name).padEnd(20)} from ${from.padEnd(28)} ${relativeTime(k.trashedAt ?? k.modifiedAt).padEnd(16)} ${formatBytes(size)}\n`;
      }
      ctx.out(out);
      return 0;
    }

    if (first.toLowerCase() === 'empty') return emptyTrash(ctx, ctx.args.rest.includes('-y'));

    const input = ctx.args.rest.join(' ');
    const path = resolve(ctx.cwd, input);
    if (isLockedPath(path) || isInsidePath(path, '/system/trash')) throw new XzError('locked');
    if (path === '/' || path === '/home' || path === '/home/user' || path === '/lost+found') {
      throw new CliError(`XZvac won't move ${toDisplay(path)} to the trash.`);
    }
    const node = ctx.vfs.tree.lookup(path);
    if (!node) throw new XzError('notFound', input);
    const originalParent = ctx.vfs.tree.pathOf(node.parentId ?? ctx.vfs.tree.rootId) || '/';
    const freshTrash = trashFolder(ctx);
    const name = freeName(node.name, (n) => ctx.vfs.tree.has(freshTrash.id, n));
    const now = Date.now();
    const moved: Inode = { ...node, parentId: freshTrash.id, name, trashedFrom: originalParent, trashedAt: now };
    await ctx.vfs.apply([{ op: 'put', node: moved }]);
    fallbackCwd(ctx, path);
    ctx.out(`Moved '${basename(path)}' to the trash. Use 'undelete ${basename(path)}' to restore it.\n`);
    return 0;
  },
};
