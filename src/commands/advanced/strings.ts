import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { sanitize } from '../../shell/format';
import { requireFile } from '../helpers';
import { BlobSource } from '../../hex/source';
import { formatHexOffset, scanStrings } from '../../hex/strings';

export default {
  async run(ctx: Ctx): Promise<number> {
    const rest = ctx.args.rest;
    if (rest.length < 1) throw new CliError('Say which file: strings firmware.bin [-n 4]');
    if (rest.length > 1) throw new CliError('Use: strings <file> [-n 4]');
    const rawN = ctx.args.flags.n;
    const minLength = typeof rawN === 'number' ? Math.floor(rawN) : 4;
    if (!Number.isFinite(minLength) || minLength < 1 || minLength > 4096) {
      throw new CliError('-n must be a whole number from 1 to 4096.');
    }
    const { node } = requireFile(ctx, rest[0]!);
    const file = await ctx.vfs.openBlob(node);
    let lastProgress = 0;
    let res;
    try {
      res = await scanStrings(new BlobSource(file), {
        minLength,
        cancelled: () => ctx.signal.aborted,
        onProgress: (done, total) => {
          if (total < 1024 * 1024) return;
          const now = Date.now();
          if (done >= total || now - lastProgress >= 100) {
            lastProgress = now;
            ctx.ui.progress(0, done, total, 'Strings');
          }
        },
      });
    } finally {
      ctx.ui.progress(0, -1, 0, '');
    }
    if (ctx.signal.aborted) throw new DOMException('Cancelled.', 'AbortError');
    if (!res.strings.length) {
      ctx.out('No strings found.\n');
      return 0;
    }
    const lines = res.strings.map(
      (s) => `${formatHexOffset(s.offset)}  ${sanitize(s.text)}${s.truncated ? ' [cut]' : ''}`,
    );
    ctx.out(lines.join('\n') + '\n');
    if (res.truncated) ctx.out('(stopped at the string result limit; open the Hex Analyser Strings drawer for the full view.)\n');
    return 0;
  },
};
