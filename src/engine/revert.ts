/** Revert one hunk from a file's current (new) text back to its old side. */
import type { Hunk } from './types';

export class RevertHunkError extends Error {}

export function revertHunkText(newText: string, hunk: Hunk): string {
  const finalNewline = newText.endsWith('\n');
  const body = finalNewline ? newText.slice(0, -1) : newText;
  const lines = newText === '' ? [] : body.split('\n');
  const oldSide = hunk.ops.filter((op) => op.type !== 'insert').map((op) => op.text);
  if (hunk.newCount === 0) {
    const at = Math.max(0, Math.min(lines.length, hunk.newStart));
    lines.splice(at, 0, ...oldSide);
  } else {
    const start = hunk.newStart - 1;
    if (start < 0 || start + hunk.newCount > lines.length) {
      throw new RevertHunkError('The hunk is outside the current file. Refresh the diff and try again.');
    }
    lines.splice(start, hunk.newCount, ...oldSide);
  }
  return lines.join('\n') + (finalNewline && lines.length ? '\n' : '');
}
