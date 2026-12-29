import type { Ctx } from '../../shell/context';
import { sanitize } from '../../shell/format';
import { requireFile } from '../helpers';
import { binaryMessage, looksBinaryFile, readFirstLines } from '../textutil';

export default {
  async run(ctx: Ctx): Promise<number> {
    const raw = ctx.args.flags.n;
    const count = typeof raw === 'number' ? Math.max(0, Math.floor(raw)) : 10;
    const input = ctx.args.rest[0];
    if (!input) {
      // `head -n 5` with no file is a usage error.
      ctx.err("That's not quite right. Try: head -n 20 notes.txt");
      return 2;
    }
    const { node } = requireFile(ctx, input);
    if (await looksBinaryFile(ctx.vfs, node)) {
      ctx.err(binaryMessage(node.name));
      return 1;
    }
    if (count === 0) return 0;
    const file = await ctx.vfs.openBlob(node);
    const res = await readFirstLines(file, count);
    let out = '';
    for (const line of res.lines) out += sanitize(line) + '\n';
    ctx.out(out);
    return 0;
  },
};
