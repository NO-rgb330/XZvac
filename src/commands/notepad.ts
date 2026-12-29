import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { formatBytes } from '../shell/format';
import { resolve } from '../shell/paths';
import { validName } from '../vfs/names';
import type { Inode } from '../vfs/types';
import { assertWritable, findNode } from './helpers';
import { binaryMessage, loadText, looksBinaryFile } from './textutil';

const READ_ONLY_OVER = 2 * 1024 * 1024;
const OPEN_LIMIT = 8 * 1024 * 1024;

export function encodeText(text: string, eol: '\n' | '\r\n', bom: boolean): Uint8Array {
  const normalised = text.replace(/\r\n/g, '\n');
  const body = new TextEncoder().encode(eol === '\r\n' ? normalised.replaceAll('\n', '\r\n') : normalised);
  if (!bom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf], 0);
  out.set(body, 3);
  return out;
}

export async function saveEditedFile(
  ctx: Ctx,
  node: Inode,
  text: string,
  eol: '\n' | '\r\n',
  bom: boolean,
): Promise<Inode> {
  const bytes = encodeText(text, eol, bom);
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'text/plain' });
  const updated = await ctx.vfs.replaceContent(node, blob, { mime: 'text/plain' });
  ctx.ui.clearDraft(node.name);
  return updated;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (input === undefined) {
      const res = await ctx.ui.edit({ name: 'Untitled', text: '', readOnly: false, eol: '\n', bom: false, untitled: true });
      if (!res.saved) return 0;
      const name = (res.name ?? '').trim();
      if (!name) throw new CliError('A file name is needed to save.');
      if (!validName(name)) throw new XzError('badName', name);
      assertWritable(`${ctx.cwd}/${name}`);
      const existing = ctx.vfs.tree.lookup(resolve(ctx.cwd, name));
      if (existing) throw new XzError('exists', name);
      const bytes = encodeText(res.text, '\n', false);
      const blob = new Blob([bytes as unknown as BlobPart], { type: 'text/plain' });
      const parent = ctx.vfs.tree.lookup(ctx.cwd);
      if (!parent || parent.type !== 'dir') throw new XzError('notFound', ctx.cwd);
      const node = await ctx.vfs.writeNewFile({ dirId: parent.id, name, source: blob, mime: 'text/plain' });
      ctx.ui.clearDraft(name);
      ctx.out(`Saved ${node.name} (${formatBytes(node.size)}).\n`);
      return 0;
    }

    const { path, node } = findNode(ctx, input);
    if (!node) throw new XzError('notFound', input);
    if (node.type !== 'file') throw new XzError('isDir', input);
    assertWritable(path);
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    if (node.size > OPEN_LIMIT) {
      throw new CliError(`'${node.name}' is too big for notepad (${formatBytes(node.size)}). Try 'nano' or 'more'.`);
    }
    const tf = await loadText(ctx.vfs, node, { maxBytes: OPEN_LIMIT });
    const readOnly = node.size > READ_ONLY_OVER;
    const res = await ctx.ui.edit({
      name: node.name,
      text: tf.text,
      readOnly,
      eol: tf.eol,
      bom: tf.bom,
    });
    if (!res.saved) return 0;
    if (readOnly) throw new CliError(`'${node.name}' is over 2 MB, so it opens read-only.`);
    const fresh = ctx.vfs.tree.get(node.id) ?? node;
    const updated = await saveEditedFile(ctx, fresh, res.text, tf.eol, tf.bom);
    ctx.out(`Saved ${updated.name} (${formatBytes(updated.size)}).\n`);
    return 0;
  },
};
