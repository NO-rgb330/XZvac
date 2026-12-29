import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { sanitize } from '../../shell/format';
import { resolve } from '../../shell/paths';
import { binaryMessage, looksBinaryFile } from '../textutil';
import { requireFile } from '../helpers';

/** Read the last `count` lines without loading a huge file: grow a tail slice until enough newlines. */
async function readTailLines(file: Blob, count: number): Promise<string[]> {
  if (count <= 0 || file.size === 0) return [];
  let bytes = 64 * 1024;
  for (;;) {
    const start = Math.max(0, file.size - bytes);
    const text = await file.slice(start).text();
    const lines = text.split(/\r?\n/);
    // A trailing newline produces an empty final element that is not a line.
    if (lines.at(-1) === '') lines.pop();
    // If we started mid-file, the first element may be a partial line.
    const skipFirst = start > 0;
    if (start === 0 || lines.length - (skipFirst ? 1 : 0) >= count || bytes >= file.size) {
      const usable = skipFirst ? lines.slice(1) : lines;
      return usable.slice(-count);
    }
    bytes *= 4;
  }
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const raw = ctx.args.flags.n;
    const count = typeof raw === 'number' ? Math.max(0, Math.floor(raw)) : 10;
    const follow = ctx.args.flags.f === true;
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("That's not quite right. Try: tail -n 20 notes.txt");
    const { path, node } = requireFile(ctx, input);
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    const file = await ctx.vfs.openBlob(node);
    const first = await readTailLines(file, count);
    ctx.out(first.map((l) => sanitize(l) + '\n').join(''));
    if (!follow) return 0;

    // Follow: poll the virtual file; Ctrl+C stops. Nothing is invented if it never changes.
    let lastBlob = node.blobId;
    let lastSize = node.size;
    try {
      while (!ctx.signal.aborted) {
        await new Promise<void>((resolveWait) => {
          const t = setTimeout(resolveWait, 500);
          ctx.signal.addEventListener('abort', () => { clearTimeout(t); resolveWait(); }, { once: true });
        });
        if (ctx.signal.aborted) break;
        const now = ctx.vfs.tree.lookup(path);
        if (!now || now.type !== 'file' || !now.blobId) break;
        if (now.blobId === lastBlob) {
          if (now.size > lastSize) {
            const grown = await ctx.vfs.openBlob(now);
            const extra = await grown.slice(lastSize).text();
            if (extra) ctx.out(sanitize(extra.replace(/\n$/, '')) + '\n');
            lastSize = now.size;
          }
        } else {
          // A brand-new blob replaced the file: show its tail.
          const fresh = await ctx.vfs.openBlob(now);
          const lines = await readTailLines(fresh, count);
          if (lines.length) ctx.out(lines.map((l) => sanitize(l) + '\n').join(''));
          lastBlob = now.blobId;
          lastSize = now.size;
        }
      }
    } finally {
      // Nothing held open: File handles here are plain Blobs.
      void resolve;
    }
    return 0;
  },
};
