import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { basename, dirname, resolve, toDisplay } from '../../shell/paths';
import { isLockedPath } from '../../vfs/types';
import { requireFile } from '../helpers';
import { parseMagnitude, parseOffset } from '../../hex/offset';
import { carveRange } from '../../hex/signatures/carve';
import { formatHexOffset } from '../../hex/strings';

export default {
  async run(ctx: Ctx): Promise<number> {
    const rest = ctx.args.rest;
    if (rest.length !== 4) throw new CliError('Use: carve <file> <offset> <length> <out>');
    const { node } = requireFile(ctx, rest[0]!);
    const file = await ctx.vfs.openBlob(node);
    const size = file.size;
    if (size === 0) throw new CliError(`'${node.name}' is empty; there is nothing to carve.`);
    const offset = parseOffset(rest[1]!, { length: size, current: 0 });
    if (offset === undefined) throw new CliError(`'${rest[1]}' is not an offset. Use decimal, 0x hex, 64K or end.`);
    if (offset < 0 || offset >= size) {
      throw new CliError(`Offset must be between 0 and ${size - 1} for '${node.name}' (${size} bytes).`);
    }
    const length = parseMagnitude(rest[2]!);
    if (length === undefined) throw new CliError(`'${rest[2]}' is not a length. Use decimal, 0x hex or a suffix like 4K.`);
    if (length <= 0) throw new CliError('Length must be greater than zero.');
    if (!Number.isSafeInteger(offset + length) || offset + length > size) {
      throw new CliError(`Region ${offset}+${length} extends past the end of '${node.name}' (${size} bytes).`);
    }
    const range = carveRange(offset, length, size);
    if (!range || range.end - range.start !== length) {
      throw new CliError(`Region ${offset}+${length} extends past the end of '${node.name}' (${size} bytes).`);
    }
    const outPath = resolve(ctx.cwd, rest[3]!);
    if (isLockedPath(outPath)) throw new XzError('locked');
    const parent = ctx.vfs.tree.lookup(dirname(outPath));
    if (!parent) throw new XzError('notFound', dirname(outPath));
    if (parent.type !== 'dir') throw new XzError('notDir', basename(dirname(outPath)));
    const outName = basename(outPath);
    const existing = ctx.vfs.tree.lookup(outPath);
    if (existing?.type === 'dir') throw new CliError(`'${outName}' is a folder, not a file.`);
    if (existing?.id === node.id) throw new CliError('That would overwrite the source file; choose a different output name.');
    if (existing && ctx.args.flags.y !== true) {
      throw new CliError(`'${outName}' already exists. Add -y to overwrite it.`);
    }
    const blob = file.slice(range.start, range.end);
    if (existing) {
      await ctx.vfs.replaceContent(existing, blob, { mime: 'application/octet-stream' });
    } else {
      await ctx.vfs.writeNewFile({ dirId: parent.id, name: outName, source: blob, mime: 'application/octet-stream' });
    }
    ctx.out(
      `Carved ${length} byte${length === 1 ? '' : 's'} from ${node.name} at ${formatHexOffset(offset)} into ${toDisplay(outPath)}.\n`,
    );
    return 0;
  },
};
