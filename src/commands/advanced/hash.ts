import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { sha256BlobHex } from '../../lib/sha256';
import { requireFile } from '../helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError('Say which file: hash notes.txt');
    const { node } = requireFile(ctx, input);
    const file = await ctx.vfs.openBlob(node);
    // Incremental, streamed: memory stays flat even for very large files.
    const hex = await sha256BlobHex(file);
    if (node.id) {
      const fresh = ctx.vfs.tree.get(node.id);
      if (fresh && fresh.blobId === node.blobId && fresh.contentHash !== hex) {
        // Remember the hash for `integrity` checks and `fsck`; cheap metadata only.
        await ctx.vfs.apply([{ op: 'put', node: { ...fresh, contentHash: hex } }]);
      }
    }
    ctx.out(`${hex}  ${node.name}\n`);
    return 0;
  },
};
