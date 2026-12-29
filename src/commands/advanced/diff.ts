import type { Ctx } from '../../shell/context';
import { CliError, XzError } from '../../shell/errors';
import { sanitize } from '../../shell/format';
import { computeFileReport } from '../../engine/report';
import { toUnified } from '../../engine/hunks';
import { findNode } from '../helpers';
import { loadText } from '../textutil';

const LIMIT = 5 * 1024 * 1024;

function colorLine(line: string): string {
  const clean = sanitize(line);
  if (line.startsWith('+++') || line.startsWith('---')) return `\x1b[1m${clean}\x1b[0m`;
  if (line.startsWith('@@')) return `\x1b[36m${clean}\x1b[0m`;
  if (line.startsWith('+')) return `\x1b[32m${clean}\x1b[0m`;
  if (line.startsWith('-')) return `\x1b[31m${clean}\x1b[0m`;
  return clean;
}

async function textOf(ctx: Ctx, input: string): Promise<{ name: string; text: string }> {
  const { node } = findNode(ctx, input);
  if (!node) throw new XzError('notFound', input);
  if (node.type !== 'file') throw new XzError('isDir', input);
  if (node.size > LIMIT) throw new CliError(`'${node.name}' is over the 5 MB limit for diff.`);
  const tf = await loadText(ctx.vfs, node, { maxBytes: LIMIT, maxBytesMessage: `'${node.name}' is over the 5 MB limit for diff.` });
  return { name: node.name, text: tf.text };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const [aInput, bInput] = ctx.args.rest;
    if (!aInput || !bInput || ctx.args.rest.length > 2) {
      throw new CliError("That's not quite right. Try: diff old.txt new.txt");
    }
    const a = await textOf(ctx, aInput);
    const b = await textOf(ctx, bInput);
    const report = computeFileReport({
      path: b.name,
      ...(a.name !== b.name ? { oldPath: a.name } : {}),
      kind: 'modified',
      oldText: a.text,
      newText: b.text,
      testChanged: true,
    });
    const unified = toUnified(b.name, report.hunks, report.ends, 'modified');
    if (!unified) {
      if (report.invisible.length) {
        ctx.out(`Invisible change only: ${report.invisible.join('; ')}.\n`);
        return 1;
      }
      ctx.out('No differences.\n');
      return 0;
    }
    let out = '';
    if (report.invisible.length) out += `Invisible change: ${report.invisible.join('; ')}.\n`;
    for (const line of unified.replace(/\n$/, '').split('\n')) out += colorLine(line) + '\n';
    ctx.out(out);
    return 1;
  },
};
