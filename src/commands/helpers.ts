import type { Ctx } from '../shell/context';
import { ParseError } from '../shell/parser';
import { XzError } from '../shell/errors';
import { resolve, toDisplay } from '../shell/paths';
import type { Inode } from '../vfs/types';
import { isLockedPath, SYS_IDS } from '../vfs/types';

export function resolvePath(ctx: Ctx, input: string): string {
  return resolve(ctx.cwd, input);
}

export function findNode(ctx: Ctx, input: string): { path: string; node: Inode | undefined } {
  const path = resolve(ctx.cwd, input);
  return { path, node: ctx.vfs.tree.lookup(path) };
}

export function requireNode(ctx: Ctx, input: string): { path: string; node: Inode } {
  const { path, node } = findNode(ctx, input);
  if (!node) throw new XzError('notFound', input);
  return { path, node };
}

export function requireFile(ctx: Ctx, input: string): { path: string; node: Inode } {
  const r = requireNode(ctx, input);
  if (r.node.type !== 'file') throw new XzError('isDir', input);
  return r;
}

export function requireDir(ctx: Ctx, input: string): { path: string; node: Inode } {
  const r = requireNode(ctx, input);
  if (r.node.type !== 'dir') throw new XzError('notDir', input);
  return r;
}

export function assertWritable(path: string): void {
  if (isLockedPath(path)) throw new XzError('locked');
}

/** The trash lives inside C:\system\trash but users operate on it through commands. */
export function trashDirId(ctx: Ctx): string {
  return ctx.vfs.tree.get(SYS_IDS.trash)?.id ?? SYS_IDS.trash;
}

export function displayPath(path: string): string {
  return toDisplay(path);
}

export function usageError(ctx: Ctx): never {
  throw new ParseError(new XzError('usage', ctx.name).message);
}

export function requireArgs(ctx: Ctx, min: number, example: string): void {
  if (ctx.args.rest.length < min) {
    throw new ParseError(`That's not quite right. Try: ${example}`);
  }
}

export function formatInt(n: number): string {
  return n.toLocaleString('en-US');
}

export function humanList(n: number): string {
  return n.toLocaleString('en-US');
}

/** Ask yes/no unless -y was given. Enter alone is No. */
export async function confirmYes(ctx: Ctx, question: string, flaggedYes: boolean): Promise<boolean> {
  if (flaggedYes) return true;
  return ctx.ui.confirm(question);
}
