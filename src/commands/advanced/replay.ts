import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { findNode } from '../helpers';
import { binaryMessage, loadText, splitLines } from '../textutil';

const MAX_LINES = 5000;

export default {
  async run(ctx: Ctx): Promise<number> {
    const input = ctx.args.rest[0];
    if (!input) throw new CliError("Say which script to run: replay script.xzc");
    if (ctx.state.replayDepth >= 5) throw new CliError('Replay scripts cannot call replay more than 5 levels deep.');
    const { node } = findNode(ctx, input);
    if (!node) throw new XzError('notFound', input);
    if (node.type !== 'file') throw new XzError('isDir', input);
    const tf = await loadText(ctx.vfs, node, { maxBytes: 1024 * 1024, maxBytesMessage: `'${node.name}' is too large for a replay script (limit 1 MB).` }).catch((e) => {
      if (e instanceof CliError && e.message.includes('text file')) throw new CliError(binaryMessage(node.name));
      throw e;
    });
    const lines = splitLines(tf.text);
    if (lines.length > MAX_LINES) throw new CliError(`That script has ${lines.length} lines; the limit is ${MAX_LINES}.`);
    let ran = 0;
    let lineNo = 0;
    for (const raw of lines) {
      lineNo++;
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('::')) continue;
      ctx.out(`> ${line}\n`);
      const code = await ctx.run(line, { replay: true });
      ran++;
      if (code !== 0) {
        ctx.err(`Replay stopped at line ${lineNo} (exit code ${code}).`);
        return code;
      }
    }
    ctx.out(`Replay finished: ${ran} command${ran === 1 ? '' : 's'}.\n`);
    return 0;
  },
};
