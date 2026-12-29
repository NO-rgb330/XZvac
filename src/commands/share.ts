import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { extensionOf, mimeFromName, describeMime } from '../media/sniff';
import { requireArgs, findNode } from './helpers';

export function isUnsafeShare(name: string, mime: string): boolean {
  const ext = extensionOf(name);
  if (['html', 'htm', 'xhtml', 'svg', 'svgz', 'xml', 'js', 'mjs'].includes(ext)) return true;
  const m = mime.toLowerCase();
  return m.includes('html') || m.includes('svg') || m.includes('javascript') || m === 'application/xml' || m === 'text/xml';
}

export default {
  async run(ctx: Ctx): Promise<number> {
    requireArgs(ctx, 1, 'share photo.jpg');
    const input = ctx.args.rest.join(' ');
    const { node } = findNode(ctx, input);
    if (!node) throw new XzError('notFound', input);
    if (node.type !== 'file') throw new XzError('isDir', input);
    const mime = node.mime || mimeFromName(node.name);
    if (isUnsafeShare(node.name, mime)) {
      throw new CliError("XZvac won't make a share link for HTML or SVG files. Opening one could run its scripts with access to your files.");
    }
    const raw = await ctx.vfs.openBlob(node);
    const file = new File([raw], node.name, { type: mime === 'application/octet-stream' ? '' : mime });
    try {
      await ctx.ui.shareLink(node.name, file);
    } catch {
      throw new CliError("Couldn't create a link. Clipboard access may be blocked.");
    }
    ctx.out('Temporary local link copied. It works only in this browser while this tab is open.\n');
    return 0;
  },
};
