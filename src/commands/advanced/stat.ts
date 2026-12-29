import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { formatBytes, stamp } from '../../shell/format';
import { resolve, toDisplay } from '../../shell/paths';

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("Say which file or folder: stat notes.txt");
    const path = resolve(ctx.cwd, input);
    const node = ctx.vfs.tree.lookup(path);
    if (!node) throw new XzError('notFound', input);
    const kind = node.type === 'file' ? 'file' : 'folder';
    const rows: Array<[string, string]> = [
      ['Path', toDisplay(path)],
      ['Name', node.name],
      ['Type', kind],
      ['Inode id', node.id],
      ['Parent id', node.parentId ?? '(root)'],
      ['Size', `${node.size.toLocaleString('en-US')} bytes (${formatBytes(node.size)})`],
      ['MIME', node.mime || '(none)'],
      ['Created', `${stamp(node.createdAt)}  (${new Date(node.createdAt).toISOString()})`],
      ['Modified', `${stamp(node.modifiedAt)}  (${new Date(node.modifiedAt).toISOString()})`],
      ['Blob id', node.blobId ?? '(folders have no blob)'],
      ['Content hash', node.contentHash ?? '(not computed; use hash <file>)'],
      ['Compressed', node.compressed ? 'yes' : 'no'],
    ];
    if (node.trashedFrom !== undefined) rows.push(['Trashed from', toDisplay(node.trashedFrom)]);
    if (node.trashedAt !== undefined) rows.push(['Trashed at', new Date(node.trashedAt).toISOString()]);
    const width = Math.max(...rows.map(([k]) => k.length));
    let out = '';
    for (const [k, v] of rows) out += `  ${k.padEnd(width)}  ${v}\n`;
    ctx.out(out);
    return 0;
  },
};
