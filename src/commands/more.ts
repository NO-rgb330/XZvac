import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { findNode } from './helpers';
import { binaryMessage, looksBinaryFile } from './textutil';
import { BlobSource, runPager } from './pager';

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("That's not quite right. Try: more notes.txt");
    const { node } = findNode(ctx, input);
    if (!node) throw new XzError('notFound', input);
    if (node.type !== 'file') throw new XzError('isDir', input);
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    const file = await ctx.vfs.openBlob(node);
    await runPager(ctx, new BlobSource(file), { title: node.name });
    return 0;
  },
};
