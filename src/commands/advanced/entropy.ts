import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { requireFile } from '../helpers';
import { BlobSource } from '../../hex/source';
import { computeEntropyMap } from '../../hex/entropy';
import { formatEntropyGraph } from '../../hex/terminal';

export default {
  async run(ctx: Ctx): Promise<number> {
    const rest = ctx.args.rest;
    if (rest.length < 1) throw new CliError('Say which file: entropy firmware.bin');
    if (rest.length > 1) throw new CliError('Use: entropy <file>');
    const { node } = requireFile(ctx, rest[0]!);
    const file = await ctx.vfs.openBlob(node);
    if (file.size === 0) {
      ctx.out('Entropy: the file is empty (0 bytes).\n');
      return 0;
    }
    const res = await computeEntropyMap(new BlobSource(file), { bins: 32 });
    ctx.out(formatEntropyGraph(res.map, file.size));
    return 0;
  },
};
