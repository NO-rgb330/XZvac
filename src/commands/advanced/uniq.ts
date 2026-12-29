import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { formatBytes, sanitize } from '../../shell/format';
import { requireFile } from '../helpers';
import { binaryMessage, looksBinaryFile } from '../textutil';

const LIMIT = 50 * 1024 * 1024;

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("That's not quite right. Try: uniq notes.txt");
    const { node } = requireFile(ctx, input);
    if (node.size > LIMIT) throw new CliError(`'${node.name}' is ${formatBytes(node.size)}, over the 50 MB limit.`);
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    const file = await ctx.vfs.openBlob(node);
    const lines = (await file.text()).split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const counts = ctx.args.flags.c === true;
    let out = '';
    let i = 0;
    while (i < lines.length) {
      let j = i + 1;
      while (j < lines.length && lines[j] === lines[i]) j++;
      const n = j - i;
      const line = sanitize(lines[i]!);
      out += counts ? `${String(n).padStart(7)} ${line}\n` : `${line}\n`;
      i = j;
    }
    ctx.out(out);
    return 0;
  },
};
