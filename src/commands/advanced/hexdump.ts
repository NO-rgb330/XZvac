import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { formatBytes } from '../../shell/format';
import { requireFile } from '../helpers';
import { parseMagnitude, parseOffset } from '../../hex/offset';
import { BlobSource } from '../../hex/source';
import { HEXDUMP_MAX_BYTES, formatHexdump } from '../../hex/terminal';

export default {
  async run(ctx: Ctx): Promise<number> {
    const rest = ctx.args.rest;
    if (rest.length < 1) throw new CliError('Say which file: hexdump firmware.bin [offset] [length]');
    if (rest.length > 3) throw new CliError('Use: hexdump <file> [offset] [length]');
    const { node } = requireFile(ctx, rest[0]!);
    const file = await ctx.vfs.openBlob(node);
    if (file.size === 0) {
      ctx.out('(empty file)\n');
      return 0;
    }
    let offset = 0;
    if (rest[1] !== undefined) {
      const parsed = parseOffset(rest[1], { length: file.size, current: 0 });
      if (parsed === undefined) throw new CliError(`'${rest[1]}' is not an offset. Use decimal, 0x hex, 64K or end.`);
      if (parsed < 0 || parsed >= file.size) {
        throw new CliError(`Offset must be between 0 and ${file.size - 1} (${formatBytes(file.size)} file).`);
      }
      offset = parsed;
    }
    let requested = 256;
    if (rest[2] !== undefined) {
      const parsed = parseMagnitude(rest[2]);
      if (parsed === undefined) throw new CliError(`'${rest[2]}' is not a length. Use decimal, 0x hex or a suffix like 4K.`);
      requested = parsed;
    }
    if (requested === 0) return 0;
    const available = file.size - offset;
    const take = Math.min(requested, available, HEXDUMP_MAX_BYTES);
    const bytes = await new BlobSource(file).read(offset, offset + take);
    ctx.out(formatHexdump(bytes, offset));
    if (requested > HEXDUMP_MAX_BYTES || available > take) {
      ctx.out(`... stopped at ${formatBytes(take)} (${formatBytes(Math.max(0, available))} remain from this offset); use the Hex Analyser to browse more.\n`);
    }
    return 0;
  },
};
