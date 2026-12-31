import type { Ctx } from '../shell/context';
import { CliError } from '../shell/errors';
import { sanitize } from '../shell/format';
import { sniff, looksBinary, describeMime, extensionOf, isTextMime, mimeFromName } from '../media/sniff';
import { requireArgs, requireFile } from './helpers';
import { ArraySource, runPager } from './pager';

const PREVIEW_LIMIT = 1024 * 1024;

export default {
  async run(ctx: Ctx): Promise<number> {
    if (ctx.args.rest.length === 1 && ctx.args.rest[0]!.toLowerCase() === 'guide') {
      const [guide, hex] = await Promise.all([import('./guide'), import('./hex-guide')]);
      const lines = [...guide.guideLines(ctx.cols), ...hex.hexGuideLines(ctx.cols)];
      await runPager(ctx, new ArraySource(lines), { title: 'XZvac User Guide' });
      return 0;
    }
    requireArgs(ctx, 1, 'start holiday.jpg');
    const input = ctx.args.rest[0]!;
    const { node } = requireFile(ctx, input);
    const raw = await ctx.vfs.openBlob(node);
    const head = new Uint8Array(await raw.slice(0, 16384).arrayBuffer());
    const detected = sniff(head);
    const byName = mimeFromName(node.name);
    // SVG is never sniffed (it is text), so trust the extension for it only.
    let mime = detected ?? byName;
    if (!detected && extensionOf(node.name) === 'svg') mime = 'image/svg+xml';
    if (!detected && isTextMime(byName) && !looksBinary(head)) mime = byName;

    if (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')) {
      const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'audio';
      const file = new File([raw], node.name, { type: mime, lastModified: node.modifiedAt });
      await ctx.ui.preview({ kind, name: node.name, file });
      return 0;
    }

    const textLike = mime.startsWith('text/') || ['application/json', 'application/xml', 'text/markdown', 'text/csv', 'application/javascript'].includes(mime) || (!detected && !looksBinary(head));
    if (textLike && !looksBinary(head)) {
      const truncated = raw.size > PREVIEW_LIMIT;
      const bytes = new Uint8Array(await raw.slice(0, PREVIEW_LIMIT).arrayBuffer());
      const text = truncated ? new TextDecoder('utf-8').decode(bytes, { stream: true }) : new TextDecoder('utf-8').decode(bytes);
      await ctx.ui.preview({ kind: 'text', name: node.name, text: sanitize(text.replace(/^\ufeff/, '')), truncated });
      return 0;
    }

    const ext = extensionOf(node.name);
    void describeMime;
    throw new CliError(
      ext
        ? `I can't preview '.${ext}' files. Use 'export' to open it on your computer.`
        : "I can't preview that kind of file. Use 'export' to open it on your computer.",
    );
  },
};
