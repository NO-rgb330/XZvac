import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { imageAscii } from '../media/image-pool';
import { imageTypeOf } from './convert';
import { requireFile } from './helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("That's not quite right. Try: ascii photo.jpg [--cols 80]");
    const { node } = requireFile(ctx, input);
    const raw = ctx.args.flags.cols;
    let cols = typeof raw === 'number' ? raw : Math.min(80, Math.max(20, ctx.cols - 2));
    if (!Number.isFinite(cols)) throw new CliError('--cols must be a whole number of characters (8 to 240).');
    cols = Math.max(8, Math.min(240, Math.floor(cols)));
    const { file } = await imageTypeOf(ctx, node);
    let art: string;
    try {
      art = await imageAscii(file, cols);
    } catch (e) {
      throw new CliError(`Could not draw '${node.name}' as text: ${(e as Error)?.message ?? String(e)}`);
    }
    ctx.out(art.endsWith('\n') ? art : art + '\n');
    return 0;
  },
};
