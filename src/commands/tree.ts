import type { Ctx } from '../shell/context';
import { CliError, XzError } from '../shell/errors';
import { sanitize } from '../shell/format';
import { basename, dirname, resolve, toDisplay } from '../shell/paths';
import { validName } from '../vfs/names';
import { isLockedPath, type Inode } from '../vfs/types';
import { ArraySource, runPager } from './pager';

const VIEWER_ABOVE = 5000;

interface Built {
  lines: string[];
  files: number;
  dirs: number;
}

/** Iterative tree walk over the cached sorted children. No recursion, no disk reads. */
export function buildTreeLines(ctx: Ctx, rootId: string, maxDepth: number): Built {
  const lines: string[] = [];
  let files = 0;
  let dirs = 0;
  type Frame = { nodes: Inode[]; i: number; prefix: string };
  const stack: Frame[] = [{ nodes: ctx.vfs.tree.children(rootId), i: 0, prefix: '' }];
  while (stack.length) {
    const top = stack[stack.length - 1]!;
    const node = top.nodes[top.i];
    if (!node) {
      stack.pop();
      continue;
    }
    top.i++;
    const last = top.i === top.nodes.length;
    lines.push(top.prefix + (last ? '└───' : '├───') + sanitize(node.name));
    if (node.type === 'dir') {
      dirs++;
      if (stack.length < maxDepth) {
        stack.push({ nodes: ctx.vfs.tree.children(node.id), i: 0, prefix: top.prefix + (last ? '    ' : '│   ') });
      }
    } else files++;
  }
  return { lines, files, dirs };
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const f = ctx.args.flags;
    const input = ctx.args.rest[0] ?? '.';
    const target = resolve(ctx.cwd, input);
    const node = ctx.vfs.tree.lookup(target);
    if (!node) throw new XzError('notFound', input);
    if (node.type !== 'dir') throw new XzError('notDir', input);
    const maxDepth = typeof f.L === 'number' ? Math.max(0, Math.floor(f.L)) : Infinity;
    const started = performance.now();
    const built = buildTreeLines(ctx, node.id, maxDepth);
    const elapsed = performance.now() - started;
    const header = toDisplay(target).toUpperCase();
    const footer = `${built.files} files, ${built.dirs} folders (${Math.round(elapsed)} ms)`;

    const outFlag = typeof f.out === 'string' ? f.out : undefined;
    if (outFlag !== undefined) {
      const outPath = resolve(ctx.cwd, outFlag);
      if (isLockedPath(outPath)) throw new XzError('locked');
      const name = basename(outPath);
      if (!validName(name)) throw new XzError('badName', name);
      const parent = ctx.vfs.tree.lookup(dirname(outPath));
      if (!parent) throw new XzError('notFound', dirname(outPath));
      if (parent.type !== 'dir') throw new XzError('notDir', basename(dirname(outPath)));
      const text = `${header}\n${built.lines.join('\n')}${built.lines.length ? '\n' : ''}${footer}\n`;
      const blob = new Blob([text], { type: 'text/plain' });
      const existing = ctx.vfs.tree.lookup(outPath);
      if (existing) {
        if (existing.type === 'dir') throw new XzError('isDir', outFlag);
        await ctx.vfs.replaceContent(existing, blob, { mime: 'text/plain' });
      } else {
        await ctx.vfs.writeNewFile({ dirId: parent.id, name, source: blob, mime: 'text/plain' });
      }
      ctx.out(`Saved tree to ${toDisplay(outPath)} (${built.lines.length} lines).\n`);
      return 0;
    }

    if (built.lines.length > VIEWER_ABOVE && f['all-text'] !== true) {
      await runPager(ctx, new ArraySource(built.lines), { title: `${header}  ${footer}` });
      return 0;
    }
    if (built.lines.length > 500_000) {
      throw new CliError(`That tree is very large (${built.lines.length} lines). Add --out tree.txt to save it to a file.`);
    }
    ctx.out(`${header}\n${built.lines.join('\n')}${built.lines.length ? '\n' : ''}${footer}\n`);
    return 0;
  },
};
