import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import type { TabOpenRequest } from '../shell/protocol';
import { clampOffset, parseOffset } from '../hex/offset';
import { requireArgs, requireFile } from './helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 1, 'hex firmware.bin');
    if (ctx.args.rest.length > 2) throw new CliError('Use: hex <file> [offset]');
    const { path, node } = requireFile(ctx, ctx.args.rest[0]!);
    let offset: number | undefined;
    const rawOffset = ctx.args.rest[1];
    if (rawOffset !== undefined) {
      const parsed = parseOffset(rawOffset, { length: node.size, current: 0 });
      if (parsed === undefined) {
        throw new CliError(`'${rawOffset}' is not an offset. Use decimal, 0x hex, or a suffix like 64K or 2M.`);
      }
      offset = clampOffset(parsed, node.size);
    }
    const request: TabOpenRequest = { path };
    if (offset !== undefined) request.offset = offset;
    const res = await ctx.ui.openTab('hex', request);
    if (!res.ok) throw new CliError(res.error ?? 'The Hex Analyser tab could not be opened.');
    ctx.out(res.opened ? 'Opened Hex Analyser in a new tab.\n' : 'Switched to the Hex Analyser tab.\n');
    return 0;
  },
};
