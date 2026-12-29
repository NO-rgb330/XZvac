import type { Ctx } from '../shell/context';
import { XzError } from '../shell/errors';
import { resolve, toDisplay } from '../shell/paths';
import { formatBytes, stamp } from '../shell/format';
import { sanitize } from '../shell/format';
import { collator } from '../vfs/tree';
import type { Inode } from '../vfs/types';
import { dirname } from '../shell/paths';

const PAGE_LIMIT = 500;

function isHidden(n: Inode): boolean {
  return n.name.startsWith('.');
}

function sortList(list: Inode[], mode: string): Inode[] {
  const arr = [...list];
  if (mode === 'size') arr.sort((a, b) => Number(a.type !== 'dir') - Number(b.type !== 'dir') || b.size - a.size || collator.compare(a.name, b.name));
  else if (mode === 'date') arr.sort((a, b) => Number(a.type !== 'dir') - Number(b.type !== 'dir') || b.modifiedAt - a.modifiedAt || collator.compare(a.name, b.name));
  else arr.sort((a, b) => Number(a.type !== 'dir') - Number(b.type !== 'dir') || collator.compare(a.name, b.name));
  return arr;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    const showHidden = f.a === true;
    const namesOnly = f['1'] === true;
    const recurse = f.r === true;
    const long = f.l === true;
    const sortMode = typeof f.sort === 'string' ? f.sort.toLowerCase() : 'name';
    if (!['name', 'size', 'date'].includes(sortMode)) {
      ctx.err(`'${sortMode}' isn't a sort order. Use: --sort name, --sort size or --sort date.`);
      return 2;
    }
    const target = resolve(ctx.cwd, ctx.args.rest[0] ?? '.');
    const node = ctx.vfs.tree.lookup(target);
    if (!node) throw new XzError('notFound', ctx.args.rest[0] ?? target);

    if (node.type === 'file') {
      printList(ctx, dirname(target), [node], { showHidden, namesOnly, long, sortMode, header: ctx.args.rest[0] === undefined });
      return 0;
    }

    let folders: Array<{ path: string; node: Inode }>;
    if (recurse) {
      folders = [{ path: target, node }];
      const stack = [node];
      const seen = new Set<string>([node.id]);
      while (stack.length) {
        const cur = stack.pop()!;
        for (const c of sortList(ctx.vfs.tree.children(cur.id), 'name')) {
          if (c.type !== 'dir' || seen.has(c.id)) continue;
          if (!showHidden && isHidden(c)) continue;
          seen.add(c.id);
          folders.push({ path: ctx.vfs.tree.pathOf(c.id), node: c });
          stack.push(c);
        }
      }
      folders.sort((a, b) => collator.compare(a.path, b.path));
    } else {
      folders = [{ path: target, node }];
    }

    let rowsShown = 0;
    let truncated = false;
    for (const folder of folders) {
      const kids = sortList(ctx.vfs.tree.children(folder.node.id), sortMode).filter((n) => showHidden || !isHidden(n));
      const headerOnly = folders.length > 1;
      if (headerOnly && !namesOnly) ctx.out(`\n Directory of ${toDisplay(folder.path)}\n\n`);
      if (!kids.length) {
        if (!headerOnly && !namesOnly) printList(ctx, folder.path, [], { showHidden, namesOnly, long, sortMode, header: true });
        continue;
      }
      if (rowsShown >= PAGE_LIMIT) {
        truncated = true;
        continue;
      }
      const slice = kids.slice(0, PAGE_LIMIT - rowsShown);
      if (slice.length < kids.length) truncated = true;
      rowsShown += slice.length;
      if (headerOnly) {
        for (const n of slice) ctx.out(`${rowText(n, namesOnly, long)}\n`);
      } else {
        printList(ctx, folder.path, slice, { showHidden, namesOnly, long, sortMode, header: true, footer: !truncated });
      }
    }
    if (truncated) {
      ctx.out(`\n... showing the first ${PAGE_LIMIT} entries. Narrow it down with 'search' or 'dir -1'.\n`);
    }
    return 0;
  },
};

function rowText(n: Inode, namesOnly: boolean, long: boolean): string {
  const name = sanitize(n.name) + (n.type === 'dir' ? '\\' : '');
  if (namesOnly) return name;
  const size = n.type === 'dir' ? '<DIR>          ' : `${n.size.toLocaleString('en-US').padStart(14)} `;
  const type = long ? (n.type === 'dir' ? 'DIR  ' : 'FILE ') : '';
  return `${stamp(n.modifiedAt)}    ${type}${size}${name}`;
}

function printList(
  ctx: Ctx,
  dirPath: string,
  list: Inode[],
  opts: { showHidden: boolean; namesOnly: boolean; long: boolean; sortMode: string; header: boolean; footer?: boolean },
): void {
  const footer = opts.footer ?? true;
  const parts: string[] = [];
  if (opts.header && !opts.namesOnly) parts.push(` Directory of ${toDisplay(dirPath)}\n\n`);
  let bytes = 0;
  let files = 0;
  let dirs = 0;
  for (const n of list) {
    parts.push(rowText(n, opts.namesOnly, opts.long) + '\n');
    if (n.type === 'file') {
      files++;
      bytes += n.size;
    } else dirs++;
  }
  if (footer && !opts.namesOnly) {
    parts.push(`${String(files).padStart(16)} File(s) ${bytes.toLocaleString('en-US').padStart(14)} bytes\n`);
    parts.push(`${String(dirs).padStart(16)} Dir(s)  ${formatBytes(ctx.vfs.quota.free)} free\n`);
  }
  ctx.out(parts.join(''));
}
