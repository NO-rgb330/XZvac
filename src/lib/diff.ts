/** Line diff, change detection between checkpoints, and commit-message helpers. */

export interface Hunk {
  /** 1-based line in the new file where this changed region starts. */
  start: number;
  added: string[];
  removed: string[];
}

export interface FileChange {
  path: string;
  kind: 'added' | 'deleted' | 'modified' | 'renamed';
  /** Previous path for renames. */
  from?: string;
}

/** Trim the common start and end, then diff the middle (LCS; falls back for huge middles). */
export function diffLines(a: string[], b: string[]): Hunk[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  if (!x.length && !y.length) return [];
  if (x.length * y.length > 4_000_000) return [{ start: s + 1, added: y, removed: x }];

  const L = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    }
  }

  const hunks: Hunk[] = [];
  let hunk: Hunk | undefined;
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      hunk = undefined;
      i++;
      j++;
      continue;
    }
    if (!hunk) hunks.push((hunk = { start: s + j + 1, added: [], removed: [] }));
    if (j >= y.length || (i < x.length && L[i + 1]![j]! >= L[i]![j + 1]!)) hunk.removed.push(x[i++]!);
    else hunk.added.push(y[j++]!);
  }
  return hunks;
}

export interface DiffStat {
  added: number;
  removed: number;
  /** New-file line spans that changed, e.g. "12-18, 40". */
  ranges: string;
}

export function diffStat(hunks: Hunk[]): DiffStat {
  let added = 0;
  let removed = 0;
  const spans: Array<[number, number]> = [];
  for (const h of hunks) {
    added += h.added.length;
    removed += h.removed.length;
    const n = Math.max(h.added.length, h.removed.length, 1);
    // Prefer the added lines' span when present, otherwise the position of the removal.
    const len = h.added.length > 0 ? h.added.length : h.removed.length;
    spans.push([h.start, h.start + len - 1]);
    void n;
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1] + 1) last[1] = Math.max(last[1], sp[1]);
    else merged.push([sp[0], sp[1]]);
  }
  const ranges = merged.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
  return { added, removed, ranges };
}

export function formatCounts(st: { added: number; removed: number }): string {
  return `+${st.added} -${st.removed}`;
}

/** Unified diff for one file with `context` unchanged lines around each change. */
export function unifiedDiff(oldName: string, newName: string, a: string[], b: string[], context = 3): string {
  const hunks = diffLines(a, b);
  if (!hunks.length) return '';
  const out: string[] = [`--- ${oldName}`, `+++ ${newName}`];
  let delta = 0; // added minus removed lines before the current hunk
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi]!;
    const oldIdx = Math.max(0, h.start - 1 - delta);
    const before = a.slice(Math.max(0, oldIdx - context), oldIdx);
    const afterStart = oldIdx + h.removed.length;
    let after = a.slice(afterStart, afterStart + context);
    const next = hunks[hi + 1];
    if (next) {
      // Leave room for the next hunk's own leading context so lines are not shown twice.
      const nextDelta = delta + h.added.length - h.removed.length;
      const nextOldIdx = Math.max(0, next.start - 1 - nextDelta);
      after = after.slice(0, Math.max(0, nextOldIdx - context - afterStart));
    }
    const oldStart = Math.max(1, oldIdx - before.length + 1);
    const newStart = Math.max(1, h.start - before.length);
    const oldCount = before.length + h.removed.length + after.length;
    const newCount = before.length + h.added.length + after.length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const l of before) out.push(` ${l}`);
    for (const l of h.removed) out.push(`-${l}`);
    for (const l of h.added) out.push(`+${l}`);
    for (const l of after) out.push(` ${l}`);
    delta += h.added.length - h.removed.length;
  }
  return out.join('\n') + '\n';
}

/** Map checkpoint entries to path -> blobId. */
export function blobMap(files: Record<string, { blobId: string } | string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, v] of Object.entries(files)) out[path] = typeof v === 'string' ? v : v.blobId;
  return out;
}

/** Compare two path→blobId maps. Matching blob IDs on a deletion and an addition are reported as a rename. */
export function changedFiles(before: Record<string, string>, after: Record<string, string>): FileChange[] {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  const added: string[] = [];
  const deleted: string[] = [];
  const changes: FileChange[] = [];
  for (const path of [...paths].sort()) {
    if (!(path in before)) added.push(path);
    else if (!(path in after)) deleted.push(path);
    else if (before[path] !== after[path]) changes.push({ path, kind: 'modified' });
  }
  // Rename: an added path whose blob was deleted from another path.
  const deletedByBlob = new Map<string, string[]>();
  for (const p of deleted) {
    const id = before[p]!;
    const list = deletedByBlob.get(id);
    if (list) list.push(p);
    else deletedByBlob.set(id, [p]);
  }
  const usedDeleted = new Set<string>();
  const remainingAdded: string[] = [];
  for (const p of added) {
    const id = after[p]!;
    const cands = deletedByBlob.get(id);
    const from = cands?.find((d) => !usedDeleted.has(d));
    if (from !== undefined) {
      usedDeleted.add(from);
      changes.push({ path: p, kind: 'renamed', from });
    } else remainingAdded.push(p);
  }
  for (const p of remainingAdded) changes.push({ path: p, kind: 'added' });
  for (const p of deleted) if (!usedDeleted.has(p)) changes.push({ path: p, kind: 'deleted' });
  changes.sort((x, y) => x.path.localeCompare(y.path));
  return changes;
}

export interface IssueRow {
  path: string;
  kind: FileChange['kind'];
  from?: string;
  /** Unified diff text, when the change is text small enough to compare. */
  diff?: string;
  binary?: boolean;
  tooLarge?: boolean;
}

const ISSUE_MARKERS: ReadonlyArray<[RegExp, string]> = [
  [/\b(TODO|FIXME|HACK|XXX)\b/, 'added line contains a TODO/FIXME marker'],
  [/\bdebugger\b/, 'added line contains a debugger statement'],
  [/\bconsole\.log\(/, 'added line contains console.log'],
];

/**
 * Mechanical hints for the "Possible issues" section: only things that can be
 * read straight from the diff (added markers, deletions, binary/oversized files).
 * No model is involved, and the list is empty when none of these rules match.
 */
export function possibleIssues(rows: IssueRow[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row.kind === 'deleted') out.push(`${row.path} was deleted`);
    if (row.kind === 'renamed' && row.from) out.push(`${row.from} was renamed to ${row.path}; check anything that still points to the old name`);
    if (row.binary) out.push(`${row.path} is a binary file, so its contents were not compared line by line`);
    if (row.tooLarge) out.push(`${row.path} is too large for a line-by-line comparison`);
    if (!row.diff) continue;
    let newLine = 0;
    for (const line of row.diff.split('\n')) {
      if (line.startsWith('@@')) {
        const m = /\+(\d+)/.exec(line);
        if (m) newLine = Number(m[1]);
        continue;
      }
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) {
        const body = line.slice(1);
        if (!body) {
          newLine++;
          continue;
        }
        for (const [re, msg] of ISSUE_MARKERS) {
          if (re.test(body)) {
            out.push(`${row.path}:${newLine}  ${msg}`);
            break;
          }
        }
        newLine++;
      } else if (line.startsWith(' ')) {
        newLine++;
      }
    }
  }
  return out.slice(0, 8);
}

export function tidyMessage(raw: string): string {
  const first =
    raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('```')) ?? '';
  return first
    .replace(/^["'`]+|["'`.]+$/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .slice(0, 72);
}

export function fallbackMessage(files: Array<{ path: string; kind: string }>): string {
  if (!files.length) return 'chore: no changes';
  const verb: Record<string, string> = { added: 'add', deleted: 'remove', modified: 'update', renamed: 'rename' };
  const kinds = new Set(files.map((f) => f.kind));
  const action = kinds.size === 1 ? verb[files[0]!.kind] ?? 'update' : 'update';
  const name = files[0]!.path.split('/').pop();
  return `chore: ${action} ${files.length === 1 ? name : `${files.length} files`}`;
}

/**
 * Rule-based summary lines for a diff (works with the model off). These are
 * suggestions: counts are exact, the words are mechanical.
 */
export function ruleSummary(changes: FileChange[], stats: Map<string, DiffStat>): string[] {
  const out: string[] = [];
  for (const c of changes.slice(0, 8)) {
    const st = stats.get(c.path);
    if (c.kind === 'renamed') out.push(`Renamed ${c.from} to ${c.path}.`);
    else if (c.kind === 'added') out.push(`Added ${c.path}${st ? ` (${st.added} lines)` : ''}.`);
    else if (c.kind === 'deleted') out.push(`Removed ${c.path}${st ? ` (${st.removed} lines)` : ''}.`);
    else if (st) out.push(`Edited ${c.path}: ${formatCounts(st)} in lines ${st.ranges || '?'}.`);
  }
  if (changes.length > 8) out.push(`...and ${changes.length - 8} more files.`);
  return out;
}
