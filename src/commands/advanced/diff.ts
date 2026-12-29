import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { sanitize } from '../../shell/format';
import { unifiedDiff } from '../../lib/diff';
import { findNode } from '../helpers';
import { loadText, splitLines } from '../textutil';
import type { Inode } from '../../vfs/types';

const LIMIT = 5 * 1024 * 1024;

function colorLine(line: string): string {
  const clean = sanitize(line);
  if (line.startsWith('+++') || line.startsWith('---')) return `\x1b[1m${clean}\x1b[0m`;
  if (line.startsWith('@@')) return `\x1b[36m${clean}\x1b[0m`;
  if (line.startsWith('+')) return `\x1b[32m${clean}\x1b[0m`;
  if (line.startsWith('-')) return `\x1b[31m${clean}\x1b[0m`;
  return clean;
}

async function linesOf(ctx: Ctx, input: string): Promise<{ name: string; lines: string[]; node: Inode }> {
  const { node } = findNode(ctx, input);
  if (!node) throw new XzError('notFound', input);
  if (node.type !== 'file') throw new XzError('isDir', input);
  if (node.size > LIMIT) {
    throw new CliError(`'${node.name}' is over the 5 MB limit for diff.`);
  }
  const tf = await loadText(ctx.vfs, node, { maxBytes: LIMIT, maxBytesMessage: `'${node.name}' is over the 5 MB limit for diff.` });
  return { name: node.name, lines: splitLines(tf.text), node };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const [aInput, bInput] = ctx.args.rest;
    if (!aInput || !bInput || ctx.args.rest.length > 2) {
      throw new CliError("That's not quite right. Try: diff old.txt new.txt");
    }
    const a = await linesOf(ctx, aInput);
    const b = await linesOf(ctx, bInput);
    const raw = unifiedDiff(a.name, b.name, a.lines, b.lines, 3);
    if (!raw) {
      ctx.out('No differences.\n');
      return 0;
    }
    let out = '';
    for (const line of raw.replace(/\n$/, '').split('\n')) out += colorLine(line) + '\n';
    ctx.out(out);
    return 1;
  },
};
