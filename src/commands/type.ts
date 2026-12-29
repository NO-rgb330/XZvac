import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { sanitize } from '../shell/format';
import { requireArgs, requireFile } from './helpers';
import { binaryMessage, looksBinaryFile, readFirstLines } from './textutil';
import { BlobSource, runPager } from './pager';

const DIRECT_LIMIT = 5000;

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 1, 'type notes.txt');
    const input = ctx.args.rest[0]!;
    const { node } = requireFile(ctx, input);
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    const file = await ctx.vfs.openBlob(node);
    const nFlag = ctx.args.flags.n;
    const wanted = typeof nFlag === 'number' ? Math.max(0, Math.floor(nFlag)) : undefined;

    if (wanted !== undefined) {
      if (wanted === 0) return 0;
      const res = await readFirstLines(file, wanted);
      let out = '';
      for (const line of res.lines.slice(0, wanted)) out += sanitize(line) + '\n';
      if (out) ctx.out(out);
      return 0;
    }

    const res = await readFirstLines(file, DIRECT_LIMIT + 1);
    if (res.lines.length > DIRECT_LIMIT) {
      // Too many lines to paint directly: paint the first screen, then continue in the pager.
      const firstScreen = Math.max(1, Math.min(res.lines.length, ctx.rows - 1));
      let out = '';
      for (const line of res.lines.slice(0, firstScreen)) out += sanitize(line) + '\n';
      ctx.out(out);
      await runPager(ctx, new BlobSource(file), { start: firstScreen, title: node.name });
      return 0;
    }

    let out = '';
    for (const line of res.lines) out += sanitize(line) + '\n';
    ctx.out(out);

    // A file with very long lines hit the 4 MB slice guard before EOF: continue in the pager.
    if (res.sliceLimited && res.more) {
      await runPager(ctx, new BlobSource(file), { start: res.lines.length, title: node.name });
    }
    return 0;
  },
};
