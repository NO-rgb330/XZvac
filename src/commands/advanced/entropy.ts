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
    let lastProgress = 0;
    let res;
    try {
      res = await computeEntropyMap(new BlobSource(file), {
        bins: 32,
        cancelled: () => ctx.signal.aborted,
        onProgress: (done, total) => {
          if (total < 1024 * 1024) return;
          const now = Date.now();
          if (done >= total || now - lastProgress >= 100) {
            lastProgress = now;
            ctx.ui.progress(0, done, total, 'Entropy');
          }
        },
      });
    } finally {
      ctx.ui.progress(0, -1, 0, '');
    }
    if (ctx.signal.aborted) throw new DOMException('Cancelled.', 'AbortError');
    ctx.out(formatEntropyGraph(res.map, file.size));
    return 0;
  },
};
