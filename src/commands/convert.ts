import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { basename, dirname, joinPath, resolve, toDisplay } from '../shell/paths';
import { imageDimensions, imageEncode } from '../media/image-pool';
import { sniff } from '../media/sniff';
import { validName } from '../vfs/names';
import { isLockedPath, type Inode } from '../vfs/types';
import { confirmYes, findNode, requireFile } from './helpers';

type OutMime = 'image/webp' | 'image/jpeg' | 'image/png';
interface OutFormat {
  mime: OutMime;
  ext: string;
}

const WEBP: OutFormat = { mime: 'image/webp', ext: 'webp' };
const FORMATS: Record<string, OutFormat | undefined> = {
  webp: WEBP,
  jpeg: { mime: 'image/jpeg', ext: 'jpg' },
  jpg: { mime: 'image/jpeg', ext: 'jpg' },
  jpe: { mime: 'image/jpeg', ext: 'jpg' },
  png: { mime: 'image/png', ext: 'png' },
};

function splitExt(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf('.');
  if (i <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext: name.slice(i + 1).toLowerCase() };
}

function formatFromName(name: string): { mime: OutMime; ext: string } | undefined {
  const { ext } = splitExt(name);
  return FORMATS[ext];
}

/** The real type of the image bytes, falling back to the stored MIME type. Never SVG. */
export async function imageTypeOf(ctx: Ctx, node: Inode): Promise<{ file: File; mime: string }> {
  const file = await ctx.vfs.openBlob(node);
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const mime = sniff(head) ?? (node.mime.startsWith('image/') ? node.mime : '');
  if (!mime.startsWith('image/')) throw new CliError(`'${node.name}' doesn't look like an image.`);
  if (mime === 'image/svg+xml') throw new CliError("SVG files are drawings, not bitmaps, so they can't be converted this way.");
  return { file, mime };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const { rest, flags } = ctx.args;
    const srcInput = rest[0];
    if (!srcInput) throw new CliError("That's not quite right. Try: convert photo.png photo.webp [--format webp|jpeg|png] [--quality 0.8] [--max-dim 1920]");
    if (rest.length > 2) throw new CliError("That's not quite right. Try: convert photo.png photo.webp");
    const src = requireFile(ctx, srcInput);

    let quality = typeof flags.quality === 'number' ? flags.quality : 0.8;
    if (!Number.isFinite(quality) || quality <= 0 || quality > 1) throw new CliError('Quality must be between 0 and 1 (try 0.8).');
    quality = Math.min(1, Math.max(0.01, quality));

    let maxDim = typeof flags['max-dim'] === 'number' ? flags['max-dim'] : 1920;
    if (!Number.isFinite(maxDim) || maxDim < 16) throw new CliError('--max-dim must be a whole number of pixels, at least 16.');
    maxDim = Math.floor(maxDim);

    const formatFlag = typeof flags.format === 'string' ? flags.format.toLowerCase() : undefined;
    if (formatFlag === 'avif') throw new CliError("AVIF isn't offered: this browser isn't known to write it. Use webp, jpeg or png.");
    let target = formatFlag ? FORMATS[formatFlag] : undefined;
    if (formatFlag && !target) throw new CliError(`'${flags.format}' isn't a format I can write. Use webp, jpeg or png.`);

    const dstInput = rest[1];
    const srcInfo = splitExt(src.node.name);
    let dstPath: string;
    if (dstInput === undefined) {
      target ??= WEBP;
      dstPath = joinPath(dirname(src.path), `${srcInfo.stem}.${target.ext}`);
    } else {
      const given = resolve(ctx.cwd, dstInput);
      const existingDst = ctx.vfs.tree.lookup(given);
      if ((existingDst && existingDst.type === 'dir') || dstInput.endsWith('/') || dstInput.endsWith('\\')) {
        target ??= WEBP;
        dstPath = joinPath(given, `${srcInfo.stem}.${target.ext}`);
      } else {
        target ??= formatFromName(given) ?? WEBP;
        dstPath = splitExt(given).ext ? given : `${given}.${target.ext}`;
      }
    }
    const outFmt = target ?? WEBP;

    if (isLockedPath(dstPath)) throw new XzError('locked');
    const dstName = basename(dstPath);
    if (!validName(dstName)) throw new XzError('badName', dstName);
    const parent = ctx.vfs.tree.lookup(dirname(dstPath));
    if (!parent || parent.type !== 'dir') throw new XzError('notFound', dirname(dstPath));
    const existing = ctx.vfs.tree.lookup(dstPath);

    const { file, mime } = await imageTypeOf(ctx, src.node);
    if (existing) {
      if (existing.type === 'dir') throw new CliError(`'${dstName}' is a folder. Give a file name for the converted image.`);
      if (existing.id === src.node.id) {
        throw new CliError(`That would overwrite '${src.node.name}' itself. Give the converted copy a different name.`);
      }
      const ok = await confirmYes(ctx, `'${dstName}' already exists. Overwrite it? (y/N)`, flags.y === true);
      if (!ok) {
        ctx.out('Nothing was changed.\n');
        return 0;
      }
    }

    let dims: { width: number; height: number } | undefined;
    try {
      dims = await imageDimensions(file);
    } catch {
      dims = undefined;
    }
    if (!dims) throw new CliError(`'${src.node.name}' could not be decoded as an image.`);

    ctx.out('Note: converting removes photo details such as location and camera data, and may remove colour profiles and animation.\n');
    let out: Blob;
    try {
      out = await imageEncode(file, outFmt.mime, quality, maxDim, dims);
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      throw new CliError(`Could not convert '${src.node.name}': ${msg}`);
    }
    if (out.type !== outFmt.mime) throw new CliError(`This browser can't write ${outFmt.mime}.`);

    const before = src.node.size;
    const after = out.size;
    let saved: Inode;
    if (existing) {
      saved = await ctx.vfs.replaceContent(existing, out, { mime: outFmt.mime });
      ctx.out(`Converted ${src.node.name} and overwrote ${toDisplay(dstPath)} (${formatBytes(before)} -> ${formatBytes(after)}).\n`);
    } else {
      saved = await ctx.vfs.writeNewFile({ dirId: parent.id, name: dstName, source: out, mime: outFmt.mime });
      ctx.out(`Converted ${src.node.name} to ${toDisplay(ctx.vfs.tree.pathOf(saved.id))} (${formatBytes(before)} -> ${formatBytes(after)}).\n`);
    }
    void saved;
    return 0;
  },
};
