import type { Ctx } from '../shell/context';
import { XzError } from '../shell/errors';
import { formatBytes, sanitize } from '../shell/format';
import { resolve } from '../shell/paths';
import type { Inode } from '../vfs/types';

function folderTotals(ctx: Ctx, node: Inode): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  if (node.type === 'file') return { bytes: node.size, files: 1 };
  for (const d of ctx.vfs.tree.descendants(node.id)) {
    if (d.type === 'file') {
      bytes += d.size;
      files++;
    }
  }
  return { bytes, files };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0] ?? '.';
    const target = resolve(ctx.cwd, input);
    const node = ctx.vfs.tree.lookup(target);
    if (!node) throw new XzError('notFound', input);
    if (node.type === 'file') {
      ctx.out(`  ${formatBytes(node.size).padStart(8)}   ${sanitize(node.name)}\n`);
      return 0;
    }
    const entries: Array<{ name: string; bytes: number }> = [];
    let totalBytes = 0;
    let totalFiles = 0;
    for (const child of ctx.vfs.tree.children(node.id)) {
      const t = folderTotals(ctx, child);
      entries.push({ name: child.name, bytes: t.bytes });
      totalBytes += t.bytes;
      totalFiles += t.files;
    }
    entries.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    const top = entries.slice(0, 5);
    let out = '';
    const width = Math.max(8, ...top.map((e) => formatBytes(e.bytes).length + 2));
    for (const e of top) out += `${formatBytes(e.bytes).padStart(width)}   ${sanitize(e.name)}\n`;
    if (top.length) out += `${'-'.repeat(width)}\n`;
    out += `${formatBytes(totalBytes).padStart(width)}   total (${totalFiles} file${totalFiles === 1 ? '' : 's'})\n`;
    ctx.out(out);
    return 0;
  },
};
