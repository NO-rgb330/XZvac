import type { Ends, Hunk, Op } from './types';

export type { Ends };

/**
 * Group ops into hunks with `context` unchanged lines around each change. Ranges
 * that touch are merged, so two changes three lines apart make one valid hunk.
 */
export function coalesce(ops: Op[], context = 3): Hunk[] {
  const ranges: Array<[number, number]> = [];
  ops.forEach((op, i) => {
    if (op.type === 'equal') return;
    const from = Math.max(0, i - context);
    const to = Math.min(ops.length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  });

  let oldSeen = 0;
  let newSeen = 0;
  let at = 0;
  return ranges.map(([from, to]) => {
    for (; at < from; at++) {
      if (ops[at]!.type !== 'insert') oldSeen++;
      if (ops[at]!.type !== 'delete') newSeen++;
    }
    const slice = ops.slice(from, to + 1);
    const oldCount = slice.filter((o) => o.type !== 'insert').length;
    const newCount = slice.filter((o) => o.type !== 'delete').length;
    // Unified format: a side with zero lines names the line BEFORE the change.
    return {
      oldStart: oldCount ? oldSeen + 1 : oldSeen,
      oldCount,
      newStart: newCount ? newSeen + 1 : newSeen,
      newCount,
      ops: slice,
      scopes: [] as string[],
    };
  });
}

/** Build a unified diff from pre-computed hunks (already coalesced with the wanted context). */
export function toUnified(
  path: string,
  hunks: Hunk[],
  ends: Ends,
  kind: 'modified' | 'added' | 'deleted' = 'modified',
): string {
  if (!hunks.length) return '';
  const out = [
    `--- ${kind === 'added' ? '/dev/null' : `a/${path}`}`,
    `+++ ${kind === 'deleted' ? '/dev/null' : `b/${path}`}`,
  ];
  for (const h of hunks) {
    out.push(`@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@${h.scopes.length ? ' ' + h.scopes.join(', ') : ''}`);
    for (const op of h.ops) {
      const oldEnd = !ends.oldFinalNewline && op.oldLine === ends.oldLines;
      const newEnd = !ends.newFinalNewline && op.newLine === ends.newLines;
      if (op.type === 'equal' && oldEnd !== newEnd) {
        // Same text, different terminator: git needs it as a remove plus an add.
        out.push(`-${op.text}`);
        if (oldEnd) out.push('\\ No newline at end of file');
        out.push(`+${op.text}`);
        if (newEnd) out.push('\\ No newline at end of file');
        continue;
      }
      out.push((op.type === 'equal' ? ' ' : op.type === 'insert' ? '+' : '-') + op.text);
      if (op.type === 'delete' ? oldEnd : newEnd) out.push('\\ No newline at end of file');
    }
  }
  return out.join('\n') + '\n';
}

/** If only the final newline differs, the last line must still show as changed. */
export function markTerminator(ops: Op[], ends: Ends): Op[] {
  if (ends.oldFinalNewline === ends.newFinalNewline) return ops;
  return ops.flatMap((op): Op[] => {
    const last = op.oldLine === ends.oldLines || op.newLine === ends.newLines;
    return op.type === 'equal' && last
      ? [
          ...(op.oldLine !== undefined ? [{ type: 'delete' as const, oldLine: op.oldLine, text: op.text }] : []),
          ...(op.newLine !== undefined ? [{ type: 'insert' as const, newLine: op.newLine, text: op.text }] : []),
        ]
      : [op];
  });
}
