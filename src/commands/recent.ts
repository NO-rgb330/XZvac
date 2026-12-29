import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { formatBytes, stamp } from '../shell/format';
import { toDisplay } from '../shell/paths';
import type { Inode } from '../vfs/types';

export default {
  async run(ctx: Ctx): Promise<number> {
    const raw = ctx.args.rest[0];
    const count = raw === undefined ? 10 : Number(raw);
    if (!Number.isInteger(count) || count < 1) throw new CliError("Give a whole number, like: recent 20");
    const files: Inode[] = [];
    for (const n of ctx.vfs.tree.all()) {
      if (n.type !== 'file') continue;
      const path = ctx.vfs.tree.pathOf(n.id);
      if (path.startsWith('/system/') || path.startsWith('/bin/') || n.trashedFrom !== undefined) continue;
      files.push(n);
    }
    files.sort((a, b) => b.modifiedAt - a.modifiedAt);
    const top = files.slice(0, count);
    if (!top.length) {
      ctx.out('No files yet.\n');
      return 0;
    }
    let out = '';
    for (const n of top) {
      out += `${stamp(n.modifiedAt)}  ${formatBytes(n.size).padStart(9)}  ${toDisplay(ctx.vfs.tree.pathOf(n.id))}\n`;
    }
    ctx.out(out);
    return 0;
  },
};
