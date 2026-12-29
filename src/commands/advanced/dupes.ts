import type { Ctx } from '../../shell/context';
import { XzError } from '../../shell/errors';
import { formatBytes } from '../../shell/format';
import { resolve, toDisplay } from '../../shell/paths';
import { sha256BlobHex, sha256Hex } from '../../lib/sha256';
import type { Inode } from '../../vfs/types';

async function headKey(ctx: Ctx, node: Inode): Promise<string> {
  const file = await ctx.vfs.openBlob(node);
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  return sha256Hex(head);
}

async function fullKey(ctx: Ctx, node: Inode): Promise<string> {
  const file = await ctx.vfs.openBlob(node);
  return sha256BlobHex(file);
}

async function groupBy(list: Inode[], keyOf: (n: Inode) => Promise<string>): Promise<Inode[][]> {
  const map = new Map<string, Inode[]>();
  for (const n of list) {
    const k = await keyOf(n);
    const g = map.get(k);
    if (g) g.push(n);
    else map.set(k, [n]);
  }
  return [...map.values()].filter((g) => g.length > 1);
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0] ?? '.';
    const start = ctx.vfs.tree.lookup(resolve(ctx.cwd, input));
    if (!start) throw new XzError('notFound', input);
    if (start.type !== 'dir') throw new XzError('notDir', input);
    let files = ctx.vfs.tree.descendants(start.id).filter((n) => n.type === 'file' && n.size > 0);
    let groups = await groupBy(files, async (n) => String(n.size));
    groups = (await Promise.all(groups.map((g) => groupBy(g, (n) => headKey(ctx, n))))).flat();
    groups = (await Promise.all(groups.map((g) => groupBy(g, (n) => fullKey(ctx, n))))).flat();
    groups.sort((a, b) => b.length * b[0]!.size - a.length * a[0]!.size);
    if (!groups.length) {
      ctx.out(`No duplicate files in ${toDisplay(resolve(ctx.cwd, input))}.\n`);
      return 0;
    }
    let wasted = 0;
    let out = '';
    for (const g of groups) {
      const size = g[0]!.size;
      wasted += size * (g.length - 1);
      const hash = await fullKey(ctx, g[0]!);
      out += `  ${formatBytes(size)} each, ${g.length} copies, sha256 ${hash.slice(0, 12)}...\n`;
      for (const n of g) out += `    ${toDisplay(ctx.vfs.tree.pathOf(n.id))}\n`;
    }
    out += `\n  ${groups.length} group${groups.length === 1 ? '' : 's'}, ${formatBytes(wasted)} could be freed by deleting extras.\n`;
    out += "  Files are compared by size, first 4 KB, then full SHA-256. Shared-blob copies count too.\n";
    ctx.out(out);
    return 0;
  },
};
