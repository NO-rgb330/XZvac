import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes, stamp, sanitize } from '../shell/format';
import { toDisplay } from '../shell/paths';
import { probeFile } from '../media/probe';
import { requireArgs, findNode } from './helpers';

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 1, 'info holiday.jpg');
    const input = ctx.args.rest[0]!;
    const { path, node } = findNode(ctx, input);
    if (!node) throw new XzError('notFound', input);

    if (node.type === 'dir') {
      const kids = ctx.vfs.tree.children(node.id);
      const rows: Array<[string, string]> = [
        ['Name', sanitize(node.name)],
        ['Type', 'Folder'],
        ['Items', String(kids.length)],
        ['Modified', stamp(node.modifiedAt)],
        ['Path', toDisplay(path)],
      ];
      if (ctx.args.flags.json === true) {
        ctx.out(JSON.stringify({ name: node.name, type: 'dir', items: kids.length, modifiedAt: node.modifiedAt, path }, null, 2) + '\n');
        return 0;
      }
      let out = '';
      for (const [k, v] of rows) out += `  ${k.padEnd(11)}${v}\n`;
      ctx.out(out);
      return 0;
    }

    const raw = await ctx.vfs.openBlob(node);
    const probe = await probeFile(raw, node.name);
    const typeText = probe.detected
      ? `${probe.kind} (detected from content)`
      : probe.byName !== 'application/octet-stream'
        ? `${probe.kind} (from the name)`
        : 'Unknown binary data';
    const rows: Array<[string, string]> = [
      ['Name', sanitize(node.name)],
      ['Type', typeText],
      ['Size', `${formatBytes(node.size)} (${node.size.toLocaleString('en-US')} bytes)`],
    ];
    if (probe.width !== undefined && probe.height !== undefined) rows.push(['Dimensions', `${probe.width} x ${probe.height}`]);
    rows.push(['Modified', stamp(node.modifiedAt)]);
    rows.push(['Path', toDisplay(path)]);

    if (ctx.args.flags.json === true) {
      ctx.out(
        JSON.stringify(
          {
            name: node.name,
            type: 'file',
            size: node.size,
            mime: node.mime,
            detected: probe.detected ?? null,
            byName: probe.byName,
            dimensions: probe.width !== undefined && probe.height !== undefined ? { width: probe.width, height: probe.height } : null,
            createdAt: node.createdAt,
            modifiedAt: node.modifiedAt,
            path,
            details: probe.details,
            warnings: probe.warnings,
          },
          null,
          2,
        ) + '\n',
      );
      return 0;
    }

    let out = '';
    for (const [k, v] of rows) out += `  ${k.padEnd(11)}${v}\n`;
    for (const d of probe.details) out += `  ${''.padEnd(11)}${d}\n`;
    for (const w of probe.warnings) out += `  Warning: ${w}\n`;
    ctx.out(out);
    return 0;
  },
};
