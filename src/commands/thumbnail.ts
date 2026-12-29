import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { dirname, joinPath, resolve, toDisplay } from '../shell/paths';
import { imageThumbnail } from '../media/image-pool';
import { validName } from '../vfs/names';
import { isLockedPath } from '../vfs/types';
import { imageTypeOf } from './convert';
import { requireFile } from './helpers';

function stem(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("That's not quite right. Try: thumbnail photo.jpg [--size 256]");
    const { node } = requireFile(ctx, input);
    const raw = ctx.args.flags.size;
    let size = typeof raw === 'number' ? raw : 256;
    if (!Number.isFinite(size) || size < 16 || size > 4096) throw new CliError('--size must be between 16 and 4096 pixels.');
    size = Math.floor(size);

    const { file } = await imageTypeOf(ctx, node);
    let out: Blob;
    try {
      out = await imageThumbnail(file, size);
    } catch (e) {
      throw new CliError(`Could not make a thumbnail of '${node.name}': ${(e as Error)?.message ?? String(e)}`);
    }

    const dir = dirname(resolve(ctx.cwd, input));
    const outPath = joinPath(dir, `${stem(node.name)}-thumb.jpg`);
    if (isLockedPath(outPath)) throw new XzError('locked');
    const outName = `${stem(node.name)}-thumb.jpg`;
    if (!validName(outName)) throw new XzError('badName', outName);
    const parent = ctx.vfs.tree.lookup(dir);
    if (!parent || parent.type !== 'dir') throw new XzError('notFound', dir);
    if (ctx.vfs.tree.lookup(outPath)) throw new XzError('exists', outName);

    const saved = await ctx.vfs.writeNewFile({ dirId: parent.id, name: outName, source: out, mime: 'image/jpeg' });
    ctx.out(`Saved ${toDisplay(ctx.vfs.tree.pathOf(saved.id))} (${formatBytes(saved.size)}, JPEG, fits within ${size} px).\n`);
    return 0;
  },
};
