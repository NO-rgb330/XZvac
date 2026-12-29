import type { Ctx } from '../../shell/context';
import { XzError } from '../../shell/errors';
import { formatBytes } from '../../shell/format';
import { probeFile } from '../../media/probe';
import { findNode } from '../helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) {
      ctx.err("That's not quite right. Try: probe holiday.jpg");
      return 2;
    }
    const { node } = findNode(ctx, input);
    if (!node) throw new XzError('notFound', input);
    if (node.type !== 'file') throw new XzError('isDir', input);
    const raw = await ctx.vfs.openBlob(node);
    const p = await probeFile(raw, node.name);
    if (ctx.args.flags.json === true) {
      ctx.out(
        JSON.stringify(
          {
            name: node.name,
            size: node.size,
            detected: p.detected ?? null,
            byName: p.byName,
            kind: p.kind,
            width: p.width ?? null,
            height: p.height ?? null,
            details: p.details,
            warnings: p.warnings,
          },
          null,
          2,
        ) + '\n',
      );
      return 0;
    }
    const rows: Array<[string, string]> = [
      ['Name', node.name],
      ['Size', `${formatBytes(node.size)} (${node.size.toLocaleString('en-US')} bytes)`],
      ['Detected', p.detected ?? 'no known signature in the header'],
      ['From name', p.byName],
      ['Kind', p.kind],
    ];
    if (p.width !== undefined && p.height !== undefined) rows.push(['Dimensions', `${p.width} x ${p.height}`]);
    let out = '';
    for (const [k, v] of rows) out += `  ${k.padEnd(11)} ${v}\n`;
    for (const d of p.details) out += `  ${''.padEnd(11)} ${d}\n`;
    for (const w of p.warnings) out += `  Warning: ${w}\n`;
    out += '  Header bytes only: the file was never decoded.\n';
    ctx.out(out);
    return 0;
  },
};
