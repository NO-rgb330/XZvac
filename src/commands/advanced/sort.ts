import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { formatBytes, sanitize } from '../../shell/format';
import { requireFile } from '../helpers';
import { binaryMessage, looksBinaryFile } from '../textutil';

const LIMIT = 50 * 1024 * 1024;

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("That's not quite right. Try: sort notes.txt");
    const { node } = requireFile(ctx, input);
    if (node.size > LIMIT) {
      throw new CliError(`'${node.name}' is ${formatBytes(node.size)}, over the 50 MB sort limit.`);
    }
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    const file = await ctx.vfs.openBlob(node);
    const text = await file.text();
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const numeric = f.n === true;
    const reverse = f.r === true;
    const keys = lines.map((line) => {
      if (!numeric) return undefined;
      const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))/.exec(line);
      const v = m ? Number(m[1]) : NaN;
      return Number.isFinite(v) ? v : undefined;
    });
    const indexed = lines.map((line, i) => ({ line, i, num: keys[i] }));
    indexed.sort((a, b) => {
      if (numeric) {
        const an = a.num ?? Number.POSITIVE_INFINITY;
        const bn = b.num ?? Number.POSITIVE_INFINITY;
        if (an !== bn) return an < bn ? -1 : 1;
      }
      const c = a.line.localeCompare(b.line, undefined, { numeric: false });
      return c !== 0 ? c : a.i - b.i;
    });
    let outLines = indexed.map((x) => x.line);
    if (reverse) outLines.reverse();
    if (f.u === true) outLines = outLines.filter((l, i) => i === 0 || l !== outLines[i - 1]);
    ctx.out(outLines.map((l) => sanitize(l) + '\n').join(''));
    return 0;
  },
};
