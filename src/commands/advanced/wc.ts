import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { requireFile } from '../helpers';
import { binaryMessage, looksBinaryFile } from '../textutil';

/** Streaming count: lines, words, bytes — no full-file buffer. */
async function countStream(file: Blob): Promise<{ lines: number; words: number; bytes: number }> {
  let lines = 0;
  let words = 0;
  let bytes = 0;
  let inWord = false;
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    bytes += value.length;
    for (let i = 0; i < value.length; i++) {
      const b = value[i]!;
      if (b === 10) lines++;
      const space = b === 32 || b === 9 || b === 10 || b === 13 || b === 11 || b === 12;
      if (space) inWord = false;
      else if (!inWord) {
        inWord = true;
        words++;
      }
    }
  }
  return { lines, words, bytes };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("Say which file: wc notes.txt");
    const { node } = requireFile(ctx, input);
    if (await looksBinaryFile(ctx.vfs, node)) throw new CliError(binaryMessage(node.name));
    const file = await ctx.vfs.openBlob(node);
    const c = await countStream(file);
    ctx.out(`${String(c.lines).padStart(8)} ${String(c.words).padStart(8)} ${String(c.bytes).padStart(12)}  ${node.name}\n`);
    return 0;
  },
};
