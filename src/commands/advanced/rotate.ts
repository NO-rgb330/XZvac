import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { formatBytes } from '../../shell/format';
import { basename, dirname, resolve, toDisplay } from '../../shell/paths';
import { imageRotate } from '../../media/image-pool';
import { imagePoolSize, setImagePoolSize } from '../../media/image-pool';
import { sniff } from '../../media/sniff';
import { validName } from '../../vfs/names';
import { isLockedPath } from '../../vfs/types';
import { requireFile } from '../helpers';

function stem(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const [input, degRaw] = ctx.args.rest;
    if (!input || !degRaw) throw new CliError("That's not quite right. Try: rotate holiday.jpg 90");
    const deg = Number(degRaw);
    if (deg !== 90 && deg !== 180 && deg !== 270) throw new CliError('Give 90, 180 or 270 degrees.');
    const { node } = requireFile(ctx, input);
    const raw = await ctx.vfs.openBlob(node);
    const head = new Uint8Array(await raw.slice(0, 64).arrayBuffer());
    const mime = sniff(head);
    if (!mime || !mime.startsWith('image/')) throw new CliError(`'${node.name}' doesn't look like an image.`);
    if (mime === 'image/svg+xml') throw new CliError('SVG files are not rotated as bitmaps.');
    // Size the image pool from the real image dimensions when possible.
    try {
      const { imageDimensions } = await import('../../media/image-pool');
      const dims = await imageDimensions(raw);
      setImagePoolSize(imagePoolSize(dims.width, dims.height));
    } catch {
      /* fall back to the default pool size */
    }
    let outBlob: Blob;
    try {
      outBlob = await imageRotate(raw, deg as 90 | 180 | 270);
    } catch (e) {
      throw new CliError(`Could not rotate '${node.name}': ${(e as Error)?.message ?? String(e)}`);
    }
    const dir = dirname(resolve(ctx.cwd, input));
    const outPath = `${dir}/${stem(node.name)}-rot${deg}.png`;
    if (isLockedPath(outPath)) throw new XzError('locked');
    const outName = basename(outPath);
    if (!validName(outName)) throw new XzError('badName', outName);
    const parent = ctx.vfs.tree.lookup(dir);
    if (!parent || parent.type !== 'dir') throw new XzError('notFound', dir);
    if (ctx.vfs.tree.lookup(outPath)) throw new XzError('exists', outName);
    const bytes = new Uint8Array(await outBlob.arrayBuffer());
    const saved = await ctx.vfs.writeNewFile({
      dirId: parent.id,
      name: outName,
      source: new Blob([bytes as unknown as BlobPart], { type: 'image/png' }),
      mime: 'image/png',
    });
    ctx.out(`Rotated ${node.name} by ${deg} degrees. Saved ${toDisplay(ctx.vfs.tree.pathOf(saved.id))} (${formatBytes(saved.size)}, PNG).\n`);
    return 0;
  },
};
